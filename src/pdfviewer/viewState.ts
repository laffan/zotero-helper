// A PDF's viewer state, kept per PDF so it reopens as it was left —
// on switching to another PDF and back, and between sessions: the
// layout (scroll direction, fit, fixed sets, zoom), the folded view
// with its zoom and filter, the fixed view's trim, and the place in the
// document, finer than the page. The record lives with the PDF's last page (lib/recent.ts);
// a PDF without one opens in the layout last chosen (viewPrefs.ts).
import type { ViewAnchor } from "./anchor";
import type { Crop } from "./crop";
import type { LayoutMode } from "./types";
import type { FitMode, ViewPrefs } from "./viewPrefs";

/** Where a folded view started: a fold (by its page and its top, in
 *  page units) and how far into it. */
export interface FoldAnchor {
  pageIndex: number;
  top: number;
  /** Which of its page's folds (0 the first); absent in older records. */
  nth?: number;
  frac: number;
}

export interface SavedView extends ViewPrefs {
  folded?: boolean;
  foldedZoom?: number;
  /** The fold filter's type:colour pairs, when it was changed by hand. */
  foldFilter?: string[] | null;
  /** The place, unfolded: the first page in view and how far into it. */
  at?: ViewAnchor;
  /** The place, folded. */
  foldAt?: FoldAnchor;
  /** The fixed view's trim (crop.ts), if the reader set one. */
  crop?: Crop | null;
}

/** The layout a viewer starts in: the PDF's own, else the last chosen,
 *  else vertical fit on a portrait viewer and horizontal otherwise. */
export function initialLayout(saved: SavedView | null, prefs: ViewPrefs | null, portrait: boolean) {
  const base = saved ?? prefs;
  const folded = Boolean(saved?.folded);
  return {
    // Folding shows the pages top to bottom at one page's width.
    layoutMode: (folded ? "vertical" : base?.layoutMode ?? (portrait ? "vertical" : "horizontal")) as LayoutMode,
    fitMode: (folded ? "fit" : base?.fitMode ?? "fit") as FitMode,
    fixedZoom: base?.fixedZoom ?? 1,
    paged: base?.paged ?? base?.single ?? false,
    folded,
    foldedZoom: saved?.foldedZoom ?? 1,
  };
}

/** Report the view a moment after it settles (scrolling changes it
 *  every frame); `flush` reports a change still waiting at once.
 *
 *  A change of layout (`layoutKey`: the scroll direction, the pages
 *  across, paged or not, folded, a fixed zoom) is reported at once,
 *  `chosen`, before the pages are laid out again — the heaviest moment
 *  a web view has: in a large window (a monitor) the web view has died
 *  at just that moment, and the reload opened the PDF in the layout it
 *  had before, as if the choice had never been made
 *  (lib/windows/viewChange.ts). */
export function createViewReporter(
  capture: () => SavedView | null,
  report: (v: SavedView, chosen: boolean) => void,
  layoutKey: () => string,
) {
  let timer = 0;
  let layout = layoutKey();
  const emit = (chosen = false) => {
    window.clearTimeout(timer);
    timer = 0;
    const v = capture();
    if (v) report(v, chosen);
  };
  return {
    changed: () => {
      const now = layoutKey();
      if (now !== layout) {
        layout = now;
        return emit(true);
      }
      window.clearTimeout(timer);
      timer = window.setTimeout(emit, 400);
    },
    flush: () => {
      if (timer) emit();
    },
  };
}
