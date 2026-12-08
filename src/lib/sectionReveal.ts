// A section's tab on the page, tapped: its heading shown in the
// Highlights tab — scrolled to in the list, glided to on the map. The
// reader (pdfviewer/dividers.ts) asks through ReaderPane; the list and
// the map (HighlightsPanel.tsx, HighlightMap.tsx) each take the request
// when it is for a section they hold, mark the heading as the one shown,
// and bring it into view. Each request carries a count, so tapping the
// same tab again goes there again after the view has moved on.
import { useEffect } from "react";
import { create } from "zustand";
import { useStore } from "./store";

export interface RevealRequest {
  /** The Section's id (`divider:<id>`). */
  sectionId: string;
  n: number;
  at: number;
}

/** A request not taken this soon is dropped: the panel that would have
 *  shown it wasn't there. */
const FRESH_MS = 2000;

export const useSectionReveal = create<{ request: RevealRequest | null }>(() => ({ request: null }));

/** Show reader section `dividerId` in the Highlights tab — the panel
 *  brought out and put on that tab — unless reading mode leaves it no
 *  room. Says whether there was a panel to show it in. */
export function revealSection(dividerId: string): boolean {
  const s = useStore.getState();
  if (s.readingMode) return false;
  if (s.metaHidden) s.setMetaHidden(false);
  if (s.metaTab !== "highlights") s.setMetaTab("highlights");
  const n = (useSectionReveal.getState().request?.n ?? 0) + 1;
  useSectionReveal.setState({ request: { sectionId: `divider:${dividerId}`, n, at: Date.now() } });
  return true;
}

/** Hear the requests: `take` brings the section into view and says
 *  whether it held it — only then is the request used up. It runs after
 *  the panel's own effects (its scroll put back, the map's view made),
 *  a frame on, so the heading's place is known. */
export function useRevealedSection(take: (sectionId: string) => boolean): void {
  const request = useSectionReveal((s) => s.request);
  useEffect(() => {
    if (!request || Date.now() - request.at > FRESH_MS) return;
    const raf = requestAnimationFrame(() => {
      if (useSectionReveal.getState().request !== request) return;
      if (take(request.sectionId)) useSectionReveal.setState({ request: null });
    });
    return () => cancelAnimationFrame(raf);
    // `take` is the render's; the request alone says when to run.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [request]);
}
