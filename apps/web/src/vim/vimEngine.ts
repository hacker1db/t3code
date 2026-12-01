/**
 * A small vim engine for the composer. It is pure: it reads a flat text buffer and a cursor and
 * returns effects for an adapter to apply, so it knows nothing about the DOM or ProseMirror.
 *
 * Effects apply in order; each `replace` offset refers to the text left by the effects before it.
 * Keys are single characters, or `<Esc>`, `<BS>` and `<C-r>`.
 */
import {
  type FindKind,
  type VimRange,
  bracketObject,
  clampNormal,
  findInLine,
  firstNonBlank,
  isBracketObjectKey,
  lineCount,
  lineEnd,
  lineIndexAt,
  lineStart,
  lineStartOfIndex,
  nextWordStart,
  prevWordStart,
  quoteObject,
  wordEnd,
  wordObject,
} from "./vimText";

export type VimMode = "insert" | "normal" | "visual" | "visual-line";

export interface VimRegister {
  readonly text: string;
  readonly linewise: boolean;
}

interface VimRepeat {
  readonly keys: ReadonlyArray<string>;
  /** Text typed in the insert mode the change entered, or null when it entered none. */
  readonly inserted: string | null;
}

export interface VimState {
  readonly mode: VimMode;
  readonly pending: ReadonlyArray<string>;
  readonly register: VimRegister | null;
  readonly lastFind: { readonly kind: FindKind; readonly char: string } | null;
  /** Column j/k aim for; Infinity after `$`. */
  readonly goalColumn: number | null;
  readonly visualAnchor: number;
  readonly visualHead: number;
  readonly lastChange: VimRepeat | null;
  readonly insertRecord: {
    readonly keys: ReadonlyArray<string>;
    readonly textBefore: string;
    readonly start: number;
  } | null;
}

export interface VimBuffer {
  readonly text: string;
  readonly cursor: number;
}

export type VimEffect =
  | { readonly type: "replace"; readonly from: number; readonly to: number; readonly text: string }
  | { readonly type: "cursor"; readonly offset: number }
  | {
      readonly type: "visual";
      readonly anchor: number;
      readonly head: number;
      readonly linewise: boolean;
    }
  | {
      readonly type: "yank";
      readonly from: number;
      readonly to: number;
      readonly linewise: boolean;
      readonly text: string;
    }
  | {
      readonly type: "paste";
      readonly before: boolean;
      readonly count: number;
      /** Visual paste replaces this range first. */
      readonly replace: VimRange | null;
    }
  | { readonly type: "undo"; readonly count: number }
  | { readonly type: "redo"; readonly count: number };

export interface VimResult {
  readonly state: VimState;
  readonly effects: ReadonlyArray<VimEffect>;
  /** False when the key belongs to the app or the editor (insert typing, Esc in normal mode). */
  readonly handled: boolean;
}

export function createVimState(): VimState {
  return {
    mode: "insert",
    pending: [],
    register: null,
    lastFind: null,
    goalColumn: null,
    visualAnchor: 0,
    visualHead: 0,
    lastChange: null,
    insertRecord: null,
  };
}

type Operator = "d" | "c" | "y" | ">" | "<";

interface Motion {
  readonly key: string;
  readonly arg?: string;
}

type OperatorTarget =
  | { readonly type: "motion"; readonly motion: Motion; readonly count: number | null }
  | { readonly type: "object"; readonly around: boolean; readonly key: string }
  | { readonly type: "line"; readonly count: number | null };

type NormalCommand =
  | { readonly kind: "motion"; readonly count: number | null; readonly motion: Motion }
  | {
      readonly kind: "operator";
      readonly count: number | null;
      readonly operator: Operator;
      readonly target: OperatorTarget;
    }
  | {
      readonly kind: "simple";
      readonly count: number | null;
      readonly key: string;
      readonly arg?: string;
    };

type Parsed<T> =
  | { readonly status: "incomplete" }
  | { readonly status: "invalid" }
  | { readonly status: "ok"; readonly value: T; readonly next: number };

const SIMPLE_MOTIONS = new Set([
  "h",
  "j",
  "k",
  "l",
  "w",
  "b",
  "e",
  "W",
  "B",
  "E",
  "0",
  "^",
  "$",
  "G",
  ";",
  ",",
  "<BS>",
  " ",
]);
const FIND_MOTIONS = new Set(["f", "t", "F", "T"]);
const OPERATORS = new Set<string>(["d", "c", "y", ">", "<"]);
const SIMPLE_COMMANDS = new Set([
  "i",
  "a",
  "I",
  "A",
  "o",
  "O",
  "x",
  "X",
  "D",
  "C",
  "s",
  "S",
  "Y",
  "J",
  "p",
  "P",
  "u",
  "<C-r>",
  "v",
  "V",
  "~",
  ".",
]);
const OBJECT_KEYS = new Set(["w", "W", '"', "'", "`"]);

