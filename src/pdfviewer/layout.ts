// The scroll area's layout for the viewer's modes: the CSS layout
// class each one uses (pdfviewer.css), the scale it fits pages at, and
// the steps of a fixed zoom.
// The modes themselves — which one is on, and switching between them —
// are viewer.ts's.
import { cropWrapper, croppedSize, type Crop } from "./crop";
import { pagedFitZoom, setPagedGap } from "./paged";
import type { LayoutMode, PageRecord, PageViewport } from "./types";
import { pagesAcross, type FitMode } from "./viewPrefs";

export interface LayoutState {
  layoutMode: LayoutMode;
  fitMode: FitMode;
  folded: boolean;
  /** The fixed view (sets of pages) is on. */
  paged: boolean;
  /** Pages to a set in the fixed view. */
  perSet: number;
  foldedZoom: number;
  fixedZoom: number;
  /** The fixed view's trim (crop.ts), when one is in effect. */
  crop: Crop | null;
}

const LAYOUT_CLASSES = [
  "pdf-layout-fit", "pdf-layout-fixed", "pdf-layout-horizontal", "pdf-layout-folded", "pdf-layout-pagedv",
  "pdf-paged", "pdf-paged-1", "pdf-paged-2", "pdf-paged-3", "pdf-paged-4", "pdf-paged-5", "pdf-cropped",
];

export function applyLayoutClasses(area: HTMLElement, s: LayoutState): void {
  area.classList.remove(...LAYOUT_CLASSES);
  if (s.paged) {
    // Top to bottom, a grid of rows the set's size; side by side, the
    // usual row, with sets spaced apart by CSS.
    area.classList.add(
      s.layoutMode === "vertical" ? "pdf-layout-pagedv" : "pdf-layout-horizontal",
      "pdf-paged",
      `pdf-paged-${s.perSet}`,
    );
    area.style.setProperty("--pdf-paged-cols", String(s.perSet));
  } else if (s.folded) area.classList.add("pdf-layout-folded");
  else if (s.layoutMode === "vertical") {
    area.classList.add(s.fitMode === "fit" ? "pdf-layout-fit" : "pdf-layout-fixed");
  } else if (s.layoutMode === "horizontal") area.classList.add("pdf-layout-horizontal");
  else area.classList.add("pdf-layout-fixed");
  // A reading crop applies in every view but the folded one (crop.ts).
  if (s.crop && !s.folded) area.classList.add("pdf-cropped");
}

/** The folded view's room around its folds, both sides together
 *  (pdfviewer-panels.css: the same in every mode). */
const FOLDED_PAD = 40;

/** The room around and between the pages, CSS px, as the scroll area's
 *  CSS has it (pdfviewer.css): in reading mode a margin round the pages
 *  and a gap between them; outside it none, and a hairline. Read as the
 *  layout is worked out, so reading mode's going in or out (a resize,
 *  place.ts) lays the pages out with its own. */
function spacingOf(area: HTMLElement): { edge: number; gap: number; setEdge: number; setGap: number } {
  const cs = getComputedStyle(area);
  const px = (name: string, d: number) => {
    const v = parseFloat(cs.getPropertyValue(name));
    return Number.isFinite(v) ? v : d;
  };
  return { edge: px("--pdf-edge", 20), gap: px("--pdf-gap", 12), setEdge: px("--pdf-set-edge", 4), setGap: px("--pdf-set-gap", 4) };
}

/** CSS px per PDF unit for the mode, from the typical page's scale-1
 *  viewport (pageSizes.ts) — trimmed by a reading crop, so what is left
 *  of a page is what fits. A pixel a page is kept spare, for the
 *  rounding of their sizes (sizePage). */
export function fitZoom(area: HTMLElement, page1: PageViewport, s: LayoutState): number {
  const first = croppedSize(page1, s.crop);
  const sp = spacingOf(area);
  if (s.paged) return pagedFitZoom(area, first, 2 * sp.setEdge, sp.setGap, s.perSet);
  const pad = 2 * sp.edge;
  if (s.layoutMode === "vertical") {
    if (s.folded) return ((area.clientWidth - FOLDED_PAD) / first.width) * s.foldedZoom;
    const n = pagesAcross(s.fitMode);
    return (area.clientWidth - pad - sp.gap * (n - 1) - n) / (first.width * n);
  }
  if (s.layoutMode === "horizontal") return (area.clientHeight - pad) / first.height;
  return s.fixedZoom;
}

/** The zoom steps of − and + (and ⌘− / ⌘+). */
const ZOOM_LEVELS = [0.5, 0.75, 1.0, 1.25, 1.5, 2.0];

/** The step after `cur` towards `dir`, or null at either end. */
export function nextZoomStep(cur: number, dir: 1 | -1): number | null {
  const next = dir > 0 ? ZOOM_LEVELS.find((z) => z > cur + 0.01) : [...ZOOM_LEVELS].reverse().find((z) => z < cur - 0.01);
  return next ?? null;
}

/** A fitted page narrower or shorter than this has no room to be read. */
const MIN_PAGE_PX = 48;

/** Whether the fit `scale` leaves the typical page room to be read.
 *  iPadOS lays the app out at its multitasking sizes for snapshots as
 *  it goes to the background; with the outline and the notes beside
 *  the pages, a compact width leaves the scroll area its padding alone
 *  and the fit scale 0 — every page 0px, the scroll offset clamped to
 *  0, and the place, measured again from that, page 1. A view without
 *  room keeps the pages as they were until it has room again. A fixed
 *  zoom doesn't fit the view, so it always has room. */
export function roomToFit(typical: PageViewport | null, scale: number, mode: LayoutMode): boolean {
  if (!typical || mode === "fixed") return true;
  return scale * typical.width >= MIN_PAGE_PX && scale * typical.height >= MIN_PAGE_PX;
}

/** Size a page's wrapper at `scale` — and, in the fixed view, close up
 *  the room its trimmed edges would take (crop.ts). */
export function sizePage(p: PageRecord, scale: number, crop: Crop | null): void {
  const w = Math.round(p.viewport.width * scale);
  const h = Math.round(p.viewport.height * scale);
  p.wrapper.style.width = `${w}px`;
  p.wrapper.style.height = `${h}px`;
  cropWrapper(p.wrapper, w, h, crop);
}

/** The fixed view's spacing, from the typical page's (trimmed) size at
 *  this scale: a set is n pages across side by side, one page tall top
 *  to bottom. */
export function sizePagedGap(area: HTMLElement, typical: PageViewport | null, scale: number, s: LayoutState): void {
  const vp = typical ? croppedSize(typical, s.crop) : null;
  const horiz = s.layoutMode === "horizontal";
  const n = s.perSet;
  const gap = s.paged && vp ? spacingOf(area).setGap : 0;
  const size = !vp ? 0 : horiz ? n * vp.width * scale + (n - 1) * gap : vp.height * scale;
  setPagedGap(area, s.paged && Boolean(vp), horiz, size);
}
