// Links into the app: zoterohelper:// from the Continue Reading widget
// (iOS), and from Hush and Nudge, which can open their Zotero links here
// instead of in Zotero (each has the choice in its Settings → Zotero).
// What a link may say, and how it is matched against the library, is
// lib/linkTarget.ts.
//
// How a link arrives. tauri-plugin-widget keeps the last one until a
// page takes it (`take_open_url`) and says when one came (the `open-url`
// event, heard by every window); it is taken at once on starting (the
// link that launched the app) and whenever one comes. On iOS the scheme
// is in Info.ios.plist; on macOS in Info.plist, and the plugin hears it
// as tao's `Opened` event there too. Of the windows, the first in sight
// to ask takes it: one out of sight leaves it (iPad), and one without
// focus waits a moment so the one with it goes first (Mac).
//
// Which window follows it (routeLink). The PDF a link names is one
// window's at a time: a window showing it follows the link — the window
// that took it hands it over (`follow-link`) and has it brought forward
// (on the iPad its scene activated: tauri-plugin-scenes; on the Mac the
// window raises itself). On the iPad, a window on screen on another
// display (an external monitor) is left there — activating it would move
// it to the display in use — and the window iPadOS brought forward to
// take the link hands the reader back to the app that sent it (`back`),
// so the monitor shows the passage and the app asking stays in front. Which window shows what is lib/windows/
// showing.ts. Otherwise the window that took it follows it when it shows
// no PDF, and when it shows another, a new window opens on the link
// (lib/windows/, boot "link") — which from then on is the PDF's window,
// so a later link to the PDF goes there rather than to a window more.
// Links for it that come while it is still opening wait for it, and are
// handed over once it has followed its own (`links-ready`).
//
// Following one. The entry is looked up in the library on this device;
// when it isn't there (added in Zotero since the last sync), the library
// is synced once and looked up again. Its PDF opens at the page — the
// annotation's, when the link names one, or the first page holding the
// quoted words — downloaded first when it isn't on this device
// (openReaderAt). An entry with no PDF is shown in the library. A link
// with `back` gives the toolbar's arrow the way back to the app that sent
// it (lib/returnLink.ts). A link that can't be followed says why in the
// log, which is opened.
import { getCurrentWindow } from "@tauri-apps/api/window";
import { openReaderAt } from "../components/ReaderPane";
import { syncNow } from "./actions";
import { otherLibrary, parseLink, resolveLink, type LinkTarget, type Resolved } from "./linkTarget";
import { closeReader } from "./notes";
import { setReturnTo, startReturnTo } from "./returnLink";
import { appLog, useStore } from "./store";
import { invoke, isTauri, on } from "./tauri";
import { openWindow } from "./windows";
import { announce, hear, windowLabel } from "./windows/channel";
import { startShowing, windowShowing } from "./windows/showing";

/** How long a window without focus lets a focused one take a link, ms. */
const DEFER_MS = 250;
/** How long links for a PDF wait for the window opening on it, ms. */
const OPENING_MS = 20_000;

const onIpad = () => document.documentElement.classList.contains("ipados");
const fromOf = (t: LinkTarget) => (t.from ? ` from ${t.from}` : "");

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
 *  window that was minimised, nor the one a link was handed to. */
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

/** Bring another window forward. On the iPad, its scene is activated —
 *  unless it is on screen on another display, where it is left, and the
 *  reader goes back to the app that sent the link (`back`). On the Mac
 *  the window raises itself as it takes the link. */
async function activate(label: string, target: LinkTarget): Promise<void> {
  if (!onIpad()) return;
  try {
    const done = await invoke<string>("plugin:scenes|activate", { label });
    appLog("info", `Links: ${label} — ${done}`);
    if (done.includes("left there") && target.back) {
      const { openUrl } = await import("@tauri-apps/plugin-opener");
      await openUrl(target.back);
    }
  } catch (e) {
    appLog("warn", `Links: ${label} could not be brought forward: ${e}`);
  }
}

/** The link's target, parsed, with Zotero set up; else why not. */
function targetOf(url: string): LinkTarget | null {
  const target = parseLink(url);
  if (!target) {
    appLog("debug", `Links: not a link to open (${url})`);
    return null;
  }
  const s = useStore.getState().settings;
  if (!s?.zoteroApiKey || !s.zoteroUserId) {
    fail(`Link${fromOf(target)}: add your Zotero API key in Settings → Zotero, then follow the link again`);
    return null;
  }
  return target;
}

