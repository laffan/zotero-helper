// The PDF beside the notes: the viewer that takes over the sidebar and
// item list while notes are written in the right panel.
//
// The viewer itself is plain DOM (src/pdfviewer/, a port of Hush's), so
// this component only mounts it, feeds it the cached PDF and the
// entry's Zotero annotations, and routes what it hands back: a selected
// passage or a highlight into the notes, a page's bookmark to
// lib/bookmarks.ts, a section added on a page to lib/dividers.ts, new or
// edited highlights to Zotero (lib/annotationEdits.ts), post-its too
// (lib/postits.ts), and a passage to explain to the AI
// (lib/ai/explain.ts, shown in ExplainChat).
import { useEffect, useRef, useState } from "react";
import { openInZotero } from "../lib/actions";
import { startExplain } from "../lib/ai/explain";
import { lookUp } from "../lib/ai/lookup";
import { aiConnected } from "../lib/ai/models";
import {
  canEditAnnotation,
  createAnnotation,
  deleteAnnotation,
  newItemKey,
  notePenActivity,
  updateAnnotation,
} from "../lib/annotationEdits";
import {
  annotationIndexFor,
  annotationMarkdown,
  pdfLink,
  type Annotation,
} from "../lib/highlights";
import { addBookmark, bookmarksOf, removeBookmark, renameBookmark, useBookmarks } from "../lib/bookmarks";
import {
  addDivider, dividersOf, moveDivider, nestingChoices, removeDivider, renameDivider, useDividers,
} from "../lib/dividers";
import { revealSection } from "../lib/sectionReveal";
import { insertIntoNotes, readAttachment } from "../lib/notes";
import { deletePostIt, savePostIt } from "../lib/postits";
import {
  outlineOf, sectionsOf, setOutline, setPageCount, setReaderPage, useOutline, useReaderPage,
} from "../lib/outline";
import { flushSavedPage, lastPage, lastView, savePage } from "../lib/recent";
import { appLog, useStore, type MetaTab } from "../lib/store";
import { invoke } from "../lib/tauri";
import { markViewChange, viewOpened } from "../lib/windows/viewChange";
import { useWords } from "../lib/words";
import { mapCardTarget } from "../highlightmap/drop";
import type { ViewerCommand } from "../pdfviewer/commands";
import type { SearchOptions, SearchStatus } from "../pdfviewer/search";
import type { PdfViewer } from "../pdfviewer/viewer";
import { ExplainChat } from "./ExplainChat";
import { ReadingNotepad } from "./ReadingNotepad";
import { Spinner } from "./Icons";
import { OutlinePanel } from "./OutlinePanel";

let active: { attKey: string; viewer: PdfViewer } | null = null;

/** Move the open viewer to a page or an annotation of `attKey`. False
 *  when that PDF isn't the one open — the caller falls back to Zotero. */
export function showInReader(attKey: string, page?: number, annotationKey?: string): boolean {
  if (!active || active.attKey !== attKey) return false;
  if (annotationKey && active.viewer.showAnnotation(annotationKey)) return true;
  if (page) active.viewer.goToPage(page);
  return Boolean(page);
}

/** A place to go to once `attKey` has opened (openReaderAt): a page,
 *  the passage to mark from there when an AI citation quoted one, or an
 *  annotation (a link's). */
let pendingPage: { attKey: string; page?: number; quote?: string; annotation?: string } | null = null;

/** Mark an AI citation's passage in `viewer` and go to it, logging how
 *  the search went. A passage that doesn't appear is otherwise a dead
 *  end for the person looking at it: the log says whether the words
 *  were nowhere in the document, whether the pages have any text to
 *  search, and whether the sweep even reached the far end of a long
 *  PDF. */
