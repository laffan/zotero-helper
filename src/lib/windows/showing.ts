// Which PDF each window shows, so that a link for a PDF open in one
// window goes to that window (lib/links.ts) instead of opening the PDF
// again somewhere else. Each window says what it shows as that changes,
// and asks the others as it starts; nothing is kept on disk. A window
// that goes (closed, or its scene discarded by iPadOS) may say nothing,
// so a window is checked against those still open before a link is
// handed to it.
import { getAllWebviewWindows } from "@tauri-apps/api/webviewWindow";
import { useStore } from "../store";
import { isTauri } from "../tauri";
import { announce, hear, windowLabel } from "./channel";

/** Each other window's open PDF (its attachment key), by label. */
const shown = new Map<string, string | null>();

function tell(attKey: string | null = useStore.getState().reading?.attKey ?? null): void {
  announce("showing", { attKey });
}

let started = false;

/** As the app starts; once. */
export function startShowing(): void {
  if (started || !isTauri) return;
  started = true;
  hear<{ from: string; attKey: string | null }>("showing", (m) => shown.set(m.from, m.attKey));
  hear("showing-ask", () => tell());
  useStore.subscribe((s, prev) => {
    if (s.reading?.attKey !== prev.reading?.attKey) tell();
  });
  window.addEventListener("pagehide", () => tell(null));
  announce("showing-ask");
  tell();
}

/** Another window, still open, that shows `attKey`: its label. */
export async function windowShowing(attKey: string): Promise<string | null> {
  const labels = [...shown].filter(([label, k]) => k === attKey && label !== windowLabel).map(([label]) => label);
  if (!labels.length) return null;
  try {
    const open = new Set((await getAllWebviewWindows()).map((w) => w.label));
    for (const label of labels) if (!open.has(label)) shown.delete(label);
    return labels.find((label) => open.has(label)) ?? null;
  } catch {
    return labels[0];
  }
}
