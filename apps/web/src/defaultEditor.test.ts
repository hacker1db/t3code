import { describe, expect, it } from "vite-plus/test";

import { resolveDefaultEditor, resolvePreferredEditor } from "./defaultEditor";

describe("resolveDefaultEditor", () => {
  it("prefers Neovim (tmux) when NvimTmux.app is installed", () => {
    expect(resolveDefaultEditor(["cursor", "vscode", "nvimtmux", "file-manager"])).toBe("nvimtmux");
  });

  it("falls back to VS Code ahead of editors listed earlier upstream", () => {
    expect(resolveDefaultEditor(["cursor", "trae", "vscode", "file-manager"])).toBe("vscode");
  });

  it("keeps the upstream order when no preferred editor is installed", () => {
    expect(resolveDefaultEditor(["zed", "cursor", "file-manager"])).toBe("cursor");
    expect(resolveDefaultEditor(["file-manager"])).toBe("file-manager");
    expect(resolveDefaultEditor([])).toBeNull();
  });

  it("ignores preference ids that are not editors", () => {
    expect(resolveDefaultEditor(["zed"], ["not-an-editor", "zed"])).toBe("zed");
  });
});

describe("resolvePreferredEditor", () => {
  it("keeps the stored choice while it is available", () => {
    expect(resolvePreferredEditor("zed", ["nvimtmux", "zed"])).toBe("zed");
  });

  it("uses the fork default when the stored editor is gone or unset", () => {
    expect(resolvePreferredEditor("zed", ["nvimtmux", "vscode"])).toBe("nvimtmux");
    expect(resolvePreferredEditor(null, ["vscode", "cursor"])).toBe("vscode");
  });
});
