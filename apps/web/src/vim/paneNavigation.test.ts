import {
  compileResolvedKeybindingsConfig,
  DEFAULT_KEYBINDINGS,
  DEFAULT_RESOLVED_KEYBINDINGS,
} from "@t3tools/shared/keybindings";
import { describe, expect, it } from "vite-plus/test";
import {
  resolveShortcutCommand,
  resolveWorkspaceDirectionShortcutCommand,
  shortcutConflictKey,
  type ShortcutEventLike,
} from "../keybindings";
import { type PaneCandidate, type PaneRect, resolveDirectionalPaneTarget } from "./paneNavigation";

function rect(left: number, top: number, right: number, bottom: number): PaneRect {
  return { left, top, right, bottom, width: right - left, height: bottom - top };
}

function ctrlKey(key: string): ShortcutEventLike {
  return {
    key,
    code: `Key${key.toUpperCase()}`,
    ctrlKey: true,
    metaKey: false,
    altKey: false,
    shiftKey: false,
  };
}

describe("resolveDirectionalPaneTarget", () => {
  const layout: ReadonlyArray<PaneCandidate<string>> = [
    { id: "sidebar", rect: rect(0, 0, 260, 900) },
    { id: "conversation", rect: rect(260, 40, 900, 560) },
    { id: "composer", rect: rect(260, 560, 900, 700) },
    { id: "terminal", rect: rect(260, 700, 900, 900) },
    { id: "file-viewer", rect: rect(900, 40, 1200, 900) },
    { id: "file-explorer", rect: rect(1200, 40, 1440, 900) },
  ];

  it.each([
    ["sidebar", "right", "conversation"],
    ["sidebar", "left", null],
    ["conversation", "left", "sidebar"],
    ["conversation", "down", "composer"],
    ["conversation", "right", "file-viewer"],
    ["conversation", "up", null],
    ["composer", "up", "conversation"],
    ["composer", "down", "terminal"],
    ["composer", "left", "sidebar"],
    ["composer", "right", "file-viewer"],
    ["terminal", "up", "composer"],
    ["terminal", "down", null],
    ["terminal", "left", "sidebar"],
    ["terminal", "right", "file-viewer"],
    ["file-viewer", "left", "conversation"],
    ["file-viewer", "right", "file-explorer"],
    ["file-explorer", "left", "file-viewer"],
    ["file-explorer", "right", null],
  ] as const)("from %s going %s -> %s", (from, direction, expected) => {
    expect(resolveDirectionalPaneTarget(layout, from, direction)).toBe(expected);
  });

  it("handles an overlaid bottom composer overlapping the conversation rect", () => {
    const overlaid: ReadonlyArray<PaneCandidate<string>> = [
      { id: "sidebar", rect: rect(0, 0, 260, 900) },
      { id: "conversation", rect: rect(260, 40, 900, 900) },
      { id: "composer", rect: rect(260, 760, 900, 900) },
    ];
    expect(resolveDirectionalPaneTarget(overlaid, "conversation", "down")).toBe("composer");
    expect(resolveDirectionalPaneTarget(overlaid, "composer", "up")).toBe("conversation");
    expect(resolveDirectionalPaneTarget(overlaid, "composer", "left")).toBe("sidebar");
  });

  it("does not jump sideways when pressing up or down at the edge", () => {
    const twoColumn: ReadonlyArray<PaneCandidate<string>> = [
      { id: "sidebar", rect: rect(0, 0, 260, 900) },
      { id: "composer", rect: rect(260, 700, 900, 900) },
    ];
    expect(resolveDirectionalPaneTarget(twoColumn, "composer", "up")).toBeNull();
    expect(resolveDirectionalPaneTarget(twoColumn, "composer", "down")).toBeNull();
  });

  it("returns null for empty pane lists and picks the first pane when nothing is focused", () => {
    expect(resolveDirectionalPaneTarget([], null, "right")).toBeNull();
    expect(resolveDirectionalPaneTarget(layout, null, "right")).toBe("sidebar");
  });
});