async function showQuote(viewer: PdfViewer, attKey: string, page: number, quote: string): Promise<void> {
  const report = await viewer.showQuote(quote, page);
  if (!report) return;
  const file = useStore.getState().library.items.find((i) => i.key === attKey)?.data?.filename || attKey;
  const where = `${report.quoteWords}-word passage in ${file} (${report.pages} pages, cited p.${report.citedPage})`;
  if (report.foundPage !== null) {
    appLog(
      "info",
      `Highlight: found ${report.exact ? "the whole" : `${report.matchedWords} words of the`} ${where} on page ${report.foundPage}, after ${report.scanned} page(s)`,
    );
    return;
  }
  const why = report.textError
    ? `the text layer could not be read — ${report.textError}`
    : report.textWords === 0
      ? "no text layer on any page searched — these pages are images"
      : report.truncated
        ? `swept ${report.scanned} of ${report.pages} pages before the cap`
        : `best run anywhere was ${report.bestRun} word(s)${report.bestRunPage ? ` on page ${report.bestRunPage}` : ""}`;
  // Never pretend: the reader is left on the cited page, unmarked.
  appLog("warn", `Highlight: no match for the ${where} — ${why}; showing the cited page instead`);
}

/** Show page `page` (1-based) of `attKey` — in the open viewer, or by
 *  opening it (downloading it first if it isn't on this device). With
 *  `quote`, the passage decides the page and is marked there; with
 *  `annotation`, the viewer goes to that annotation when the PDF has it;
 *  with neither nor a page, the PDF opens where it was left. `tab` is
 *  the right panel's tab when the PDF has to be opened. */
export function openReaderAt(
  itemKey: string,
  attKey: string,
  page: number | undefined,
  { quote, tab, annotation }: { quote?: string; tab?: MetaTab; annotation?: string } = {},
): void {
  if (quote?.trim() && active?.attKey === attKey) {
    // Still loading: the passage is searched once the pages are there.
    if (active.viewer.getPageCount()) void showQuote(active.viewer, attKey, page ?? 1, quote);
    else pendingPage = { attKey, page, quote };
    return;
  }
  if (showInReader(attKey, page, annotation)) return;
  pendingPage = page || quote?.trim() || annotation ? { attKey, page, quote, annotation } : null;
  const st = useStore.getState();
  if (st.cachedPdfs[attKey]) st.setReading({ itemKey, attKey }, tab);
  else void readAttachment(itemKey, attKey, tab);
}

/** Write the open PDF's place and view out now (they are kept after a
 *  pause) — for Duplicate Window, which copies them (lib/windows/). */
export function flushReaderView(): void {
  active?.viewer.flushView();
  flushSavedPage();
}

/** A place in the open PDF — an outline entry's: a 0-based page and a
 *  height on it in PDF units (null for its top). */
export function goToReaderPosition(pageIndex: number, top: number | null): void {
  active?.viewer.goToPosition(pageIndex, top);
}

/** A keyboard command for the open viewer (lib/shortcuts/) — logged
 *  when there is none to take it, so a key that seems to do nothing can
 *  be told apart from one that never reached the page. */
export function readerCommand(cmd: ViewerCommand): void {
  if (active) active.viewer.command(cmd);
  else appLog("debug", `Reader: the “${cmd}” key came with no PDF viewer open to take it`);
}

/** A press on reading mode's Post-it button: dragged onto a page, it
 *  sticks a post-it there; a tap is left to the button. */
export function readerPostItDrag(e: PointerEvent, button: HTMLElement): void {
  active?.viewer.postItDragOut(e, button);
}

/** The open viewer's pen — its colour and the colours it takes — for
 *  reading mode's pen flyout. */
export function readerPen() {
  return active?.viewer.inkPen ?? null;
}

/** Where the open viewer is, and what is at a client point — for the
 *  reading-mode notepad (src/notepad/) and the notes' link icon: a
 *  card of the Highlight Map (highlightmap/drop.ts), else the pages. */
export function readerPlace() {
  return active?.viewer.place() ?? null;
}
export function readerPlaceAt(x: number, y: number) {
  if (!active) return null;
  return mapCardTarget(x, y, active.attKey) ?? active.viewer.placeAt(x, y);
}

