// The window's name, from the PDF it shows: "Jones (1999), The Title",
// cut to what a title can hold, or the app's name with none open. On
// the iPad it is what App Exposé and the app switcher show under the
// window — the way to tell several windows apart — set through
// tauri-plugin-scenes' `set_title` (the scene's title: tao ignores a
// window title on iOS); on the Mac, the title bar.
import { firstAuthorLast, itemTitle, yearOf } from "../collections";
import { invoke, isTauri } from "../tauri";
import { appLog, useStore } from "../store";
import type { ZItem } from "../types";

const APP = "Zotero Helper";
/** Longer than App Exposé shows (it cuts the rest itself), short
 *  enough to keep a title bar from being all title. */
const MAX = 80;

/** "Surname (Year), Title", missing parts left out, cut at a word. */
export function windowTitleFor(item: ZItem): string {
  const who = firstAuthorLast(item);
  const year = yearOf(item);
  const head = [who, year && `(${year})`].filter(Boolean).join(" ");
  const full = head ? `${head}, ${itemTitle(item)}` : itemTitle(item);
  if (full.length <= MAX) return full;
  const cut = full.slice(0, MAX - 1);
  const space = cut.lastIndexOf(" ");
  return `${(space > MAX / 2 ? cut.slice(0, space) : cut).replace(/[\s,.:;–—-]+$/, "")}…`;
}

/** Keep this window's name in step with the PDF it shows, as that
 *  changes or its entry is edited. */
export function keepWindowTitle(): void {
  let last = "";
  const apply = () => {
    const s = useStore.getState();
    const key = s.reading?.itemKey;
    const item = key ? s.library.items.find((i) => i.key === key) : undefined;
    const title = item ? windowTitleFor(item) : APP;
    if (title === last) return;
    last = title;
    document.title = title;
    if (isTauri) {
      invoke("plugin:scenes|set_title", { title }).catch((e) => appLog("warn", `Window title not set: ${e}`));
    }
  };
  apply();
  useStore.subscribe((s, prev) => {
    if (s.reading !== prev.reading || s.library.items !== prev.library.items) apply();
  });
}
