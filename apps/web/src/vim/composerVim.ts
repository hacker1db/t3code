/**
 * Adapter between the pure vim engine and the composer's ProseMirror editor. The editor's
 * document is flattened to text (one line per text block, one U+FFFC per chip) so the engine
 * can work on offsets; edits map back to ProseMirror positions and go through its undo history.
 */
import type { Node as ProseMirrorNode } from "@tiptap/pm/model";
import { closeHistory, redo, undo } from "@tiptap/pm/history";
import {
  type EditorState,
  Plugin,
  PluginKey,
  Selection,
  TextSelection,
  type Transaction,
} from "@tiptap/pm/state";
import { Decoration, DecorationSet, type EditorView } from "@tiptap/pm/view";
import {
  type VimBuffer,
  type VimEffect,
  type VimMode,
  type VimRegister,
  type VimState,
  createVimState,
  handleVimKey,
  resetVimState,
  vimPasteEffects,
} from "./vimEngine";
import { clampNormal, lineEnd, lineStart } from "./vimText";

interface FlatBlock {
  readonly textStart: number;
  readonly pmStart: number;
  readonly length: number;
}

interface FlatDoc {
  readonly text: string;
  readonly blocks: ReadonlyArray<FlatBlock>;
}

const CHIP = "￼";

/** One line per text block; each inline node keeps its ProseMirror size so offsets map 1:1 inside a block. */
function flattenComposerDoc(doc: ProseMirrorNode): FlatDoc {
  const blocks: FlatBlock[] = [];
  let text = "";
  doc.descendants((node, pos) => {
    if (node.isTextblock) {
      let line = "";
      node.forEach((child) => {
        if (child.isText) line += child.text ?? "";
        else if (child.type.name === "hardBreak") line += "\n";
        else line += CHIP.repeat(child.nodeSize);
      });
      if (blocks.length > 0) text += "\n";
      blocks.push({ textStart: text.length, pmStart: pos + 1, length: line.length });
      text += line;
      return false;
    }
    if (node.isBlock && node.isLeaf) {
      if (blocks.length > 0) text += "\n";
      blocks.push({ textStart: text.length, pmStart: pos, length: node.nodeSize });
      text += CHIP.repeat(node.nodeSize);
      return false;
    }
    return true;
  });
  return { text, blocks };
}

function flatOffsetToPos(flat: FlatDoc, offset: number): number {
  let block = flat.blocks[0];
  if (!block) return 1;
  for (const candidate of flat.blocks) {
    if (candidate.textStart > offset) break;
    block = candidate;
  }
  return block.pmStart + Math.max(0, Math.min(block.length, offset - block.textStart));
}

function posToFlatOffset(flat: FlatDoc, pos: number): number {
  let best = 0;
  for (const block of flat.blocks) {
    if (pos < block.pmStart) break;
    best = block.textStart + Math.min(block.length, pos - block.pmStart);
  }
  return best;
}

function insertFlatText(tr: Transaction, at: number, text: string): number {
  let pos = at;
  const parts = text.split("\n");
  parts.forEach((part, index) => {
    if (part) {
      tr.insertText(part, pos);
      pos += part.length;
    }
    if (index < parts.length - 1) {
      const $pos = tr.doc.resolve(pos);
      if ($pos.parent.type.spec.code) {
        tr.insertText("\n", pos);
        pos += 1;
      } else {
        tr.split(pos);
        pos += 2;
      }
    }
  });
  return pos;
}

function setCursor(tr: Transaction, pos: number, linewise = false): void {
  const bounded = Math.max(0, Math.min(pos, tr.doc.content.size));
  const $pos = tr.doc.resolve(bounded);
  tr.setSelection(
    $pos.parent.inlineContent
      ? TextSelection.create(tr.doc, bounded)
      : Selection.near($pos, linewise ? 1 : -1),
  );
}

