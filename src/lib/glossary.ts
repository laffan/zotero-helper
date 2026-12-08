// The Glossary: for one entry, the terms its highlights in the
// definition colour (Settings → AI; `glossaryColor` in the store, blue
// unless changed) define, each as the work defines it, put into a
// dictionary by the AI (the backend's "glossary" mode, on the Look-up
// model). The details panel's Glossary tab shows it (GlossaryPanel.tsx).
//
// A glossary keeps the text of every highlight it was made from
// (`sources`), so it can tell what has changed since: highlights in the
// colour added or edited are new, and those gone are removed. Update
// drops what the removed ones alone supported, here, without asking the
// AI, and asks it about the new ones only — with the terms already in
// the glossary, so a new passage on one of them is taken into its entry
// rather than giving it a second. Rebuild asks about them all afresh. A
// change of colour in Settings makes the glossary out of date the same
// way: it was made from the old colour's highlights.
//
// A term the work attributes to someone else ("Moretti's distant
// reading", a citation after the definition) carries that attribution.
// Every term is in Words too (lib/words.ts), its source link going to
// the highlight: added, changed and taken away with the glossary.
//
// The app's own: `glossaries.json` in its data folder
// (src-tauri/src/glossaries.rs), loaded at startup and written a moment
// after each change; the other windows read it again once written.
import { create } from "zustand";
import { annotatableAttachments, annotationIndexFor, annotationPosition, type Annotation } from "./highlights";
import { creatorSummary, itemTitle, yearOf } from "./collections";
import { setGlossaryWords } from "./words";
import { appLog, useStore } from "./store";
import { invoke, isTauri } from "./tauri";
import type { ZItem } from "./types";
import { shareDisk } from "./windows/channel";

export interface GlossaryEntry {
  term: string;
  /** As the work defines it; may carry Markdown emphasis. */
  definition: string;
  /** The highlights it rests on. */
  keys: string[];
  /** Whom the work credits with the term or its sense, when it does:
   *  "Moretti (2000)". */
  attribution?: string;
}

export interface Glossary {
  itemKey: string;
  /** The highlight colour it was made from. */
  color: string;
  entries: GlossaryEntry[];
  /** Every highlight it was made from — those that define nothing too —
   *  by key: the text (and comment) it had then. */
  sources: Record<string, string>;
  updatedMs: number;
}

export const useGlossaries = create<{ list: Glossary[]; busy: string[] }>(() => ({ list: [], busy: [] }));

let saveTimer = 0;
const written = shareDisk("glossaries", () => loadGlossaries(), () => saveTimer !== 0);
function save(): void {
  window.clearTimeout(saveTimer);
  saveTimer = window.setTimeout(() => {
    saveTimer = 0;
    if (!isTauri) return;
    invoke("save_glossaries", { glossaries: useGlossaries.getState().list })
      .then(written)
      .catch((e) => appLog("error", `Saving glossaries failed: ${e}`));
  }, 300);
}

/** Called once, from bootstrap. */
export async function loadGlossaries(): Promise<void> {
  try {
    const list = await invoke<Glossary[]>("load_glossaries");
    useGlossaries.setState({ list: Array.isArray(list) ? list : [] });
  } catch (e) {
    appLog("debug", `Glossaries unavailable: ${e}`);
  }
}

export function glossaryOf(list: Glossary[], itemKey: string): Glossary | undefined {
  return list.find((g) => g.itemKey === itemKey);
}

function put(g: Glossary | null, itemKey: string): void {
  const rest = useGlossaries.getState().list.filter((x) => x.itemKey !== itemKey);
  useGlossaries.setState({ list: g ? [...rest, g] : rest });
  save();
}

export function removeGlossary(itemKey: string): void {
  put(null, itemKey);
  setGlossaryWords(itemKey, []);
}

/** An entry's definition with its attribution, as Words shows it:
 *  plain text, its emphasis dropped. */
