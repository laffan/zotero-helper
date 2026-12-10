// Page raster policy — which pages hold a live canvas, at what
// resolution, and when they let go of it. Ported from Hush's
// src/pdf/pdf-viewer-render.js.
//
// Two constraints pull against each other: memory must stay bounded
// (an iPad webview is killed for hoarding canvases) and scrolling must
// stay cheap (evicting per frame re-rasterises constantly). So:
//
//  - The scroll path does no DOM reads: page offsets are cached once per
//    geometry change and the visible range is a binary search over them.
//  - Rendering is a small priority queue — visible pages first, then the
//    buffer by distance — drained with limited concurrency and rebuilt
//    on every update; renders whose page left the window are cancelled.
//  - Rendered pages are kept until a canvas-byte budget or a page-count
//    cap is exceeded, and eviction runs only when scrolling goes idle.
//  - And every raster held at once — drawn, waiting to be redrawn
//    (stale), being drawn — stays under RASTER_CAP, whatever the size of
//    the window: the pages in view share it, and room for a new raster is
//    made, before it is allocated, from those farther from the view
//    (rasterCap.ts: why — a window on an external monitor).
//  - Canvas resolution is capped per page (iOS has hard canvas limits).
//  - Going to the background lets go of all but the pages in view
//    (`onHidden`).
//  - In a view larger than the iPad's own screen (a window on a
//    monitor), a new layout — the pages per screen, the scroll
//    direction, paged or not, a zoom step — starts from no rasters at
//    all, rather than the old ones stretched into it (`newLayout`).
//  - `scheduleSettle()` is the crisp pass after a zoom or resize: in the
//    meantime existing rasters are only CSS-stretched.
//  - pdf.js keeps a drawn page's decoded images (and its operator list)
//    for the next draw of it. For a page of photographs or a scan that
//    is tens of MB a page — with two dozen pages kept, a heavy PDF held
//    hundreds of MB besides the rasters, the memory pressure an iPad
//    answers with stalls. So only the pages in view keep theirs (a
//    repaint there, after a highlight, stays quick); a page out of view
//    lets go once drawn, or as it leaves the view (`releaseDecoded`).
//  - A redraw at the same zoom (a repaint after an annotation changed, a
//    sharper raster under a pinch) swaps only the canvas: the content
//    box and its text layer stay, so a selection being made in it isn't
//    lost, and the text isn't laid out again.
//  - The pen comes first — the Pencil on the pages or on the notepad
//    (lib/penActivity.ts). pdf.js draws on the main thread, a slice at
//    a time, and a slice that paints a large image can't be cut short:
//    on an image-heavy PDF one is enough to drop a stroke's first
//    samples. So nothing is drawn while the pen writes, and "writing"
//    lasts through the gaps between strokes and words: a page in view
//    with nothing on it yet is drawn once the pen has rested
//    PEN_REST_SHOW_MS, everything else (the pages around the view, a
//    redraw of a page still showing its old raster, text and link
//    layers) once it has rested PEN_REST_MS. A render under way when
//    the pen comes down pauses after its current slice and carries on
//    from there (`pauseForPen`, through pdf.js's `onContinue`) — it
//    used to be cancelled and begun again, so on a heavy page each gap
//    between strokes paid for the same opening slices again.
import { penRested, WRITING_PAUSE_MS } from "../lib/penActivity";
import { PLAIN, type Resolution } from "./magnify";
import { adoptViewport, pageViewport } from "./pageSizes";
import { createRasterCap } from "./rasterCap";
import type { LayoutMode, PageRecord, PageViewport, PDFDocumentProxy, PDFPageProxy } from "./types";
import type { RenderTask } from "pdfjs-dist";

const RENDER_BUFFER = 2; // pages rendered beyond the visible range
const VISIBLE_MARGIN = 200; // px of scroll slack counted as "visible"
const SETTLE_MS = 200; // quiet period before the crisp re-render
const EVICT_IDLE_MS = 300; // quiet period before over-budget eviction

const IS_IOS =
  typeof navigator !== "undefined" &&
  (/iP(ad|hone|od)/.test(navigator.userAgent) ||
    (/Mac/.test(navigator.userAgent) && navigator.maxTouchPoints > 1));

