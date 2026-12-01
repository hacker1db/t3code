import { describe, expect, it } from "vite-plus/test";

import { isOpenWithPlatform, openWithEntries } from "./openWith";

const discovered = [
  {
    name: "NvimTmux",
    path: "/Applications/NvimTmux.app",
    bundleId: "dev.x.nvimtmux",
    isDefault: true,
    iconDataUrl: "data:image/png;base64,AA",
  },
  {
    name: "TextEdit",
    path: "/System/Applications/TextEdit.app",
    bundleId: "com.apple.TextEdit",
    isDefault: false,
    iconDataUrl: null,
  },
];

describe("openWithEntries", () => {
  it("lists remembered apps first and does not repeat them among suggestions", () => {
    const { recent, suggested } = openWithEntries(
      [
        { name: "TextEdit", bundleId: "com.apple.TextEdit" },
        { name: "Ghostty", path: "/Applications/Ghostty.app" },
      ],
      discovered,
    );
    expect(recent.map((entry) => entry.name)).toEqual(["TextEdit", "Ghostty"]);
    expect(suggested.map((entry) => entry.name)).toEqual(["NvimTmux"]);
    expect(suggested[0]).toMatchObject({
      isDefault: true,
      iconDataUrl: "data:image/png;base64,AA",
      application: {
        name: "NvimTmux",
        path: "/Applications/NvimTmux.app",
        bundleId: "dev.x.nvimtmux",
      },
    });
  });

  it("borrows the icon and default flag of a remembered app Launch Services also offers", () => {
    const { recent } = openWithEntries(
      [{ name: "NvimTmux", bundleId: "dev.x.nvimtmux" }],
      discovered,
    );
    expect(recent[0]).toMatchObject({ isDefault: true, iconDataUrl: "data:image/png;base64,AA" });
  });
});

describe("isOpenWithPlatform", () => {
  it("covers macOS and Linux only", () => {
    expect(isOpenWithPlatform("MacIntel")).toBe(true);
    expect(isOpenWithPlatform("Linux x86_64")).toBe(true);
    expect(isOpenWithPlatform("Win32")).toBe(false);
  });
});