function parseCount(
  keys: ReadonlyArray<string>,
  start: number,
): { count: number | null; next: number } {
  let index = start;
  let digits = "";
  while (index < keys.length) {
    const key = keys[index]!;
    if (!/^[0-9]$/.test(key) || (key === "0" && digits === "")) break;
    digits += key;
    index += 1;
  }
  return { count: digits === "" ? null : Number(digits), next: index };
}

function parseMotion(keys: ReadonlyArray<string>, start: number): Parsed<Motion> {
  const key = keys[start];
  if (key === undefined) return { status: "incomplete" };
  if (SIMPLE_MOTIONS.has(key)) return { status: "ok", value: { key }, next: start + 1 };
  if (key === "g") {
    const second = keys[start + 1];
    if (second === undefined) return { status: "incomplete" };
    return second === "g"
      ? { status: "ok", value: { key: "gg" }, next: start + 2 }
      : { status: "invalid" };
  }
  if (FIND_MOTIONS.has(key)) {
    const arg = keys[start + 1];
    if (arg === undefined) return { status: "incomplete" };
    return arg.length === 1
      ? { status: "ok", value: { key, arg }, next: start + 2 }
      : { status: "invalid" };
  }
  return { status: "invalid" };
}

function parseObject(
  keys: ReadonlyArray<string>,
  start: number,
): Parsed<{ around: boolean; key: string }> {
  const prefix = keys[start];
  if (prefix !== "i" && prefix !== "a") return { status: "invalid" };
  const key = keys[start + 1];
  if (key === undefined) return { status: "incomplete" };
  if (!OBJECT_KEYS.has(key) && !isBracketObjectKey(key)) return { status: "invalid" };
  return { status: "ok", value: { around: prefix === "a", key }, next: start + 2 };
}

function multiplyCounts(a: number | null, b: number | null): number | null {
  return a === null && b === null ? null : (a ?? 1) * (b ?? 1);
}

function parseNormal(keys: ReadonlyArray<string>): Parsed<NormalCommand> {
  const { count, next } = parseCount(keys, 0);
  const key = keys[next];
  if (key === undefined) return { status: "incomplete" };
  if (OPERATORS.has(key)) {
    const operator = key as Operator;
    const inner = parseCount(keys, next + 1);
    const targetKey = keys[inner.next];
    if (targetKey === undefined) return { status: "incomplete" };
    const total = multiplyCounts(count, inner.count);
    if (targetKey === key) {
      return {
        status: "ok",
        value: { kind: "operator", count: null, operator, target: { type: "line", count: total } },
        next: inner.next + 1,
      };
    }
    if (targetKey === "i" || targetKey === "a") {
      const object = parseObject(keys, inner.next);
      if (object.status !== "ok") return object;
      return {
        status: "ok",
        value: {
          kind: "operator",
          count: null,
          operator,
          target: { type: "object", ...object.value },
        },
        next: object.next,
      };
    }
    const motion = parseMotion(keys, inner.next);
    if (motion.status !== "ok") return motion;
    return {
      status: "ok",
      value: {
        kind: "operator",
        count: null,
        operator,
        target: { type: "motion", motion: motion.value, count: total },
      },
      next: motion.next,
    };
  }
  if (key === "r") {
    const arg = keys[next + 1];
    if (arg === undefined) return { status: "incomplete" };
    return arg.length === 1
      ? { status: "ok", value: { kind: "simple", count, key, arg }, next: next + 2 }
      : { status: "invalid" };
  }
  if (SIMPLE_COMMANDS.has(key)) {
    return { status: "ok", value: { kind: "simple", count, key }, next: next + 1 };
  }
  const motion = parseMotion(keys, next);
  if (motion.status !== "ok") return motion;
  return {
    status: "ok",
    value: { kind: "motion", count, motion: motion.value },
    next: motion.next,
  };
}

interface MotionTarget {
  readonly pos: number;
  readonly linewise: boolean;
  readonly inclusive: boolean;
  readonly goalColumn: number | null;
  readonly lastFind?: VimState["lastFind"];
}

