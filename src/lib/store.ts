import { create } from "zustand";
import { persist } from "zustand/middleware";
import type { Appearance } from "./appearance";
import { applyPending } from "./pendingAnnotations";
import { noteOpened } from "./recent";
import type {
  CachedPdf,
  Chat,
  ImportJob,
  LibraryCache,
  LogLine,
  PendingAsk,
  SearchDates,
  SearchMode,
  Settings,
  SyncProgress,
  ZItem,
} from "./types";

export type ModalState =
  | null
  | { kind: "import" }
  | { kind: "newFolder" }
  | { kind: "sendToHush" }
  | { kind: "askCost" }
  | { kind: "rescue"; jobId: string }
  | { kind: "capture"; jobId: string };

/** The right panel's tabs. "details" is the record for one item and the
 *  summary cards for several; "postits" the post-its on its PDFs
 *  (PostItsPanel.tsx), shown when there are any; "chats" is one item's
 *  AI conversations, shown only with an AI service connected. */
export type MetaTab = "details" | "highlights" | "postits" | "notes" | "chats" | "glossary";

/** An open PDF: the viewer replaces the sidebar and item list,
 *  and the right panel holds the notes being written. */
export interface ReadingState {
  itemKey: string;
  /** The PDF shown, or null for an entry with none. */
  attKey: string | null;
}

export type SortBy = "title" | "creator" | "date" | "dateAdded";

interface UiPrefs {
  leftWidth: number;
  rightWidth: number;
  termHeight: number;
  logOpen: boolean;
  summaryFields: string[];
  sortBy: SortBy;
  sortDir: "asc" | "desc";
  /** Sidebar folders folded shut (unlisted folders render open, so new
   *  collections start expanded). */
  collapsedFolders: string[];
  /** Collections flagged for quick access. App-side only — Zotero has no
   *  notion of this and nothing is ever written back. */
  flaggedFolders: string[];
  /** Show colored-tag swatches on item rows and thumbnails. */
  showTagColors: boolean;
  /** Which fields the search box queries (the magnifier's menu). */
  searchMode: SearchMode;
  /** Item-list column widths (px), draggable from the list header. */
  colWidths: { creator: number; year: number; added: number };
  /** Per-folder view state. Local-only: pins and view mode are never
   *  written to Zotero and don't affect the library in any way. */
  folderViews: Record<string, FolderView>;
  metaTab: MetaTab;
  /** Right panel width while taking notes — wider than the details
   *  panel, since it is where the writing happens. A tablet-sized
   *  window (600–900px, the iPad's half of the screen) keeps its own,
   *  null until the panel's edge is dragged there (45% of the window). */
  notesWidth: number;
  notesWidthNarrow: number | null;
  /** Wide windows: the sidebar / right panel folded away by the
   *  toolbar's panel buttons. (Narrow ones use the drawers instead.) */
  sidebarHidden: boolean;
  metaHidden: boolean;
  /** The open PDF's outline panel, at the reader's left. */
  outlineOpen: boolean;
  /** Reading mode: the open PDF fills the window — no header, side
   *  panels or bottom bar (App.tsx, readingmode.css). This session's
   *  only, and over when the PDF closes. */
  readingMode: boolean;
  /** The open viewer's sentence tool, Add Section (placing a section's
   *  line), Post-it (sticking one) and ink mode, as it reports them —
   *  for reading mode's buttons (ReadingModeExit.tsx), which toggle them
   *  through the viewer's own commands. */
  sentenceTool: boolean;
  sectionTool: boolean;
  postItTool: boolean;
  inkMode: boolean;
  /** Ink mode's tool, which reading mode's pen button shows. */
  inkTool: "pen" | "eraser" | "select";
  /** The viewer shows two pages side by side ("Fit 2 pages"), when the
   *  notepad may move aside on its own (ReadingNotepad.tsx). */
  twoUp: boolean;
  /** Reading mode's notepad is open (ReadingNotepad.tsx). */
  notepadOpen: boolean;
  /** Settings → General (lib/appearance.ts). */
  appearance: Appearance;
  /** The UI's base font size, px (13 is the size it was drawn at). */
  uiFontSize: number;
  /** The app drawn in red alone (lib/nightVision.ts; the header's
   *  button beside Settings). This device's, kept until turned off. */
  nightVision: boolean;
  /** The highlight colour that means "a definition": what the Glossary
   *  is made from (Settings → AI; lib/glossary.ts). */
  glossaryColor: string;
}