/** What the library makes of a link — synced first when none of its
 *  keys is there. */
async function resolve(target: LinkTarget): Promise<Resolved> {
  const r = resolveLink(useStore.getState().library.items, target);
  if (r.kind !== "missing") return r;
  appLog("info", `Link${fromOf(target)}: ${r.keys.join(", ")} not in the library on this device — syncing`);
  await freshLibrary();
  return resolveLink(useStore.getState().library.items, target);
}

/** Follow a link in this window. */
function followHere(target: LinkTarget, r: Resolved): void {
  const from = fromOf(target);
  void raise();
  if (r.kind === "pdf") {
    setReturnTo(target.back ? { app: target.from || "the app it came from", url: target.back, attKey: r.attKey } : null);
    const where = r.annotation ? "at the annotation" : r.page ? `at p. ${r.page}` : "";
    appLog("info", `Link${from}: opening ${r.attKey} ${where}`.trim());
    openReaderAt(r.itemKey, r.attKey, r.page, { quote: r.quote, annotation: r.annotation });
    return;
  }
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

/** Windows opening for a link, by the PDF: the window's label, until when. */
const opening = new Map<string, { label: string; until: number }>();
/** Links waiting for a window still opening, by its label. */
const waiting = new Map<string, string[]>();

/** Hand a link to the window `label` (which follows it there). */
function handTo(label: string, url: string): void {
  announce("follow-link", { to: label, url });
  const target = parseLink(url);
  if (target) void activate(label, target);
}

/** Send a link where it belongs: the window showing its PDF; this one,
 *  when it shows that PDF or none; else a new window on it. */
export async function routeLink(url: string): Promise<void> {
  const target = targetOf(url);
  if (!target) return;
  const from = fromOf(target);
  const r = await resolve(target);
  const attKey = r.kind === "pdf" ? r.attKey : null;
  const here = useStore.getState().reading?.attKey ?? null;
  if (attKey && attKey !== here) {
    const pending = opening.get(attKey);
    if (pending && pending.until > Date.now()) {
      waiting.set(pending.label, [...(waiting.get(pending.label) ?? []), url]);
      return;
    }
    const there = await windowShowing(attKey);
    if (there) {
      appLog("info", `Link${from}: ${attKey} is open in another window (${there}) — handed to it`);
      return handTo(there, url);
    }
    if (here) {
      appLog("info", `Link${from}: this window shows another PDF — opening ${attKey} in a new window`);
      const label = await openWindow({ kind: "link", url });
      if (label) {
        opening.set(attKey, { label, until: Date.now() + OPENING_MS });
        return;
      }
    }
  }
  followHere(target, r);
}

/** Follow a link in this window, whatever else shows its PDF: one handed
 *  over by another window, or the link a window was opened on. */
export async function followLinkHere(url: string): Promise<void> {
  const target = targetOf(url);
  if (target) followHere(target, await resolve(target));
}

/** The link a window was opened on (lib/windows/, boot "link"): followed,
 *  then the window that opened it is told it can take the PDF's links. */
export async function followBootLink(url: string): Promise<void> {
  await followLinkHere(url);
  announce("links-ready");
}

/** The link the app was opened with, if this window is to take it. */
async function takeLink(): Promise<void> {
  if (document.visibilityState === "hidden") return;
  if (!document.hasFocus()) await new Promise((r) => window.setTimeout(r, DEFER_MS));
  const url = await invoke<string | null>("plugin:widget|take_open_url").catch(() => null);
  if (url) await routeLink(url);
}

let started = false;

/** As the app starts (after bootstrap, so the library is loaded); once. */
export function startLinks(): void {
  if (started || !isTauri) return;
  started = true;
  startShowing();
  startReturnTo();
  hear<{ to: string; url: string }>("follow-link", (m) => {
    if (m.to === windowLabel) void followLinkHere(m.url);
  });
  hear<{ from: string }>("links-ready", (m) => {
    const urls = waiting.get(m.from) ?? [];
    waiting.delete(m.from);
    for (const [attKey, o] of opening) if (o.label === m.from) opening.delete(attKey);
    for (const url of urls) handTo(m.from, url);
  });
  void takeLink();
  void on("open-url", () => void takeLink());
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState !== "hidden") void takeLink();
  });
}
