// The panes over the Highlight Map (HighlightMap.tsx). The button at the
// right end of the map's bar (the notepad's red page, an arrow to the
// left across it — the panes come in from the right — and a chevron, for
// the menu it opens) lists three, each with a checkbox:
//
// - Notepad: the PDF's notepad — a view of the same pad reading mode
//   floats and the notes pane holds (NotepadBody, kind "map"), so what is
//   gathered on the map can be written down beside it;
// - Notes: the entry's NOTES.md, as in the Notes tab (NotesPanel, without
//   its own notepad below: that is the Notepad here);
// - AI: the conversations about the entry, as in its AI tab (ItemChats) —
//   offered only with an AI service connected.
//
// Those checked come in over the canvas's right, one column of them, in
// the menu's order top to bottom and sharing its height. The column is
// over the map, not beside it: the map keeps its size, and keeps to
// what the column leaves when it fits or goes to a match (view.ts's
// `covered`), its zoom buttons moving in beside it (`--hlmap-covered`).
//
// The column's inner edge sizes it: a strip as thick as the bar dividing
// the notes from their notepad (notepad-notes.css), and like it, from
// 240px to all but 60px of the canvas. Which panes are shown and the
// width are this device's (`zh-hlmap-panes`; the notepad's alone was
// `zh-hlmap-notepad`, read once), whichever PDF is open.
import { useEffect, useRef, useState } from "react";
import { trackPointerDrag } from "../lib/dragGesture";
import type { ZItem } from "../lib/types";
import { ChevronDown, CloseIcon } from "./Icons";
import { ItemChats } from "./ItemChats";
import { NotepadBody } from "./NotepadBody";
import { NotesPanel } from "./NotesPanel";
import { ToolbarMenu, useDropdown } from "./ToolbarMenu";

const KEY = "zh-hlmap-panes";
/** Before the menu: the notepad's pane alone, `{ open, width }`. */
const OLD_KEY = "zh-hlmap-notepad";
const MIN_W = 240;
/** The least of the map left showing beside the panes, px. */
const MAP_LEFT_PX = 60;

export type MapPaneId = "notepad" | "notes" | "ai";

/** The panes, in the menu's order, which is their order down the column. */
const PANES: { id: MapPaneId; label: string; title: string }[] = [
  { id: "notepad", label: "Notepad", title: "The PDF's notepad" },
  { id: "notes", label: "Notes", title: "The entry's notes" },
  { id: "ai", label: "AI", title: "The AI conversations about the entry" },
];

interface PanesState {
  shown: MapPaneId[];
  width: number;
}

function stored(): PanesState {
  try {
    const v = JSON.parse(localStorage.getItem(KEY) ?? "null") as PanesState | null;
    if (v && Array.isArray(v.shown) && typeof v.width === "number") {
      return { shown: PANES.map((p) => p.id).filter((id) => v.shown.includes(id)), width: v.width };
    }
    const old = JSON.parse(localStorage.getItem(OLD_KEY) ?? "null") as { open?: boolean; width?: number } | null;
    if (old && typeof old.width === "number") return { shown: old.open ? ["notepad"] : [], width: old.width };
  } catch {
    /* storage unavailable */
  }
  return { shown: [], width: 380 };
}

/** The panes' state, kept on this device. */
export function useMapPanes() {
  const [state, setState] = useState(stored);
  const update = (fn: (s: PanesState) => PanesState) =>
    setState((s) => {
      const next = fn(s);
      try {
        localStorage.setItem(KEY, JSON.stringify(next));
      } catch {
        /* storage unavailable */
      }
      return next;
    });
  /** Shown or not; kept in the menu's order. */
  const show = (id: MapPaneId, on: boolean) =>
    update((s) => ({ ...s, shown: PANES.map((p) => p.id).filter((p) => (p === id ? on : s.shown.includes(p))) }));
  return {
    ...state,
    toggle: (id: MapPaneId) => show(id, !state.shown.includes(id)),
    hide: (id: MapPaneId) => show(id, false),
    setWidth: (width: number) => update((s) => ({ ...s, width })),
  };
}

export type MapPanesState = ReturnType<typeof useMapPanes>;

