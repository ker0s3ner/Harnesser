// Markdown drawn inside the editor: every block shows as it reads, except the one the cursor is in,
// which shows its source. The text itself is never rewritten, so saving, undo and search work as usual.
import { EditorState, Extension, Range, StateEffect, StateField } from "@codemirror/state";
import { Decoration, DecorationSet, EditorView, keymap, WidgetType } from "@codemirror/view";
import { marked } from "marked";
import { decorate } from "./blocks";
import { render } from "./md";

type Block = { from: number; to: number; source: string };

/** Where each top-level block of the document starts and ends. */
export function spans(doc: string): Block[] {
  const tokens = marked.lexer(doc);
  // links defined at the bottom have to be known to whichever block uses them
  const defs = tokens.filter((t) => t.type === "def").map((t) => t.raw.trim()).join("\n");
  const out: Block[] = [];
  let pos = 0;
  const add = (raw: string) => {
    const text = raw.replace(/\n+$/, "");
    const from = doc.indexOf(text, pos);
    if (!text.trim() || from < 0) return;
    pos = from + text.length;
    out.push({ from, to: pos, source: defs ? `${text}\n\n${defs}` : text });
  };
  // front matter is not prose: it stays as it is written
  pos = /^---\n[\s\S]*?\n---(?=\n|$)/.exec(doc)?.[0].length ?? 0;
  let held = "";
  for (const t of pos ? marked.lexer(doc.slice(pos)) : tokens) {
    if (!held && (t.type === "space" || t.type === "def")) continue;
    held += t.raw;
    // a formula with a blank line in it must not be cut in two
    if ((held.replace(/```[\s\S]*?(?:```|$)|`[^`\n]*`/g, "").split("$$").length - 1) % 2) continue;
    add(held);
    held = "";
  }
  add(held);
  return out;
}

class Drawn extends WidgetType {
  constructor(readonly source: string, readonly browse: (url: string) => void) { super(); }
  eq(other: Drawn) { return other.source === this.source; }
  toDOM(view: EditorView) {
    const el = document.createElement("div");
    el.className = "md-block msg ai";
    el.innerHTML = render(this.source);
    decorate(el, { preview: () => {} });
    // a picture from another server is asked for only when you click it (see md.ts)
    el.querySelectorAll<HTMLImageElement>("img[data-src]").forEach((img) => { img.alt ||= "picture"; img.title = "Click to load"; });
    el.addEventListener("mousedown", (e) => {
      const target = e.target as HTMLElement;
      if (target.closest("button, summary, input")) return;
      e.preventDefault();
      const img = target.closest<HTMLImageElement>("img[data-src]");
      if (img) { img.src = img.dataset.src!; img.removeAttribute("data-src"); return; }
      const link = target.closest("a");
      if (link) return;
      view.dispatch({ selection: { anchor: view.posAtDOM(el) } });
      view.focus();
    });
    el.addEventListener("click", (e) => {
      const link = (e.target as HTMLElement).closest("a");
      if (!link) return;
      e.preventDefault();
      const url = link.getAttribute("href") ?? "";
      if (/^https?:\/\//i.test(url)) this.browse(url);
    });
    // pictures and diagrams change the height after they are drawn
    el.addEventListener("load", () => view.requestMeasure(), true);
    return el;
  }
  ignoreEvent() { return true; }
}

const focus = StateEffect.define<boolean>();

export function live(browse: (url: string) => void): Extension {
  type Value = { blocks: Block[]; focused: boolean; marks: DecorationSet };
  const draw = (state: EditorState, blocks: Block[], focused: boolean): Value => {
    const marks: Range<Decoration>[] = [];
    for (const b of blocks) {
      // widgets cover whole lines; the block holding the cursor or selection stays as source
      const from = state.doc.lineAt(b.from).from, to = state.doc.lineAt(b.to).to;
      if (focused && state.selection.ranges.some((r) => r.from <= to && r.to >= from)) continue;
      if (marks.length && from <= marks[marks.length - 1].to) continue;
      marks.push(Decoration.replace({ widget: new Drawn(b.source, browse), block: true }).range(from, to));
    }
    return { blocks, focused, marks: Decoration.set(marks) };
  };
  const field = StateField.define<Value>({
    create: (state) => draw(state, spans(state.doc.toString()), false),
    update(value, tr) {
      const focused = tr.effects.reduce((on, e) => (e.is(focus) ? e.value : on), value.focused);
      if (!tr.docChanged && !tr.selection && focused === value.focused) return value;
      return draw(tr.state, tr.docChanged ? spans(tr.state.doc.toString()) : value.blocks, focused);
    },
    provide: (f) => EditorView.decorations.from(f, (v) => v.marks),
  });
  // up and down step into a drawn block instead of jumping over it
  const step = (by: 1 | -1) => (view: EditorView) => {
    const { doc, selection } = view.state;
    const line = doc.lineAt(selection.main.head), next = line.number + by;
    if (!selection.main.empty || next < 1 || next > doc.lines) return false;
    const target = doc.line(next);
    let hidden = false;
    view.state.field(field).marks.between(target.from, target.to, () => { hidden = true; });
    if (!hidden) return false;
    view.dispatch({ selection: { anchor: Math.min(target.from + selection.main.head - line.from, target.to) }, scrollIntoView: true });
    return true;
  };
  return [
    field,
    EditorView.focusChangeEffect.of((_, focused) => focus.of(focused)),
    keymap.of([{ key: "ArrowDown", run: step(1) }, { key: "ArrowUp", run: step(-1) }]),
    EditorView.editorAttributes.of({ class: "cm-live" }),
  ];
}