function resolveMotion(
  text: string,
  cursor: number,
  motion: Motion,
  count: number | null,
  state: VimState,
  forOperator: boolean,
): MotionTarget | null {
  const times = count ?? 1;
  const start = lineStart(text, cursor);
  const end = lineEnd(text, cursor);
  const plain = (pos: number, inclusive = false): MotionTarget => ({
    pos,
    linewise: false,
    inclusive,
    goalColumn: null,
  });
  switch (motion.key) {
    case "h":
    case "<BS>":
      return plain(Math.max(start, cursor - times));
    case "l":
    case " ":
      return plain(
        forOperator
          ? Math.min(end, cursor + times)
          : Math.min(Math.max(start, end - 1), cursor + times),
      );
    case "j":
    case "k": {
      const line = lineIndexAt(text, cursor);
      const lines = lineCount(text);
      const targetLine = Math.max(
        0,
        Math.min(lines - 1, line + (motion.key === "j" ? times : -times)),
      );
      if (targetLine === line) return null;
      const goal = state.goalColumn ?? cursor - start;
      const targetStart = lineStartOfIndex(text, targetLine);
      const targetEnd = lineEnd(text, targetStart);
      const column = Math.min(goal, Math.max(0, targetEnd - targetStart - 1));
      return { pos: targetStart + column, linewise: true, inclusive: false, goalColumn: goal };
    }
    case "w":
    case "W": {
      const big = motion.key === "W";
      let pos = cursor;
      let from = cursor;
      for (let step = 0; step < times; step += 1) {
        from = pos;
        pos = nextWordStart(text, pos, big);
      }
      // `dw` on a line's last word stops at the line end instead of joining the next line.
      if (forOperator && pos > lineEnd(text, from) && pos < text.length) pos = lineEnd(text, from);
      if (forOperator && pos === text.length) pos = text.length;
      return plain(pos);
    }
    case "e":
    case "E": {
      let pos = cursor;
      for (let step = 0; step < times; step += 1) pos = wordEnd(text, pos, motion.key === "E");
      return plain(pos, true);
    }
    case "b":
    case "B": {
      let pos = cursor;
      for (let step = 0; step < times; step += 1)
        pos = prevWordStart(text, pos, motion.key === "B");
      return plain(pos);
    }
    case "0":
      return plain(start);
    case "^":
      return plain(firstNonBlank(text, cursor));
    case "$": {
      const targetLine = Math.min(lineCount(text) - 1, lineIndexAt(text, cursor) + times - 1);
      const targetEnd = lineEnd(text, lineStartOfIndex(text, targetLine));
      return {
        pos: forOperator ? targetEnd : clampNormal(text, targetEnd),
        linewise: false,
        inclusive: false,
        goalColumn: Infinity,
      };
    }
    case "gg":
    case "G": {
      const lines = lineCount(text);
      const targetLine =
        count !== null ? Math.min(lines, count) - 1 : motion.key === "gg" ? 0 : lines - 1;
      return {
        pos: firstNonBlank(text, lineStartOfIndex(text, targetLine)),
        linewise: true,
        inclusive: false,
        goalColumn: null,
      };
    }
    case "f":
    case "t":
    case "F":
    case "T":
    case ";":
    case ",": {
      let find: { kind: FindKind; char: string } | null;
      let repeat = false;
      if (motion.key === ";" || motion.key === ",") {
        if (!state.lastFind) return null;
        repeat = true;
        const kind =
          motion.key === ";"
            ? state.lastFind.kind
            : (REVERSE_FIND[state.lastFind.kind] as FindKind);
        find = { kind, char: state.lastFind.char };
      } else {
        find = { kind: motion.key as FindKind, char: motion.arg ?? "" };
      }
      const pos = findInLine(text, cursor, find.kind, find.char, times, repeat);
      if (pos === null) return null;
      return {
        pos,
        linewise: false,
        inclusive: find.kind === "f" || find.kind === "t",
        goalColumn: null,
        lastFind: repeat ? state.lastFind : { kind: find.kind, char: find.char },
      };
    }
    default:
      return null;
  }
}

const REVERSE_FIND: Readonly<Record<FindKind, FindKind>> = { f: "F", F: "f", t: "T", T: "t" };

function linesRange(text: string, a: number, b: number): VimRange {
  const from = lineStart(text, Math.min(a, b));
  const to = lineEnd(text, Math.max(a, b));
  return { from, to, linewise: true };
}

function textObjectRange(
  text: string,
  cursor: number,
  around: boolean,
  key: string,
): VimRange | null {
  if (key === "w" || key === "W") return wordObject(text, cursor, around, key === "W");
  if (key === '"' || key === "'" || key === "`") return quoteObject(text, cursor, key, around);
  return bracketObject(text, cursor, key, around);
}

/** Applies replace and cursor effects to a buffer, as an adapter would. */
export function applyVimEffects(buffer: VimBuffer, effects: ReadonlyArray<VimEffect>): VimBuffer {
  let { text, cursor } = buffer;
  for (const effect of effects) {
    if (effect.type === "replace") {
      text = text.slice(0, effect.from) + effect.text + text.slice(effect.to);
      cursor = effect.from + effect.text.length;
    } else if (effect.type === "cursor") cursor = effect.offset;
    else if (effect.type === "visual") cursor = effect.head;
  }
  return { text, cursor };
}

