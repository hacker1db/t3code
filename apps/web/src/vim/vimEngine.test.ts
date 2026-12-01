import { describe, expect, it } from "vite-plus/test";
import {
  type VimBuffer,
  type VimEffect,
  type VimState,
  applyVimEffects,
  createVimState,
  handleVimKey,
  vimPasteEffects,
} from "./vimEngine";

/** Splits `ab|c` into text and cursor. */
function parse(marked: string): VimBuffer {
  const cursor = marked.indexOf("|");
  return { text: marked.replace("|", ""), cursor };
}

function show(buffer: VimBuffer): string {
  return `${buffer.text.slice(0, buffer.cursor)}|${buffer.text.slice(buffer.cursor)}`;
}

/** Keys like `dw` or `3j`; `<Esc>`, `<C-r>` and `<BS>` are single keys. Typed text in insert mode is inserted. */
function splitKeys(keys: string): string[] {
  return keys.match(/<[^>]+>|./gsu) ?? [];
}

interface Session {
  state: VimState;
  buffer: VimBuffer;
  undo: VimBuffer[];
  redo: VimBuffer[];
  clipboard: string | null;
}

function start(marked: string, mode: VimState["mode"] = "normal"): Session {
  return {
    state: { ...createVimState(), mode },
    buffer: parse(marked),
    undo: [],
    redo: [],
    clipboard: null,
  };
}

function press(session: Session, keys: string): Session {
  let { state, buffer, clipboard } = session;
  const undo = [...session.undo];
  const redo = [...session.redo];
  for (const key of splitKeys(keys)) {
    const result = handleVimKey(state, buffer, key);
    state = result.state;
    if (!result.handled) {
      if (state.mode === "insert" && key.length === 1) {
        buffer = applyVimEffects(buffer, [
          { type: "replace", from: buffer.cursor, to: buffer.cursor, text: key },
        ]);
      }
      continue;
    }
    const resolved: VimEffect[] = [];
    for (const effect of result.effects) {
      if (effect.type === "paste") {
        if (state.register) {
          resolved.push(
            ...vimPasteEffects(buffer, state.register, effect.before, effect.count, effect.replace),
          );
        }
      } else if (effect.type === "undo") {
        const previous = undo.pop();
        if (previous) {
          redo.push(buffer);
          buffer = previous;
        }
      } else if (effect.type === "redo") {
        const next = redo.pop();
        if (next) {
          undo.push(buffer);
          buffer = next;
        }
      } else {
        if (effect.type === "yank") clipboard = effect.text;
        resolved.push(effect);
      }
    }
    if (resolved.some((effect) => effect.type === "replace")) {
      undo.push(buffer);
      redo.length = 0;
    }
    buffer = applyVimEffects(buffer, resolved);
  }
  return { state, buffer, undo, redo, clipboard };
}

function run(marked: string, keys: string, mode: VimState["mode"] = "normal"): string {
  return show(press(start(marked, mode), keys).buffer);
}

describe("vim engine motions", () => {
  it.each([
    ["|hello world", "w", "hello |world"],
    ["|hello world", "e", "hell|o world"],
    ["hello |world", "b", "|hello world"],
    ["|foo.bar baz", "w", "foo|.bar baz"],
    ["|foo.bar baz", "W", "foo.bar |baz"],
    ["|foo.bar baz", "E", "foo.ba|r baz"],
    ["|one two three", "2w", "one two |three"],
    ["ab|cdef", "$", "abcde|f"],
    ["  ab|cd", "^", "  |abcd"],
    ["  ab|cd", "0", "|  abcd"],
    ["|abcabc", "fc", "ab|cabc"],
    ["|abcabc", "tc", "a|bcabc"],
    ["|abcabc", "fc;", "abcab|c"],
    ["abcab|c", "Fa", "abc|abc"],
    ["|abcabc", "2fc", "abcab|c"],
    ["abc|d", "h", "ab|cd"],
    ["ab|cd", "l", "abc|d"],
    ["abc|d", "l", "abc|d"],
  ])("%s + %s", (marked, keys, expected) => {
    expect(run(marked, keys)).toBe(expected);
  });

  it("moves between lines with j/k and keeps the goal column", () => {
    expect(run("ab|cd\nx\nefgh", "j")).toBe("abcd\n|x\nefgh");
    expect(run("ab|cd\nx\nefgh", "jj")).toBe("abcd\nx\nef|gh");
    expect(run("abcd\nx\nef|gh", "kk")).toBe("ab|cd\nx\nefgh");
    expect(run("a|b\ncd\nef", "G")).toBe("ab\ncd\n|ef");
    expect(run("ab\ncd\ne|f", "gg")).toBe("|ab\ncd\nef");
    expect(run("ab\ncd\ne|f", "2G")).toBe("ab\n|cd\nef");
  });

  it("w crosses lines and stops on empty lines", () => {
    expect(run("|ab\n\ncd", "w")).toBe("ab\n|\ncd");
    expect(run("ab\n|\ncd", "w")).toBe("ab\n\n|cd");
  });
});

