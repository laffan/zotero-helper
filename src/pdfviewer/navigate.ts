// Going somewhere in the document: a page (in the paged view, the set
// holding it; folded, its folds), a place on a page (an outline
// entry's), a point on a page (a search hit, a cited passage).
//
// A smooth move is a navigation — the reader's, even when it lands
// seconds after the click or the keystroke that asked for it (a search
// through a long book, a cited passage found, a page reached once the
// PDF has loaded) — so it tells place.ts that the scrolls to come are
// the reader's. An instant move is the layout's own (a mode switch, the
// place put back) and says nothing. Each navigation also hands place.ts
// the same move made at once, which it makes again if the view is
// disturbed before the move has landed — the app coming back as a link
// brings it forward, a resize as panes close — rather than put back the
// place the move left.
import { scrollAreaTo, scrollToPageFraction, scrollToPagePoint } from "./anchor";
import type { PageRecord } from "./types";

export interface NavigatorEnv {
  area: HTMLElement;
  getPages: () => PageRecord[];
  isFolded: () => boolean;
  /** The folded view's own way to a page (folds.ts). */
  foldsGoToPage: (n: number) => void;
  isPaged: () => boolean;
  /** Pages to a set in the paged view. */
  perSet: () => number;
  horizontal: () => boolean;
  /** Before a point is shown: out of the folded view, unmagnified. */
  unfold: () => void;
  /** The reader is going somewhere: the scrolls that follow are theirs;
   *  `again` makes the same move at once. */
  intend: (again: () => void) => void;
  /** Gone to a place on page `pageIndex` (an outline entry's). */
  positioned?: (pageIndex: number) => void;
}

export function createNavigator(env: NavigatorEnv) {
  const { area } = env;

  /** Page `n` (1-based) at the start of the view. */
  function goToPage(n: number, smooth = true): void {
    if (smooth) env.intend(() => goToPage(n, false));
    if (env.isFolded()) return env.foldsGoToPage(n);
    const pages = env.getPages();
    let idx = Math.max(0, Math.min(n - 1, pages.length - 1));
    // Fixed: the set holding the page, by its first page (its snap
    // point; scroll-padding centres the set).
    if (env.isPaged()) idx -= idx % env.perSet();
    const w = pages[idx]?.wrapper;
    if (!w) return;
    // The scroll area only — scrollAreaTo (anchor.ts) says why.
    scrollAreaTo(area, w, env.horizontal(), { behavior: smooth ? "smooth" : "auto" });
  }

  /** A place on a page: `top` in PDF user space (y up), null for the
   *  page's top. Side by side, pages are whole, so only the page counts. */
  function goToPosition(pageIndex: number, top: number | null): void {
    const p = env.getPages()[pageIndex];
    if (!p) return;
    env.intend(() => {
      const q = env.getPages()[pageIndex];
      if (q && top != null && !env.isFolded() && !env.horizontal() && !env.isPaged()) scrollToPagePoint(area, q, top, "auto");
      else goToPage(pageIndex + 1, false);
    });
    env.positioned?.(pageIndex);
    if (top == null || env.isFolded() || env.horizontal() || env.isPaged()) goToPage(pageIndex + 1);
    else scrollToPagePoint(area, p, top);
  }

  /** A search hit or a cited passage: page index, then a point on it (0–1). */
  function revealPoint(idx: number, x: number, y: number, smooth = true): void {
    // Unfolded first: leaving the folded view is a layout of its own,
    // which would end the move handed over below.
    env.unfold();
    if (smooth) env.intend(() => revealPoint(idx, x, y, false));
    if (env.isPaged()) return goToPage(idx + 1, smooth);
    const w = env.getPages()[idx]?.wrapper;
    if (w) scrollToPageFraction(area, w, x, y, smooth ? "smooth" : "auto");
  }

  return { goToPage, goToPosition, revealPoint };
}