function deleteLines(text: string, range: VimRange): { effect: VimEffect; cursorFrom: number } {
  if (range.to < text.length) {
    return {
      effect: { type: "replace", from: range.from, to: range.to + 1, text: "" },
      cursorFrom: range.from,
    };
  }
  if (range.from > 0) {
    return {
      effect: { type: "replace", from: range.from - 1, to: range.to, text: "" },
      cursorFrom: lineStart(text, range.from - 1),
    };
  }
  return { effect: { type: "replace", from: 0, to: range.to, text: "" }, cursorFrom: 0 };
}

interface Outcome {
  readonly effects: VimEffect[];
  readonly state: VimState;
}

function enterInsert(
  state: VimState,
  buffer: VimBuffer,
  effects: VimEffect[],
  keys: ReadonlyArray<string>,
): Outcome {
  const after = applyVimEffects(buffer, effects);
  return {
    effects,
    state: {
      ...state,
      mode: "insert",
      pending: [],
      goalColumn: null,
      insertRecord: { keys, textBefore: after.text, start: after.cursor },
    },
  };
}

function applyOperator(
  operator: Operator,
  range: VimRange,
  buffer: VimBuffer,
  state: VimState,
  keys: ReadonlyArray<string>,
): Outcome {
  const { text } = buffer;
  const yanked = text.slice(range.from, range.to);
  const register: VimRegister = { text: yanked, linewise: range.linewise };
  const yank: VimEffect = { type: "yank", ...range, text: yanked };
  const next = { ...state, pending: [], goalColumn: null };
  switch (operator) {
    case "y": {
      const cursor = range.linewise
        ? lineStart(text, range.from) <= buffer.cursor && buffer.cursor <= range.to
          ? buffer.cursor
          : range.from
        : range.from;
      return {
        effects: [yank, { type: "cursor", offset: clampNormal(text, cursor) }],
        state: { ...next, mode: "normal", register },
      };
    }
    case "d": {
      if (range.linewise) {
        const { effect, cursorFrom } = deleteLines(text, range);
        const after = applyVimEffects(buffer, [effect]).text;
        return {
          effects: [
            yank,
            effect,
            { type: "cursor", offset: firstNonBlank(after, Math.min(cursorFrom, after.length)) },
          ],
          state: { ...next, mode: "normal", register, lastChange: { keys, inserted: null } },
        };
      }
      const effect: VimEffect = { type: "replace", from: range.from, to: range.to, text: "" };
      const after = applyVimEffects(buffer, [effect]).text;
      return {
        effects: [yank, effect, { type: "cursor", offset: clampNormal(after, range.from) }],
        state: { ...next, mode: "normal", register, lastChange: { keys, inserted: null } },
      };
    }
    case "c": {
      const effects: VimEffect[] = [yank, { type: "replace", ...range, text: "" }];
      return enterInsert({ ...next, register }, buffer, effects, keys);
    }
    case ">":
    case "<": {
      const lines = linesRange(text, range.from, range.to);
      const effects: VimEffect[] = [];
      // Bottom-up, so earlier offsets stay valid as each line changes.
      let start = lineStart(text, lines.to);
      for (;;) {
        if (operator === ">") {
          if (lineEnd(text, start) > start)
            effects.push({ type: "replace", from: start, to: start, text: "  " });
        } else {
          let width = 0;
          while (width < 2 && text[start + width] === " ") width += 1;
          if (width === 0 && text[start] === "\t") width = 1;
          if (width > 0)
            effects.push({ type: "replace", from: start, to: start + width, text: "" });
        }
        if (start <= lines.from) break;
        start = lineStart(text, start - 1);
      }
      const after = applyVimEffects(buffer, effects).text;
      effects.push({ type: "cursor", offset: firstNonBlank(after, lines.from) });
      return {
        effects,
        state: { ...next, mode: "normal", lastChange: { keys, inserted: null } },
      };
    }
  }
}

