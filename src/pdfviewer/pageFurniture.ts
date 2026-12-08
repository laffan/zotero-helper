// A page's furniture: the text at its head and foot that isn't the body
// — a running head, a page number, the footnotes — found by its place
// and shape, for a passage that runs from one page onto the next. A
// sentence the sentence tool selects there (sentenceMark.ts) is read
// past them, and the passage's text and rects leave them out
// (`skipsFurniture`: textHit.ts textRects, annotate.ts rangeText), so a
// highlight across a page break doesn't carry "214 JOURNAL OF …" in its
// middle. Within one page nothing is left out: a passage there is what
// was selected.
//
// Read from the text's own boxes, line by line in the layer's order:
// - at the head, up to three lines in the top 12% of the page that are
//   a page number, set apart from what follows by more than a line's
//   gap, or set at another size than the body;
// - at the foot, from the last line back: lines in the bottom 45% set
//   smaller than the body (footnotes), and lines in the bottom 12% that
//   are a page number or set apart from what is above.
// The body's size is the commonest line height on the page. A guess, so
// it errs towards body: a line that might be either stays in.

interface Line {
  nodes: Text[];
  top: number;
  bottom: number;
  text: string;
}

const HEAD_BAND = 0.12;
const FOOT_BAND = 0.12;
const NOTES_BAND = 0.45;
const MAX_HEAD_LINES = 3;
const PAGE_NUMBER = /^\s*[\divxlcIVXLC\-–—.\s]{1,12}\s*$/;

const cache = new WeakMap<HTMLElement, { count: number; set: Set<Text> }>();

function textNodes(layer: HTMLElement): Text[] {
  const out: Text[] = [];
  const walker = document.createTreeWalker(layer, NodeFilter.SHOW_TEXT);
  for (let n = walker.nextNode(); n; n = walker.nextNode()) {
    if (n instanceof Text && n.data.trim() && !n.parentElement?.closest(".endOfContent")) out.push(n);
  }
  return out;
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
    const last = lines[lines.length - 1];
    const overlap = last ? Math.min(last.bottom, b.bottom) - Math.max(last.top, b.top) : 0;
    if (last && overlap >= Math.min(last.bottom - last.top, b.height) / 2) {
      last.nodes.push(node);
      last.top = Math.min(last.top, b.top);
      last.bottom = Math.max(last.bottom, b.bottom);
      last.text += node.data;
    } else lines.push({ nodes: [node], top: b.top, bottom: b.bottom, text: node.data });
  }
  return lines;
}

/** The commonest of the lines' heights, to the half pixel. */
function bodyHeight(lines: Line[]): number {
  const counts = new Map<number, number>();
  for (const l of lines) {
    const h = Math.round((l.bottom - l.top) * 2) / 2;
    counts.set(h, (counts.get(h) ?? 0) + l.text.length);
  }
  let best = 0;
  let most = -1;
  for (const [h, n] of counts) if (n > most) [best, most] = [h, n];
  return best;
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
    const H = bodyHeight(lines);
    const odd = (l: Line) => Math.abs(l.bottom - l.top - H) > H * 0.15;
    const small = (l: Line) => l.bottom - l.top < H * 0.85;
    const at = (l: Line) => (l.top - page.top) / page.height;
    const atFoot = (l: Line) => (l.bottom - page.top) / page.height;
    // The head.
    for (let i = 0; i < Math.min(MAX_HEAD_LINES, lines.length - 1); i++) {
      const l = lines[i];
      if (at(l) > HEAD_BAND) break;
      const apart = lines[i + 1].top - l.bottom > H * 1.2;
      if (!(PAGE_NUMBER.test(l.text) || apart || odd(l))) break;
      l.nodes.forEach((n) => set.add(n));
    }
    // The foot.
    for (let i = lines.length - 1; i > 0; i--) {
      const l = lines[i];
      const inFoot = atFoot(l) >= 1 - FOOT_BAND;
      const apart = l.top - lines[i - 1].bottom > H * 1.2;
      const note = small(l) && at(l) >= 1 - NOTES_BAND;
      const folio = inFoot && (PAGE_NUMBER.test(l.text) || apart);
      if (!note && !folio) break;
      l.nodes.forEach((n) => set.add(n));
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
