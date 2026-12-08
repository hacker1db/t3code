/**
 * Pure text helpers for the vim engine: lines, word classes, motions, and text objects over a
 * flat string where "\n" separates lines. Offsets are UTF-16 indexes into that string.
 */

export interface VimRange {
  readonly from: number;
  readonly to: number;
  readonly linewise: boolean;
}

export function lineStart(text: string, pos: number): number {
  return pos <= 0 ? 0 : text.lastIndexOf("\n", pos - 1) + 1;
}

export function lineEnd(text: string, pos: number): number {
  const index = text.indexOf("\n", pos);
  return index === -1 ? text.length : index;
}

export function lineIndexAt(text: string, pos: number): number {
  let line = 0;
  for (
    let index = text.indexOf("\n");
    index !== -1 && index < pos;
    index = text.indexOf("\n", index + 1)
  ) {
    line += 1;
  }
  return line;
}

export function lineCount(text: string): number {
  let count = 1;
  for (let index = text.indexOf("\n"); index !== -1; index = text.indexOf("\n", index + 1))
    count += 1;
  return count;
}

/** Start offset of zero-based `line`, clamped to the last line. */
export function lineStartOfIndex(text: string, line: number): number {
  let start = 0;
  for (let current = 0; current < line; current += 1) {
    const next = text.indexOf("\n", start);
    if (next === -1) return start;
    start = next + 1;
  }
  return start;
}

export function firstNonBlank(text: string, pos: number): number {
  const start = lineStart(text, pos);
  const end = lineEnd(text, pos);
  let index = start;
  while (index < end && isBlank(text[index]!)) index += 1;
  return index === end && end > start ? end - 1 : index;
}

/** Normal mode keeps the cursor on a character: never past the last one of a non-empty line. */
export function clampNormal(text: string, pos: number): number {
  const bounded = Math.max(0, Math.min(pos, text.length));
  const start = lineStart(text, bounded);
  const end = lineEnd(text, bounded);
  return end > start ? Math.min(bounded, end - 1) : start;
}

function isBlank(char: string): boolean {
  return char === " " || char === "\t" || char === " ";
}

const WORD_CHAR = /[\p{L}\p{N}_]/u;

/** 0 blank or newline, 1 punctuation, 2 word, 3 inline chip (one atom per chip). */
function charClass(char: string | undefined, big: boolean): number {
  if (char === undefined || char === "\n" || isBlank(char)) return 0;
  if (big) return 2;
  if (char === "￼") return 3;
  return WORD_CHAR.test(char) ? 2 : 1;
}

function isEmptyLineAt(text: string, pos: number): boolean {
  return (pos === text.length || text[pos] === "\n") && (pos === 0 || text[pos - 1] === "\n");
}

export function nextWordStart(text: string, pos: number, big: boolean): number {
  const length = text.length;
  if (pos >= length) return length;
  let index = pos;
  const cls = charClass(text[index], big);
  if (cls !== 0) {
    while (index < length && charClass(text[index], big) === cls) index += 1;
  }
  while (index < length) {
    const char = text[index]!;
    if (char === "\n") {
      index += 1;
      if (index < length && text[index] === "\n") return index;
      continue;
    }
    if (isBlank(char)) {
      index += 1;
      continue;
    }
    return index;
  }
  return length;
}

export function wordEnd(text: string, pos: number, big: boolean): number {
  const length = text.length;
  let index = pos + 1;
  while (index < length && charClass(text[index], big) === 0) index += 1;
  if (index >= length) return Math.max(0, length - 1);
  const cls = charClass(text[index], big);
  while (index + 1 < length && charClass(text[index + 1], big) === cls) index += 1;
  return index;
}

export function prevWordStart(text: string, pos: number, big: boolean): number {
  let index = pos - 1;
  while (index > 0 && charClass(text[index], big) === 0) {
    if (isEmptyLineAt(text, index)) return index;
    index -= 1;
  }
  if (index <= 0) return 0;
  const cls = charClass(text[index], big);
  while (index > 0 && charClass(text[index - 1], big) === cls) index -= 1;
  return index;
}

export type FindKind = "f" | "t" | "F" | "T";