function operatorRange(
  buffer: VimBuffer,
  state: VimState,
  target: OperatorTarget,
  operator: Operator,
): { range: VimRange; lastFind: VimState["lastFind"] } | null {
  const { text, cursor } = buffer;
  if (target.type === "line") {
    const line = lineIndexAt(text, cursor);
    const last = Math.min(lineCount(text) - 1, line + (target.count ?? 1) - 1);
    return {
      range: linesRange(text, cursor, lineStartOfIndex(text, last)),
      lastFind: state.lastFind,
    };
  }
  if (target.type === "object") {
    const range = textObjectRange(text, cursor, target.around, target.key);
    return range ? { range, lastFind: state.lastFind } : null;
  }
  let motion = target.motion;
  // `cw` on a word changes to its end, like `ce`.
  if (operator === "c" && (motion.key === "w" || motion.key === "W")) {
    const char = text[cursor];
    if (char !== undefined && char !== "\n" && !/\s/.test(char)) {
      motion = { key: motion.key === "w" ? "e" : "E" };
    }
  }
  const resolved = resolveMotion(text, cursor, motion, target.count, state, true);
  if (!resolved) return null;
  const lastFind = resolved.lastFind ?? state.lastFind;
  if (resolved.linewise) return { range: linesRange(text, cursor, resolved.pos), lastFind };
  const from = Math.min(cursor, resolved.pos);
  const to = Math.min(text.length, Math.max(cursor, resolved.pos) + (resolved.inclusive ? 1 : 0));
  return { range: { from, to, linewise: false }, lastFind };
}

/** Effects that paste `register` at the cursor, as `p` (after) or `P` (before) would. */
export function vimPasteEffects(
  buffer: VimBuffer,
  register: VimRegister,
  before: boolean,
  count: number,
  replace: VimRange | null = null,
): VimEffect[] {
  const effects: VimEffect[] = [];
  let current = buffer;
  if (replace) {
    const removal: VimEffect = replace.linewise
      ? register.linewise
        ? { type: "replace", from: replace.from, to: replace.to, text: "" }
        : deleteLines(current.text, replace).effect
      : { type: "replace", from: replace.from, to: replace.to, text: "" };
    effects.push(removal);
    current = { ...applyVimEffects(current, [removal]) };
    if (replace.linewise && register.linewise) {
      const body = Array.from({ length: count }, () => register.text).join("\n");
      effects.push({ type: "replace", from: replace.from, to: replace.from, text: body });
      const after = applyVimEffects(current, [effects.at(-1)!]).text;
      effects.push({ type: "cursor", offset: firstNonBlank(after, replace.from) });
      return effects;
    }
    current = { text: current.text, cursor: Math.min(replace.from, current.text.length) };
    before = true;
  }
  const { text, cursor } = current;
  if (register.linewise) {
    const body = Array.from({ length: count }, () => register.text).join("\n");
    if (before) {
      const at = lineStart(text, cursor);
      effects.push({ type: "replace", from: at, to: at, text: `${body}\n` });
      const after = applyVimEffects(current, [effects.at(-1)!]).text;
      effects.push({ type: "cursor", offset: firstNonBlank(after, at) });
    } else {
      const at = lineEnd(text, cursor);
      effects.push({ type: "replace", from: at, to: at, text: `\n${body}` });
      const after = applyVimEffects(current, [effects.at(-1)!]).text;
      effects.push({ type: "cursor", offset: firstNonBlank(after, at + 1) });
    }
    return effects;
  }
  const body = register.text.repeat(count);
  const lineIsEmpty = lineStart(text, cursor) === lineEnd(text, cursor);
  const at = before || lineIsEmpty ? cursor : Math.min(cursor + 1, lineEnd(text, cursor));
  effects.push({ type: "replace", from: at, to: at, text: body });
  effects.push({ type: "cursor", offset: Math.max(at, at + body.length - 1) });
  return effects;
}