/** How many pages `attKey` has, when it is the PDF open. */
export function readerPageCount(attKey: string | undefined): number | null {
  return active && active.attKey === attKey ? active.viewer.getPageCount() || null : null;
}

/** The page the open viewer shows, when it shows `attKey`. */
export function currentReaderPage(attKey: string): number | null {
  return active?.attKey === attKey ? active.viewer.currentPage() : null;
}

/** The pages wholly in view (1-based, first–last), when `attKey` is
 *  open: Visible pages, to share or ask about. */
export function readerVisiblePages(attKey: string): [number, number] | null {
  return active?.attKey === attKey && active.viewer.getPageCount() ? active.viewer.visiblePages() : null;
}

/** How long the pages rest after a scroll before they are measured. */
const VISIBLE_SETTLE_MS = 150;

/** The visible pages of `attKey`, kept as the pages move: measured again
 *  once a scroll of the pages (a swipe, its momentum, a smooth scroll to
 *  a page) or a resize has come to rest — not as the page number turns,
 *  which happens mid-scroll, while only one page may be whole. */
export function useReaderVisiblePages(attKey: string | null): [number, number] | null {
  const [pages, setPages] = useState(() => (attKey ? readerVisiblePages(attKey) : null));
  const page = useReaderPage();
  useEffect(() => {
    if (!attKey) return setPages(null);
    let timer = 0;
    const measure = () => {
      const now = readerVisiblePages(attKey);
      setPages((old) => (old && now && old[0] === now[0] && old[1] === now[1] ? old : now));
    };
    // Scrolls don't bubble; the scroll area's are caught on the way down.
    const soon = (e: Event) => {
      if (e.type === "scroll" && !(e.target as Element).classList?.contains("pdf-scroll-area")) return;
      window.clearTimeout(timer);
      timer = window.setTimeout(measure, VISIBLE_SETTLE_MS);
    };
    measure();
    document.addEventListener("scroll", soon, true);
    window.addEventListener("resize", soon);
    return () => {
      window.clearTimeout(timer);
      document.removeEventListener("scroll", soon, true);
      window.removeEventListener("resize", soon);
    };
  }, [attKey, page]);
  return pages;
}

/** Pages of `attKey` (0-based) as a PDF of their own, when it is open
 *  (pdfviewer/excerpt.ts). */
export function readerExtractPages(attKey: string, indices: number[]): Promise<Uint8Array | null> {
  return active?.attKey === attKey ? active.viewer.extractPages(indices) : Promise.resolve(null);
}

/** Page `pageIndex` of `attKey`, when it is open, `width` pixels wide
 *  with its highlights and ink: the home-screen widget's picture of it
 *  (lib/widget.ts). Base64 JPEG. */
export function readerPageImage(attKey: string, pageIndex: number, width: number): Promise<string | null> {
  return active?.attKey === attKey ? active.viewer.pageImage(pageIndex, width) : Promise.resolve(null);
}

/** A region of a page of the open PDF as an image (the notepad's clip). */
export function readerClipImage(pageIndex: number, box: [number, number, number, number]) {
  return active ? active.viewer.clipImage(pageIndex, box) : Promise.resolve(null);
}

type SearchRequest = { query: string; onStatus: (s: SearchStatus) => void; opts?: SearchOptions };
/** A search asked for before `attKey`'s viewer was there — the one a
 *  PDF was left with, put back as it opens. */
let pendingSearch: (SearchRequest & { attKey: string }) | null = null;

function runSearch(viewer: PdfViewer, r: SearchRequest): void {
  viewer.onSearchChange(r.onStatus);
  void viewer.search(r.query, r.opts);
}

/** Find `query` in `attKey`, the open PDF; `onStatus` hears the count
 *  grow and the current hit change. Before its viewer is there, it
 *  waits for it. */
export function searchReader(
  attKey: string,
  query: string,
  onStatus: (s: SearchStatus) => void,
  opts?: SearchOptions,
): void {
  if (active?.attKey === attKey) {
    pendingSearch = null;
    runSearch(active.viewer, { query, onStatus, opts });
  } else pendingSearch = { attKey, query, onStatus, opts };
}

