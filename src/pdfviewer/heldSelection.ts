// A passage the viewer holds as selected itself, in place of the
// browser's selection: drawn over the pages in the selection's blue,
// with a handle at each end to move it by words — on the same page or
// across a page break — and the selection bar over it as over any
// selection (selectionBar.ts, which decides what is held).
//
// Why. On the iPad the system's text selection comes with a life of its
// own: its menu, its handles, its loupe, the gestures it puts round the
// passage — and a moment after a selection is made those took the
// touches meant for the bar, whose buttons then did nothing
// (lib/pencil.ts held the menu off, but not the rest). A selection the
// page holds itself has none of that: there is nothing of the system's
// left once the browser's selection is cleared. So there, once a
// selection has settled, it is taken over; and the sentence tool's
// sentences (sentenceMark.ts), which may run across a page break, are
// held from the start on every platform, so their ends can be moved
// without the browser's selection jumping about between the pages.
//
// The passage is a Range in the text layers; its marks are boxes in
// each page's box in percentages of the page, so they keep to the text
// through a zoom. Should a page's text layer be made again (a new
// scale), the Range no longer holds and the passage is let go of.
import { toWord } from "./highlightHandles";
import { textPositionAt, textRects, type TextPos } from "./textHit";

const PAGE = ".pdf-page-wrapper, .pdf-fold-wrapper.pdf-fold-expanded";

/** The element spanning a page as shown, for an element in it. */
function pageBox(el: Element | null): HTMLElement | null {
  const page = el?.closest<HTMLElement>(PAGE);
  if (!page) return null;
  return page.classList.contains("pdf-fold-wrapper") ? page.querySelector<HTMLElement>(".pdf-fold-page") : page;
}
const elementOf = (n: Node) => (n instanceof Element ? n : n.parentElement);

/** The text nodes under `root`, not the layer's `.endOfContent`. */
function texts(root: Node): Text[] {
  const out: Text[] = [];
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  for (let n = walker.nextNode(); n; n = walker.nextNode()) {
    if (n instanceof Text && n.length && !n.parentElement?.closest(".endOfContent")) out.push(n);
  }
  return out;
}

/** `range` with both ends in text — a selection may end on an element
 *  (the end of a layer) — or null when there is no text in it. */
function inText(range: Range): Range | null {
  const nodes = texts(range.commonAncestorContainer).filter((n) => range.intersectsNode(n));
  if (range.commonAncestorContainer instanceof Text) return range.cloneRange();
  if (!nodes.length) return null;
  const r = document.createRange();
  const a = nodes[0];
  const b = nodes[nodes.length - 1];
  r.setStart(a, range.startContainer === a ? range.startOffset : 0);
  r.setEnd(b, range.endContainer === b ? range.endOffset : b.length);
  return r.collapsed ? null : r;
}

/** The passage between two places, whichever comes first. */
function between(p: TextPos, q: TextPos): Range | null {
  const order = p.node === q.node
    ? p.offset - q.offset
    : p.node.compareDocumentPosition(q.node) & Node.DOCUMENT_POSITION_FOLLOWING ? -1 : 1;
  const [a, b] = order <= 0 ? [p, q] : [q, p];
  const r = document.createRange();
  r.setStart(a.node, a.offset);
  r.setEnd(b.node, b.offset);
  return r.collapsed ? null : r;
}

/** The text layer under a client point, if any. */
function layerAt(x: number, y: number): HTMLElement | null {
  for (const el of document.elementsFromPoint(x, y)) {
    const layer = pageBox(el)?.querySelector<HTMLElement>(".textLayer");
    if (layer) return layer;
  }
  return null;
}

export interface HeldEnv {
  scrollArea: HTMLElement;
  /** The passage was moved by a handle (or is being: `live`). */
  moved: (live: boolean) => void;
}

