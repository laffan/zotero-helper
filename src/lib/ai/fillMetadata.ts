// "Fill from PDF" (the Details panel's sparkles): the work's metadata as
// its first pages state it — LiteParse's text of them (as Get Abstract
// reads it), and the model asked for every field that text supports
// (`ai_metadata_from_text`, src-tauri/src/ai/tidy.rs). Nothing is
// written: what differs from the entry is set into the panel's draft,
// marked, for the reader to look over, undo field by field, and Save.
//
// Only fields the entry's type has are offered — Zotero keeps every
// field of a type in an item's data, empty or not, and refuses one the
// type lacks — and only those the panel edits.
import { appLog } from "../store";
import { invoke } from "../tauri";
import type { ZCreator, ZItem } from "../types";
import { firstPagesText, label } from "./index";

export const FILLABLE = [
  "title",
  "abstractNote",
  "date",
  "publicationTitle",
  "journalAbbreviation",
  "volume",
  "issue",
  "pages",
  "DOI",
  "ISSN",
  "ISBN",
  "publisher",
  "place",
  "url",
  "language",
] as const;

export interface MetadataProposal {
  fields: Record<string, string>;
  /** Null when the text named no one. */
  creators: ZCreator[] | null;
}

function creatorsOf(value: unknown): ZCreator[] | null {
  if (!Array.isArray(value)) return null;
  const out: ZCreator[] = [];
  for (const c of value as Record<string, unknown>[]) {
    const creatorType = typeof c?.creatorType === "string" && c.creatorType ? c.creatorType : "author";
    const first = typeof c?.firstName === "string" ? c.firstName.trim() : "";
    const last = typeof c?.lastName === "string" ? c.lastName.trim() : "";
    const name = typeof c?.name === "string" ? c.name.trim() : "";
    if (last) out.push({ creatorType, firstName: first, lastName: last });
    else if (name) out.push({ creatorType, name });
  }
  return out.length ? out : null;
}

/** What the PDF's first pages say of `item`. Throws when there is no
 *  PDF text to read, or the model fails. */
export async function readMetadataFromPdf(item: ZItem): Promise<MetadataProposal> {
  const text = await firstPagesText(item, "Fill from PDF");
  if (!text) throw new Error("No text could be read from the PDF (none attached, or a scan)");
  appLog("info", `Fill from PDF: asking the model about “${label(item)}”…`);
  const got = await invoke<Record<string, unknown>>("ai_metadata_from_text", { item, pageText: text });
  const data = (item.data ?? {}) as Record<string, unknown>;
  const fields: Record<string, string> = {};
  for (const k of FILLABLE) {
    const v = got?.[k];
    if (typeof v === "string" && v.trim() && k in data) fields[k] = v.trim();
  }
  return { fields, creators: creatorsOf(got?.creators) };
}