/** The panes this map can show: AI only with a service connected. */
export const panesShown = (panes: MapPanesState, aiOn: boolean): MapPaneId[] =>
  panes.shown.filter((id) => id !== "ai" || aiOn);

/** The bar's button and its menu: a checkbox for each pane. Lit while
 *  any is shown. */
export function MapPanesMenu({ panes, aiOn }: { panes: MapPanesState; aiOn: boolean }) {
  const { open, setOpen, ref } = useDropdown();
  const any = panesShown(panes, aiOn).length > 0;
  return (
    <div className={`filter-anchor hlmap-panes-anchor ${open ? "open" : ""}`} ref={ref}>
      <button
        type="button"
        className={any ? "icon-btn hlmap-panes-toggle active" : "icon-btn hlmap-panes-toggle"}
        onClick={() => setOpen(!open)}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label="Panes over the map"
        title="Show the notepad, the notes or AI over the map"
      >
        <svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true">
          <rect x="2.5" y="1.5" width="11" height="13" rx="1.8" fill="#ff5f57" />
          <path
            d="M10.8 8H5.2M7.6 5.6 5.2 8l2.4 2.4"
            fill="none"
            stroke="#fff"
            strokeWidth="1.6"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </svg>
        <ChevronDown size={10} />
      </button>
      {open && (
        <ToolbarMenu anchorRef={ref} width={200}>
          {PANES.filter((p) => p.id !== "ai" || aiOn).map((p) => (
            <label key={p.id} className="menu-item mode-item hlmap-pane-check" title={p.title}>
              <input type="checkbox" checked={panes.shown.includes(p.id)} onChange={() => panes.toggle(p.id)} />
              <strong>{p.label}</strong>
            </label>
          ))}
        </ToolbarMenu>
      )}
    </div>
  );
}

/** The column of panes over the canvas's right. Its width, as shown, is
 *  set on its parent as `--hlmap-covered` for what lies beside it. */
export function MapPanes({ attKey, item, panes, aiOn }: {
  attKey: string;
  item: ZItem;
  panes: MapPanesState;
  aiOn: boolean;
}) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = ref.current;
    const stage = el?.parentElement;
    if (!el || !stage) return;
    const ro = new ResizeObserver(() => stage.style.setProperty("--hlmap-covered", `${el.offsetWidth}px`));
    ro.observe(el);
    return () => {
      ro.disconnect();
      stage.style.removeProperty("--hlmap-covered");
    };
  }, []);

  const size = (e: React.PointerEvent) => {
    const stage = ref.current?.parentElement;
    if (!stage) return;
    e.stopPropagation();
    const right = stage.getBoundingClientRect().right;
    const most = Math.max(MIN_W, stage.clientWidth - MAP_LEFT_PX);
    let width = panes.width;
    trackPointerDrag(
      e,
      (ev) => {
        width = Math.round(Math.min(most, Math.max(MIN_W, right - ev.clientX)));
        if (ref.current) ref.current.style.width = `${width}px`;
      },
      () => panes.setWidth(width),
    );
  };

  const close = (id: MapPaneId, label: string) => (
    <button type="button" className="notepad-tool" title={`Hide the ${label}`} aria-label={`Hide the ${label}`} onClick={() => panes.hide(id)}>
      <CloseIcon size={13} />
    </button>
  );

  return (
    <div ref={ref} className="hlmap-panes" style={{ width: panes.width }}>
      <div className="hlmap-panes-edge" title="Drag to size the panes" onPointerDown={size} />
      <div className="hlmap-panes-stack">
        {panesShown(panes, aiOn).map((id) => (
          <section key={id} className={`hlmap-pane hlmap-pane-${id}`}>
            {id === "notepad" ? (
              <div className="notepad hlmap-notepad-pad">
                <NotepadBody attKey={attKey} kind="map" trailing={close("notepad", "notepad")} />
              </div>
            ) : (
              <>
                <div className="hlmap-pane-bar">
                  <span>{id === "notes" ? "Notes" : "AI"}</span>
                  {close(id, id === "notes" ? "notes" : "AI conversations")}
                </div>
                <div className="hlmap-pane-body">
                  {id === "notes" ? <NotesPanel item={item} padSplit={false} /> : <ItemChats item={item} />}
                </div>
              </>
            )}
          </section>
        ))}
      </div>
    </div>
  );
}