export function withAttribution(e: GlossaryEntry): string {
  const plain = e.definition.replace(/\*\*(.+?)\*\*/g, "$1").replace(/(^|\W)[*_](.+?)[*_](?=\W|$)/g, "$1$2").replace(/`([^`]+)`/g, "$1");
  return e.attribution ? `${plain} — ${e.attribution}` : plain;
}

/** An entry's glossary into Words as it stands — for one made before
 *  its terms went there. */
export function syncGlossaryWords(item: ZItem): void {
  const g = glossaryOf(useGlossaries.getState().list, item.key);
  if (!g) return;
  const { library } = useStore.getState();
  toWords(item, g.entries, definitionHighlights(library.items, item, g.color));
}

/** The glossary's terms into Words, each at the first of its
 *  highlights. */
function toWords(item: ZItem, entries: GlossaryEntry[], highlights: Annotation[]): void {
  const byKey = new Map(highlights.map((a) => [a.key, a]));
  const title = itemTitle(item);
  setGlossaryWords(
    item.key,
    entries.flatMap((e) => {
      const a = e.keys.map((k) => byKey.get(k)).find(Boolean);
      if (!a) return [];
      const pageIndex = annotationPosition(a)?.pageIndex ?? (parseInt(a.pageLabel, 10) || 1) - 1;
      return [{ word: e.term, definition: withAttribution(e), itemKey: item.key, attKey: a.attKey, page: pageIndex + 1, title, context: a.text, annotation: a.key }];
    }),
  );
}

/** What a highlight says, as the glossary records it. */
const sourceText = (a: Annotation) => (a.comment.trim() ? `${a.text}\n[comment] ${a.comment.trim()}` : a.text);

/** The entry's highlights in `color`, in reading order, with text. */
export function definitionHighlights(items: ZItem[], item: ZItem, color: string): Annotation[] {
  const index = annotationIndexFor(items);
  const c = color.toLowerCase();
  return annotatableAttachments(items, item).flatMap((att) =>
    (index.get(att.key) ?? []).filter((a) => a.color === c && (a.type === "highlight" || a.type === "underline") && a.text.trim()),
  );
}

export interface GlossaryChanges {
  added: Annotation[];
  removed: string[];
  /** Made from another colour's highlights. */
  recolored: boolean;
}

/** What has changed since `g` was made. */
export function changesSince(g: Glossary, now: Annotation[], color: string): GlossaryChanges {
  if (g.color.toLowerCase() !== color.toLowerCase()) return { added: now, removed: Object.keys(g.sources), recolored: true };
  const keys = new Set(now.map((a) => a.key));
  return {
    added: now.filter((a) => g.sources[a.key] !== sourceText(a)),
    removed: Object.keys(g.sources).filter((k) => !keys.has(k)),
    recolored: false,
  };
}

/** The entries left once highlights `gone` (removed, or edited and to be
 *  read again) no longer support them. */
function without(entries: GlossaryEntry[], gone: Set<string>): GlossaryEntry[] {
  return entries
    .map((e) => ({ ...e, keys: e.keys.filter((k) => !gone.has(k)) }))
    .filter((e) => e.keys.length > 0);
}

/** The reply's entries: JSON, perhaps fenced or with words around it. */
function parseEntries(text: string, known: Set<string>): GlossaryEntry[] {
  const from = text.indexOf("{");
  const to = text.lastIndexOf("}");
  if (from < 0 || to <= from) throw new Error("The AI's reply wasn't a glossary");
  const raw = JSON.parse(text.slice(from, to + 1)) as { entries?: unknown };
  if (!Array.isArray(raw.entries)) throw new Error("The AI's reply wasn't a glossary");
  return raw.entries.flatMap((e: Record<string, unknown>) => {
    const term = String(e?.term ?? "").trim();
    const definition = String(e?.definition ?? "").trim();
    const keys = (Array.isArray(e?.ids) ? e.ids : []).map(String).filter((k) => known.has(k));
    const attribution = String(e?.attribution ?? "").trim();
    return term && definition && keys.length ? [{ term, definition, keys, ...(attribution ? { attribution } : {}) }] : [];
  });
}

const norm = (t: string) => t.toLowerCase().replace(/\s+/g, " ").trim();

/** New entries into old: one on a term already there replaces its
 *  definition (the AI was given the old one to take in) and adds its
 *  highlights. */
function merge(old: GlossaryEntry[], fresh: GlossaryEntry[]): GlossaryEntry[] {
  const out = old.map((e) => ({ ...e }));
  for (const f of fresh) {
    const same = out.find((e) => norm(e.term) === norm(f.term));
    if (same) {
      same.definition = f.definition;
      if (f.attribution) same.attribution = f.attribution;
      same.keys = [...new Set([...same.keys, ...f.keys])];
    } else out.push(f);
  }
  return out.sort((a, b) => a.term.localeCompare(b.term, undefined, { sensitivity: "base" }));
}

/** Make the entry's glossary, or bring it up to date (`rebuild`: read
 *  every highlight afresh). Resolves once it is kept. */
export async function buildGlossary(item: ZItem, rebuild = false): Promise<void> {
  const { library, glossaryColor } = useStore.getState();
  const now = definitionHighlights(library.items, item, glossaryColor);
  const was = rebuild ? undefined : glossaryOf(useGlossaries.getState().list, item.key);
  const changes = was ? changesSince(was, now, glossaryColor) : { added: now, removed: [], recolored: true };
  // Out with what is gone, and with what an edited highlight said before.
  const base = was && !changes.recolored ? without(was.entries, new Set([...changes.removed, ...changes.added.map((a) => a.key)])) : [];
  const sources: Record<string, string> = {};
  for (const a of now) sources[a.key] = sourceText(a);

  let fresh: GlossaryEntry[] = [];
  if (changes.added.length) {
    useGlossaries.setState((s) => ({ busy: [...s.busy, item.key] }));
    try {
      const reply = await invoke<{ text: string }>("ai_chat", {
        context: "",
        messages: [{ role: "user", content: askFor(item, changes.added, base) }],
        mode: "glossary",
      });
      fresh = parseEntries(reply.text, new Set(changes.added.map((a) => a.key)));
    } finally {
      useGlossaries.setState((s) => ({ busy: s.busy.filter((k) => k !== item.key) }));
    }
  }
  const entries = merge(base, fresh);
  put({ itemKey: item.key, color: glossaryColor.toLowerCase(), entries, sources, updatedMs: Date.now() }, item.key);
  toWords(item, entries, now);
  appLog("info", `Glossary of “${itemTitle(item)}”: ${entries.length} term${entries.length === 1 ? "" : "s"}`);
}

/** The message: the work, the terms it already has, the passages. */
function askFor(item: ZItem, passages: Annotation[], existing: GlossaryEntry[]): string {
  const work = [itemTitle(item), creatorSummary(item), yearOf(item)].filter(Boolean).join(" — ");
  const lines = [`Work: ${work}`, ""];
  if (existing.length) {
    lines.push("Existing terms (term: definition [attribution]):");
    for (const e of existing) lines.push(`- ${e.term}: ${e.definition}${e.attribution ? ` [${e.attribution}]` : ""}`);
    lines.push("");
  }
  lines.push("Highlighted passages:");
  for (const a of passages) {
    lines.push(`[id ${a.key}] (p. ${a.pageLabel || "?"}) ${a.text}`);
    if (a.comment.trim()) lines.push(`  Reader's comment: ${a.comment.trim()}`);
  }
  return lines.join("\n");
}

/** The glossary as Markdown, for Copy. */
export function glossaryMarkdown(item: ZItem, g: Glossary, pages: (key: string) => string): string {
  const head = [creatorSummary(item), yearOf(item) && `(${yearOf(item)})`].filter(Boolean).join(" ");
  const out = [`# Glossary — ${head ? `${head}, ` : ""}${itemTitle(item)}`, ""];
  for (const e of g.entries) {
    const p = [...new Set(e.keys.map(pages).filter(Boolean))];
    const refs = [e.attribution, p.length && `p. ${p.join(", ")}`].filter(Boolean).join("; ");
    out.push(`**${e.term}** — ${e.definition}${refs ? ` (${refs})` : ""}`, "");
  }
  return out.join("\n").trimEnd() + "\n";
}
