// Reading notes: one NOTES.md per entry, edited here and pushed to
// Zotero as an attachment of the entry (src-tauri/src/notes.rs has the
// sync protocol).
//
// Saving is local and immediate (debounced keystrokes); pushing to
// Zotero is periodic — every couple of minutes while anything is
// unpushed, when the app goes to the background, and when the PDF
// beside the notes is closed. Opening a note asks Zotero first whether its copy has
// changed, so notes written on another device arrive.
import { scheduleTrayClear } from "../components/TaskTray";
import { itemsForCollection, itemTitle, pdfAttachmentOf, REAL_KEY } from "./collections";
import { appLog, useStore, type MetaTab } from "./store";
import { invoke, isTauri } from "./tauri";
import { announce } from "./windows/channel";
import type {
  CachedPdf,
  LocalNote,
  NoteMeta,
  NoteSyncOutcome,
  ZItem,
} from "./types";

export const NOTES_FILENAME = "NOTES.md";
const PUSH_EVERY_MS = 2 * 60 * 1000;

/** The entry's NOTES.md attachment, when the library has one. */
export function noteAttachmentOf(items: ZItem[], itemKey: string): ZItem | undefined {
  return items.find(
    (a) =>
      a.data?.parentItem === itemKey &&
      a.data?.itemType === "attachment" &&
      REAL_KEY.test(a.key) &&
      String(a.data?.filename ?? a.data?.title ?? "") === NOTES_FILENAME,
  );
}

function adopt(outcome: NoteSyncOutcome): void {
  if (outcome.item?.key) useStore.getState().upsertItem(outcome.item);
}

/** What the Notes tab needs to show: the local text (fresh from Zotero
 *  when online and Zotero's copy changed), or null when there are no
 *  notes for this entry anywhere. */
export async function openNote(
  itemKey: string,
  remoteAttKey: string | undefined,
): Promise<{ text: string; meta: NoteMeta } | null> {
  let local = await invoke<LocalNote | null>("notes_load", { itemKey });
  const known = remoteAttKey || local?.meta.attKey;
  if (known && navigator.onLine) {
    try {
      const out = await invoke<NoteSyncOutcome>("notes_pull", {
        itemKey,
        attKey: remoteAttKey ?? null,
      });
      adopt(out);
      if (out.status === "updated" && out.text != null) {
        return { text: out.text, meta: out.meta };
      }
      if (out.status === "conflict") {
        appLog("warn", `${NOTES_FILENAME} changed in Zotero too — kept this device's version (Zotero's is saved beside it)`);
      }
      local = await invoke<LocalNote | null>("notes_load", { itemKey });
    } catch (e) {
      appLog("debug", `Could not check Zotero for newer notes: ${e}`);
    }
  }
  return local;
}

/** Save the entry's notes on this device — and tell the other windows,
 *  which show them again where they aren't being written (NotesPanel). */
export async function saveNote(itemKey: string, text: string): Promise<NoteMeta> {
  const meta = await invoke<NoteMeta>("notes_save", { itemKey, text });
  announce("note", { itemKey });
  return meta;
}

/** The notes as this device has them, without asking Zotero. */
export function localNote(itemKey: string): Promise<LocalNote | null> {
  return invoke<LocalNote | null>("notes_load", { itemKey });
}

/** Push one note now. Resolves to its new bookkeeping. */
export async function pushNote(itemKey: string): Promise<NoteMeta | null> {
  try {
    const out = await invoke<NoteSyncOutcome>("notes_push", { itemKey });
    adopt(out);
    return out.meta;
  } catch (e) {
    appLog("warn", `Pushing ${NOTES_FILENAME} failed (will retry): ${e}`);
    return null;
  }
}

let pushing = false;

/** Push every note with local edits. Quietly does nothing offline. */
export async function pushDirtyNotes(): Promise<void> {
  if (pushing || !isTauri || !navigator.onLine) return;
  pushing = true;
  try {
    const list = await invoke<NoteMeta[]>("notes_list");
    for (const meta of list) if (meta.dirty) await pushNote(meta.itemKey);
  } catch (e) {
    appLog("debug", `Note push pass failed: ${e}`);
  } finally {
    pushing = false;
  }
}

