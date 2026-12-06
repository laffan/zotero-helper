// The cap on all the page rasters the renderer (render.ts) holds at
// once: those drawn, those waiting to be redrawn (stale) and those being
// drawn — whatever the size of the window.
//
// The renderer's other budget (KEEP_BUDGET_BYTES) is soft: it trims
// pages far from the view once scrolling is idle, never those in the
// render window, and it counted neither stale rasters nor renders under
// way. That held on the iPad's own screen. A window on an external
// monitor (Stage Manager) is three or four times its area, every page
// drawn there is larger, and a change of the pages per screen — fit one,
// two or three — kept the old rasters, at the old zoom, up beside the new
// ones until each was replaced: over 250MB of canvas in a test where the
// iPad's screen peaked at 130MB — the likeliest cause of the reader's
// crashes on a monitor at those changes (the web view killed for its
// memory; Tauri reloads it, and the app came back on the library).
//
// So the pages in view share the cap (`viewShare` — many pages, or large
// ones, are each drawn a little softer rather than run out), and before
// a raster is allocated there is room made for it (`roomFor`) from the
// rasters farther from the view, the farthest first. A page in view may
// also take the room of others in view that are to be redrawn anyway:
// stale, or drawn at another zoom, which is what a change of the pages
// per screen leaves behind.
import type { PageRecord } from "./types";

/** A page in view with no room is drawn with at least this share of
 *  the pixels it wanted (half the resolution each way). */
const MIN_VIEW_SHARE = 0.25;

export interface RasterCapEnv {
  getPages: () => PageRecord[];
  /** The zoom pages are drawn at now. */
  getScale: () => number;
  /** The pages in view (first, last), as the renderer last found them. */
  inView: () => [number, number] | null;
  /** A page still showing a raster that waits to be redrawn. */
  isStale: (idx: number) => boolean;
  /** The bytes of the canvases of renders under way. */
  inFlightBytes: () => number;
  /** Let go of a page's raster (render.ts clearPage). */
  clearPage: (idx: number) => void;
}

export function createRasterCap(cap: number, env: RasterCapEnv) {
  /** The bytes of every page raster held now, and of those being drawn. */
  function held(): number {
    let n = env.inFlightBytes();
    for (const p of env.getPages()) if (p.canvas) n += p.canvasBytes || 0;
    return n;
  }

  /** The most pixels a page may have so that the pages in view, all
   *  drawn, stay under the cap. */
  function viewShare(): number {
    const range = env.inView();
    const n = range ? range[1] - range[0] + 1 : 1;
    return cap / 4 / Math.max(1, n);
  }

  /** Room under the cap for page `idx`'s raster of `bytes`, made by
   *  letting go of rasters farther from the view than it, the farthest
   *  first — and, for a page in view, of those in view that are to be
   *  redrawn anyway. The bytes it may have: all it asked; for a page in
   *  view, what there is (at least MIN_VIEW_SHARE of it: drawn softer
   *  rather than not at all); for one out of view with no room, none —
   *  it is drawn when the view comes to it. */
  function roomFor(idx: number, bytes: number): number {
    let free = cap - held();
    if (free >= bytes) return bytes;
    const pages = env.getPages();
    const [first, last] = env.inView() ?? [idx, idx];
    const dist = (i: number) => (i < first ? first - i : i > last ? i - last : 0);
    const mine = dist(idx);
    const scale = env.getScale();
    const redrawn = (i: number) =>
      env.isStale(i) || Math.abs((pages[i].renderedZoom ?? scale) - scale) > 0.001;
    const spare: number[] = [];
    for (let i = 0; i < pages.length; i++) {
      const p = pages[i];
      if (i === idx || !p.canvas || p.rendering) continue;
      const d = dist(i);
      if (d > mine || (mine === 0 && redrawn(i))) spare.push(i);
    }
    spare.sort((a, b) => dist(b) - dist(a));
    for (const i of spare) {
      free += pages[i].canvasBytes || 0;
      env.clearPage(i);
      if (free >= bytes) return bytes;
    }
    if (mine > 0) return 0;
    return Math.max(free, bytes * MIN_VIEW_SHARE);
  }

  return { viewShare, roomFor };
}