function runSimple(
  command: Extract<NormalCommand, { kind: "simple" }>,
  buffer: VimBuffer,
  state: VimState,
  keys: ReadonlyArray<string>,
): Outcome {
  const { text, cursor } = buffer;
  const count = command.count ?? 1;
  const start = lineStart(text, cursor);
  const end = lineEnd(text, cursor);
  const normal = { ...state, pending: [] as string[], mode: "normal" as const };
  const operatorShortcut = (operator: Operator, target: OperatorTarget): Outcome => {
    const resolved = operatorRange(buffer, state, target, operator);
    if (!resolved || (resolved.range.from === resolved.range.to && !resolved.range.linewise)) {
      return { effects: [], state: normal };
    }
    return applyOperator(
      operator,
      resolved.range,
      buffer,
      { ...state, lastFind: resolved.lastFind },
      keys,
    );
  };
  switch (command.key) {
    case "i":
      return enterInsert(state, buffer, [{ type: "cursor", offset: cursor }], keys);
    case "a":
      return enterInsert(
        state,
        buffer,
        [{ type: "cursor", offset: end > start ? Math.min(cursor + 1, end) : cursor }],
        keys,
      );
    case "I": {
      const first = firstNonBlank(text, cursor);
      const blankLine = /^[ \t ]*$/.test(text.slice(start, end));
      return enterInsert(
        state,
        buffer,
        [{ type: "cursor", offset: blankLine ? end : first }],
        keys,
      );
    }
    case "A":
      return enterInsert(state, buffer, [{ type: "cursor", offset: end }], keys);
    case "o":
      return enterInsert(
        state,
        buffer,
        [{ type: "replace", from: end, to: end, text: "\n" }],
        keys,
      );
    case "O":
      return enterInsert(
        state,
        buffer,
        [
          { type: "replace", from: start, to: start, text: "\n" },
          { type: "cursor", offset: start },
        ],
        keys,
      );
    case "x":
      return operatorShortcut("d", { type: "motion", motion: { key: "l" }, count });
    case "X":
      return operatorShortcut("d", { type: "motion", motion: { key: "h" }, count });
    case "D":
      return operatorShortcut("d", { type: "motion", motion: { key: "$" }, count });
    case "C": {
      const outcome = operatorShortcut("c", { type: "motion", motion: { key: "$" }, count });
      return outcome.state.mode === "insert" ? outcome : enterInsert(state, buffer, [], keys);
    }
    case "s": {
      if (end === start) return enterInsert(state, buffer, [], keys);
      return operatorShortcut("c", { type: "motion", motion: { key: "l" }, count });
    }
    case "S":
      return operatorShortcut("c", { type: "line", count });
    case "Y":
      return operatorShortcut("y", { type: "line", count });
    case "r": {
      const char = command.arg ?? "";
      if (cursor + count > end) return { effects: [], state: normal };
      return {
        effects: [
          { type: "replace", from: cursor, to: cursor + count, text: char.repeat(count) },
          { type: "cursor", offset: cursor + count - 1 },
        ],
        state: { ...normal, lastChange: { keys, inserted: null } },
      };
    }
    case "J": {
      const effects: VimEffect[] = [];
      let current = buffer;
      for (let join = 0; join < Math.max(1, count - 1); join += 1) {
        const joinAt = lineEnd(current.text, current.cursor);
        if (joinAt >= current.text.length) break;
        let nextStart = joinAt + 1;
        while (nextStart < current.text.length && /[ \t ]/.test(current.text[nextStart]!)) {
          nextStart += 1;
        }
        const nextEmpty = nextStart === lineEnd(current.text, nextStart);
        const thisEmpty = joinAt === lineStart(current.text, joinAt);
        const glue =
          nextEmpty ||
          thisEmpty ||
          current.text[nextStart] === ")" ||
          current.text[joinAt - 1] === " "
            ? ""
            : " ";
        const effect: VimEffect = { type: "replace", from: joinAt, to: nextStart, text: glue };
        effects.push(effect);
        current = { text: applyVimEffects(current, [effect]).text, cursor: joinAt };
      }
      if (effects.length === 0) return { effects: [], state: normal };
      effects.push({ type: "cursor", offset: clampNormal(current.text, current.cursor) });
      return { effects, state: { ...normal, lastChange: { keys, inserted: null } } };
    }
    case "~": {
      const to = Math.min(end, cursor + count);
      if (to <= cursor) return { effects: [], state: normal };
      const toggled = Array.from(text.slice(cursor, to), (char) =>
        char === char.toUpperCase() ? char.toLowerCase() : char.toUpperCase(),
      ).join("");
      return {
        effects: [
          { type: "replace", from: cursor, to, text: toggled },
          { type: "cursor", offset: Math.min(to, end - 1) },
        ],
        state: { ...normal, lastChange: { keys, inserted: null } },
      };
    }
    case "p":
    case "P":
      return {
        effects: [{ type: "paste", before: command.key === "P", count, replace: null }],
        state: { ...normal, lastChange: { keys, inserted: null } },
      };
    case "u":
      return { effects: [{ type: "undo", count }], state: normal };
    case "<C-r>":
      return { effects: [{ type: "redo", count }], state: normal };
    case "v":
    case "V":
      return {
        effects: [{ type: "visual", anchor: cursor, head: cursor, linewise: command.key === "V" }],
        state: {
          ...normal,
          mode: command.key === "V" ? "visual-line" : "visual",
          visualAnchor: cursor,
          visualHead: cursor,
        },
      };
    case ".":
      return repeatLastChange(buffer, state);
    default:
      return { effects: [], state: normal };
  }
}

function repeatLastChange(buffer: VimBuffer, state: VimState): Outcome {
  const record = state.lastChange;
  if (!record) return { effects: [], state: { ...state, pending: [] } };
  let simState: VimState = { ...state, mode: "normal", pending: [], insertRecord: null };
  let simBuffer = buffer;
  const effects: VimEffect[] = [];
  const run = (key: string) => {
    const result = handleVimKey(simState, simBuffer, key);
    for (const effect of result.effects) {
      const resolved =
        effect.type === "paste"
          ? simState.register
            ? vimPasteEffects(
                simBuffer,
                simState.register,
                effect.before,
                effect.count,
                effect.replace,
              )
            : []
          : [effect];
      effects.push(...resolved);
      simBuffer = applyVimEffects(simBuffer, resolved);
    }
    simState = result.state;
  };
  for (const key of record.keys) run(key);
  if (simState.mode === "insert") {
    if (record.inserted) {
      const insertion: VimEffect = {
        type: "replace",
        from: simBuffer.cursor,
        to: simBuffer.cursor,
        text: record.inserted,
      };
      effects.push(insertion);
      simBuffer = applyVimEffects(simBuffer, [insertion]);
    }
    run("<Esc>");
  }
  return { effects, state: { ...simState, lastChange: record, insertRecord: null } };
}

