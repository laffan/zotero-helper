// A window whose web view ended without warning — on the iPad, iPadOS
// ending its web content (for memory, most often), or a crash — leaves no
// trace: the page just loads again, which looks like the viewer crashing
// and gives nothing to go on. So each window keeps a note while it is on
// screen — what it has open — and clears it as it goes out of sight or
// is closed (visibilitychange, pagehide). A note found as the window
// starts is one its last page never got to clear: it ended while in
// sight, and the log says so, with what was open. Quitting from the app
// switcher, or iPadOS ending the page while the app was in the
// background, happens out of sight and leaves no note. Each window's own
// (by label); kept in localStorage, where a restart can find it.
import { itemTitle } from "../collections";
import { appLog, useStore } from "../store";
import { windowLabel } from "./channel";

const KEY = `zh-on-screen-${windowLabel}`;

interface OnScreen {
  /** When the note was written, ms. */
  at: number;
  /** The open PDF's title, if any. */
  pdf: string | null;
}

function whatIsOpen(): string | null {
  const st = useStore.getState();
  const key = st.reading?.itemKey;
  if (!key) return null;
  const item = st.library.items.find((i) => i.key === key);
  return item ? itemTitle(item) : key;
}

function write(): void {
  if (document.visibilityState === "hidden") return;
  try {
    localStorage.setItem(KEY, JSON.stringify({ at: Date.now(), pdf: whatIsOpen() } satisfies OnScreen));
  } catch {
    /* storage unavailable: nothing to go on next time */
  }
}

function clear(): void {
  try {
    localStorage.removeItem(KEY);
  } catch {
    /* as above */
  }
}

let started = false;

/** As the window starts; once. */
export function watchRestarts(): void {
  if (started) return;
  started = true;
  try {
    const was = localStorage.getItem(KEY);
    if (was) {
      const n = JSON.parse(was) as OnScreen;
      const when = new Date(n.at).toLocaleTimeString();
      appLog(
        "warn",
        `This window's page ended without warning while on screen (last noted ${when}, ${n.pdf ? `“${n.pdf}” open` : "no PDF open"}) and was loaded again — on the iPad most often iPadOS reclaiming the web view's memory`,
      );
    }
  } catch {
    /* an unreadable note: nothing to say */
  }
  write();
  useStore.subscribe((s, prev) => {
    if (s.reading !== prev.reading) write();
  });
  document.addEventListener("visibilitychange", () => (document.visibilityState === "hidden" ? clear() : write()));
  window.addEventListener("pagehide", clear);
}