export interface FolderView {
  /** Item keys pinned to the top of this folder's list — in the order
   *  shown, once `pinsArranged`. */
  pinned: string[];
  /** The pinned have been put in an order of the reader's (dragged,
   *  lib/dragdrop.ts): they show in `pinned`'s order, a new pin last.
   *  Until then (and again once none are pinned) they follow the
   *  folder's sort. */
  pinsArranged?: boolean;
  mode: "list" | "icons";
  /** Thumbnail size multiplier for the icon view (see THUMB_SCALE). */
  thumbScale: number;
}

export const DEFAULT_FOLDER_VIEW: FolderView = {
  pinned: [],
  mode: "list",
  thumbScale: 1,
};

export const THUMB_SCALE = { min: 0.6, max: 2.6, step: 0.1 };

export type ResizableCol = keyof UiPrefs["colWidths"];

/** A row in the task tray — lightweight progress for AI/share batches. */
export interface UiTask {
  id: string;
  title: string;
  status: "queued" | "working" | "done" | "error";
  note?: string;
}

/** The sidebar row that holds the conversations. Not a Zotero
 *  collection — chats never leave this machine. */
export const QUESTIONS = "questions";
/** The sidebar row that holds the reader's explanations
 *  (ExplanationList.tsx), apart from the conversations. */
export const EXPLANATIONS = "explanations";

interface AppStore extends UiPrefs {
  settings: Settings | null;
  library: LibraryCache;
  syncing: boolean;
  syncProgress: SyncProgress | null;
  tidying: boolean;

  view: "main" | "settings";
  selectedCollection: string; // collection key, "all", "unfiled", QUESTIONS, EXPLANATIONS, WORDS or RECENT
  selectedKeys: string[];
  searchQuery: string;
  /** The search's results sorted by a column (sortBy / sortDir) rather
   *  than ranked: a column's header clicked while searching. Ranked
   *  again once the search ends (ItemList.tsx). */
  searchSorted: boolean;
  /** Year bounds for the date-range mode — kept apart from the text
   *  query so switching modes back and forth loses neither. */
  searchDates: SearchDates;
  sidebarOpen: boolean; // narrow-screen drawer
  metaOpen: boolean; // narrow-screen drawer
  logs: LogLine[];
  jobs: Record<string, ImportJob>;
  jobOrder: string[];
  modal: ModalState;

  /** Conversations, newest first. Loaded from and written back to the
   *  app data dir — nothing about them goes to Zotero. */
  chats: Chat[];
  selectedChatId: string | null;
  /** Id of the chat waiting on a reply, so its input can lock. */
  chatBusy: string | null;
  /** The explainer open over the PDF (ExplainChat.tsx): its chat, and
   *  the first question, still to be asked when its chat is new. */
  explain: { chatId: string; question?: string; display?: string } | null;
  /** A gathered request sitting behind the cost popup. */
  pendingAsk: PendingAsk | null;
  /** True while the works are being read, before the popup appears —
   *  "Ask Full Papers" on a folder is a minute of downloading. */
  askPreparing: boolean;

  reading: ReadingState | null;
  /** PDFs kept on this device (src-tauri/src/pdfcache.rs), by attKey. */
  cachedPdfs: Record<string, CachedPdf>;
  /** Attachments being downloaded into that cache right now. */
  pdfsDownloading: string[];

