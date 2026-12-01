import { describe, expect, it } from "vite-plus/test";
import { findChangeBlock, findPathToken, parseVimViewerKeys } from "./vimViewerKeys";

describe("vim viewer keys", () => {
  it.each([
    [["j"], { type: "line", delta: 1 }],
    [["3", "k"], { type: "line", delta: -3 }],
    [["h"], { type: "horizontal", delta: -1 }],
    [["2", "l"], { type: "horizontal", delta: 2 }],
    [["<C-d>"], { type: "half-page", direction: 1 }],
    [["<C-b>"], { type: "page", direction: -1 }],
    [["g", "g"], { type: "top" }],
    [["G"], { type: "bottom" }],
    [["z", "z"], { type: "center" }],
    [["?"], { type: "search", backward: true }],
    [["N"], { type: "next-match", reverse: true }],
    [["]", "c"], { type: "change", direction: 1 }],
    [["[", "c"], { type: "change", direction: -1 }],
    [["y", "y"], { type: "yank-line", count: 1 }],
    [["2", "y", "y"], { type: "yank-line", count: 2 }],
    [["g", "f"], { type: "open-file" }],
    [["q"], { type: "close" }],
    [["<Esc>"], { type: "escape" }],
  ])("%j", (keys, command) => {
    expect(parseVimViewerKeys(keys, false)).toEqual({ status: "ok", command });
  });

  it("only allows q to close outside visual mode", () => {
    expect(parseVimViewerKeys(["q"], true).status).toBe("invalid");
  });

  it("parses output-pane scroll keys and rejects viewer-only commands", () => {
    expect(parseVimViewerKeys(["j"], false, "output")).toEqual({
      status: "ok",
      command: { type: "line", delta: 1 },
    });
    expect(parseVimViewerKeys(["k"], false, "output")).toEqual({
      status: "ok",
      command: { type: "line", delta: -1 },
    });
    expect(parseVimViewerKeys(["h"], false, "output")).toEqual({
      status: "ok",
      command: { type: "horizontal", delta: -1 },
    });
    expect(parseVimViewerKeys(["l"], false, "output")).toEqual({
      status: "ok",
      command: { type: "horizontal", delta: 1 },
    });
    expect(parseVimViewerKeys(["<C-d>"], false, "output")).toEqual({
      status: "ok",
      command: { type: "half-page", direction: 1 },
    });
    expect(parseVimViewerKeys(["<C-u>"], false, "output")).toEqual({
      status: "ok",
      command: { type: "half-page", direction: -1 },
    });
    expect(parseVimViewerKeys(["<C-f>"], false, "output")).toEqual({
      status: "ok",
      command: { type: "page", direction: 1 },
    });
    expect(parseVimViewerKeys(["<C-b>"], false, "output")).toEqual({
      status: "ok",
      command: { type: "page", direction: -1 },
    });
    expect(parseVimViewerKeys(["g"], false, "output")).toEqual({ status: "incomplete" });
    expect(parseVimViewerKeys(["g", "g"], false, "output")).toEqual({
      status: "ok",
      command: { type: "top" },
    });
    expect(parseVimViewerKeys(["G"], false, "output")).toEqual({
      status: "ok",
      command: { type: "bottom" },
    });
    for (const key of ["q", "v", "V", "/", "?", "y", "z", "a"]) {
      expect(parseVimViewerKeys([key], false, "output").status).toBe("invalid");
    }
    expect(parseVimViewerKeys(["g", "f"], false, "output").status).toBe("invalid");
  });

  it("waits for the second key of a pair", () => {
    for (const key of ["g", "z", "]", "[", "y"]) {
      expect(parseVimViewerKeys([key], false)).toEqual({ status: "incomplete" });
    }
    expect(parseVimViewerKeys(["2"], false)).toEqual({ status: "incomplete" });
  });

  it("yanks at once in visual mode", () => {
    expect(parseVimViewerKeys(["y"], true)).toEqual({ status: "ok", command: { type: "yank" } });
  });

  it("rejects unknown keys", () => {
    expect(parseVimViewerKeys(["x"], false).status).toBe("invalid");
    expect(parseVimViewerKeys(["g", "x"], false).status).toBe("invalid");
  });
});

describe("findChangeBlock", () => {
  const changed = [false, true, true, false, false, true, false];
  it("finds the next block start", () => {
    expect(findChangeBlock(changed, 0, 1)).toBe(1);
    expect(findChangeBlock(changed, 1, 1)).toBe(5);
    expect(findChangeBlock(changed, 5, 1)).toBeNull();
  });
  it("finds the previous block start", () => {
    expect(findChangeBlock(changed, 6, -1)).toBe(5);
    expect(findChangeBlock(changed, 5, -1)).toBe(1);
    expect(findChangeBlock(changed, 1, -1)).toBeNull();
  });
});

describe("findPathToken", () => {
  it.each([
    ["import x from './lib/util.ts';", null, "./lib/util.ts"],
    ["see src/app.tsx:42 for details", null, "src/app.tsx:42"],
    ["a.ts and b/c.ts", 10, "b/c.ts"],
    ["version 1.2.3 only", null, null],
    ["https://example.com/a.html", null, null],
    ["no paths here", null, null],
  ])("%s", (line, column, expected) => {
    expect(findPathToken(line, column)).toBe(expected);
  });
});
