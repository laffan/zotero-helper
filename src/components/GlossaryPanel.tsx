// The details panel's Glossary tab (AI connected): the entry's terms as
// its definition-coloured highlights define them (lib/glossary.ts), set
// as a dictionary — alphabetical, under their letters, each with the
// pages it was defined on, which go to the highlight in the PDF. Above
// them, what has changed since it was made, and Update; Rebuild reads
// every highlight afresh, Copy takes it as Markdown. A filter box
// narrows the terms once there are enough to need it.
import { useMemo, useState } from "react";
import Markdown from "react-markdown";
import { copyText } from "../lib/clipboard";
import {
  buildGlossary, changesSince, definitionHighlights, glossaryMarkdown, glossaryOf, useGlossaries,
  type GlossaryEntry,
} from "../lib/glossary";
import { annotationPosition, colorName, type Annotation } from "../lib/highlights";
import { appLog, useStore } from "../lib/store";
import type { ZItem } from "../lib/types";
import { BookIcon, CheckIcon, CopyIcon, Spinner } from "./Icons";
import { openReaderAt } from "./ReaderPane";

/** Filter box past this many terms. */
const FILTER_FROM = 12;

const Swatch = ({ color }: { color: string }) => <span className="gloss-swatch" style={{ background: color }} />;

/** A definition: its Markdown emphasis, inline. */
const Definition = ({ text }: { text: string }) => (
  <Markdown allowedElements={["p", "em", "strong", "code"]} unwrapDisallowed components={{ p: ({ children }) => <>{children}</> }}>
    {text}
  </Markdown>
);

function Entry({ e, byKey, item }: { e: GlossaryEntry; byKey: Map<string, Annotation>; item: ZItem }) {
  // One link a page, to the first of its highlights there.
  const pages = new Map<string, Annotation>();
  for (const k of e.keys) {
    const a = byKey.get(k);
    if (a && !pages.has(a.pageLabel)) pages.set(a.pageLabel, a);
  }
  return (
    <div className="gloss-entry">
      <span className="gloss-term">{e.term}</span>{" "}
      <span className="gloss-def">
        <Definition text={e.definition} />
      </span>
      {pages.size > 0 && (
        <span className="gloss-pages">
          {[...pages].map(([label, a]) => {
            const page = annotationPosition(a)?.pageIndex;
            return (
              <button
                key={a.key}
                className="link-btn"
                onClick={() => openReaderAt(item.key, a.attKey, page != null ? page + 1 : undefined, { annotation: a.key, tab: "glossary" })}
                title={`“${a.text}”`}
              >
                p. {label || "?"}
              </button>
            );
          })}
        </span>
      )}
    </div>
  );
}

export function GlossaryPanel({ item }: { item: ZItem }) {
  const items = useStore((s) => s.library.items);
  const color = useStore((s) => s.glossaryColor);
  const g = useGlossaries((s) => glossaryOf(s.list, item.key));
  const busy = useGlossaries((s) => s.busy.includes(item.key));
  const [error, setError] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const [copied, setCopied] = useState(false);

  const now = useMemo(() => definitionHighlights(items, item, color), [items, item, color]);
  const byKey = useMemo(() => new Map(now.map((a) => [a.key, a])), [now]);
  const changes = g ? changesSince(g, now, color) : null;

  const run = (rebuild: boolean) => {
    setError(null);
    buildGlossary(item, rebuild).catch((e) => {
      appLog("error", `Glossary failed: ${e}`);
      setError(String(e).replace(/^Error:\s*/, ""));
    });
  };
  const copy = () => {
    if (!g) return;
    void copyText(glossaryMarkdown(item, g, (k) => byKey.get(k)?.pageLabel ?? "")).then((ok) => {
      setCopied(ok);
      window.setTimeout(() => setCopied(false), 1200);
    });
  };

  const q = query.trim().toLowerCase();
  const shown = (g?.entries ?? []).filter((e) => !q || e.term.toLowerCase().includes(q) || e.definition.toLowerCase().includes(q));
  const letters: [string, GlossaryEntry[]][] = [];
  for (const e of shown) {
    const l = /\p{L}/u.test(e.term[0] ?? "") ? e.term[0].toLocaleUpperCase() : "#";
    const last = letters[letters.length - 1];
    if (last?.[0] === l) last[1].push(e);
    else letters.push([l, [e]]);
  }

  const n = now.length;
  const highlights = `${n} ${colorName(color)} highlight${n === 1 ? "" : "s"}`;
  let status: React.ReactNode;
  let action: React.ReactNode = null;
  if (busy) {
    status = (
      <>
        <Spinner size={12} /> Reading the highlights…
      </>
    );
  } else if (!g) {
    status = n ? `${highlights} to make it from` : null;
    if (n) action = <button className="mini-btn accent" onClick={() => run(true)}>Make Glossary</button>;
  } else if (changes?.recolored) {
    status = (
      <>
        Made from <Swatch color={g.color} /> {colorName(g.color)} highlights; definitions are now <Swatch color={color} />{" "}
        {colorName(color)}
      </>
    );
    action = <button className="mini-btn accent" onClick={() => run(true)}>Rebuild</button>;
  } else if (changes && (changes.added.length || changes.removed.length)) {
    const parts = [
      changes.added.length && `${changes.added.length} new or changed highlight${changes.added.length === 1 ? "" : "s"}`,
      changes.removed.length && `${changes.removed.length} removed`,
    ].filter(Boolean);
    status = parts.join(", ");
    action = <button className="mini-btn accent" onClick={() => run(false)}>Update</button>;
  } else {
    status = `${g.entries.length} term${g.entries.length === 1 ? "" : "s"} from ${highlights}`;
  }

  return (
    <div className="gloss">
      <div className="gloss-bar">
        <span className="gloss-status">
          <Swatch color={color} /> {status}
        </span>
        {action}
        {g && !busy && (
          <>
            {!changes?.recolored && (
              <button className="link-btn" onClick={() => run(true)} title="Read every highlight afresh">
                Rebuild
              </button>
            )}
            <button className="icon-btn" onClick={copy} title="Copy as Markdown" aria-label="Copy as Markdown">
              {copied ? <CheckIcon size={13} /> : <CopyIcon size={13} />}
            </button>
          </>
        )}
      </div>
      {error && <div className="gloss-error">{error}</div>}
      {(g?.entries.length ?? 0) > FILTER_FROM && (
        <input className="gloss-filter" placeholder="Filter terms" value={query} onChange={(e) => setQuery(e.target.value)} />
      )}
      {!g && !n && (
        <div className="gloss-empty">
          <BookIcon size={20} />
          <p>
            The glossary is made from this work's <Swatch color={color} /> {colorName(color)} highlights — passages that
            define a term. There are none yet. A highlight's comment can name the term it defines.
          </p>
          <p className="hint">The colour is chosen in Settings → AI.</p>
        </div>
      )}
      {g && g.entries.length === 0 && !busy && <div className="gloss-empty">None of the highlights defines a term.</div>}
      <div className="gloss-list">
        {letters.map(([l, list]) => (
          <section key={l}>
            <div className="gloss-letter">{l}</div>
            {list.map((e) => (
              <Entry key={e.term} e={e} byKey={byKey} item={item} />
            ))}
          </section>
        ))}
      </div>
    </div>
  );
}
