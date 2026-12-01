import { describe, expect, it } from "vite-plus/test";

import { parseStackNumbers } from "./pullRequestLinkStack.logic";

describe("parseStackNumbers", () => {
  it("reads numbers bottom to top, with or without #", () => {
    expect(parseStackNumbers("41, #42 43")).toEqual([41, 42, 43]);
  });

  it("rejects fewer than two, repeats, and anything that is not a number", () => {
    expect(parseStackNumbers("41")).toBeNull();
    expect(parseStackNumbers("41, 41")).toBeNull();
    expect(parseStackNumbers("41, feat/x")).toBeNull();
    expect(parseStackNumbers("0, 1")).toBeNull();
  });
});