/** Close the PDF and bring the library back, pushing the notes on the
 *  way (the toolbar's back arrow, the tab bar's Close PDF). */
export function closeReader(): void {
  useStore.getState().setReading(null);
  void pushDirtyNotes();
}

/** Start the periodic push. Called once from bootstrap. */
export function startNotesSync(): void {
  void pushDirtyNotes();
  window.setInterval(() => void pushDirtyNotes(), PUSH_EVERY_MS);
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "hidden") void pushDirtyNotes();
  });
  window.addEventListener("online", () => void pushDirtyNotes());
}

// --- the PDF cache ----------------------------------------------------------

export async function refreshCachedPdfs(): Promise<void> {
  try {
    useStore.getState().setCachedPdfs(await invoke<CachedPdf[]>("list_cached_pdfs"));
  } catch (e) {
    appLog("debug", `PDF cache unavailable: ${e}`);
  }
}

/** Download an attachment's PDF into the cache. */
export async function cachePdf(att: ZItem, itemKey: string, title: string): Promise<CachedPdf> {
  const { setPdfDownloading } = useStore.getState();
  setPdfDownloading(att.key, true);
  try {
    const entry = await invoke<CachedPdf>("cache_pdf", {
      attKey: att.key,
      itemKey,
      title,
      filename: String(att.data?.filename ?? `${att.key}.pdf`),
    });
    appLog("info", `Saved “${title}” on this device (${Math.round(entry.size / 1024)} KB)`);
    await refreshCachedPdfs();
    return entry;
  } finally {
    setPdfDownloading(att.key, false);
  }
}

/** Download an entry's PDF into the cache, unless it is there already. */
export async function cacheItemPdf(itemKey: string): Promise<void> {
  const { library, cachedPdfs, pdfsDownloading } = useStore.getState();
  const att = pdfAttachmentOf(library.items, itemKey);
  const item = library.items.find((i) => i.key === itemKey);
  if (!att || !item || cachedPdfs[att.key] || pdfsDownloading.includes(att.key)) return;
  await cachePdf(att, itemKey, itemTitle(item));
}

/** Download every PDF in a folder that isn't on this device yet — the
 *  sidebar folder menu's "Download all PDFs". */
export async function cacheFolderPdfs(collectionKey: string): Promise<void> {
  const st = useStore.getState();
  const name = String(
    st.library.collections.find((c) => c.key === collectionKey)?.data?.name ?? "folder",
  );
  await cachePdfsOf(itemsForCollection(st.library.items, collectionKey), `“${name}”`);
}

/** The entries among `items` with a PDF in Zotero that isn't on this
 *  device yet. */
export function pdfsToDownload(items: ZItem[]): ZItem[] {
  const st = useStore.getState();
  const all = st.library.items;
  return items.filter((i) => {
    const att = pdfAttachmentOf(all, i.key);
    return att && !st.cachedPdfs[att.key];
  });
}

/** Download the PDFs of `items` that aren't on this device yet — a
 *  folder's, or the selected entries' (the multi-selection panel's
 *  "Download all PDFs"). One at a time, with the progress in the task
 *  tray; `label` names the set there and in the log. */
export async function cachePdfsOf(items: ZItem[], label: string): Promise<void> {
  const st = useStore.getState();
  const todo = pdfsToDownload(items);
  if (!todo.length) {
    appLog("info", `Every PDF in ${label} is already on this device`);
    return;
  }
  st.startUiTasks(`Download PDFs · ${label}`, todo.map((i) => ({ id: i.key, title: itemTitle(i) })));
  try {
    for (const item of todo) {
      const { updateUiTask } = useStore.getState();
      updateUiTask(item.key, { status: "working" });
      try {
        await cacheItemPdf(item.key);
        updateUiTask(item.key, { status: "done" });
      } catch (e) {
        appLog("error", `Downloading the PDF of “${itemTitle(item)}” failed: ${e}`);
        updateUiTask(item.key, { status: "error", note: String(e).slice(0, 80) });
      }
    }
  } finally {
    scheduleTrayClear();
  }
}