/** Applies replace, cursor and visual effects as one undoable transaction. */
function applyEffects(view: EditorView, effects: ReadonlyArray<VimEffect>): void {
  const edits = effects.filter(
    (effect) => effect.type === "replace" || effect.type === "cursor" || effect.type === "visual",
  );
  if (edits.length === 0) return;
  const tr = view.state.tr;
  const changes = edits.some((effect) => effect.type === "replace");
  if (changes) closeHistory(tr);
  for (const effect of edits) {
    const flat = flattenComposerDoc(tr.doc);
    if (effect.type === "replace") {
      const from = flatOffsetToPos(flat, effect.from);
      const to = flatOffsetToPos(flat, effect.to);
      if (to > from) tr.delete(from, to);
      const end = insertFlatText(tr, from, effect.text);
      setCursor(tr, end);
    } else if (effect.type === "cursor") {
      setCursor(tr, flatOffsetToPos(flat, effect.offset));
    } else if (effect.type === "visual") {
      const low = Math.min(effect.anchor, effect.head);
      const high = Math.max(effect.anchor, effect.head);
      const from = effect.linewise ? lineStart(flat.text, low) : low;
      const to = effect.linewise ? lineEnd(flat.text, high) : Math.min(flat.text.length, high + 1);
      const anchor = flatOffsetToPos(flat, effect.head < effect.anchor ? to : from);
      const head = flatOffsetToPos(flat, effect.head < effect.anchor ? from : to);
      tr.setSelection(TextSelection.create(tr.doc, anchor, head));
    }
  }
  tr.setMeta(vimPluginKey, { edit: true });
  if (changes) closeHistory(tr);
  view.dispatch(tr.scrollIntoView());
}

/** Clipboard text for a yanked flat range, with chips written as their source text. */
function clipboardText(doc: ProseMirrorNode, from: number, to: number): string {
  return doc.textBetween(from, to, "\n", (leaf) => {
    if (leaf.type.name === "hardBreak") return "\n";
    const source = (leaf.attrs as Record<string, unknown>).source;
    return typeof source === "string" ? source : leaf.textContent;
  });
}

/** Esc already means something here: close a slash or mention menu, or cancel a held send. */
function composerOwnsEscape(view: EditorView): boolean {
  return (
    view.dom.hasAttribute("aria-controls") ||
    view.dom.closest('[data-composer-send-held="true"]') !== null ||
    document.querySelector('[data-composer-command-drawer="true"]') !== null
  );
}

function keyFromEvent(event: KeyboardEvent): string | null {
  if (event.metaKey || event.altKey) return null;
  if (event.ctrlKey) {
    if (event.key === "r") return "<C-r>";
    if (event.key === "[") return "<Esc>";
    return null;
  }
  if (event.key === "Escape") return "<Esc>";
  if (event.key === "Backspace") return "<BS>";
  return event.key.length === 1 ? event.key : null;
}

interface VimPluginState {
  readonly mode: VimMode;
}

const vimPluginKey = new PluginKey<VimPluginState>("composer-vim");

export interface ComposerVimController {
  readonly plugin: Plugin<VimPluginState>;
  readonly getMode: () => VimMode;
  readonly subscribe: (listener: () => void) => () => void;
  /** Back to insert mode with nothing pending, as when the plugin is (re)installed. */
  readonly reset: () => void;
}