function insertedText(before: string, after: string, start: number): string | null {
  const added = after.length - before.length;
  if (added < 0 || start > before.length) return null;
  if (after.slice(0, start) !== before.slice(0, start)) return null;
  if (after.slice(start + added) !== before.slice(start)) return null;
  return after.slice(start, start + added);
}

function handleInsertKey(state: VimState, buffer: VimBuffer, key: string): VimResult {
  if (key !== "<Esc>") return { state, effects: [], handled: false };
  const { text, cursor } = buffer;
  let lastChange = state.lastChange;
  // Visual changes enter insert with no keys to replay; they leave the last change alone.
  if (state.insertRecord && state.insertRecord.keys.length > 0) {
    const inserted = insertedText(state.insertRecord.textBefore, text, state.insertRecord.start);
    lastChange = inserted === null ? null : { keys: state.insertRecord.keys, inserted };
  }
  const offset = cursor > lineStart(text, cursor) ? cursor - 1 : cursor;
  return {
    state: {
      ...state,
      mode: "normal",
      pending: [],
      insertRecord: null,
      lastChange,
      goalColumn: null,
    },
    effects: [{ type: "cursor", offset: clampNormal(text, offset) }],
    handled: true,
  };
}

function handleNormalKey(state: VimState, buffer: VimBuffer, key: string): VimResult {
  if (key === "<Esc>") {
    // A lone Esc belongs to the app (close menus, stop a run); one that cancels a pending command does not.
    return state.pending.length === 0
      ? { state, effects: [], handled: false }
      : { state: { ...state, pending: [] }, effects: [], handled: true };
  }
  const keys = [...state.pending, key];
  const parsed = parseNormal(keys);
  if (parsed.status === "incomplete") {
    return { state: { ...state, pending: keys }, effects: [], handled: true };
  }
  if (parsed.status === "invalid") {
    return { state: { ...state, pending: [] }, effects: [], handled: true };
  }
  const command = parsed.value;
  const cursor = clampNormal(buffer.text, buffer.cursor);
  const current = { text: buffer.text, cursor };
  if (command.kind === "motion") {
    const target = resolveMotion(buffer.text, cursor, command.motion, command.count, state, false);
    if (!target) return { state: { ...state, pending: [] }, effects: [], handled: true };
    return {
      state: {
        ...state,
        pending: [],
        goalColumn: target.goalColumn,
        lastFind: target.lastFind ?? state.lastFind,
      },
      effects: [{ type: "cursor", offset: clampNormal(buffer.text, target.pos) }],
      handled: true,
    };
  }
  if (command.kind === "operator") {
    const resolved = operatorRange(current, state, command.target, command.operator);
    if (!resolved) return { state: { ...state, pending: [] }, effects: [], handled: true };
    const outcome = applyOperator(
      command.operator,
      resolved.range,
      current,
      { ...state, lastFind: resolved.lastFind },
      keys,
    );
    return { ...outcome, handled: true };
  }
  const outcome = runSimple(command, current, state, keys);
  return { ...outcome, handled: true };
}

function visualRange(state: VimState, text: string): VimRange {
  const from = Math.min(state.visualAnchor, state.visualHead);
  const to = Math.max(state.visualAnchor, state.visualHead);
  if (state.mode === "visual-line") return linesRange(text, from, to);
  return { from, to: Math.min(text.length, to + 1), linewise: false };
}

const VISUAL_OPERATORS: Readonly<Record<string, { operator: Operator; linewise: boolean }>> = {
  d: { operator: "d", linewise: false },
  x: { operator: "d", linewise: false },
  X: { operator: "d", linewise: true },
  D: { operator: "d", linewise: true },
  c: { operator: "c", linewise: false },
  s: { operator: "c", linewise: false },
  C: { operator: "c", linewise: true },
  S: { operator: "c", linewise: true },
  y: { operator: "y", linewise: false },
  Y: { operator: "y", linewise: true },
  ">": { operator: ">", linewise: true },
  "<": { operator: "<", linewise: true },
};

