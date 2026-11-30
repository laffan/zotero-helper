// Links into the app: zoterohelper:// from the Continue Reading widget
// (iOS), and from Hush and Nudge, which can open their Zotero links here
// instead of in Zotero (each has the choice in its Settings → Zotero).
// What a link may say, and how it is matched against the library, is
// lib/linkTarget.ts.
//
// How a link arrives. tauri-plugin-widget keeps the last one until the
// page takes it (`take_open_url`) and says when one came (the `open-url`
// event); it is taken here at once on starting (the link that launched
// the app) and whenever one comes. On iOS the scheme is in
// Info.ios.plist; on macOS in Info.plist, and the plugin hears it as
// tao's `Opened` event there too. With several windows (lib/windows/),
// each hears of a link and the first to ask takes it: one out of sight
// leaves it (iPad), a window without focus waits a moment so the one
// with it goes first (Mac).
//
// What it does. The entry is looked up in the library on this device;
// when it isn't there (added in Zotero since the last sync), the library
// is synced once and looked up again. Its PDF opens at the page — the
// annotation's, when the link names one, or the first page holding the
// quoted words — downloaded first when it isn't on this device
// (openReaderAt). An entry with no PDF is shown in the library. A link
// that can't be followed says why in the log, which is opened.
import { getCurrentWindow } from "@tauri-apps/api/window";
import { openReaderAt } from "../components/ReaderPane";
import { syncNow } from "./actions";
import { otherLibrary, parseLink, resolveLink, type LinkTarget, type Resolved } from "./linkTarget";
import { closeReader } from "./notes";
import { appLog, useStore } from "./store";
import { invoke, isTauri, on } from "./tauri";

/** How long a window without focus lets a focused one take a link, ms. */
const DEFER_MS = 250;

const onIpad = () => document.documentElement.classList.contains("ipados");

/** This app's library, as a link names one: users/ID or groups/ID. */
function ownLibrary(): string | null {
  const s = useStore.getState().settings;
  if (!s?.zoteroUserId) return null;
  return `${s.libraryType === "group" ? "groups" : "users"}/${s.zoteroUserId}`;
}

/** Once the sync running now (or one started here) has finished. */
async function freshLibrary(): Promise<void> {
  if (!useStore.getState().syncing) return syncNow(false);
  await new Promise<void>((resolve) => {
    const off = useStore.subscribe((s) => {
      if (s.syncing) return;
      off();
      resolve();
    });
  });
}

/** Say why a link went nowhere, where it will be seen. */
function fail(message: string): void {
  appLog("error", message);
  useStore.getState().setLogOpen(true);
}

/** Bring this window forward (Mac): the system brings the app, but not a
 *  window that was minimised. */
async function raise(): Promise<void> {
  if (onIpad()) return;
  try {
    const w = getCurrentWindow();
    await w.unminimize();
    await w.setFocus();
  } catch (e) {
    appLog("debug", `Links: the window could not be raised: ${e}`);
  }
}

function open(r: Extract<Resolved, { kind: "pdf" }>, from: string): void {
  const where = r.annotation ? "at the annotation" : r.page ? `at p. ${r.page}` : "";
  appLog("info", `Link${from}: opening ${r.attKey} ${where}`.trim());
  openReaderAt(r.itemKey, r.attKey, r.page, { quote: r.quote, annotation: r.annotation });
}

/** Follow a link: its PDF, at its place. */
export async function followLink(url: string): Promise<void> {
  const target: LinkTarget | null = parseLink(url);
  if (!target) {
    appLog("debug", `Links: not a link to open (${url})`);
    return;
  }
  const from = target.from ? ` from ${target.from}` : "";
  const st = useStore.getState();
  if (!st.settings?.zoteroApiKey || !st.settings.zoteroUserId) {
    return fail(`Link${from}: add your Zotero API key in Settings → Zotero, then follow the link again`);
  }
  void raise();
  let r = resolveLink(st.library.items, target);
  if (r.kind === "missing") {
    appLog("info", `Link${from}: ${r.keys.join(", ")} not in the library on this device — syncing`);
    await freshLibrary();
    r = resolveLink(useStore.getState().library.items, target);
  }
  if (r.kind === "pdf") return open(r, from);
  if (r.kind === "entry") {
    appLog("info", `Link${from}: ${r.itemKey} has no PDF in Zotero — showing its entry`);
    closeReader();
    const now = useStore.getState();
    now.selectCollection("all");
    now.setSelectedKeys([r.itemKey]);
    return;
  }
  const own = ownLibrary();
  const why = otherLibrary(target, own)
    ? ` — the link is to ${target.library === "library" ? "a personal library" : target.library}, and this app reads ${own}`
    : "";
  fail(`Link${from}: ${r.keys.join(", ")} is not in this Zotero library${why}`);
}

/** The link the app was opened with, if this window is to take it. */
async function takeLink(): Promise<void> {
  if (document.visibilityState === "hidden") return;
  if (!document.hasFocus()) await new Promise((r) => window.setTimeout(r, DEFER_MS));
  const url = await invoke<string | null>("plugin:widget|take_open_url").catch(() => null);
  if (url) await followLink(url);
}

let started = false;

/** As the app starts (after bootstrap, so the library is loaded); once. */
export function startLinks(): void {
  if (started || !isTauri) return;
  started = true;
  void takeLink();
  void on("open-url", () => void takeLink());
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState !== "hidden") void takeLink();
  });
}
