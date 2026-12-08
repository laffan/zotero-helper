// Turning a text selection into the position Zotero records for a
// highlight or underline, and finding the annotation under a tap.
//
// Zotero's position is `{ pageIndex, rects }`, the rects in PDF user
// space (y up), one per line of text — what paint.ts already draws —
// and `nextPageRects` for a passage running onto the next page. Its
// sortIndex is `page|offset|top`: the page index, the character offset
// of the passage on its page, and the distance of its first line from
// the top of the page in PDF points (zotero/reader's formatSortIndex).
// Zotero counts characters with its own text extraction; here they are
// counted in pdf.js's text layer, which can differ by a few characters.
// That only matters for the order of annotations within one page.
import { annotationPosition, rectsOnPage, type Annotation } from "../lib/highlights";
import { skipsFurniture } from "./pageFurniture";
import { textRects } from "./textHit";
import type { PageRecord } from "./types";

export interface AnnotationDraft {
  pageIndex: number;
  rects: number[][];
  /** The passage's rects on the next page, when it runs onto it. */
  nextPageRects?: number[][];
  text: string;
  sortIndex: string;
  pageLabel: string;
}

const round3 = (v: number) => Math.round(v * 1000) / 1000;

interface Box {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

/** Per-span boxes → one box per line. Boxes on the same line overlap
 *  vertically by at least half their height and sit close together;
 *  the closeness test keeps the two columns of a page apart. */
function mergeLines(boxes: Box[]): Box[] {
  const lines: Box[] = [];
  const sorted = boxes.slice().sort((a, b) => a.top - b.top || a.left - b.left);
  for (const b of sorted) {
    const h = b.bottom - b.top;
    const line = lines.find((l) => {
      const overlap = Math.min(l.bottom, b.bottom) - Math.max(l.top, b.top);
      const minH = Math.min(h, l.bottom - l.top);
      const gap = Math.max(b.left - l.right, l.left - b.right);
      return overlap >= minH / 2 && gap <= Math.max(h, l.bottom - l.top);
    });
    if (line) {
      line.left = Math.min(line.left, b.left);
      line.right = Math.max(line.right, b.right);
      line.top = Math.min(line.top, b.top);
      line.bottom = Math.max(line.bottom, b.bottom);
    } else lines.push({ ...b });
  }
  return lines;
}

/** The words in a range of the text layer. pdf.js ends each line with
 *  a <br>, which Range.toString() drops, running the last word of one
 *  line into the first of the next; Zotero joins lines with a space.
 *  Across a page break, the pages' furniture (pageFurniture.ts) is left
 *  out — `skip`, which a part of such a range is given by the whole. */
export function rangeText(range: Range, skip = skipsFurniture(range)): string {
  const root = range.commonAncestorContainer;
  if (skip && root instanceof Text) return skip(root) ? "" : range.toString().replace(/\s+/g, " ").trim();
  if (skip) {
    const parts: string[] = [];
    let layer: Element | null = null;
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT | NodeFilter.SHOW_ELEMENT);
    for (let n = walker.nextNode(); n; n = walker.nextNode()) {
      if (!range.intersectsNode(n)) continue;
      if (n instanceof HTMLBRElement) parts.push(" ");
      else if (n instanceof Text && !skip(n) && !n.parentElement?.closest(".endOfContent")) {
        // A new page's text begins a new line.
        const here = n.parentElement?.closest(".textLayer") ?? null;
        if (layer && here !== layer) parts.push(" ");
        layer = here;
        const from = n === range.startContainer ? range.startOffset : 0;
        const to = n === range.endContainer ? range.endOffset : n.length;
        parts.push(n.data.slice(from, to));
      }
    }
    return parts.join("").replace(/\s+/g, " ").trim();
  }
  const frag = range.cloneContents();
  for (const br of Array.from(frag.querySelectorAll("br"))) br.replaceWith(" ");
  return (frag.textContent ?? "").replace(/\s+/g, " ").trim();
}

function formatSortIndex(pageIndex: number, offset: number, top: number): string {
  const pad = (n: number, w: number) => String(Math.max(0, Math.floor(n))).slice(0, w).padStart(w, "0");
  return [pad(pageIndex, 5), pad(offset, 6), pad(top, 5)].join("|");
}

/** The whole page a node is on — a page of the pages, or a fold of the
 *  folded view opened to its whole page — as the element that spans
 *  that page and its index. Null on a fold's strip: marks are made on
 *  whole pages. */