describe("vim engine operators", () => {
  it.each([
    ["|hello world", "dw", "|world"],
    ["hello |world", "dw", "hello| "],
    ["|one two three", "d2w", "|three"],
    ["|one two three", "2dw", "|three"],
    ["|hello world", "de", "| world"],
    ["hello |world", "db", "|world"],
    ["ab|cdef", "d$", "a|b"],
    ["ab|cdef", "D", "a|b"],
    ["ab|cdef", "x", "ab|def"],
    ["ab|cdef", "3x", "ab|f"],
    ["ab|cdef", "X", "a|cdef"],
    ["ab|cd", "rx", "ab|xd"],
    ["ab|cd", "2rx", "abx|x"],
    ["ab|cd", "~", "abC|d"],
    ["f(a, |b)", "di(", "f(|)"],
    ["f(a, |b)", "da(", "|f"],
    ['say "hi |there" now', 'di"', 'say "|" now'],
    ['say "hi |there" now', 'da"', "say |now"],
    ["one |two three", "diw", "one | three"],
    ["one |two three", "daw", "one |three"],
    ["|abcabc", "dtc", "|cabc"],
    ["|abcabc", "dfc", "|abc"],
  ])("%s + %s", (marked, keys, expected) => {
    expect(run(marked, keys)).toBe(expected);
  });

  it("deletes lines with dd and counts", () => {
    expect(run("a\nb|b\nc", "dd")).toBe("a\n|c");
    expect(run("a\nbb\n|c", "dd")).toBe("a\n|bb");
    expect(run("|a\nb\nc", "2dd")).toBe("|c");
    expect(run("|a", "dd")).toBe("|");
    expect(run("|a\nb\nc", "dj")).toBe("|c");
    expect(run("a\nb\n|c", "dk")).toBe("|a");
  });

  it("changes text and returns to insert mode", () => {
    const session = press(start("|hello world"), "cwbye<Esc>");
    expect(show(session.buffer)).toBe("by|e world");
    expect(session.state.mode).toBe("normal");
    expect(run("  ab|c\nd", "ccx<Esc>")).toBe("|x\nd");
    expect(run("ab|cd", "Cz<Esc>")).toBe("ab|z");
    expect(run("ab|cd", "sZ<Esc>")).toBe("ab|Zd");
    expect(run('a "x|y" b', 'ci"q<Esc>')).toBe('a "|q" b');
  });

  it("yanks and pastes charwise and linewise", () => {
    expect(run("|hello world", "yw$p")).toBe("hello worldhello| ");
    expect(run("|hello world", "ywP")).toBe("hello| hello world");
    expect(run("|one\ntwo", "yyjp")).toBe("one\ntwo\n|one");
    expect(run("one\n|two", "yykP")).toBe("|two\none\ntwo");
    expect(run("|one\ntwo", "ddp")).toBe("two\n|one");
    expect(run("|ab", "xp")).toBe("b|a");
    const session = press(start("|hello world"), "yiw");
    expect(session.clipboard).toBe("hello");
    expect(session.state.register).toEqual({ text: "hello", linewise: false });
  });

  it("joins lines", () => {
    expect(run("|one\n  two\nthree", "J")).toBe("one| two\nthree");
    expect(run("|one\ntwo\nthree", "3J")).toBe("one two| three");
    expect(run("|one\n\nthree", "J")).toBe("on|e\nthree");
  });

  it("indents and outdents lines", () => {
    expect(run("|a\nb", ">j")).toBe("  |a\n  b");
    expect(run("  |a\nb", "<<")).toBe("|a\nb");
  });
});

