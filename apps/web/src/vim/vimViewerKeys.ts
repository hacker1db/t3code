/**
 * Key parsing for read-only viewers (file previews, diffs, attachments). Pure: it turns a key
 * sequence into a command; the DOM adapter in `viewerVim.ts` carries it out.
 */

export type VimViewerCommand =
  | { readonly type: "line"; readonly delta: number }
  | { readonly type: "horizontal"; readonly delta: number }
  | { readonly type: "half-page"; readonly direction: 1 | -1 }
  | { readonly type: "page"; readonly direction: 1 | -1 }
  | { readonly type: "top" }
  | { readonly type: "bottom" }
  | { readonly type: "center" }
  | { readonly type: "search"; readonly backward: boolean }
  | { readonly type: "next-match"; readonly reverse: boolean }
  | { readonly type: "change"; readonly direction: 1 | -1 }
  | { readonly type: "visual"; readonly linewise: boolean }
  | { readonly type: "yank" }
  | { readonly type: "yank-line"; readonly count: number }
  | { readonly type: "open-file" }
  | { readonly type: "close" }
  | { readonly type: "escape" };

export type VimViewerMode = "viewer" | "output";

export type VimViewerParse =
  | { readonly status: "incomplete" }
  | { readonly status: "invalid" }
  | { readonly status: "ok"; readonly command: VimViewerCommand };

/** Keys are single characters, `<Esc>`, or `<C-x>` for Ctrl+x. */
export function parseVimViewerKeys(
  keys: ReadonlyArray<string>,
  visual: boolean,
  mode: VimViewerMode = "viewer",
): VimViewerParse {
  let index = 0;
  let digits = "";
  while (
    index < keys.length &&
    /^[0-9]$/.test(keys[index]!) &&
    !(digits === "" && keys[index] === "0")
  ) {
    digits += keys[index];
    index += 1;
  }
  const count = digits === "" ? 1 : Number(digits);
  const key = keys[index];
  if (key === undefined) return { status: "incomplete" };
  const second = keys[index + 1];
  const ok = (command: VimViewerCommand): VimViewerParse => ({ status: "ok", command });
  switch (key) {
    case "j":
    case "<C-e>":
      return ok({ type: "line", delta: count });
    case "k":
    case "<C-y>":
      return ok({ type: "line", delta: -count });
    case "h":
      return ok({ type: "horizontal", delta: -count });
    case "l":
      return ok({ type: "horizontal", delta: count });
    case "<C-d>":
      return ok({ type: "half-page", direction: 1 });
    case "<C-u>":
      return ok({ type: "half-page", direction: -1 });
    case "<C-f>":
      return ok({ type: "page", direction: 1 });
    case "<C-b>":
      return ok({ type: "page", direction: -1 });
    case "G":
      return ok({ type: "bottom" });
    case "<Esc>":
      return ok({ type: "escape" });
    case "g":
      if (second === undefined) return { status: "incomplete" };
      if (second === "g") return ok({ type: "top" });
      if (mode === "viewer" && second === "f") return ok({ type: "open-file" });
      return { status: "invalid" };
    case "/":
      return mode === "viewer" ? ok({ type: "search", backward: false }) : { status: "invalid" };
    case "?":
      return mode === "viewer" ? ok({ type: "search", backward: true }) : { status: "invalid" };
    case "n":
      return mode === "viewer" ? ok({ type: "next-match", reverse: false }) : { status: "invalid" };
    case "N":
      return mode === "viewer" ? ok({ type: "next-match", reverse: true }) : { status: "invalid" };
    case "v":
      return mode === "viewer" ? ok({ type: "visual", linewise: false }) : { status: "invalid" };
    case "V":
      return mode === "viewer" ? ok({ type: "visual", linewise: true }) : { status: "invalid" };
    case "q":
      return mode === "viewer" && !visual ? ok({ type: "close" }) : { status: "invalid" };
    case "y":
      if (mode !== "viewer") return { status: "invalid" };
      if (visual) return ok({ type: "yank" });
      if (second === undefined) return { status: "incomplete" };
      return second === "y" ? ok({ type: "yank-line", count }) : { status: "invalid" };
    case "z":
      if (mode !== "viewer") return { status: "invalid" };
      if (second === undefined) return { status: "incomplete" };
      return second === "z" ? ok({ type: "center" }) : { status: "invalid" };
    case "]":
    case "[":
      if (mode !== "viewer") return { status: "invalid" };
      if (second === undefined) return { status: "incomplete" };
      return second === "c"
        ? ok({ type: "change", direction: key === "]" ? 1 : -1 })
        : { status: "invalid" };
    default:
      return { status: "invalid" };
  }
}

/** Index of the next (or previous) change block start in a list of line kinds, or null. */
export function findChangeBlock(
  changed: ReadonlyArray<boolean>,
  from: number,
  direction: 1 | -1,
): number | null {
  const isBlockStart = (index: number) => changed[index] === true && changed[index - 1] !== true;
  if (direction === 1) {
    for (let index = from + 1; index < changed.length; index += 1) {
      if (isBlockStart(index)) return index;
    }
    return null;
  }
  // From inside a block, [c goes to the start of the block before it, as in vim.
  for (let index = Math.min(from, changed.length) - 1; index >= 0; index -= 1) {
    if (isBlockStart(index)) return index;
  }
  return null;
}

/** A path-like token in a line, preferring the one under `column`. Keeps a `:line` suffix. */
export function findPathToken(line: string, column: number | null = null): string | null {
  const pattern = /(?:\.{0,2}\/)?[\w@.+-]+(?:\/[\w@.+-]+)*\.[A-Za-z0-9]+(?::\d+(?::\d+)?)?/g;
  const urls = Array.from(line.matchAll(/\w+:\/\/\S+/g), (url) => [
    url.index,
    url.index + url[0].length,
  ]);
  let fallback: string | null = null;
  for (const match of line.matchAll(pattern)) {
    const token = match[0];
    const start = match.index;
    // Skip version-like or numeric tokens such as 1.2.3, and anything inside a URL.
    if (!/[A-Za-z]/.test(token.replace(/\.[A-Za-z0-9]+(?::\d+)*$/, ""))) continue;
    if (urls.some(([from, to]) => start >= from! && start < to!)) continue;
    if (column !== null && column >= start && column <= start + token.length) return token;
    fallback ??= token;
  }
  return fallback;
}