export function createHeldSelection(env: HeldEnv) {
  const { scrollArea } = env;
  let range: Range | null = null;
  let layers: HTMLElement[] = [];
  const handle = (which: "start" | "end") => {
    const h = document.createElement("button");
    h.type = "button";
    h.className = `pdf-annot-handle pdf-annot-handle-${which} pdf-held-handle`;
    h.setAttribute("aria-label", which === "start" ? "Move the start of the selection" : "Move the end of the selection");
    return h;
  };
  const start = handle("start");
  const end = handle("end");
  let drag: {
    which: "start" | "end";
    id: number;
    fixed: TextPos;
    from: { x: number; y: number };
    line: { x: number; y: number };
  } | null = null;
  // The ends' lines, as last drawn: where a drag starts from.
  let ends: { first: DOMRect; last: DOMRect } | null = null;

  /** Draw `r` over the pages, and its handles at its ends. */
  function draw(r: Range | null): void {
    layers.forEach((l) => l.remove());
    layers = [];
    ends = null;
    const boxes = r ? [pageBox(elementOf(r.startContainer)), pageBox(elementOf(r.endContainer))] : [];
    const pages = [...new Set(boxes.filter((b): b is HTMLElement => Boolean(b)))];
    const rects = r ? textRects(r).filter((b) => b.width >= 0.5 && b.height >= 0.5) : [];
    const heights = rects.map((b) => b.height).sort((a, b) => a - b);
    const line = heights[Math.floor(heights.length / 2)] ?? 0;
    const shown = rects.filter((b) => b.height <= line * 3);
    if (!r || !pages.length || !shown.length) {
      start.remove();
      end.remove();
      return;
    }
    const frames = pages.map((box) => ({ box, at: box.getBoundingClientRect() }));
    const frameOf = (b: DOMRect) => {
      const cy = b.top + b.height / 2;
      return frames.find((f) => cy >= f.at.top && cy <= f.at.bottom) ?? frames[0];
    };
    const layerFor = new Map<HTMLElement, HTMLElement>();
    const pct = (v: number, of: number) => `${(v / of) * 100}%`;
    for (const b of shown) {
      const f = frameOf(b);
      let layer = layerFor.get(f.box);
      if (!layer) {
        layer = document.createElement("div");
        layer.className = "pdf-held";
        f.box.appendChild(layer);
        layerFor.set(f.box, layer);
        layers.push(layer);
      }
      const d = document.createElement("div");
      d.style.left = pct(b.left - f.at.left, f.at.width);
      d.style.top = pct(b.top - f.at.top, f.at.height);
      d.style.width = pct(b.width, f.at.width);
      d.style.height = pct(b.height, f.at.height);
      layer.appendChild(d);
    }
    const first = shown[0];
    const last = shown[shown.length - 1];
    ends = { first, last };
    const put = (h: HTMLElement, b: DOMRect, x: number) => {
      const f = frameOf(b);
      h.style.left = pct(x - f.at.left, f.at.width);
      h.style.top = pct(b.top - f.at.top, f.at.height);
      h.style.height = pct(b.height, f.at.height);
      if (h.parentElement !== f.box) f.box.appendChild(h);
    };
    put(start, first, first.left);
    put(end, last, last.right);
  }

  function onDown(e: PointerEvent): void {
    if (!range || !ends || !e.isPrimary || (e.pointerType === "mouse" && e.button !== 0)) return;
    e.preventDefault();
    e.stopPropagation();
    const which = e.currentTarget === start ? "start" : "end";
    const { first, last } = ends;
    const mid = (b: DOMRect) => b.top + b.height / 2;
    const fixed: TextPos =
      which === "start"
        ? { node: range.endContainer as Text, offset: range.endOffset }
        : { node: range.startContainer as Text, offset: range.startOffset };
    const line = which === "start" ? { x: first.left, y: mid(first) } : { x: last.right, y: mid(last) };
    drag = { which, id: e.pointerId, fixed, from: { x: e.clientX, y: e.clientY }, line };
    scrollArea.classList.add("pdf-held-dragging");
    window.addEventListener("pointermove", onMove, true);
    window.addEventListener("pointerup", onUp, true);
    window.addEventListener("pointercancel", onUp, true);
  }

  function onMove(e: PointerEvent): void {
    if (!drag || e.pointerId !== drag.id) return;
    e.preventDefault();
    const x = drag.line.x + e.clientX - drag.from.x;
    const y = drag.line.y + e.clientY - drag.from.y;
    // Over the gap between pages, or between lines, it stays where it
    // last was on a line.
    const layer = layerAt(x, y);
    const pos = layer ? textPositionAt(layer, x, y) : null;
    const next = pos ? between(drag.fixed, toWord(pos)) : null;
    if (!next) return;
    range = next;
    draw(range);
    env.moved(true);
  }

  function onUp(e: PointerEvent): void {
    if (!drag || e.pointerId !== drag.id) return;
    drag = null;
    scrollArea.classList.remove("pdf-held-dragging");
    window.removeEventListener("pointermove", onMove, true);
    window.removeEventListener("pointerup", onUp, true);
    window.removeEventListener("pointercancel", onUp, true);
    env.moved(false);
  }

  for (const h of [start, end]) {
    h.addEventListener("pointerdown", onDown);
    // Not a click on whatever lies beneath.
    h.addEventListener("click", (e) => {
      e.preventDefault();
      e.stopPropagation();
    });
    // A press held on a handle is a drag, not the iPad's long press on
    // the text beneath (which would select a word, the system's way).
    h.addEventListener("touchstart", (e) => e.preventDefault(), { passive: false });
  }

  const alive = () => Boolean(range && range.startContainer.isConnected && range.endContainer.isConnected);

  return {
    /** Hold `r` as the selection (the browser's is cleared). False when
     *  it has no text to hold. */
    take(r: Range): boolean {
      const held = inText(r);
      if (!held) return false;
      range = held;
      draw(range);
      const sel = window.getSelection();
      if (sel && !sel.isCollapsed) sel.removeAllRanges();
      return true;
    },
    /** The passage held, while its text is still in the pages. */
    get(): Range | null {
      return alive() ? range : null;
    },
    /** Draw it again, where the text now is (after a relayout). */
    redraw(): void {
      draw(alive() ? range : null);
    },
    release(): void {
      if (drag) return;
      range = null;
      draw(null);
    },
    dragging: () => drag !== null,
    destroy(): void {
      drag = null;
      range = null;
      draw(null);
      scrollArea.classList.remove("pdf-held-dragging");
      window.removeEventListener("pointermove", onMove, true);
      window.removeEventListener("pointerup", onUp, true);
      window.removeEventListener("pointercancel", onUp, true);
    },
  };
}

export type HeldSelection = ReturnType<typeof createHeldSelection>;
