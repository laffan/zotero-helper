// A page's furniture: the text at its head and foot that isn't the body
// — a running head, a page number, the footnotes, a figure and its
// caption — found by its place, size and shape, for a passage that runs
// from one page onto the next. A
// sentence the sentence tool selects there (sentenceMark.ts) is read
// past them, and the passage's text and rects leave them out
// (`skipsFurniture`: textHit.ts textRects, annotate.ts rangeText), so a
// highlight across a page break doesn't carry "214 JOURNAL OF …" in its
// middle. Within one page nothing is left out: a passage there is what
// was selected.
//
// Read from the text's own boxes and sizes, line by line in the layer's
// order. The body's size is the commonest font size on the page (by
// characters), and a line's size its commonest; a "full" line is one in
// the body's size at least 60% of the widest such line.
// - At the head: up to three lines in the top 12% of the page that are
//   a page number, or short (their text, not counting the space between
//   its pieces, under 60% of a full line) and set apart from what
//   follows by more than a line's gap — or, the first, set at another
//   size than the body: the running head. Then
//   a figure there: a caption ("Figure 2:", "Table 1.", "Fig. 3") in
//   the top three quarters, and above it nothing set as body text — two
//   full lines would be — is a figure, labels and caption, all of it
//   left out.
// - At the foot, from the last line back: lines in the bottom 12% that
//   are a page number or set apart from what is above (the folio); then
//   the footnotes — the run of lines below the body's size in the bottom
//   half, when its first line starts with a note's mark or it is set
//   apart from the body above and starts at the body's left edge (an
//   indented quotation, set small, is body); then a figure there — a
//   caption ending the page's text, and the lines above it back to the
//   last full line, the figure's labels.
// A guess, so it errs towards body: a line that might be either stays in.

interface Line {
  nodes: Text[];
  top: number;
  bottom: number;
  left: number;
  right: number;
  text: string;
  /** The width its text covers, the spaces between its pieces left out:
   *  a running head set left and its page number right is short. */
  ink: number;
  /** Its commonest font size, px. */
  size: number;
  /** Characters by font size, to find that. */
  sizes: Map<number, number>;
}

const HEAD_BAND = 0.12;
const FOOT_BAND = 0.12;
const NOTES_BAND = 0.5;
const FIGURE_BAND = 0.75;
const MAX_HEAD_LINES = 3;
const PAGE_NUMBER = /^\s*[\divxlcIVXLC\-–—.\s]{1,12}\s*$/;
const CAPTION = /^\s*(fig(ure)?|table|tab|plate|illustration|map|chart|diagram|graph|exhibit|example)\.?\s*[\dIVXivx]+[a-z]?\s*[.:—–-]/i;
const NOTE_MARK = /^\s*[\d*†‡§¶]/;

const cache = new WeakMap<HTMLElement, { count: number; set: Set<Text> }>();

function textNodes(layer: HTMLElement): Text[] {
  const out: Text[] = [];
  const walker = document.createTreeWalker(layer, NodeFilter.SHOW_TEXT);
  for (let n = walker.nextNode(); n; n = walker.nextNode()) {
    if (n instanceof Text && n.data.trim() && !n.parentElement?.closest(".endOfContent")) out.push(n);
  }
  return out;
}

/** The commonest of `counts`' keys, by their counts. */
function commonest(counts: Map<number, number>): number {
  let best = 0;
  let most = -1;
  for (const [k, n] of counts) if (n > most) [best, most] = [k, n];
  return best;
}

/** The layer's text in lines, in the layer's order: a node joins the
 *  line before it when their boxes overlap by half a line. */
function linesOf(nodes: Text[]): Line[] {
  const lines: Line[] = [];
  const r = document.createRange();
  for (const node of nodes) {
    r.selectNodeContents(node);
    const b = r.getBoundingClientRect();
    if (b.height < 0.5) continue;
    // The span's own size, to the quarter pixel: a box's height is
    // rounded, and taller than the text on a touch screen.
    const size = Math.round(parseFloat(getComputedStyle(node.parentElement!).fontSize) * 4) / 4 || b.height;
    const chars = node.data.trim().length;
    const last = lines[lines.length - 1];
    const overlap = last ? Math.min(last.bottom, b.bottom) - Math.max(last.top, b.top) : 0;
    if (last && overlap >= Math.min(last.bottom - last.top, b.height) / 2) {
      last.nodes.push(node);
      last.top = Math.min(last.top, b.top);
      last.bottom = Math.max(last.bottom, b.bottom);
      last.left = Math.min(last.left, b.left);
      last.right = Math.max(last.right, b.right);
      last.text += node.data;
      last.ink += b.width;
      last.sizes.set(size, (last.sizes.get(size) ?? 0) + chars);
    } else {
      lines.push({ nodes: [node], top: b.top, bottom: b.bottom, left: b.left, right: b.right, text: node.data, ink: b.width, size, sizes: new Map([[size, chars]]) });
    }
  }
  for (const l of lines) l.size = commonest(l.sizes);
  return lines;
}