  setSettings: (s: Settings) => void;
  setLibrary: (l: LibraryCache) => void;
  setSyncing: (b: boolean) => void;
  setSyncProgress: (p: SyncProgress | null) => void;
  setTidying: (b: boolean) => void;
  setView: (v: "main" | "settings") => void;
  selectCollection: (key: string) => void;
  setSelectedKeys: (keys: string[]) => void;
  setSearchQuery: (q: string) => void;
  setSearchMode: (m: SearchMode) => void;
  setSearchDates: (p: Partial<SearchDates>) => void;
  setSidebarOpen: (b: boolean) => void;
  setMetaOpen: (b: boolean) => void;
  setLogOpen: (b: boolean) => void;
  setModal: (m: ModalState) => void;
  setSort: (by: SortBy) => void;
  /** A column's header clicked while searching: the first click sorts
   *  the results by it (in the direction the folders have, when it is
   *  their column already), the next ones as setSort. */
  sortSearch: (by: SortBy) => void;
  setSearchSorted: (b: boolean) => void;
  setSummaryFields: (f: string[]) => void;
  setPaneSizes: (p: Partial<Pick<UiPrefs, "leftWidth" | "rightWidth" | "termHeight">>) => void;
  toggleFolder: (key: string) => void;
  toggleFlag: (key: string) => void;
  toggleTagColors: () => void;
  setColWidth: (col: ResizableCol, w: number) => void;
  togglePin: (collection: string, itemKey: string) => void;
  /** The pinned, in the reader's order (a drag among them). */
  arrangePins: (collection: string, pinned: string[]) => void;
  setFolderMode: (collection: string, mode: FolderView["mode"]) => void;
  setThumbScale: (collection: string, scale: number) => void;

  uiTasks: UiTask[];
  uiTaskLabel: string;
  startUiTasks: (label: string, tasks: { id: string; title: string }[]) => void;
  updateUiTask: (id: string, patch: Partial<UiTask>) => void;
  clearUiTasks: () => void;

  pushLog: (line: LogLine) => void;
  clearLogs: () => void;

  setChats: (chats: Chat[]) => void;
  upsertChat: (chat: Chat) => void;
  deleteChat: (id: string) => void;
  selectChat: (id: string | null) => void;
  setChatBusy: (id: string | null) => void;
  setExplain: (e: { chatId: string; question?: string; display?: string } | null) => void;
  setPendingAsk: (ask: PendingAsk | null) => void;
  setAskPreparing: (b: boolean) => void;

  setMetaTab: (t: MetaTab) => void;
  setNotesWidth: (w: number) => void;
  setNotesWidthNarrow: (w: number) => void;
  setSidebarHidden: (b: boolean) => void;
  setMetaHidden: (b: boolean) => void;
  setOutlineOpen: (b: boolean) => void;
  setReadingMode: (b: boolean) => void;
  setViewerTools: (t: {
    sentenceTool?: boolean;
    sectionTool?: boolean;
    postItTool?: boolean;
    inkMode?: boolean;
    inkTool?: "pen" | "eraser" | "select";
    twoUp?: boolean;
  }) => void;
  setNotepadOpen: (b: boolean) => void;
  setAppearance: (a: Appearance) => void;
  setUiFontSize: (px: number) => void;
  setNightVision: (on: boolean) => void;
  /** Open (or close, with null) a PDF. The right panel comes up on
   *  `tab` — Highlights unless the caller says otherwise. */
  setReading: (r: ReadingState | null, tab?: MetaTab) => void;
  setCachedPdfs: (list: CachedPdf[]) => void;
  setPdfDownloading: (attKey: string, on: boolean) => void;

  upsertItem: (item: ZItem) => void;
  /** Several at once: one store change, one re-render. */
  upsertItems: (items: ZItem[]) => void;
  removeItem: (key: string) => void;
  patchItemData: (key: string, patch: Record<string, unknown>) => void;

  addJob: (job: ImportJob) => void;
  updateJob: (id: string, patch: Partial<ImportJob>) => void;
  dismissJob: (id: string) => void;
}

const EMPTY_LIBRARY: LibraryCache = {
  version: 0,
  collections: [],
  items: [],
  lastSyncMs: 0,
  tagColors: [],
};