/** Ceiling on canvas pixels per page. */
export const MAX_CANVAS_PIXELS = IS_IOS ? 8_000_000 : 16_777_216;
/** …and for the one page magnified under the view's centre
 *  (magnify.ts): WebKit's largest canvas, 4096², so a ×2 pinch is drawn
 *  at ×2. One page only: WebKit also caps all canvases together (a few
 *  hundred MB on an iPad), and past it no page draws at all. */
const MAX_DETAIL_PIXELS = 16_777_216;
/** How long the pen must have rested before a page in view with
 *  nothing drawn on it is drawn, and before anything else is, ms. */
export const PEN_REST_SHOW_MS = 700;
export const PEN_REST_MS = WRITING_PAUSE_MS;
/** While the pen writes, waiting renders look again this often, ms. */
const HOLD_RETRY_MS = 120;

const KEEP_BUDGET_BYTES = IS_IOS ? 128_000_000 : 512_000_000;
/** Ceiling on all the page rasters held at once — stale and in flight
 *  included — bytes (rasterCap.ts). The iPad's own screen stays under
 *  it. */
const RASTER_CAP = IS_IOS ? 160_000_000 : 768_000_000;
const KEEP_MAX_PAGES = IS_IOS ? 24 : 48;
/** More device pixels in view than any iPad's own screen has (2752 ×
 *  2064 at most): a window on a monitor. There, a change of the pages per
 *  screen has ended the web view even with every raster under RASTER_CAP
 *  (lib/windows/viewChange.ts) — what else it couldn't take isn't known.
 *  So a new layout lets go of everything the old one held — its rasters,
 *  the images pdf.js decoded for them, its text layers — before the new
 *  one is drawn, as the reload after such a crash draws it: the pages
 *  are blank a moment longer, and nothing of two layouts is held at once. */
const BIG_VIEW_PX = 6_000_000;
/** Page renders at once — the folded view keeps to it too. */
export const MAX_CONCURRENT_RENDERS = IS_IOS ? 1 : 2;

/** Let a render's slices run only while the pen has rested `rest()` ms:
 *  pdf.js asks `onContinue` before each next slice, so the render waits
 *  where it is and carries on from there. `alive` false stops waiting
 *  (the render was cancelled). */
export function pauseForPen(task: RenderTask, rest: () => number, alive: () => boolean): void {
  task.onContinue = (cont: () => void) => {
    const go = () => {
      if (!alive() || penRested(rest())) cont();
      else window.setTimeout(go, HOLD_RETRY_MS);
    };
    go();
  };
}

/** Clamp a render scale so the page stays under `max` pixels. */
export function capRenderScale(
  scale: number,
  viewport1: { width: number; height: number },
  max = MAX_CANVAS_PIXELS,
): number {
  const px = viewport1.width * viewport1.height * scale * scale;
  return px > max ? scale * Math.sqrt(max / px) : scale;
}

/** Let a canvas's pixels go now. WebKit otherwise holds them until the
 *  element is garbage-collected, and a relayout drops a dozen rasters
 *  at once — enough, in a long PDF on an iPad, for the web view to be
 *  killed. pdf.js's own viewer does the same. */
export function releaseCanvas(c: HTMLCanvasElement | null | undefined): void {
  if (c) c.width = c.height = 0;
}

/** The context pdf.js asks a page's canvas for (its default: no
 *  hardware acceleration) — asked for first, to find a canvas WebKit
 *  can't back, with the same attributes, as the first ask fixes them. */
const PDFJS_CONTEXT = { alpha: false, willReadFrequently: true };

function makeCanvas(w: number, h: number): HTMLCanvasElement {
  const c = document.createElement("canvas");
  c.width = Math.round(w);
  c.height = Math.round(h);
  c.className = "pdf-page-canvas";
  return c;
}

function isCancelError(e: unknown): boolean {
  const err = e as { name?: string; message?: string } | null;
  return Boolean(
    err && (err.name === "RenderingCancelledException" || /cancelled/i.test(err.message || "")),
  );
}

