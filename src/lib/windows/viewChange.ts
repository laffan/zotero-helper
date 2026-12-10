// A change of the reader's layout under way, kept until it has lasted a
// few seconds — so that if the web view dies in the middle of one, the
// app knows it on the way back.
//
// Why. In a window on an external monitor (Stage Manager), changing the
// pages per screen has ended the web view's content process: WebKit
// loses it, Tauri reloads the page, and reopen.ts opens the PDF again.
// It opened in the layout it had before the change, since the PDF's
// view is written after a pause (recent.ts) that the dead page never
// had — so the choice was undone. What uses up the web view there isn't
// known: the page rasters are capped (pdfviewer/rasterCap.ts), and in a
// browser at that window's size they stay under the cap through every
// change. So this makes a crash there cost the blink of a reload rather
// than the choice, keeps it from becoming a loop, and leaves word in the
// activity log of what was being done, in what window.
//
// - The viewer reports a layout the moment it is chosen
//   (pdfviewer/viewState.ts), and ReaderPane writes it at once and marks
//   the change here: the PDF, its view before and after, the window's
//   size, under this window's label.
// - The mark goes once the change has lasted SETTLE_MS, or as the app
//   goes to the background (whatever ends it there, it isn't the change).
// - On the way back — a reload, or a launch after iPadOS ended the whole
//   app — a mark still there means the page died within moments of the
//   change. The PDF opens in the layout chosen, and the log says what
//   happened. Should that die too before it has lasted, the next start
//   opens the PDF in the layout before instead (one page, if there was
//   none), so a layout the window can't take is tried once more, never
//   in a loop of reloads.
import type { SavedView } from "../../pdfviewer/viewState";
import { pagesAcross, saveViewPrefs } from "../../pdfviewer/viewPrefs";
import { flushSavedPage, lastPage, savePage } from "../recent";
import { appLog } from "../store";
import { windowLabel } from "./channel";

/** Each window's mark is `${VIEW_CHANGE_PREFIX}${label}`. */
export const VIEW_CHANGE_PREFIX = "zh-view-change:";
const KEY = `${VIEW_CHANGE_PREFIX}${windowLabel}`;
/** How long a change must last to have settled, ms. */
const SETTLE_MS = 5000;
/** A mark older than this is no news of the last run. */
const STALE_MS = 60 * 60 * 1000;
/** The layout to fall back to when there was none before: one page. */
const ONE_PAGE: SavedView = { layoutMode: "vertical", fitMode: "fit", fixedZoom: 1, paged: false };

interface Mark {
  attKey: string;
  /** The view before the change (the last that lasted). */
  from: SavedView | null;
  to: SavedView;
  /** The window as the change began: its size and pixel ratio. */
  window: string;
  at: number;
  /** The PDF was opened again in `to` after the web view died in it. */
  retried?: boolean;
}

function read(): Mark | null {
  try {
    const m = JSON.parse(localStorage.getItem(KEY) ?? "null") as Mark | null;
    return m && typeof m.attKey === "string" && m.to ? m : null;
  } catch {
    return null;
  }
}

function write(m: Mark | null): void {
  try {
    if (m) localStorage.setItem(KEY, JSON.stringify(m));
    else localStorage.removeItem(KEY);
  } catch {
    /* storage unavailable: no mark, no recovery */
  }
}

let timer = 0;
function settleSoon(): void {
  window.clearTimeout(timer);
  timer = window.setTimeout(() => write(null), SETTLE_MS);
}

document.addEventListener("visibilitychange", () => {
  if (document.visibilityState !== "hidden") return;
  window.clearTimeout(timer);
  write(null);
});

/** A layout in words, for the log. */
export function describeView(v: SavedView): string {
  if (v.folded) return "the folded view";
  if (v.layoutMode === "fixed") return `a ${Math.round(v.fixedZoom * 100)}% zoom`;
  const n = pagesAcross(v.fitMode);
  const pages = `${n} page${n === 1 ? "" : "s"}`;
  const dir = v.layoutMode === "horizontal" ? "side by side" : "top to bottom";
  if (v.paged) return `${pages} at a time, ${dir}`;
  return v.layoutMode === "horizontal" ? "pages side by side, fitted to the height" : `fit ${pages}, top to bottom`;
}

/** A layout chosen in the viewer of `attKey`, its view before `from`
 *  (null when none was written). A change made while another is still
 *  settling keeps that one's `from`: what to fall back to is the last
 *  layout that lasted. */
export function markViewChange(attKey: string, from: SavedView | null, to: SavedView): void {
  const was = read();
  write({
    attKey,
    from: was?.attKey === attKey ? was.from : from,
    to,
    window: `${window.innerWidth}×${window.innerHeight} at ${window.devicePixelRatio || 1}×`,
    at: Date.now(),
  });
  settleSoon();
}

/** On the way back (a reload, a launch), with `attKey` the PDF about to
 *  open (null: none): a change of its layout that never settled means
 *  the web view died in it. The first time, the PDF opens in the layout
 *  chosen (already written); if it died again there, in the one before. */
export function recoverViewChange(attKey: string | null): void {
  const m = read();
  if (!m) return;
  if (m.attKey !== attKey || Date.now() - m.at > STALE_MS) return write(null);
  const what = `${describeView(m.to)} (a ${m.window} window)`;
  if (!m.retried) {
    write({ ...m, retried: true, at: Date.now() });
    appLog("warn", `Reader: the web view was restarted while the pages changed to ${what}; reopened in it`);
    return;
  }
  write(null);
  const back = m.from ?? ONE_PAGE;
  savePage(attKey, lastPage(attKey) ?? 1, back);
  flushSavedPage();
  saveViewPrefs({ layoutMode: back.layoutMode, fitMode: back.fitMode, fixedZoom: back.fixedZoom, paged: back.paged });
  appLog("warn", `Reader: the web view was restarted again opening in ${what}; reopened in ${describeView(back)} instead`);
}

/** The PDF opened (ReaderPane): a change it was reopened in has settled
 *  once it has lasted SETTLE_MS more. */
export function viewOpened(attKey: string): void {
  if (read()?.attKey === attKey) settleSoon();
}
