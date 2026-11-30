// What a zoterohelper:// link asks for, and what in the library answers
// it. Pure: no store, no Tauri, so it can be checked on its own
// (lib/links.ts does the opening).
//
// Two shapes are read:
//
// - The app's own: zoterohelper://open?item=…&att=…&page=…, which the
//   Continue Reading widget opens (iOS) and Nudge sends, with any of
//   `annotation` (an annotation's key: its page, and the viewer goes to
//   it), `quote` (words to find and mark, searched from `page` outward,
//   as an AI citation's are), `library` (users/ID or groups/ID), `from`
//   (the sending app's name, for the log and the way back) and `back`
//   (a link that brings the sending app forward again: lib/returnLink.ts;
//   only for the schemes in RETURN_SCHEMES).
// - Zotero's own, under this scheme: zoterohelper://open-pdf/library/
//   items/KEY?page=N&annotation=KEY and zoterohelper://select/library/
//   items/KEY (groups/ID in place of library for a group). Hush only has
//   to swap the scheme of the zotero:// links it already makes. As in
//   Zotero, `page` is the PDF's page number, counted from 1.
//
// Either way a key may name the entry, its PDF attachment, or one of the
// PDF's annotations; whichever the library holds decides what opens.
import { isPdfAttachment, pdfAttachmentOf } from "./collections";
import type { ZItem } from "./types";

export const LINK_SCHEME = "zoterohelper";

/** The apps a link may ask to be taken back to, by scheme: Hush and
 *  Nudge. The same as the opener's scope in capabilities/default.json,
 *  so the way back can never open anything else. */
export const RETURN_SCHEMES = ["hushwriter", "nudgewriter"];

export interface LinkTarget {
  item?: string;
  att?: string;
  annotation?: string;
  /** 1-based page number. */
  page?: number;
  quote?: string;
  /** "users/ID", "groups/ID", or "library" (Zotero's word for the
   *  user's own library, whatever its ID). */
  library?: string;
  from?: string;
  /** A link back to the sending app (RETURN_SCHEMES only). */
  back?: string;
}

export type Resolved =
  | {
      kind: "pdf";
      itemKey: string;
      attKey: string;
      page?: number;
      annotation?: string;
      quote?: string;
    }
  /** In the library, with no PDF to open. */
  | { kind: "entry"; itemKey: string }
  /** None of the link's keys is in the library. */
  | { kind: "missing"; keys: string[] };

const KEY = /^[A-Z0-9]{8}$/i;

const keyOf = (v: string | null | undefined): string | undefined =>
  v && KEY.test(v.trim()) ? v.trim().toUpperCase() : undefined;

function backOf(v: string | null): string | undefined {
  if (!v) return undefined;
  try {
    const u = new URL(v);
    return RETURN_SCHEMES.includes(u.protocol.slice(0, -1).toLowerCase()) ? u.toString() : undefined;
  } catch {
    return undefined;
  }
}

function pageOf(v: string | null): number | undefined {
  const n = Number(v);
  return Number.isInteger(n) && n > 0 ? n : undefined;
}

/** A link's target, or null when it isn't one of ours. */
export function parseLink(url: string): LinkTarget | null {
  let u: URL;
  try {
    u = new URL(url.trim());
  } catch {
    return null;
  }
  if (u.protocol !== `${LINK_SCHEME}:`) return null;
  const q = u.searchParams;
  const common = {
    page: pageOf(q.get("page")),
    annotation: keyOf(q.get("annotation")),
    quote: q.get("quote")?.trim() || undefined,
    from: q.get("from")?.trim() || undefined,
    back: backOf(q.get("back")),
  };
  const action = u.host.toLowerCase();
  if (action === "open") {
    const t: LinkTarget = {
      ...common,
      item: keyOf(q.get("item")),
      att: keyOf(q.get("att")),
      library: q.get("library")?.trim() || undefined,
    };
    return t.item || t.att || t.annotation ? t : null;
  }
  if (action === "open-pdf" || action === "select") {
    // /library/items/KEY or /groups/ID/items/KEY
    const m = /^\/(library|groups\/\d+|users\/\d+)\/items\/([A-Za-z0-9]{8})\/?$/.exec(u.pathname);
    if (!m) return null;
    const key = keyOf(m[2]);
    const library = m[1];
    return action === "open-pdf" ? { ...common, att: key, library } : { ...common, item: key, library };
  }
  return null;
}

/** Does the link's library differ from this app's (`own`: users/ID or
 *  groups/ID)? Unknown on either side is no difference. */
export function otherLibrary(link: LinkTarget, own: string | null): boolean {
  if (!link.library || !own) return false;
  if (link.library === "library") return !own.startsWith("users/");
  return link.library !== own;
}

function annotationPage(a: ZItem): number | undefined {
  const raw = (a.data as unknown as Record<string, unknown>).annotationPosition;
  try {
    const pos = typeof raw === "string" ? JSON.parse(raw) : raw;
    const i = (pos as { pageIndex?: unknown } | null)?.pageIndex;
    return typeof i === "number" && i >= 0 ? i + 1 : undefined;
  } catch {
    return undefined;
  }
}

/** What the library makes of a link. */
export function resolveLink(items: ZItem[], t: LinkTarget): Resolved {
  const byKey = new Map(items.map((i) => [i.key.toUpperCase(), i]));
  const ann = t.annotation ? byKey.get(t.annotation) : undefined;
  const annotation = ann?.data?.itemType === "annotation" ? ann : undefined;
  // The annotation's own page first: Hush writes a page label (iv, 112)
  // into `page` beside an annotation, not the PDF's page number.
  const page = (annotation ? annotationPage(annotation) : undefined) ?? t.page;
  const extra = { page, annotation: annotation?.key, quote: t.quote };

  // An attachment named by the link (as att, or as item: Zotero's
  // select links can name either), or the one the annotation is on.
  for (const key of [t.att, annotation?.data?.parentItem, t.item]) {
    const att = key ? byKey.get(String(key).toUpperCase()) : undefined;
    if (!att || !isPdfAttachment(att.data)) continue;
    const parent = att.data?.parentItem ? String(att.data.parentItem) : att.key;
    return { kind: "pdf", itemKey: parent, attKey: att.key, ...extra };
  }
  // An entry: its first PDF.
  for (const key of [t.item, t.att]) {
    const entry = key ? byKey.get(key) : undefined;
    if (!entry) continue;
    const parent =
      entry.data?.itemType === "attachment" && entry.data.parentItem ? String(entry.data.parentItem) : entry.key;
    const pdf = pdfAttachmentOf(items, parent);
    if (pdf) return { kind: "pdf", itemKey: parent, attKey: pdf.key, ...extra };
    return { kind: "entry", itemKey: parent };
  }
  return { kind: "missing", keys: [t.item, t.att, t.annotation].filter((k): k is string => Boolean(k)) };
}