export function createComposerVimController(): ComposerVimController {
  let state: VimState = createVimState();
  let lastClipboardWrite: string | null = null;
  const listeners = new Set<() => void>();
  let mode: VimMode = state.mode;

  const publish = (view: EditorView | null) => {
    if (state.mode === mode) return;
    mode = state.mode;
    if (view && !view.isDestroyed) {
      view.dispatch(view.state.tr.setMeta(vimPluginKey, { mode }).setMeta("addToHistory", false));
    }
    for (const listener of listeners) listener();
  };

  const readBuffer = (view: EditorView): VimBuffer => {
    const flat = flattenComposerDoc(view.state.doc);
    if (state.mode === "visual" || state.mode === "visual-line") {
      return { text: flat.text, cursor: state.visualHead };
    }
    return { text: flat.text, cursor: posToFlatOffset(flat, view.state.selection.head) };
  };

  const writeClipboard = (text: string) => {
    lastClipboardWrite = text;
    void navigator.clipboard?.writeText(text).catch(() => undefined);
  };

  const paste = async (view: EditorView, effect: Extract<VimEffect, { type: "paste" }>) => {
    let register: VimRegister | null = state.register;
    try {
      const clip = await navigator.clipboard?.readText();
      // Text copied elsewhere since the last yank wins over the internal register.
      if (clip && clip !== lastClipboardWrite) {
        const linewise = clip.endsWith("\n");
        register = { text: linewise ? clip.slice(0, -1) : clip, linewise };
      }
    } catch {
      // Without clipboard access, p uses the internal register.
    }
    if (!register || view.isDestroyed) return;
    const buffer = readBuffer(view);
    applyEffects(
      view,
      vimPasteEffects(
        { text: buffer.text, cursor: clampNormal(buffer.text, buffer.cursor) },
        register,
        effect.before,
        effect.count,
        effect.replace,
      ),
    );
  };

  const run = (view: EditorView, key: string): boolean => {
    const result = handleVimKey(state, readBuffer(view), key);
    state = result.state;
    if (!result.handled) return false;
    for (const effect of result.effects) {
      if (effect.type === "yank") {
        const flat = flattenComposerDoc(view.state.doc);
        const text = clipboardText(
          view.state.doc,
          flatOffsetToPos(flat, effect.from),
          flatOffsetToPos(flat, effect.to),
        );
        state = { ...state, register: { text, linewise: effect.linewise } };
        writeClipboard(effect.linewise ? `${text}\n` : text);
      }
    }
    // Yanks come first, so a delete's register is set before its edit lands.
    applyEffects(view, result.effects);
    for (const effect of result.effects) {
      if (effect.type === "undo" || effect.type === "redo") {
        for (let step = 0; step < effect.count; step += 1) {
          if (!(effect.type === "undo" ? undo : redo)(view.state, view.dispatch)) break;
        }
        if (state.mode === "normal") {
          const buffer = readBuffer(view);
          applyEffects(view, [{ type: "cursor", offset: clampNormal(buffer.text, buffer.cursor) }]);
        }
      } else if (effect.type === "paste") {
        void paste(view, effect);
      }
    }
    publish(view);
    return true;
  };

  const plugin = new Plugin<VimPluginState>({
    key: vimPluginKey,
    state: {
      init: () => ({ mode: state.mode }),
      apply: (tr, previous, _oldState, newState) => {
        const meta = tr.getMeta(vimPluginKey) as { mode?: VimMode; edit?: boolean } | undefined;
        if (meta?.mode) return { mode: meta.mode };
        // A send or a draft switch empties the composer: start the next prompt in insert mode.
        if (
          tr.docChanged &&
          !meta?.edit &&
          previous.mode !== "insert" &&
          newState.doc.textContent.length === 0 &&
          newState.doc.childCount <= 1
        ) {
          state = resetVimState(state);
          mode = state.mode;
          queueMicrotask(() => {
            for (const listener of listeners) listener();
          });
          return { mode: "insert" };
        }
        return previous;
      },
    },
    props: {
      attributes: (editorState): Record<string, string> => {
        const current = vimPluginKey.getState(editorState)?.mode ?? "insert";
        return current === "insert"
          ? { "data-vim-mode": current }
          : { "data-vim-mode": current, class: "caret-transparent" };
      },
      decorations: (editorState) => normalCursorDecorations(editorState),
      handleDOMEvents: {
        keydown: (view, event) => {
          if (event.defaultPrevented || event.isComposing || event.keyCode === 229) return false;
          const key = keyFromEvent(event);
          if (key === null) return false;
          if (state.mode === "insert" && key !== "<Esc>") return false;
          if (key === "<Esc>" && state.pending.length === 0 && composerOwnsEscape(view)) {
            return false;
          }
          if (!run(view, key)) return false;
          event.preventDefault();
          event.stopPropagation();
          return true;
        },
        blur: () => {
          if (state.pending.length > 0) state = { ...state, pending: [] };
          return false;
        },
      },
    },
  });

  return {
    plugin,
    getMode: () => mode,
    reset: () => {
      state = resetVimState(state);
      if (mode !== state.mode) {
        mode = state.mode;
        for (const listener of listeners) listener();
      }
    },
    subscribe: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
}

const BLOCK_CURSOR_CLASS = "rounded-[1px] bg-foreground/70 text-background";

function normalCursorDecorations(editorState: EditorState): DecorationSet | null {
  if (vimPluginKey.getState(editorState)?.mode !== "normal") return null;
  const { selection, doc } = editorState;
  const $head = doc.resolve(selection.head);
  if (!$head.parent.inlineContent) return null;
  if ($head.pos < $head.end()) {
    return DecorationSet.create(doc, [
      Decoration.inline($head.pos, $head.pos + 1, { class: BLOCK_CURSOR_CLASS }),
    ]);
  }
  return DecorationSet.create(doc, [
    Decoration.widget(
      $head.pos,
      () => {
        const span = document.createElement("span");
        span.className = `${BLOCK_CURSOR_CLASS} inline-block w-[0.55em] align-text-bottom h-[1.2em]`;
        span.setAttribute("aria-hidden", "true");
        return span;
      },
      { side: 1, key: "vim-cursor", ignoreSelection: true },
    ),
  ]);
}