export interface RendererEnv {
  getPages: () => PageRecord[];
  getPdfDoc: () => PDFDocumentProxy | null;
  getEffectiveZoom: () => number;
  /** The document's typical page (pageSizes.ts). */
  getTypical: () => PageViewport | null;
  /** Size a page's wrapper at a scale (layout.ts sizePage). */
  sizePage: (p: PageRecord, scale: number) => void;
  getLayoutMode: () => LayoutMode;
  isFolded: () => boolean;
  isDestroyed: () => boolean;
  /** Extra resolution for a page — while the pages are magnified
   *  (magnify.ts), for those in view. */
  resolutionFor?: (idx: number) => Resolution;
  /** Draw into a page's raster before it is shown (annotations). */
  paintPage?: (idx: number, ctx: CanvasRenderingContext2D, viewport: PageViewport) => void;
  /** Link and text layers join the page here. */
  onPageRendered: (idx: number, page: PDFPageProxy) => void;
  /** After each render-set update (the page indicator). */
  onUpdate?: () => void;
}

interface Geometry {
  pages: PageRecord[];
  count: number;
  horiz: boolean;
  starts: Float64Array;
  sizes: Float64Array;
}

export function createPageRenderer(scrollArea: HTMLElement, env: RendererEnv) {
  let updateRaf = 0;
  let settleTimer: number | null = null;
  let idleTimer: number | null = null;
  let geom: Geometry | null = null;
  let renderedBytes = 0;
  // The canvases of renders under way, not yet any page's.
  let inFlightBytes = 0;
  let queue: number[] = [];
  let inFlight = 0;
  const inFlightIdx = new Set<number>();
  let lastRange: [number, number] | null = null;
  // Pages still showing a raster that is waiting to be redrawn (see
  // repaint) — uncounted in renderedBytes, so let go of explicitly;
  // their canvasBytes still count towards RASTER_CAP.
  const stale = new Set<number>();
  // Drawn pages whose decoded images pdf.js still holds.
  const decoded = new Set<number>();
  const rasterCap = createRasterCap(RASTER_CAP, {
    getPages: env.getPages,
    getScale: env.getEffectiveZoom,
    inView: () => lastRange,
    isStale: (i) => stale.has(i),
    inFlightBytes: () => inFlightBytes,
    clearPage: (i) => clearPage(i),
  });

  /** Let pdf.js drop a page's decoded images and operator list (it
   *  declines while a render of the page is running — a fold's, say —
   *  and the page stays listed to try again). */
  function releaseDecoded(idx: number): void {
    decoded.delete(idx);
    void env
      .getPdfDoc()
      ?.getPage(idx + 1)
      .then((page) => {
        if (!page.cleanup()) decoded.add(idx);
      })
      .catch(() => {});
  }

  function invalidateGeometry(): void {
    geom = null;
  }

  function ensureGeometry(): Geometry {
    const pages = env.getPages();
    if (geom && geom.pages === pages && geom.count === pages.length) return geom;
    const horiz = env.getLayoutMode() === "horizontal";
    const starts = new Float64Array(pages.length);
    const sizes = new Float64Array(pages.length);
    for (let i = 0; i < pages.length; i++) {
      const w = pages[i].wrapper;
      starts[i] = horiz ? w.offsetLeft : w.offsetTop;
      sizes[i] = horiz ? w.offsetWidth : w.offsetHeight;
    }
    geom = { pages, count: pages.length, horiz, starts, sizes };
    return geom;
  }

  /** Rightmost index whose start ≤ pos. */
  function indexAt(g: Geometry, pos: number): number {
    let lo = 0;
    let hi = g.count - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (g.starts[mid] <= pos) lo = mid;
      else hi = mid - 1;
    }
    return lo;
  }

  function visibleRange(): [number, number] | null {
    const g = ensureGeometry();
    if (!g.count) return null;
    const size = g.horiz ? scrollArea.clientWidth : scrollArea.clientHeight;
    if (!size) return null;
    const start = (g.horiz ? scrollArea.scrollLeft : scrollArea.scrollTop) - VISIBLE_MARGIN;
    const end = start + size + VISIBLE_MARGIN * 2;
    const last = indexAt(g, end);
    if (g.starts[last] > end) return null;
    let first = last;
    // Walk left while the preceding page still reaches into the window
    // (also covers fit-2/3 rows, whose members share a start).
    while (first > 0 && g.starts[first - 1] + g.sizes[first - 1] >= start) first--;
    while (first < last && g.starts[first] + g.sizes[first] < start) first++;
    return [first, last];
  }

  /** 1-based page number at the viewport's centre. */
  function pageAtViewCenter(): number {
    const g = ensureGeometry();
    if (!g.count) return 1;
    const mid = g.horiz
      ? scrollArea.scrollLeft + scrollArea.clientWidth / 2
      : scrollArea.scrollTop + scrollArea.clientHeight / 2;
    return indexAt(g, mid) + 1;
  }

  function update(): void {
    if (env.isDestroyed() || env.isFolded()) return;
    const range = visibleRange();
    if (!range) return;
    lastRange = range;
    const pages = env.getPages();
    const [first, last] = range;
    const rFrom = Math.max(0, first - RENDER_BUFFER);
    const rTo = Math.min(pages.length - 1, last + RENDER_BUFFER);
    const wanted: number[] = [];
    for (let i = first; i <= last; i++) wanted.push(i);
    for (let b = 1; b <= RENDER_BUFFER; b++) {
      if (last + b <= rTo) wanted.push(last + b);
      if (first - b >= rFrom) wanted.push(first - b);
    }
    queue = wanted.filter((i) => {
      const p = pages[i];
      return p && !p.rendered && !p.rendering;
    });
    for (const i of [...inFlightIdx, ...stale]) {
      if (i < rFrom || i > rTo) clearPage(i);
    }
    for (const i of decoded) if (i < first || i > last) releaseDecoded(i);
    pump();
    if (renderedBytes > KEEP_BUDGET_BYTES * 1.5) evictOverBudget();
    scheduleIdleEvict();
    env.onUpdate?.();
  }

  function scheduleUpdate(): void {
    if (updateRaf) return;
    updateRaf = requestAnimationFrame(() => {
      updateRaf = 0;
      update();
    });
  }

  /** The rest a page's render waits for: short for a page in view with
   *  nothing on it yet, which the reader is looking at; long for the
   *  rest, which can wait for the writing to stop. */
  function restFor(idx: number): number {
    const p = env.getPages()[idx];
    const inView = lastRange && idx >= lastRange[0] && idx <= lastRange[1];
    return inView && p && !p.contentEl ? PEN_REST_SHOW_MS : PEN_REST_MS;
  }

  let holdTimer = 0;
  function pump(): void {
    clearTimeout(holdTimer);
    while (inFlight < MAX_CONCURRENT_RENDERS && queue.length) {
      // The queue is in order of need; the first the pen's rest allows.
      const at = queue.findIndex((i) => penRested(restFor(i)));
      if (at < 0) {
        holdTimer = window.setTimeout(pump, HOLD_RETRY_MS);
        return;
      }
      const idx = queue.splice(at, 1)[0];
      const p = env.getPages()[idx];
      if (!p || p.rendered || p.rendering) continue;
      inFlight++;
      inFlightIdx.add(idx);
      renderPage(idx)
        .catch(() => {})
        .finally(() => {
          inFlight--;
          inFlightIdx.delete(idx);
          pump();
        });
    }
  }

  function scheduleSettle(): void {
    if (settleTimer) clearTimeout(settleTimer);
    settleTimer = window.setTimeout(() => {
      settleTimer = null;
      if (env.isDestroyed() || env.isFolded()) return;
      const scale = env.getEffectiveZoom();
      const pages = env.getPages();
      const off: number[] = [];
      for (let i = 0; i < pages.length; i++) {
        const p = pages[i];
        if (p.rendered && Math.abs((p.renderedZoom ?? scale) - scale) > 0.001) off.push(i);
      }
      // The pages in view keep their stretched raster until the crisp
      // one replaces it — a resize (the notepad docking, reading mode)
      // no longer blanks the pages being written about while the pen
      // keeps the redraw waiting. Those out of view let theirs go.
      lastRange = visibleRange() ?? lastRange;
      if (off.length) repaint(off, true);
      else update();
    }, SETTLE_MS);
  }

  /** Trim the farthest-from-view rendered pages once over budget. Pages
   *  inside the render window are never evicted. */
  function evictOverBudget(): void {
    if (!lastRange) return;
    const pages = env.getPages();
    const rendered: number[] = [];
    for (let i = 0; i < pages.length; i++) if (pages[i].rendered) rendered.push(i);
    if (renderedBytes <= KEEP_BUDGET_BYTES && rendered.length <= KEEP_MAX_PAGES) return;
    const [first, last] = lastRange;
    const rFrom = first - RENDER_BUFFER;
    const rTo = last + RENDER_BUFFER;
    const dist = (i: number) => (i < first ? first - i : i > last ? i - last : 0);
    rendered.sort((a, b) => dist(b) - dist(a));
    let count = rendered.length;
    for (const i of rendered) {
      if (i >= rFrom && i <= rTo) break;
      clearPage(i);
      count--;
      if (renderedBytes <= KEEP_BUDGET_BYTES * 0.9 && count <= KEEP_MAX_PAGES) break;
    }
  }

  function scheduleIdleEvict(): void {
    if (idleTimer) clearTimeout(idleTimer);
    idleTimer = window.setTimeout(() => {
      idleTimer = null;
      evictOverBudget();
    }, EVICT_IDLE_MS);
  }

  async function renderPage(idx: number): Promise<void> {
    const pages = env.getPages();
    const p = pages[idx];
    if (!p || p.rendered || p.rendering || env.isDestroyed() || env.isFolded()) return;
    const pdfDoc = env.getPdfDoc();
    if (!pdfDoc) return;
    p.rendering = true;
    p.cancelled = false;
    p.wrapper.querySelector(".pdf-page-placeholder")?.classList.add("loading");
    let canvas: HTMLCanvasElement | null = null;
    let flight = 0;
    try {
      const page = await pdfDoc.getPage(idx + 1);
      if (env.isDestroyed() || p.cancelled || pages !== env.getPages()) return;

      // Wrappers are seeded from the typical page's size; adopt the
      // real one (brought to the typical size if far from it) the first
      // time the page actually renders.
      if (adoptViewport(p, page, env.getTypical())) {
        env.sizePage(p, env.getEffectiveZoom());
        invalidateGeometry();
      }

      const scale = env.getEffectiveZoom();
      const dpr = window.devicePixelRatio || 1;
      let { res, detail } = env.resolutionFor?.(idx) ?? PLAIN;
      // The pages in view share RASTER_CAP, so a window of many pages, or
      // a large one, draws each a little softer rather than run out.
      const cap = Math.min(detail ? MAX_DETAIL_PIXELS : MAX_CANVAS_PIXELS, rasterCap.viewShare());
      let want = capRenderScale(scale * dpr * res, p.viewport, cap);
      const bytes = p.viewport.width * p.viewport.height * want * want * 4;
      const room = rasterCap.roomFor(idx, bytes);
      if (!room) return; // out of view, and no room: drawn when there is
      if (room < bytes) want *= Math.sqrt(room / bytes);
      let viewport = pageViewport(page, p, want);
      canvas = makeCanvas(viewport.width, viewport.height);
      if (!canvas.getContext("2d", PDFJS_CONTEXT)) {
        // WebKit's budget for all canvases is spent, and a canvas past
        // it has no context: let go of every page out of view and draw
        // this one plainly, rather than leave it blank.
        console.warn(`Out of canvas memory drawing page ${idx + 1}; letting go of pages out of view`);
        releaseCanvas(canvas);
        shed(idx);
        res = 1;
        detail = false;
        viewport = pageViewport(page, p, capRenderScale(scale * dpr, p.viewport));
        canvas = makeCanvas(viewport.width, viewport.height);
        if (!canvas.getContext("2d", PDFJS_CONTEXT)) throw new Error(`No canvas memory for page ${idx + 1}`);
      }
      flight = canvas.width * canvas.height * 4;
      inFlightBytes += flight;

      const task = page.render({ canvas, viewport, background: "#ffffff" });
      p.renderTask = task;
      pauseForPen(task, () => restFor(idx), () => p.renderTask === task && !p.cancelled);
      await task.promise;
      p.renderTask = null;
      if (env.isDestroyed() || p.cancelled || pages !== env.getPages()) return;
      const ctx = canvas.getContext("2d");
      if (ctx) env.paintPage?.(idx, ctx, viewport);

      // The canvas lives inside a content box sized at paint-time CSS
      // px; overlay layers join it there, so a later CSS stretch scales
      // the whole sandwich together.
      const cssW = Math.round(p.viewport.width * scale);
      const cssH = Math.round(p.viewport.height * scale);
      const old = p.contentEl;
      const oldCanvas = old?.querySelector<HTMLCanvasElement>(":scope > canvas.pdf-page-canvas");
      const sameBox = Boolean(old?.isConnected && oldCanvas && p.renderedZoom === scale && p.contentW === cssW);
      let content: HTMLDivElement;
      if (sameBox && old && oldCanvas) {
        content = old;
        oldCanvas.replaceWith(canvas);
        releaseCanvas(p.canvas);
      } else {
        content = document.createElement("div");
        content.className = "pdf-page-content";
        content.style.width = `${cssW}px`;
        content.style.height = `${cssH}px`;
        content.appendChild(canvas);
        p.wrapper.querySelector(".pdf-page-placeholder")?.remove();
        p.contentEl?.remove();
        releaseCanvas(p.canvas); // a repaint's old raster
        p.wrapper.insertBefore(content, p.wrapper.firstChild);
      }
      p.contentEl = content;
      p.contentW = cssW;
      p.contentH = cssH;
      p.rendered = true;
      stale.delete(idx);
      p.renderedZoom = scale;
      p.renderedRes = res;
      p.renderedDetail = detail;
      p.canvas = canvas;
      p.canvasBytes = canvas.width * canvas.height * 4;
      renderedBytes += p.canvasBytes;
      const curW = parseFloat(p.wrapper.style.width) || cssW;
      if (!sameBox && Math.abs(curW - cssW) > 0.5) content.style.transform = `scale(${curW / cssW})`;
      decoded.add(idx);
      if (!lastRange || idx < lastRange[0] || idx > lastRange[1]) releaseDecoded(idx);
      afterPen(() => p.contentEl === content && env.onPageRendered(idx, page));
    } catch (e) {
      if (!isCancelError(e)) console.error(`Failed to render page ${idx + 1}:`, e);
    } finally {
      inFlightBytes -= flight;
      // A render that was cancelled or failed drops its canvas.
      if (canvas && p.canvas !== canvas) releaseCanvas(canvas);
      p.rendering = false;
      p.renderTask = null;
      if (!p.rendered) {
        p.wrapper.querySelector(".pdf-page-placeholder")?.classList.remove("loading");
      }
    }
  }

  /** Run `fn` now, or once the pen has rested (a page's text and link
   *  layers: pdf.js lays text out on the main thread). */
  function afterPen(fn: () => void): void {
    if (env.isDestroyed()) return;
    if (penRested(PEN_REST_MS)) fn();
    else window.setTimeout(() => afterPen(fn), HOLD_RETRY_MS);
  }

  /** Let go of every page out of view but `keep` — when canvas memory
   *  has run out. */
  function shed(keep: number): void {
    const pages = env.getPages();
    const [first, last] = lastRange ?? [keep, keep];
    for (let i = 0; i < pages.length; i++) {
      if (i !== keep && (i < first || i > last) && (pages[i].rendered || stale.has(i))) clearPage(i);
    }
  }

  /** As the app goes to the background: every raster out of view, and
   *  pdf.js's decoded images, let go, so the web view holds less while
   *  iPadOS may end it for its memory (lib/windows/reopen.ts reopens the
   *  PDF when it does). The pages in view stay, so the return shows them
   *  at once; those around them are drawn again as it comes back. */
  function onHidden(): void {
    if (env.isDestroyed()) return;
    if (document.visibilityState !== "hidden") return scheduleUpdate();
    if (lastRange) shed(-1);
    for (const i of [...decoded]) releaseDecoded(i);
  }
  document.addEventListener("visibilitychange", onHidden);

  function clearPage(idx: number): void {
    const p = env.getPages()[idx];
    stale.delete(idx);
    if (!p) return;
    if (p.rendering) {
      p.cancelled = true;
      try {
        p.renderTask?.cancel();
      } catch {
        /* already finished */
      }
    }
    if (!p.rendered && !p.contentEl) return;
    p.contentEl?.remove();
    p.contentEl = null;
    releaseCanvas(p.canvas);
    p.canvas = null;
    // pdf.js keeps a drawn page's parsed content; let it go with the
    // raster.
    releaseDecoded(idx);
    p.contentW = 0;
    p.contentH = 0;
    if (p.rendered) renderedBytes -= p.canvasBytes || 0;
    p.canvasBytes = 0;
    if (!p.wrapper.querySelector(".pdf-page-placeholder")) {
      const placeholder = document.createElement("div");
      placeholder.className = "pdf-page-placeholder";
      p.wrapper.insertBefore(placeholder, p.wrapper.firstChild);
    }
    p.rendered = false;
    p.renderedZoom = null;
  }

  /** Re-render pages in place: the old raster stays up until the new
   *  one replaces it, so a repaint after a sync doesn't flash. With
   *  `inViewOnly`, only the pages in view keep theirs (the settle pass,
   *  whose old rasters may be larger than the new ones). */
  function repaint(indices: Iterable<number>, inViewOnly = false): void {
    const pages = env.getPages();
    const pad = inViewOnly ? 0 : RENDER_BUFFER;
    for (const i of indices) {
      const p = pages[i];
      if (!p?.rendered) continue;
      // Only pages about to be redrawn keep their old raster meanwhile;
      // anywhere else (or folded away) it would hang on unredrawn.
      const near = lastRange && i >= lastRange[0] - pad && i <= lastRange[1] + pad;
      if (env.isFolded() || !near) {
        clearPage(i);
        continue;
      }
      // Out of renderedBytes, but its canvasBytes stay: the raster is
      // still held (RASTER_CAP).
      renderedBytes -= p.canvasBytes || 0;
      p.rendered = false;
      stale.add(i);
    }
    scheduleUpdate();
  }

  /** Redraw the pages whose resolution no longer suits the
   *  magnification — the old raster stays up meanwhile (repaint). */
  function refreshResolution(): void {
    if (!env.resolutionFor) return;
    const pages = env.getPages();
    const stale: number[] = [];
    for (let i = 0; i < pages.length; i++) {
      if (!pages[i].rendered) continue;
      const want = env.resolutionFor(i);
      if ((pages[i].renderedRes ?? 1) !== want.res || Boolean(pages[i].renderedDetail) !== want.detail) stale.push(i);
    }
    if (stale.length) repaint(stale);
  }

  function clearAll(): void {
    const pages = env.getPages();
    for (let i = 0; i < pages.length; i++) clearPage(i);
    renderedBytes = 0;
  }

  /** The pages are to be laid out anew (a mode, a zoom step): in a view
   *  larger than the iPad's screen, drawn from nothing (BIG_VIEW_PX). */
  function newLayout(): void {
    const dpr = window.devicePixelRatio || 1;
    if (IS_IOS && scrollArea.clientWidth * scrollArea.clientHeight * dpr * dpr > BIG_VIEW_PX) clearAll();
  }

  /** Forget everything about the current document — before a (re)load
   *  swaps the pages array out. */
  function reset(): void {
    for (const p of env.getPages()) releaseCanvas(p.canvas);
    stale.clear();
    decoded.clear();
    queue = [];
    lastRange = null;
    renderedBytes = 0;
    inFlightBytes = 0;
    invalidateGeometry();
    if (idleTimer) clearTimeout(idleTimer);
    if (settleTimer) clearTimeout(settleTimer);
    idleTimer = null;
    settleTimer = null;
  }

  function destroy(): void {
    document.removeEventListener("visibilitychange", onHidden);
    clearTimeout(holdTimer);
    if (updateRaf) cancelAnimationFrame(updateRaf);
    updateRaf = 0;
    reset();
  }

  return {
    update,
    scheduleUpdate,
    scheduleSettle,
    clearPage,
    clearAll,
    newLayout,
    repaint,
    refreshResolution,
    reset,
    destroy,
    invalidateGeometry,
    pageAtViewCenter,
  };
}

export type PageRenderer = ReturnType<typeof createPageRenderer>;