function handleVisualKey(state: VimState, buffer: VimBuffer, key: string): VimResult {
  const { text } = buffer;
  const linewise = state.mode === "visual-line";
  const toNormal = (offset: number): VimResult => ({
    state: { ...state, mode: "normal", pending: [] },
    effects: [{ type: "cursor", offset: clampNormal(text, offset) }],
    handled: true,
  });
  const select = (next: VimState): VimResult => ({
    state: { ...next, pending: [] },
    effects: [
      {
        type: "visual",
        anchor: next.visualAnchor,
        head: next.visualHead,
        linewise: next.mode === "visual-line",
      },
    ],
    handled: true,
  });
  if (key === "<Esc>") return toNormal(state.visualHead);
  const keys = [...state.pending, key];
  const { count, next } = parseCount(keys, 0);
  const first = keys[next];
  if (first === undefined)
    return { state: { ...state, pending: keys }, effects: [], handled: true };
  if (keys.length === next + 1) {
    if (first === "v" || first === "V") {
      const wanted = first === "V" ? "visual-line" : "visual";
      return state.mode === wanted
        ? toNormal(state.visualHead)
        : select({ ...state, mode: wanted });
    }
    if (first === "o") {
      return select({ ...state, visualAnchor: state.visualHead, visualHead: state.visualAnchor });
    }
    const visualOperator = VISUAL_OPERATORS[first];
    if (visualOperator) {
      const base = visualRange(state, text);
      const range =
        visualOperator.linewise && !base.linewise ? linesRange(text, base.from, base.to) : base;
      const outcome = applyOperator(
        visualOperator.operator,
        range,
        { text, cursor: range.from },
        state,
        [],
      );
      return {
        state: { ...outcome.state, lastChange: state.lastChange },
        effects: outcome.effects,
        handled: true,
      };
    }
    if (first === "p" || first === "P") {
      return {
        state: { ...state, mode: "normal", pending: [] },
        effects: [
          { type: "paste", before: true, count: count ?? 1, replace: visualRange(state, text) },
        ],
        handled: true,
      };
    }
    if (first === "J") {
      const range = visualRange(state, text);
      const lines = lineIndexAt(text, range.to) - lineIndexAt(text, range.from) + 1;
      const outcome = runSimple(
        { kind: "simple", count: Math.max(2, lines), key: "J" },
        { text, cursor: range.from },
        state,
        [],
      );
      return {
        state: { ...outcome.state, lastChange: state.lastChange },
        effects: outcome.effects,
        handled: true,
      };
    }
    if (first === "~") {
      const range = visualRange(state, text);
      const toggled = Array.from(text.slice(range.from, range.to), (char) =>
        char === char.toUpperCase() ? char.toLowerCase() : char.toUpperCase(),
      ).join("");
      return {
        state: { ...state, mode: "normal", pending: [] },
        effects: [
          { type: "replace", from: range.from, to: range.to, text: toggled },
          { type: "cursor", offset: clampNormal(text, range.from) },
        ],
        handled: true,
      };
    }
  }
  if (first === "i" || first === "a") {
    const object = parseObject(keys, next);
    if (object.status === "incomplete")
      return { state: { ...state, pending: keys }, effects: [], handled: true };
    if (object.status === "invalid")
      return { state: { ...state, pending: [] }, effects: [], handled: true };
    const range = textObjectRange(text, state.visualHead, object.value.around, object.value.key);
    if (!range || range.to <= range.from)
      return { state: { ...state, pending: [] }, effects: [], handled: true };
    return select({
      ...state,
      visualAnchor: Math.min(state.visualAnchor, range.from),
      visualHead: range.to - 1,
    });
  }
  const motion = parseMotion(keys, next);
  if (motion.status === "incomplete")
    return { state: { ...state, pending: keys }, effects: [], handled: true };
  if (motion.status === "invalid")
    return { state: { ...state, pending: [] }, effects: [], handled: true };
  const target = resolveMotion(text, state.visualHead, motion.value, count, state, false);
  if (!target) return { state: { ...state, pending: [] }, effects: [], handled: true };
  return select({
    ...state,
    visualHead: linewise ? target.pos : clampNormal(text, target.pos),
    goalColumn: target.goalColumn,
    lastFind: target.lastFind ?? state.lastFind,
  });
}

export function handleVimKey(state: VimState, buffer: VimBuffer, key: string): VimResult {
  switch (state.mode) {
    case "insert":
      return handleInsertKey(state, buffer, key);
    case "normal":
      return handleNormalKey(state, buffer, key);
    case "visual":
    case "visual-line":
      return handleVisualKey(state, buffer, key);
  }
}

/** Puts the engine back in insert mode, as after a send or a draft switch. */
export function resetVimState(state: VimState): VimState {
  return { ...state, mode: "insert", pending: [], insertRecord: null, goalColumn: null };
}