/** Target of f/t/F/T within the current line, or null when the character is not there. */
export function findInLine(
  text: string,
  pos: number,
  kind: FindKind,
  char: string,
  count: number,
  repeat = false,
): number | null {
  const start = lineStart(text, pos);
  const end = lineEnd(text, pos);
  const forward = kind === "f" || kind === "t";
  // Repeating t/T from right beside a match must step past it.
  let searchFrom = repeat && kind === "t" ? pos + 1 : repeat && kind === "T" ? pos - 1 : pos;
  let match = -1;
  for (let found = 0; found < count; found += 1) {
    if (forward) {
      match = text.indexOf(char, searchFrom + 1);
      if (match === -1 || match >= end) return null;
    } else {
      match = searchFrom - 1 < start ? -1 : text.lastIndexOf(char, searchFrom - 1);
      if (match < start) return null;
    }
    searchFrom = match;
  }
  return kind === "t" ? match - 1 : kind === "T" ? match + 1 : match;
}

function trailingBlankEnd(text: string, pos: number): number {
  let index = pos;
  while (index < text.length && isBlank(text[index]!)) index += 1;
  return index;
}

/** `iw`/`aw` (and `iW`/`aW`): an exclusive range on the cursor's line. */
export function wordObject(text: string, pos: number, around: boolean, big: boolean): VimRange {
  const start = lineStart(text, pos);
  const end = lineEnd(text, pos);
  if (start === end) return { from: start, to: start, linewise: false };
  const at = Math.min(pos, end - 1);
  const cls = charClass(text[at], big);
  let from = at;
  let to = at + 1;
  while (from > start && charClass(text[from - 1], big) === cls) from -= 1;
  while (to < end && charClass(text[to], big) === cls) to += 1;
  if (!around) return { from, to, linewise: false };
  if (cls === 0) {
    // Blank run plus the following word.
    if (to < end) {
      const nextCls = charClass(text[to], big);
      while (to < end && charClass(text[to], big) === nextCls) to += 1;
    }
    return { from, to, linewise: false };
  }
  const withTrailing = trailingBlankEnd(text, to);
  if (withTrailing > to && withTrailing <= end) return { from, to: withTrailing, linewise: false };
  while (from > start && isBlank(text[from - 1]!)) from -= 1;
  return { from, to, linewise: false };
}

/** `i"`/`a"` and the other quotes: pairs on the cursor's line, enclosing or after the cursor. */
export function quoteObject(
  text: string,
  pos: number,
  quote: string,
  around: boolean,
): VimRange | null {
  const start = lineStart(text, pos);
  const end = lineEnd(text, pos);
  const quotes: number[] = [];
  for (let index = start; index < end; index += 1) {
    if (text[index] === quote && text[index - 1] !== "\\") quotes.push(index);
  }
  let pair: [number, number] | null = null;
  for (let index = 0; index + 1 < quotes.length; index += 2) {
    const open = quotes[index]!;
    const close = quotes[index + 1]!;
    if (open <= pos && pos <= close) {
      pair = [open, close];
      break;
    }
    if (open > pos && pair === null) {
      pair = [open, close];
      break;
    }
  }
  if (!pair) return null;
  const [open, close] = pair;
  if (!around) return { from: open + 1, to: close, linewise: false };
  return { from: open, to: trailingBlankEnd(text, close + 1), linewise: false };
}

const BRACKET_PAIRS: Readonly<Record<string, readonly [string, string]>> = {
  "(": ["(", ")"],
  ")": ["(", ")"],
  b: ["(", ")"],
  "[": ["[", "]"],
  "]": ["[", "]"],
  "{": ["{", "}"],
  "}": ["{", "}"],
  B: ["{", "}"],
  "<": ["<", ">"],
  ">": ["<", ">"],
};

export function isBracketObjectKey(key: string): boolean {
  return key in BRACKET_PAIRS;
}

/** `i(`/`a(` and the other brackets, across lines, honoring nesting. */
export function bracketObject(
  text: string,
  pos: number,
  key: string,
  around: boolean,
): VimRange | null {
  const pair = BRACKET_PAIRS[key];
  if (!pair) return null;
  const [openChar, closeChar] = pair;
  let open = -1;
  if (text[pos] === openChar) open = pos;
  else {
    let depth = 0;
    for (let index = pos - 1; index >= 0; index -= 1) {
      const char = text[index];
      if (char === closeChar) depth += 1;
      else if (char === openChar) {
        if (depth === 0) {
          open = index;
          break;
        }
        depth -= 1;
      }
    }
    if (text[pos] === closeChar && open === -1) return null;
  }
  if (open === -1) return null;
  let close = -1;
  let depth = 0;
  for (let index = open + 1; index < text.length; index += 1) {
    const char = text[index];
    if (char === openChar) depth += 1;
    else if (char === closeChar) {
      if (depth === 0) {
        close = index;
        break;
      }
      depth -= 1;
    }
  }
  if (close === -1) return null;
  return around
    ? { from: open, to: close + 1, linewise: false }
    : { from: open + 1, to: close, linewise: false };
}