/** Take an attachment's PDF off this device. */
export async function uncachePdf(attKey: string): Promise<void> {
  await invoke("remove_cached_pdf", { attKey });
  const title = useStore.getState().cachedPdfs[attKey]?.title;
  appLog("info", `Removed ${title ? `“${title}”` : "the PDF"} from this device`);
  await refreshCachedPdfs();
}

/** Open an entry's PDF beside its notes, downloading it first when it
 *  isn't on this device — what a double-click on an entry does. False
 *  when the entry has no PDF in Zotero. */
export async function readItem(itemKey: string, tab?: MetaTab): Promise<boolean> {
  const att = pdfAttachmentOf(useStore.getState().library.items, itemKey);
  if (!att) return false;
  try {
    await cacheItemPdf(itemKey);
  } catch (e) {
    appLog("error", `Downloading the PDF failed: ${e}`);
    return true;
  }
  const st = useStore.getState();
  st.setSelectedKeys([itemKey]);
  st.setReading({ itemKey, attKey: att.key }, tab);
  return true;
}

/** Open one PDF of an entry, downloading it first when it isn't on this
 *  device — for a link or a citation, which name the attachment (an
 *  entry can hold several PDFs; readItem opens its first). The download
 *  shows in the task tray, since nothing else is on screen while it
 *  runs. */
export async function readAttachment(itemKey: string, attKey: string, tab?: MetaTab): Promise<boolean> {
  const st = useStore.getState();
  const att = st.library.items.find((i) => i.key === attKey);
  if (!att) return readItem(itemKey, tab);
  if (!st.cachedPdfs[attKey] && !st.pdfsDownloading.includes(attKey)) {
    const item = st.library.items.find((i) => i.key === itemKey) ?? att;
    const title = itemTitle(item);
    st.startUiTasks("Download PDF", [{ id: attKey, title }]);
    useStore.getState().updateUiTask(attKey, { status: "working" });
    try {
      await cachePdf(att, itemKey, title);
      useStore.getState().updateUiTask(attKey, { status: "done" });
    } catch (e) {
      appLog("error", `Downloading the PDF of “${title}” failed: ${e}`);
      useStore.getState().updateUiTask(attKey, { status: "error", note: String(e).slice(0, 80) });
      return true;
    } finally {
      scheduleTrayClear();
    }
  }
  const now = useStore.getState();
  now.setSelectedKeys([itemKey]);
  now.setReading({ itemKey, attKey }, tab);
  return true;
}

/** Is the cached copy older than the file Zotero now holds? Zotero
 *  records each stored file's md5, so this needs no download. */
export function cachedPdfIsStale(att: ZItem | undefined, cached: CachedPdf | undefined): boolean {
  const remote = String(att?.data?.md5 ?? "");
  return Boolean(cached && remote && cached.md5 && remote !== cached.md5);
}

// --- inserting into the open notes ------------------------------------------

type Inserter = (markdown: string) => void;
let inserter: Inserter | null = null;
let pending: string[] = [];

/** The notes editor registers itself while it is mounted, and takes
 *  anything sent while it wasn't. */
export function registerNotesInserter(fn: Inserter | null): void {
  inserter = fn;
  if (fn && pending.length) {
    const queued = pending;
    pending = [];
    for (const md of queued) fn(md);
  }
}

/** Add Markdown at the editor's caret. With another tab showing, the
 *  Notes tab is brought up and the text lands once its editor mounts. */
export function insertIntoNotes(markdown: string): void {
  if (inserter) {
    inserter(markdown);
    return;
  }
  pending.push(markdown);
  useStore.getState().setMetaTab("notes");
}