export const useStore = create<AppStore>()(
  persist(
    (set, get) => ({
      // persisted UI prefs
      leftWidth: 230,
      rightWidth: 300,
      termHeight: 180,
      logOpen: false,
      summaryFields: ["title", "creators", "abstractNote"],
      sortBy: "dateAdded" as SortBy,
      sortDir: "desc" as const,
      collapsedFolders: [],
      flaggedFolders: [],
      showTagColors: true,
      searchMode: "all" as SearchMode,
      colWidths: { creator: 180, year: 52, added: 92 },
      folderViews: {},
      metaTab: "details" as MetaTab,
      notesWidth: 420,
      notesWidthNarrow: null,
      sidebarHidden: false,
      metaHidden: false,
      outlineOpen: false,
      readingMode: false,
      sentenceTool: false,
      sectionTool: false,
      postItTool: false,
      inkMode: false,
      inkTool: "pen",
      twoUp: false,
      notepadOpen: false,
      appearance: "system" as Appearance,
      uiFontSize: 13,
      nightVision: false,
      glossaryColor: "#2ea8e5",
      uiTasks: [],
      uiTaskLabel: "",

      settings: null,
      library: EMPTY_LIBRARY,
      syncing: false,
      syncProgress: null,
      tidying: false,

      view: "main" as const,
      selectedCollection: "all",
      selectedKeys: [],
      searchQuery: "",
      searchSorted: false,
      searchDates: { from: "", to: "" },
      sidebarOpen: false,
      metaOpen: false,
      logs: [],
      jobs: {},
      jobOrder: [],
      modal: null,
      chats: [],
      selectedChatId: null,
      chatBusy: null,
      explain: null,
      pendingAsk: null,
      askPreparing: false,
      reading: null,
      cachedPdfs: {},
      pdfsDownloading: [],

      setSettings: (settings) => set({ settings }),
      // Annotations made here and not yet in the cache stay in view.
      setLibrary: (library) => set({ library: applyPending(library) }),
      setSyncing: (syncing) => set({ syncing }),
      setSyncProgress: (syncProgress) => set({ syncProgress }),
      setTidying: (tidying) => set({ tidying }),
      setView: (view) => set({ view }),
      selectCollection: (key) =>
        set({
          selectedCollection: key,
          selectedKeys: [],
          // Leaving Questions drops the open conversation, the same way
          // leaving a folder drops its selection.
          selectedChatId: key === QUESTIONS ? get().selectedChatId : null,
          sidebarOpen: false,
        }),
      setSelectedKeys: (selectedKeys) => set({ selectedKeys }),
      setSearchQuery: (searchQuery) => set({ searchQuery }),
      setSearchMode: (searchMode) => set({ searchMode }),
      setSearchDates: (p) =>
        set((s) => ({ searchDates: { ...s.searchDates, ...p } })),
      setSidebarOpen: (sidebarOpen) => set({ sidebarOpen }),
      setMetaOpen: (metaOpen) => set({ metaOpen }),
      setLogOpen: (logOpen) => set({ logOpen }),
      setModal: (modal) => set({ modal }),
      setSort: (by) => {
        const { sortBy, sortDir } = get();
        if (sortBy === by) {
          set({ sortDir: sortDir === "asc" ? "desc" : "asc" });
        } else {
          set({ sortBy: by, sortDir: "asc" });
        }
      },
      sortSearch: (by) => {
        const { searchSorted, sortBy, setSort } = get();
        if (searchSorted || by !== sortBy) setSort(by);
        set({ searchSorted: true });
      },
      setSearchSorted: (searchSorted) => set({ searchSorted }),
      setSummaryFields: (summaryFields) => set({ summaryFields }),
      setPaneSizes: (p) => set(p),
      toggleFolder: (key) =>
        set((s) => ({
          collapsedFolders: s.collapsedFolders.includes(key)
            ? s.collapsedFolders.filter((k) => k !== key)
            : [...s.collapsedFolders, key],
        })),
      toggleFlag: (key) =>
        set((s) => ({
          flaggedFolders: s.flaggedFolders.includes(key)
            ? s.flaggedFolders.filter((k) => k !== key)
            : [...s.flaggedFolders, key],
        })),
      toggleTagColors: () =>
        set((s) => ({ showTagColors: !s.showTagColors })),
      setColWidth: (col, w) =>
        set((s) => ({ colWidths: { ...s.colWidths, [col]: w } })),
      togglePin: (collection, itemKey) =>
        set((s) => {
          const view = s.folderViews[collection] ?? DEFAULT_FOLDER_VIEW;
          // Unpinned, an item loses its place in the order: pinned again,
          // it comes last.
          const pinned = view.pinned.includes(itemKey)
            ? view.pinned.filter((k) => k !== itemKey)
            : [...view.pinned, itemKey];
          const pinsArranged = Boolean(view.pinsArranged && pinned.length);
          return {
            folderViews: { ...s.folderViews, [collection]: { ...view, pinned, pinsArranged } },
          };
        }),
      arrangePins: (collection, pinned) =>
        set((s) => ({
          folderViews: {
            ...s.folderViews,
            [collection]: { ...(s.folderViews[collection] ?? DEFAULT_FOLDER_VIEW), pinned, pinsArranged: true },
          },
        })),
      setFolderMode: (collection, mode) =>
        set((s) => ({
          folderViews: {
            ...s.folderViews,
            [collection]: {
              ...(s.folderViews[collection] ?? DEFAULT_FOLDER_VIEW),
              mode,
            },
          },
        })),
      setThumbScale: (collection, thumbScale) =>
        set((s) => ({
          folderViews: {
            ...s.folderViews,
            [collection]: {
              ...(s.folderViews[collection] ?? DEFAULT_FOLDER_VIEW),
              thumbScale,
            },
          },
        })),

      startUiTasks: (uiTaskLabel, tasks) =>
        set({
          uiTaskLabel,
          uiTasks: tasks.map((t) => ({ ...t, status: "queued" as const })),
        }),
      updateUiTask: (id, patch) =>
        set((s) => ({
          uiTasks: s.uiTasks.map((t) => (t.id === id ? { ...t, ...patch } : t)),
        })),
      clearUiTasks: () => set({ uiTasks: [], uiTaskLabel: "" }),

      pushLog: (line) =>
        set((s) => ({ logs: [...s.logs.slice(-1999), line] })),
      clearLogs: () => set({ logs: [] }),

      setChats: (chats) => set({ chats }),
      upsertChat: (chat) =>
        set((s) => {
          const idx = s.chats.findIndex((c) => c.id === chat.id);
          if (idx < 0) return { chats: [chat, ...s.chats] };
          const chats = s.chats.slice();
          chats[idx] = chat;
          return { chats };
        }),
      deleteChat: (id) =>
        set((s) => ({
          chats: s.chats.filter((c) => c.id !== id),
          selectedChatId: s.selectedChatId === id ? null : s.selectedChatId,
        })),
      selectChat: (selectedChatId) => set({ selectedChatId, metaOpen: false }),
      setChatBusy: (chatBusy) => set({ chatBusy }),
      setExplain: (explain) => set({ explain }),
      setPendingAsk: (pendingAsk) => set({ pendingAsk }),
      setAskPreparing: (askPreparing) => set({ askPreparing }),

      setMetaTab: (metaTab) => set({ metaTab }),
      setNotesWidth: (notesWidth) => set({ notesWidth }),
      setNotesWidthNarrow: (notesWidthNarrow) => set({ notesWidthNarrow }),
      setSidebarHidden: (sidebarHidden) => set({ sidebarHidden }),
      setMetaHidden: (metaHidden) => set({ metaHidden }),
      setOutlineOpen: (outlineOpen) => set({ outlineOpen }),
      setReadingMode: (readingMode) => set({ readingMode }),
      setViewerTools: (t) => set(t),
      setNotepadOpen: (notepadOpen) => set({ notepadOpen }),
      setAppearance: (appearance) => set({ appearance }),
      setUiFontSize: (uiFontSize) => set({ uiFontSize }),
      setNightVision: (nightVision) => set({ nightVision }),
      setReading: (reading, tab = "highlights") => {
        // Every PDF opened joins the sidebar's Recent folder.
        if (reading?.attKey) noteOpened(reading.itemKey, reading.attKey);
        // Entering closes the narrow-screen drawers: on a tablet the
        // notes sit beside the PDF (notes.css), and a drawer's scrim
        // would cover it.
        set(
          reading
            ? { reading, metaTab: tab, sidebarOpen: false, metaOpen: false }
            : { reading, readingMode: false, sentenceTool: false, sectionTool: false, postItTool: false, inkMode: false, explain: null },
        );
      },
      setCachedPdfs: (list) =>
        set({ cachedPdfs: Object.fromEntries(list.map((p) => [p.attKey, p])) }),
      setPdfDownloading: (attKey, on) =>
        set((s) => ({
          pdfsDownloading: on
            ? [...s.pdfsDownloading.filter((k) => k !== attKey), attKey]
            : s.pdfsDownloading.filter((k) => k !== attKey),
        })),

      upsertItem: (item) => get().upsertItems([item]),
      upsertItems: (list) =>
        set((s) => {
          if (!list.length) return s;
          const byKey = new Map(list.map((i) => [i.key, i]));
          const items = s.library.items.map((i) => {
            const next = byKey.get(i.key);
            if (next) byKey.delete(i.key);
            return next ?? i;
          });
          items.push(...byKey.values());
          return { library: { ...s.library, items } };
        }),
      removeItem: (key) =>
        set((s) => ({
          library: { ...s.library, items: s.library.items.filter((i) => i.key !== key) },
        })),
      patchItemData: (key, patch) =>
        set((s) => {
          const items = s.library.items.map((i) =>
            i.key === key ? { ...i, data: { ...i.data, ...patch } } : i,
          );
          return { library: { ...s.library, items } };
        }),

      addJob: (job) =>
        set((s) => ({
          jobs: { ...s.jobs, [job.id]: job },
          jobOrder: [...s.jobOrder, job.id],
        })),
      updateJob: (id, patch) =>
        set((s) => {
          const existing = s.jobs[id];
          if (!existing) return {};
          return { jobs: { ...s.jobs, [id]: { ...existing, ...patch } } };
        }),
      dismissJob: (id) =>
        set((s) => {
          const jobs = { ...s.jobs };
          delete jobs[id];
          return { jobs, jobOrder: s.jobOrder.filter((j) => j !== id) };
        }),
    }),
    {
      name: "zotero-helper-ui",
      partialize: (s) => ({
        leftWidth: s.leftWidth,
        rightWidth: s.rightWidth,
        termHeight: s.termHeight,
        logOpen: s.logOpen,
        summaryFields: s.summaryFields,
        sortBy: s.sortBy,
        sortDir: s.sortDir,
        collapsedFolders: s.collapsedFolders,
        flaggedFolders: s.flaggedFolders,
        showTagColors: s.showTagColors,
        searchMode: s.searchMode,
        selectedCollection: s.selectedCollection,
        colWidths: s.colWidths,
        folderViews: s.folderViews,
        metaTab: s.metaTab,
        notesWidth: s.notesWidth,
        notesWidthNarrow: s.notesWidthNarrow,
        sidebarHidden: s.sidebarHidden,
        metaHidden: s.metaHidden,
        outlineOpen: s.outlineOpen,
        appearance: s.appearance,
        uiFontSize: s.uiFontSize,
        nightVision: s.nightVision,
        glossaryColor: s.glossaryColor,
      }),
    },
  ),
);

export function appLog(
  level: LogLine["level"],
  message: string,
): void {
  useStore.getState().pushLog({ level, message, ts: Date.now() });
}