describe("Ctrl-h/j/k/l pane jump keybinding routing", () => {
  it("only overlaps the known default shortcuts, all of which Vim mode shadows", () => {
    const isPaneJump = (command: string) =>
      [
        "workspace.focusLeft",
        "workspace.focusDown",
        "workspace.focusUp",
        "workspace.focusRight",
      ].includes(command);
    const conflictsOn = (platform: string) => {
      const paneKeys = new Set(
        DEFAULT_RESOLVED_KEYBINDINGS.filter((rule) => isPaneJump(rule.command)).map((rule) =>
          shortcutConflictKey(rule.shortcut, platform),
        ),
      );
      return DEFAULT_RESOLVED_KEYBINDINGS.filter(
        (rule) =>
          !isPaneJump(rule.command) && paneKeys.has(shortcutConflictKey(rule.shortcut, platform)),
      )
        .map((rule) => rule.command)
        .toSorted();
    };
    // Thread links are Ctrl bindings gated on isMac; elsewhere mod is Ctrl. preview.focusUrl needs
    // previewFocus, where pane jumps pass through.
    expect(conflictsOn("MacIntel")).toEqual(["thread.openParent", "thread.openSubagent"]);
    expect(conflictsOn("Linux x86_64")).toEqual([
      "commandPalette.toggle",
      "preview.focusUrl",
      "terminal.toggle",
      "thread.openParent",
      "thread.openSubagent",
    ]);
  });

  it("resolves Ctrl-h/j/k/l to directional workspace focus when Vim mode is on", () => {
    for (const platform of ["MacIntel", "Linux x86_64"]) {
      const options = { platform, context: { vimMode: true } };
      expect(resolveShortcutCommand(ctrlKey("h"), DEFAULT_RESOLVED_KEYBINDINGS, options)).toBe(
        "workspace.focusLeft",
      );
      expect(resolveShortcutCommand(ctrlKey("j"), DEFAULT_RESOLVED_KEYBINDINGS, options)).toBe(
        "workspace.focusDown",
      );
      expect(resolveShortcutCommand(ctrlKey("k"), DEFAULT_RESOLVED_KEYBINDINGS, options)).toBe(
        "workspace.focusUp",
      );
      expect(resolveShortcutCommand(ctrlKey("l"), DEFAULT_RESOLVED_KEYBINDINGS, options)).toBe(
        "workspace.focusRight",
      );
    }
  });

  it("works in composer NORMAL mode and passes through in composer INSERT mode, terminals, and other inputs", () => {
    const normalOptions = {
      platform: "MacIntel",
      context: { vimMode: true, editableFocus: true, composerFocus: true, composerVimNormal: true },
    };
    expect(resolveShortcutCommand(ctrlKey("h"), DEFAULT_RESOLVED_KEYBINDINGS, normalOptions)).toBe(
      "workspace.focusLeft",
    );
    expect(resolveShortcutCommand(ctrlKey("k"), DEFAULT_RESOLVED_KEYBINDINGS, normalOptions)).toBe(
      "workspace.focusUp",
    );

    const insertOptions = {
      platform: "MacIntel",
      context: {
        vimMode: true,
        editableFocus: true,
        composerFocus: true,
        composerVimNormal: false,
      },
    };
    for (const key of ["h", "j", "k", "l"]) {
      expect(
        resolveWorkspaceDirectionShortcutCommand(
          ctrlKey(key),
          DEFAULT_RESOLVED_KEYBINDINGS,
          insertOptions,
        ),
      ).toBeNull();
    }

    const previewOptions = {
      platform: "Linux x86_64",
      context: { vimMode: true, previewFocus: true },
    };
    expect(resolveShortcutCommand(ctrlKey("l"), DEFAULT_RESOLVED_KEYBINDINGS, previewOptions)).toBe(
      "preview.focusUrl",
    );

    const terminalOptions = {
      platform: "MacIntel",
      context: { vimMode: true, terminalFocus: true },
    };
    for (const key of ["h", "j", "k", "l"]) {
      expect(
        resolveWorkspaceDirectionShortcutCommand(
          ctrlKey(key),
          DEFAULT_RESOLVED_KEYBINDINGS,
          terminalOptions,
        ),
      ).toBeNull();
    }

    const otherInputOptions = {
      platform: "MacIntel",
      context: { vimMode: true, editableFocus: true, composerVimNormal: false },
    };
    for (const key of ["h", "j", "k", "l"]) {
      expect(
        resolveWorkspaceDirectionShortcutCommand(
          ctrlKey(key),
          DEFAULT_RESOLVED_KEYBINDINGS,
          otherInputOptions,
        ),
      ).toBeNull();
    }
  });

  it("preserves existing non-Vim shortcuts when Vim mode is off", () => {
    const macOff = { platform: "MacIntel", context: { vimMode: false } };
    expect(resolveShortcutCommand(ctrlKey("h"), DEFAULT_RESOLVED_KEYBINDINGS, macOff)).toBe(
      "thread.openParent",
    );
    expect(resolveShortcutCommand(ctrlKey("l"), DEFAULT_RESOLVED_KEYBINDINGS, macOff)).toBe(
      "thread.openSubagent",
    );
    expect(
      resolveWorkspaceDirectionShortcutCommand(ctrlKey("j"), DEFAULT_RESOLVED_KEYBINDINGS, macOff),
    ).toBeNull();

    const linuxOff = { platform: "Linux x86_64", context: { vimMode: false } };
    expect(resolveShortcutCommand(ctrlKey("j"), DEFAULT_RESOLVED_KEYBINDINGS, linuxOff)).toBe(
      "terminal.toggle",
    );
    expect(resolveShortcutCommand(ctrlKey("k"), DEFAULT_RESOLVED_KEYBINDINGS, linuxOff)).toBe(
      "commandPalette.toggle",
    );
  });

  it("handles backfilled keybindings.json where old defaults follow workspace.focus*, while honoring custom overrides and unassign", () => {
    const directionalRules = DEFAULT_KEYBINDINGS.filter(
      (rule) =>
        rule.command.startsWith("workspace.focus") &&
        rule.command !== "workspace.focusNext" &&
        rule.command !== "workspace.focusPrevious",
    );
    const otherDefaults = DEFAULT_KEYBINDINGS.filter((rule) => !directionalRules.includes(rule));
    // Simulates startup backfill prepending new defaults ahead of previously persisted defaults.
    const backfilled = compileResolvedKeybindingsConfig([...directionalRules, ...otherDefaults]);
    expect(
      resolveWorkspaceDirectionShortcutCommand(ctrlKey("h"), backfilled, {
        platform: "MacIntel",
        context: { vimMode: true },
      }),
    ).toBe("workspace.focusLeft");

    // Unassigned workspace.focusLeft does not fire.
    const unassigned = compileResolvedKeybindingsConfig([
      ...otherDefaults,
      { key: "ctrl+h", command: "workspace.focusLeft", when: "false" },
    ]);
    expect(
      resolveWorkspaceDirectionShortcutCommand(ctrlKey("h"), unassigned, {
        platform: "MacIntel",
        context: { vimMode: true },
      }),
    ).toBeNull();

    // Explicit custom binding on ctrl+h wins over backfilled workspace.focusLeft.
    const customOverride = compileResolvedKeybindingsConfig([
      ...directionalRules,
      ...otherDefaults,
      { key: "ctrl+h", command: "chat.new" },
    ]);
    expect(
      resolveWorkspaceDirectionShortcutCommand(ctrlKey("h"), customOverride, {
        platform: "MacIntel",
        context: { vimMode: true },
      }),
    ).toBeNull();
  });
});