describe("vim engine modes", () => {
  it("starts in insert mode and leaves the key to the editor", () => {
    const state = createVimState();
    expect(state.mode).toBe("insert");
    expect(handleVimKey(state, parse("|"), "j").handled).toBe(false);
  });

  it("Esc from insert moves the cursor back one", () => {
    const session = press(start("abc|", "insert"), "<Esc>");
    expect(show(session.buffer)).toBe("ab|c");
    expect(session.state.mode).toBe("normal");
  });

  it("passes a lone Esc in normal mode to the app but swallows one that cancels a pending key", () => {
    const normal = { ...createVimState(), mode: "normal" as const };
    expect(handleVimKey(normal, parse("|a"), "<Esc>").handled).toBe(false);
    const pending = handleVimKey(normal, parse("|a"), "d").state;
    const cancelled = handleVimKey(pending, parse("|a"), "<Esc>");
    expect(cancelled.handled).toBe(true);
    expect(cancelled.state.pending).toEqual([]);
  });

  it.each([
    ["ab|c", "i", "ab|c"],
    ["ab|c", "a", "abc|"],
    ["  ab|c", "I", "  |abc"],
    ["ab|c", "A", "abc|"],
    ["ab|c\nd", "o", "abc\n|\nd"],
    ["ab|c\nd", "O", "|\nabc\nd"],
  ])("%s + %s enters insert at the right place", (marked, keys, expected) => {
    const session = press(start(marked), keys);
    expect(session.state.mode).toBe("insert");
    expect(show(session.buffer)).toBe(expected);
  });

  it("swallows unknown keys in normal mode", () => {
    const result = handleVimKey({ ...createVimState(), mode: "normal" }, parse("|a"), "Q");
    expect(result.handled).toBe(true);
    expect(result.effects).toEqual([]);
  });
});

describe("vim engine visual mode", () => {
  it("deletes, changes and yanks a charwise selection", () => {
    expect(run("|hello world", "vlld")).toBe("|lo world");
    expect(run("|hello world", "veyP")).toBe("hell|ohello world");
    expect(run("|hello world", "vecbye<Esc>")).toBe("by|e world");
    expect(run("|hello world", "viwd")).toBe("| world");
  });

  it("works linewise", () => {
    expect(run("|a\nb\nc", "Vjd")).toBe("|c");
    expect(run("a\n|b\nc", "Vy")).toBe("a\n|b\nc");
    expect(press(start("a\n|b\nc"), "Vy").state.register).toEqual({ text: "b", linewise: true });
    expect(run("|a\nb", "Vj>")).toBe("  |a\n  b");
  });

  it("Esc and v leave visual mode", () => {
    expect(press(start("|abc"), "vl<Esc>").state.mode).toBe("normal");
    expect(press(start("|abc"), "vlv").state.mode).toBe("normal");
    expect(press(start("|abc"), "vV").state.mode).toBe("visual-line");
  });
});

describe("vim engine undo and repeat", () => {
  it("asks the adapter to undo and redo", () => {
    const session = press(start("|hello world"), "dw");
    expect(show(session.buffer)).toBe("|world");
    const undone = press(session, "u");
    expect(undone.buffer.text).toBe("hello world");
    expect(press(undone, "<C-r>").buffer.text).toBe("world");
  });

  it("repeats the last change with .", () => {
    expect(run("|a b c d", "dw.")).toBe("|c d");
    expect(run("|a\nb\nc", "dd.")).toBe("|c");
    expect(run("|ab ab", "cwxy<Esc>w.")).toBe("xy x|y");
    expect(run("|a\nb", "Ax<Esc>j.")).toBe("ax\nb|x");
    expect(run("|abc", "x..")).toBe("|");
  });

  it("does not repeat motions or yanks", () => {
    expect(run("|a b c", "dwwyw.")).toBe("b| ");
  });
});

describe("vim engine composite smoke", () => {
  it("type, Esc, dw, u, i", () => {
    let session = start("|", "insert");
    session = press(session, "hello world<Esc>");
    expect(show(session.buffer)).toBe("hello worl|d");
    session = press(session, "0dw");
    expect(show(session.buffer)).toBe("|world");
    session = press(session, "u");
    expect(session.buffer.text).toBe("hello world");
    session = press(session, "i");
    expect(session.state.mode).toBe("insert");
  });
});