export function pageBoxAt(node: Node | null): { box: HTMLElement; pageIndex: number } | null {
  const el = node instanceof Element ? node : node?.parentElement;
  const page = el?.closest<HTMLElement>(".pdf-page-wrapper, .pdf-fold-wrapper.pdf-fold-expanded");
  if (!page) return null;
  const box = page.classList.contains("pdf-fold-wrapper")
    ? page.querySelector<HTMLElement>(".pdf-fold-page")
    : page;
  const pageIndex = Number(page.dataset.pageIndex ?? NaN);
  return box && Number.isInteger(pageIndex) ? { box, pageIndex } : null;
}

/** The rects (PDF user space, one per line) of the text of `r` on the
 *  page shown as `box`, whose record is `p`. Screen boxes → scale-1
 *  viewport units → PDF user space; the box is the page at its displayed
 *  size, whatever CSS stretch the content box is under. */
function rectsIn(r: Range, box: HTMLElement, p: PageRecord, skip: ((n: Text) => boolean) | null): number[][] {
  const wr = box.getBoundingClientRect();
  const k = p.viewport.width / wr.width;
  const boxes: Box[] = [];
  for (const cr of textRects(r, skip)) {
    const left = Math.max(cr.left, wr.left);
    const right = Math.min(cr.right, wr.right);
    const top = Math.max(cr.top, wr.top);
    const bottom = Math.min(cr.bottom, wr.bottom);
    if (right - left < 0.5 || bottom - top < 0.5) continue;
    boxes.push({
      left: (left - wr.left) * k,
      right: (right - wr.left) * k,
      top: (top - wr.top) * k,
      bottom: (bottom - wr.top) * k,
    });
  }
  return mergeLines(boxes).map((b) => {
    const [x1, y1] = p.viewport.convertToPdfPoint(b.left, b.bottom);
    const [x2, y2] = p.viewport.convertToPdfPoint(b.right, b.top);
    return [Math.min(x1, x2), Math.min(y1, y2), Math.max(x1, x2), Math.max(y1, y2)].map(round3);
  });
}

/** The draft annotation for `range`, or null when it isn't text in the
 *  pages. A selection may run onto the next page, as in Zotero's reader:
 *  that page's part is `nextPageRects`. One running further is cut at
 *  the end of the next page — a Zotero annotation spans two at most. */
export function draftFromRange(
  range: Range,
  pages: PageRecord[],
  pageLabels: string[] | null,
): AnnotationDraft | null {
  const at = pageBoxAt(range.startContainer);
  const pageIndex = at?.pageIndex ?? NaN;
  const wrapper = at?.box;
  const p = pages[pageIndex];
  const layer = wrapper?.querySelector<HTMLElement>(".textLayer");
  if (!wrapper || !p || !layer || !layer.contains(range.startContainer)) return null;

  const r = range.cloneRange();
  // The part on the next page, when the selection reaches it (pages
  // only: a fold opened to its page has no neighbour beside it).
  let rest: Range | null = null;
  const next = pages[pageIndex + 1];
  const nextLayer = wrapper === p.wrapper ? next?.wrapper.querySelector<HTMLElement>(".textLayer") : null;
  if (!layer.contains(r.endContainer)) {
    if (nextLayer && range.intersectsNode(nextLayer)) {
      rest = document.createRange();
      rest.setStart(nextLayer, 0);
      if (nextLayer.contains(range.endContainer)) rest.setEnd(range.endContainer, range.endOffset);
      else rest.setEnd(nextLayer, nextLayer.childNodes.length);
    }
    r.setEnd(layer, layer.childNodes.length);
  }
  // Each part leaves out what the whole would: the furniture between
  // the pages, when it runs onto the next.
  const skip = skipsFurniture(range);
  const text = [rangeText(r, skip), rest ? rangeText(rest, skip) : ""].filter(Boolean).join(" ");
  if (!text) return null;

  const rects = rectsIn(r, wrapper, p, skip);
  const nextPageRects = rest && next ? rectsIn(rest, next.wrapper, next, skip) : [];
  if (!rects.length) return null;

  const before = document.createRange();
  before.setStart(layer, 0);
  before.setEnd(r.startContainer, r.startOffset);
  const offset = before.toString().replace(/\s+/g, "").length;
  const vb = p.viewport.viewBox;
  const top = vb[3] - vb[1] - Math.max(...rects.map((x) => x[3]));

  return {
    pageIndex,
    rects,
    ...(nextPageRects.length ? { nextPageRects } : {}),
    text,
    sortIndex: formatSortIndex(pageIndex, offset, top),
    pageLabel: pageLabels?.[pageIndex] || String(pageIndex + 1),
  };
}

