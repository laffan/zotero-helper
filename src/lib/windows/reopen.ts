// What each window has open, kept so that it opens it again after the
// web view starts over.
//
// Why it starts over. iPadOS takes memory back from an app in the
// background, and the web view's content process is the first thing it
// takes: WebKit kills it, and Tauri (tauri-runtime-wry) answers by
// reloading the page, which boots the app afresh. Left a while in the
// background — or killed for its memory in the foreground — the app came
// back on the library with the PDF closed. When iPadOS ends the whole
// app instead, it opens anew on the next launch, with the same result.
//
// So every window writes what it has open — the entry, its PDF and
// whether reading mode is on — under its own label, as it changes
// (`keepOpenRecord`; nothing for the library alone). Then:
//
// - A reload (the page's navigation type, `isReload`) puts it back before
//   the first render, as a duplicate window is drawn (index.ts): the PDF
//   opens where it was left, its place and view coming from Recent as
//   whenever a PDF opens. A window opened on a PDF or a link then follows
//   the record, not what it was first opened on.
// - A launch of the app puts the main window's back once the library is
//   loaded — unless the app was launched by a link (the widget, Hush,
//   Nudge), which goes where it points instead (`reopenAtLaunch`). The
//   other windows of a launch are fresh ones, so their records, from
//   the run before, are let go.
//
// Either way, a change of the PDF's layout that the web view died in
// decides the layout it opens in (viewChange.ts).
import { readAttachment, readItem } from "../notes";
import { useStore, type ReadingState } from "../store";
import { windowLabel } from "./channel";
import { recoverViewChange, VIEW_CHANGE_PREFIX } from "./viewChange";

const PREFIX = "zh-open:";
const keyOf = (label: string) => `${PREFIX}${label}`;

/** What a window had open. */
export interface OpenRecord {
  reading: ReadingState;
  readingMode: boolean;
}

/** Whether this page is a reload of what the web view showed before. */
export function isReload(): boolean {
  try {
    const nav = performance.getEntriesByType("navigation")[0] as PerformanceNavigationTiming | undefined;
    return nav?.type === "reload";
  } catch {
    return false;
  }
}

/** This window's record: undefined when none was kept. */
function readRecord(): OpenRecord | null | undefined {
  try {
    const raw = localStorage.getItem(keyOf(windowLabel));
    if (raw === null) return undefined;
    const r = JSON.parse(raw) as OpenRecord | null;
    return r && typeof r.reading?.itemKey === "string" ? r : null;
  } catch {
    return undefined;
  }
}

function write(r: OpenRecord | null): void {
  try {
    if (r) localStorage.setItem(keyOf(windowLabel), JSON.stringify(r));
    else localStorage.removeItem(keyOf(windowLabel));
  } catch {
    /* storage unavailable: the window opens as it was first opened */
  }
}

/** On a reload: what the window had open, put back before the first
 *  render. True when there was a record to follow (open or not) — the
 *  window's own boot (index.ts) then opens nothing of its own. */
export function restoreOnReload(): boolean {
  if (!isReload()) return false;
  const r = readRecord();
  if (r === undefined) return false;
  recoverViewChange(r?.reading.attKey ?? null);
  useStore.setState(
    r
      ? { reading: r.reading, readingMode: r.readingMode, selectedKeys: [r.reading.itemKey], metaTab: "highlights" }
      : { reading: null, readingMode: false },
  );
  return true;
}

/** Once the library is loaded on a launch of the app (not a reload):
 *  the main window opens the PDF it was left on, unless a link took it
 *  somewhere. The other windows' records are from the run before. */
export function reopenAtLaunch(linkTaken: boolean): void {
  if (isReload() || windowLabel !== "main") return;
  try {
    for (let i = localStorage.length - 1; i >= 0; i--) {
      const k = localStorage.key(i);
      const mine = k === keyOf("main") || k === `${VIEW_CHANGE_PREFIX}main`;
      if ((k?.startsWith(PREFIX) || k?.startsWith(VIEW_CHANGE_PREFIX)) && !mine) localStorage.removeItem(k!);
    }
  } catch {
    /* nothing to let go of */
  }
  const r = readRecord();
  recoverViewChange(r?.reading.attKey ?? null);
  const st = useStore.getState();
  if (!r || linkTaken || st.reading) return;
  const { itemKey, attKey } = r.reading;
  void (attKey ? readAttachment(itemKey, attKey) : readItem(itemKey)).then((opened) => {
    if (opened && r.readingMode && useStore.getState().reading?.itemKey === itemKey) {
      useStore.getState().setReadingMode(true);
    }
  });
}

type State = ReturnType<typeof useStore.getState>;
const recordOf = (s: State): OpenRecord | null =>
  s.reading ? { reading: s.reading, readingMode: s.readingMode } : null;

/** Write this window's record whenever what it has open changes — from
 *  what it has open now, which isn't written: on a launch the main
 *  window has nothing open yet while reopenAtLaunch opens its record,
 *  and writing that would let the record go. */
export function keepOpenRecord(): void {
  let last = JSON.stringify(recordOf(useStore.getState()));
  useStore.subscribe((s) => {
    const r = recordOf(s);
    const json = JSON.stringify(r);
    if (json === last) return;
    last = json;
    write(r);
  });
}
