// The way back to the app that opened a PDF here with a link (Hush,
// Nudge, which send `back`, their own scheme: lib/linkTarget.ts). While
// that PDF is the one open in this window, the toolbar's back arrow goes
// back to that app instead of closing the PDF: drawn in the accent, with
// an × at its edge that lets the way back go and makes the arrow close
// the PDF again (components/Toolbar.tsx). Each window's own, never kept:
// it goes when another PDF (or none) is opened in the window, and the
// next link sets it anew — one without `back` (the widget's) clears it.
import { create } from "zustand";
import { appLog, useStore } from "./store";
import { isTauri } from "./tauri";

export interface ReturnTo {
  /** The app's name, as the link gave it ("Nudge"). */
  app: string;
  /** The link that brings it forward (hushwriter://…, nudgewriter://…). */
  url: string;
  /** The PDF it was opened for. */
  attKey: string;
}

export const useReturnTo = create<{ to: ReturnTo | null }>(() => ({ to: null }));

export function setReturnTo(to: ReturnTo | null): void {
  useReturnTo.setState({ to });
}

/** Back to the app the open PDF was asked for from. */
export async function returnToApp(): Promise<void> {
  const to = useReturnTo.getState().to;
  if (!to) return;
  try {
    if (!isTauri) {
      window.open(to.url, "_blank");
      return;
    }
    const { openUrl } = await import("@tauri-apps/plugin-opener");
    await openUrl(to.url);
  } catch (e) {
    appLog("warn", `Could not go back to ${to.app}: ${e}`);
  }
}

let started = false;

/** Let the way back go once its PDF is no longer the one open; once. */
export function startReturnTo(): void {
  if (started) return;
  started = true;
  useStore.subscribe((s, prev) => {
    if (s.reading?.attKey === prev.reading?.attKey) return;
    const to = useReturnTo.getState().to;
    if (to && s.reading?.attKey !== to.attKey) setReturnTo(null);
  });
}
