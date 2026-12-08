// Where a quote from the PDF will go, shown while the notes aren't
// focused. The editor's caret is the browser's, which goes with the
// focus — and the focus is in the pages whenever a quote, a citation or
// a highlight is sent here (editor.ts insert), so the writer couldn't
// see where it would land. While the editor is unfocused, a steady
// caret in the accent stands where the insertion will be: at the caret
// the writer left, or the end of the notes when they haven't placed one
// (as insert does); a selection left there is tinted too, since what is
// sent replaces it.
import type { Extension } from "@codemirror/state";
import { Decoration, EditorView, ViewPlugin, WidgetType, type DecorationSet, type ViewUpdate } from "@codemirror/view";

class MarkWidget extends WidgetType {
  eq(): boolean {
    return true;
  }
  toDOM(): HTMLElement {
    const el = document.createElement("span");
    el.className = "cm-insertion-mark";
    el.setAttribute("aria-hidden", "true");
    return el;
  }
  ignoreEvent(): boolean {
    return true;
  }
}

const mark = Decoration.widget({ widget: new MarkWidget(), side: 1 });
const chosen = Decoration.mark({ class: "cm-insertion-range" });

/** `placed`: has the writer put a caret yet (else the insertion is at
 *  the end)? */
export function insertionMark(placed: () => boolean): Extension {
  const build = (view: EditorView): DecorationSet => {
    if (view.hasFocus) return Decoration.none;
    const { state } = view;
    if (!placed()) return Decoration.set([mark.range(state.doc.length)]);
    const { from, to, head } = state.selection.main;
    return Decoration.set(from < to ? [chosen.range(from, to), mark.range(head)] : [mark.range(head)], true);
  };
  return [
    ViewPlugin.fromClass(
      class {
        decorations: DecorationSet;
        constructor(view: EditorView) {
          this.decorations = build(view);
        }
        update(u: ViewUpdate): void {
          if (u.focusChanged || u.docChanged || u.selectionSet) this.decorations = build(u.view);
        }
      },
      { decorations: (v) => v.decorations },
    ),
    EditorView.theme({
      ".cm-insertion-mark": {
        display: "inline-block",
        width: "0",
        height: "1.2em",
        margin: "0 -1px",
        verticalAlign: "text-bottom",
        borderLeft: "2px solid var(--accent)",
        pointerEvents: "none",
      },
      ".cm-insertion-range": {
        backgroundColor: "var(--select-strong)",
      },
    }),
  ];
}