/** Next (1) or previous (-1) hit of the search in the open PDF. */
export function stepReaderSearch(dir: 1 | -1): void {
  active?.viewer.searchStep(dir);
}

/** Show hit `idx` (0-based) of the search in the open PDF. */
export function goToReaderSearchHit(idx: number): void {
  active?.viewer.searchGoTo(idx);
}

const addToNotes = insertIntoNotes;

export function ReaderPane() {
  const reading = useStore((s) => s.reading);
  const items = useStore((s) => s.library.items);
  const hostRef = useRef<HTMLDivElement>(null);
  const viewerRef = useRef<PdfViewer | null>(null);
  const [state, setState] = useState<"loading" | "ready" | "error">("loading");
  const [error, setError] = useState("");
  const outline = useOutline(reading?.attKey);
  const outlineShown = useStore((s) => s.outlineOpen) && Boolean(outline?.length);
  // Reading mode's notepad over the pages, or its icon.
  const notepad = useStore((s) => s.readingMode) && state === "ready";

  const itemKey = reading?.itemKey ?? "";
  const attKey = reading?.attKey ?? null;
  // A fresh download of this PDF (Sync → Download the PDF again)
  // changes its saved time, and the viewer reloads with the new copy.
  const savedMs = useStore((s) => (attKey ? s.cachedPdfs[attKey]?.savedMs : undefined));

  useEffect(() => {
    const host = hostRef.current;
    if (!host || !attKey) return;
    let cancelled = false;
    let viewer: PdfViewer | null = null;
    setState("loading");
    (async () => {
      try {
        const { createPdfViewer } = await import("../pdfviewer/viewer");
        if (cancelled) return;
        const settings = () => useStore.getState().settings;
        const cite = (page: number) => `[p. ${page}](${pdfLink(settings(), attKey, page)})`;
        viewer = createPdfViewer(host, {
          onOpenInZotero: (page) => void openInZotero(itemKey, attKey, undefined, page),
          onBookmark: (pageIndex, top, name, pageLabel) =>
            addBookmark({ attKey, itemKey, pageIndex, top, name, pageLabel }),
          holdToBookmark: () => useStore.getState().readingMode,
          onRenameBookmark: renameBookmark,
          onRemoveBookmark: removeBookmark,
          onAddSection: (pageIndex, top, name, pageLabel, parentId) =>
            addDivider({ attKey, itemKey, pageIndex, top, name, pageLabel, ...(parentId ? { parentId } : {}) }),
          onMoveSection: moveDivider,
          onRenameSection: renameDivider,
          sectionParents: (pageIndex, top, exceptId) =>
            nestingChoices(
              sectionsOf(outlineOf(attKey)),
              dividersOf(useDividers.getState().list, attKey),
              pageIndex,
              top,
              exceptId,
            ),
          onRemoveSection: removeDivider,
          onShowSection: revealSection,
          onSectionTool: (on) => useStore.getState().setViewerTools({ sectionTool: on }),
          postIts: {
            save: (p) => savePostIt({ ...p, attKey }),
            remove: deletePostIt,
            canEdit: (p) => p.parts.every((a) => canEditAnnotation(a, settings())),
            writing: notePenActivity,
          },
          onPostItTool: (on) => useStore.getState().setViewerTools({ postItTool: on }),
          onQuote: (text, page) => addToNotes(`> ${text}\n\n— ${cite(page)}`),
          onExplain: (text, page, place) => startExplain(itemKey, text, page, place && { attKey, ...place }),
          onLookup: (text, page, context, place) => lookUp(itemKey, attKey, text, page, context, place),
          onExplainTap: (id) => useStore.getState().setExplain({ chatId: id }),
          canExplain: () => aiConnected(settings()),
          onSentenceTool: (on) => useStore.getState().setViewerTools({ sentenceTool: on }),
          onInkMode: (on) => useStore.getState().setViewerTools({ inkMode: on }),
          onInkTool: (tool) => useStore.getState().setViewerTools({ inkTool: tool }),
          onTwoUp: (on) => useStore.getState().twoUp !== on && useStore.getState().setViewerTools({ twoUp: on }),
          onInsertAnnotation: (a: Annotation) => addToNotes(annotationMarkdown(settings(), a)),
          annotate: {
            create: (d, type, color) =>
              createAnnotation({
                attKey,
                type,
                color,
                text: d.text,
                pageLabel: d.pageLabel,
                sortIndex: d.sortIndex,
                position: {
                  pageIndex: d.pageIndex,
                  rects: d.rects,
                  ...(d.nextPageRects ? { nextPageRects: d.nextPageRects } : {}),
                },
              }),
            newKey: newItemKey,
            createInk: (d) =>
              createAnnotation({
                attKey,
                type: "ink",
                key: d.key,
                color: d.color,
                pageLabel: d.pageLabel,
                sortIndex: d.sortIndex,
                position: { pageIndex: d.pageIndex, width: d.width, paths: d.paths },
              }),
            update: updateAnnotation,
            remove: deleteAnnotation,
            canEdit: (a) => canEditAnnotation(a, settings()),
            writing: notePenActivity,
          },
          onOutline: (o) => {
            setPageCount(attKey, viewerRef.current?.getPageCount() ?? 0);
            setOutline(attKey, o);
          },
          onReadingMode: () => {
            const s = useStore.getState();
            s.setReadingMode(!s.readingMode);
          },
          // Remembered, so the PDF opens on this page next time.
          onPageChange: (page) => {
            setReaderPage(page);
            savePage(attKey, page);
          },
          // The PDF reopens as it was left: layout, folded view, place.
          initialView: lastView(attKey),
          // A layout chosen is written at once, not after the pause, and
          // the change marked until it has lasted: in a window on a
          // monitor the web view has died at just that moment
          // (lib/windows/viewChange.ts).
          onViewChange: (page, view, chosen) => {
            if (chosen) markViewChange(attKey, lastView(attKey), view);
            savePage(attKey, page, view);
            if (chosen) flushSavedPage();
          },
          log: (msg) => appLog("debug", `Reader: ${msg}`),
        });
        viewerRef.current = viewer;
        active = { attKey, viewer };
        // Searched before the PDF opened: run once the pages are there.
        if (pendingSearch?.attKey === attKey) {
          runSearch(viewer, pendingSearch);
          pendingSearch = null;
        }
        // Cached copies come straight off the disk; the command falls
        // back to Zotero for one that isn't (or was cleared meanwhile).
        const bytes = await invoke<ArrayBuffer>("download_attachment_file", { attKey });
        if (cancelled) return;
        await viewer.loadPdf(bytes, lastPage(attKey) ?? undefined);
        if (cancelled) return;
        const lib = useStore.getState().library.items;
        viewer.setAnnotations(annotationIndexFor(lib).get(attKey) ?? []);
        if (pendingPage?.attKey === attKey) {
          const { page, quote, annotation } = pendingPage;
          pendingPage = null;
          if (annotation && viewer.showAnnotation(annotation)) {
            /* at the annotation */
          } else if (quote?.trim()) void showQuote(viewer, attKey, page ?? 1, quote);
          else if (page) viewer.goToPage(page);
        }
        viewOpened(attKey);
        setState("ready");
      } catch (e) {
        if (cancelled) return;
        appLog("error", `Could not open the PDF: ${e}`);
        setError(String(e));
        setState("error");
      }
    })();
    return () => {
      cancelled = true;
      if (active?.viewer === viewer) active = null;
      // The next viewer starts with its tools off.
      useStore.getState().setViewerTools({ sentenceTool: false, sectionTool: false, postItTool: false, inkMode: false, twoUp: false });
      viewerRef.current = null;
      // Destroying reports the view one last time; then it is written.
      void viewer?.destroy();
      flushSavedPage();
    };
  }, [itemKey, attKey, savedMs]);

  // The app going to the background may be the last chance to write
  // where the PDF was left.
  useEffect(() => {
    const onHide = () => {
      if (document.visibilityState !== "hidden") return;
      viewerRef.current?.flushView();
      flushSavedPage();
    };
    document.addEventListener("visibilitychange", onHide);
    return () => document.removeEventListener("visibilitychange", onHide);
  }, []);

  // Reading mode in or out: should WebKit leave the viewer at its old
  // height (a gap above the bottom bar, gone only once the app went to
  // the background and back), its height is set outright for a frame —
  // a relayout that keeps the scroll — checked once the change has laid
  // out, and again later.
  const readingMode = useStore((s) => s.readingMode);
  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;
    const check = () => {
      const viewer = host.firstElementChild as HTMLElement | null;
      if (!viewer || Math.abs(viewer.offsetHeight - host.clientHeight) < 2) return;
      appLog("debug", `Reader: the viewer was ${viewer.offsetHeight}px in a ${host.clientHeight}px pane; laid out again`);
      viewer.style.height = `${host.clientHeight}px`;
      requestAnimationFrame(() => (viewer.style.height = ""));
    };
    let raf = requestAnimationFrame(() => (raf = requestAnimationFrame(check)));
    const later = window.setTimeout(check, 400);
    return () => {
      cancelAnimationFrame(raf);
      window.clearTimeout(later);
    };
  }, [readingMode]);

  // The pages with a bookmark show it (and its name) at their bookmark
  // button.
  const bookmarks = useBookmarks((s) => s.list);
  useEffect(() => {
    if (state === "ready" && attKey) {
      viewerRef.current?.setPageBookmarks(bookmarksOf(bookmarks, attKey));
    }
  }, [bookmarks, attKey, state]);

  // The reader's sections, as lines across their pages.
  const dividers = useDividers((s) => s.list);
  useEffect(() => {
    if (state === "ready" && attKey) viewerRef.current?.setSections(dividersOf(dividers, attKey));
  }, [dividers, attKey, state]);

  // The passages explained in this PDF stay marked; a tap reopens one.
  const chats = useStore((s) => s.chats);
  useEffect(() => {
    if (state !== "ready" || !attKey) return;
    const marks = chats.flatMap((c) =>
      c.mode === "explain" && c.passage?.attKey === attKey
        ? [{ id: c.id, pageIndex: c.passage.pageIndex, rects: c.passage.rects }]
        : [],
    );
    viewerRef.current?.setExplainMarks(marks);
  }, [chats, attKey, state]);

  // The words looked up in this PDF are underlined; a tap shows the
  // definition.
  const words = useWords((s) => s.list);
  useEffect(() => {
    if (state !== "ready" || !attKey) return;
    const marks = words.flatMap((w) =>
      w.attKey === attKey && w.place ? [{ id: w.id, ...w.place, word: w.word, definition: w.definition }] : [],
    );
    viewerRef.current?.setWordMarks(marks);
  }, [words, attKey, state]);

  // A sync that brings new or edited highlights repaints them in place.
  useEffect(() => {
    if (state === "ready" && attKey) {
      viewerRef.current?.setAnnotations(annotationIndexFor(items).get(attKey) ?? []);
    }
  }, [items, attKey, state]);

  if (!reading) return null;
  return (
    <section className="reader-pane">
      {outlineShown && attKey && <OutlinePanel key={attKey} attKey={attKey} outline={outline ?? []} />}
      {!attKey ? (
        <div className="reader-empty">
          This entry has no PDF in Zotero — the notes are on the right.
        </div>
      ) : (
        <>
          <div className="reader-host" ref={hostRef} />
          <ExplainChat />
          {notepad && <ReadingNotepad attKey={attKey} />}
          {state !== "ready" && (
            <div className="reader-status">
              {state === "loading" ? (
                <>
                  <Spinner size={14} /> Opening the PDF…
                </>
              ) : (
                <span className="error-msg">{error}</span>
              )}
            </div>
          )}
        </>
      )}
    </section>
  );
}