/** The text nodes of `layer` that are its head's and foot's furniture. */
export function furniture(layer: HTMLElement): Set<Text> {
  const nodes = textNodes(layer);
  const known = cache.get(layer);
  if (known && known.count === nodes.length) return known.set;
  const set = new Set<Text>();
  const page = layer.getBoundingClientRect();
  const lines = linesOf(nodes);
  if (lines.length >= 4 && page.height > 0) {
    const all = new Map<number, number>();
    for (const l of lines) for (const [k, n] of l.sizes) all.set(k, (all.get(k) ?? 0) + n);
    const S = commonest(all);
    const lineH = (l: Line) => l.bottom - l.top;
    const H = Math.max(...lines.filter((l) => l.size === S).map(lineH), 1);
    const body = (l: Line) => Math.abs(l.size - S) <= S * 0.05;
    const odd = (l: Line) => Math.abs(l.size - S) > S * 0.1;
    const small = (l: Line) => l.size < S * 0.95;
    const widest = Math.max(...lines.filter(body).map((l) => l.right - l.left), 1);
    const full = (l: Line) => body(l) && l.right - l.left >= widest * 0.6;
    const bodyLeft = Math.min(...lines.filter(full).map((l) => l.left), page.right);
    const at = (l: Line) => (l.top - page.top) / page.height;
    const atFoot = (l: Line) => (l.bottom - page.top) / page.height;
    const out = (from: number, to: number) => {
      for (let k = from; k <= to; k++) lines[k].nodes.forEach((n) => set.add(n));
    };
    /** Where the caption starting at line `c` ends: the lines after it
     *  set as close as a caption's lines are. */
    const captionEnd = (c: number, limit: number) => {
      let e = c;
      while (e + 1 <= limit && lines[e + 1].top - lines[e].bottom <= lineH(lines[e]) * 0.6) e++;
      return e;
    };

    // The head: the running head and page number.
    let first = 0;
    for (let i = 0; i < Math.min(MAX_HEAD_LINES, lines.length - 1); i++) {
      const l = lines[i];
      if (at(l) > HEAD_BAND) break;
      const apart = lines[i + 1].top - l.bottom > H * 1.2;
      // A line of text nearly a full line's length is body, however it
      // is set — a quotation set small at the top of the page; past the
      // first line, a size of its own isn't enough either.
      const short = l.ink < widest * 0.6;
      if (!(PAGE_NUMBER.test(l.text) || (short && (apart || (odd(l) && i === 0))))) break;
      out(i, i);
      first = i + 1;
    }
    // A figure at the head, down to its caption's end.
    for (let c = first, fulls = 0; c < lines.length && at(lines[c]) <= FIGURE_BAND; c++) {
      if (CAPTION.test(lines[c].text)) {
        out(first, captionEnd(c, lines.length - 2));
        break;
      }
      // Two full lines in a row above any caption: body text.
      fulls = full(lines[c]) ? fulls + 1 : 0;
      if (fulls >= 2) break;
    }

    // The foot: the folio.
    let last = lines.length - 1;
    while (last > 0) {
      const l = lines[last];
      const apart = l.top - lines[last - 1].bottom > H * 1.2;
      if (!(atFoot(l) >= 1 - FOOT_BAND && (PAGE_NUMBER.test(l.text) || apart))) break;
      out(last, last);
      last--;
    }
    // The footnotes.
    let top = last;
    while (top > 0 && small(lines[top]) && at(lines[top]) >= 1 - NOTES_BAND) top--;
    if (top < last) {
      const notes = lines[top + 1];
      const apart = notes.top - lines[top].bottom > H * 0.8;
      const aligned = Math.abs(notes.left - bodyLeft) < page.width * 0.03;
      if (NOTE_MARK.test(notes.text) || (apart && aligned)) {
        out(top + 1, last);
        last = top;
      }
    }
    // A figure at the foot: a caption ending the text, its labels above.
    for (let c = last; c > first && c >= last - 8 && at(lines[c]) >= 1 - FIGURE_BAND; c--) {
      if (!CAPTION.test(lines[c].text)) continue;
      if (captionEnd(c, last) !== last) break;
      let from = c;
      while (from - 1 > first && !full(lines[from - 1])) from--;
      out(from, last);
      break;
    }
  }
  cache.set(layer, { count: nodes.length, set });
  return set;
}

const layerOf = (n: Node) => (n instanceof Element ? n : n.parentElement)?.closest<HTMLElement>(".textLayer") ?? null;

/** Does `range` run from one page's text onto another's? Then the
 *  furniture between them is left out of it. */
export function crossesLayers(range: Range): boolean {
  const a = layerOf(range.startContainer);
  const b = layerOf(range.endContainer);
  return Boolean(a && b && a !== b);
}

/** For a range across pages: is text node `n` furniture, to be left
 *  out? Null when nothing is (a range within one page). */
export function skipsFurniture(range: Range): ((n: Text) => boolean) | null {
  if (!crossesLayers(range)) return null;
  const sets = new Map<HTMLElement, Set<Text>>();
  return (n: Text) => {
    const layer = layerOf(n);
    if (!layer) return false;
    let set = sets.get(layer);
    if (!set) sets.set(layer, (set = furniture(layer)));
    return set.has(n);
  };
}