/** The reader's highlight or underline under a client point, on the page
 *  `target` is on (null where there is none, or no page). */
export function annotationAtClient(
  target: Element,
  x: number,
  y: number,
  pages: PageRecord[],
  annotations: Annotation[],
): Annotation | null {
  const at = pageBoxAt(target);
  const p = at ? pages[at.pageIndex] : undefined;
  if (!at || !p) return null;
  const r = at.box.getBoundingClientRect();
  return annotationAtPoint(p, at.pageIndex, (x - r.left) / r.width, (y - r.top) / r.height, annotations);
}

/** The highlight or underline under a point on a page, given as
 *  fractions (0–1) of the page's width and height; where several
 *  overlap, the last in reading order wins, as it is painted on top. */
export function annotationAtPoint(
  p: PageRecord,
  pageIndex: number,
  fx: number,
  fy: number,
  annotations: Annotation[],
): Annotation | null {
  const [x, y] = p.viewport.convertToPdfPoint(fx * p.viewport.width, fy * p.viewport.height);
  const slop = 1.5;
  let hit: Annotation | null = null;
  for (const a of annotations) {
    if (a.type !== "highlight" && a.type !== "underline") continue;
    const rects = rectsOnPage(annotationPosition(a), pageIndex);
    if (!rects) continue;
    const inside = rects.some(
      (r) =>
        x >= Math.min(r[0], r[2]) - slop &&
        x <= Math.max(r[0], r[2]) + slop &&
        y >= Math.min(r[1], r[3]) - slop &&
        y <= Math.max(r[1], r[3]) + slop,
    );
    if (inside) hit = a;
  }
  return hit;
}

/** Where `a`'s passage is on page `idx`, shown as `box`: the box round
 *  its lines there, in client coordinates; null when it has none there. */
export function annotationClientBox(a: Annotation, p: PageRecord, idx: number, box: HTMLElement): DOMRect | null {
  const rects = rectsOnPage(annotationPosition(a), idx);
  if (!rects?.length) return null;
  const br = box.getBoundingClientRect();
  const vp = p.viewport;
  let left = Infinity, top = Infinity, right = -Infinity, bottom = -Infinity;
  for (const r of rects) {
    const [x1, y1] = vp.convertToViewportPoint(r[0], r[1]);
    const [x2, y2] = vp.convertToViewportPoint(r[2], r[3]);
    left = Math.min(left, x1, x2);
    right = Math.max(right, x1, x2);
    top = Math.min(top, y1, y2);
    bottom = Math.max(bottom, y1, y2);
  }
  const kx = br.width / vp.width;
  const ky = br.height / vp.height;
  return new DOMRect(br.left + left * kx, br.top + top * ky, (right - left) * kx, (bottom - top) * ky);
}

export interface AnnotationTapEnv {
  getPages: () => PageRecord[];
  getAnnotations: () => Annotation[];
  /** Taps are ignored right now (a selection just dismissed). */
  ignore: () => boolean;
  canEdit: (a: Annotation) => boolean;
  /** Open the editor for `a`, beside `at` — its passage on the page
   *  tapped, in client coordinates; `tap` is where it was tapped. */
  open: (a: Annotation, at: DOMRect, tap: { target: Element; x: number; y: number }) => void;
}

/** A tap on one of this app's highlights or underlines opens its
 *  editor — on a page, or a fold opened to its page — unless it ends a
 *  text selection or lands on a link. */
export function attachAnnotationTaps(scrollArea: HTMLElement, env: AnnotationTapEnv): void {
  scrollArea.addEventListener("click", (e) => {
    if (env.ignore()) return;
    const sel = window.getSelection();
    if (sel && !sel.isCollapsed) return;
    const target = e.target as Element;
    if (target.closest("a, button")) return;
    const at = pageBoxAt(target);
    const wrapper = at?.box;
    const idx = at?.pageIndex ?? NaN;
    const p = env.getPages()[idx];
    if (!wrapper || !p) return;
    const wr = wrapper.getBoundingClientRect();
    const fx = (e.clientX - wr.left) / wr.width;
    const fy = (e.clientY - wr.top) / wr.height;
    const a = annotationAtPoint(p, idx, fx, fy, env.getAnnotations());
    if (!a || !env.canEdit(a)) return;
    const box = annotationClientBox(a, p, idx, wrapper) ?? new DOMRect(e.clientX, e.clientY - 10, 0, 20);
    env.open(a, box, { target, x: e.clientX, y: e.clientY });
  });
}
