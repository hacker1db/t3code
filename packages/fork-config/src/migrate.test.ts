// @effect-diagnostics nodeBuiltinImport:off -- Migration reads JSON fixtures from disk like the real CLI.
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

import { ClientSettingsSchema, type KeybindingRule, ServerSettings } from "@t3tools/contracts";
import { DEFAULT_KEYBINDINGS } from "@t3tools/shared/keybindings";
import { afterEach, assert, describe, it } from "@effect/vitest";
import * as Schema from "effect/Schema";

import { loadLuaConfig } from "./config.ts";
import { resolveKeybindingsWithLua } from "./keybindings.ts";
import { planMigration, writeMigration } from "./migrate.ts";
import { makeTempConfig } from "./testUtils.ts";

const fixtures: Array<{ cleanup: () => void }> = [];
afterEach(() => {
  for (const fixture of fixtures.splice(0)) fixture.cleanup();
});

const clientJson = {
  notificationMode: "notifications",
  diffColorScheme: "blue-orange",
  loadBalancingEnabled: true,
  loadBalancingWeights: { "d8c09593-70e4-4987-b966-021bda8c02df": 50 },
  browserProfiles: [],
  composerVimMode: false,
  fontSizeCode: 13,
  onboardingCompletedAt: "2026-10-04T00:00:00.000Z",
};

const customRules: KeybindingRule[] = [
  { key: "mod+alt+o", command: "editor.openFavorite" },
  ...DEFAULT_KEYBINDINGS.filter((rule) => rule.command !== "terminal.toggle"),
  { key: "mod+shift+j", command: "terminal.toggle" },
];

const settingsJson = {
  worktreeManager: "worktrunk",
  newWorktreesStartFromOrigin: true,
  sourceControlWritingStyle: { mode: "conventional_commits" },
  previousWorktreesDirectories: ["/old"],
  defaultTheme: "dark-night",
  providerInstances: {
    codex_work: { driver: "codex", displayName: "Codex · work", config: { homePath: "/w" } },
  },
};

const theme = {
  version: 1,
  id: "dark-night",
  name: "Dark Night",
  appearance: "dark",
  colors: { canvas: "oklch(0.15 0.01 284)" },
};

function writeJson(dir: string, name: string, value: unknown) {
  NodeFS.mkdirSync(NodePath.dirname(NodePath.join(dir, name)), { recursive: true });
  NodeFS.writeFileSync(NodePath.join(dir, name), JSON.stringify(value, null, 2));
}

describe("planMigration", () => {
  it("round-trips JSON through init.lua to the same decoded settings", async () => {
    const fixture = makeTempConfig();
    fixtures.push(fixture);
    const source = fixture.userdataDir;
    writeJson(source, "client-settings.json", clientJson);
    writeJson(source, "keybindings.json", customRules);
    writeJson(source, "settings.json", settingsJson);
    writeJson(source, "themes/dark-night.json", theme);
    const before = NodeFS.readdirSync(source, { recursive: true }).toSorted();

    const plan = planMigration({ userdataDir: source });
    writeMigration(plan, fixture.configDir);
    assert.deepStrictEqual(NodeFS.readdirSync(source, { recursive: true }).toSorted(), before);

    const result = await loadLuaConfig({ location: fixture.location, host: fixture.host, env: {} });
    if (result._tag !== "Loaded") assert.fail(JSON.stringify(result));
    const { sections, decoded } = result.snapshot;

    const decodeClient = Schema.decodeUnknownSync(ClientSettingsSchema);
    const { onboardingCompletedAt: _dropped, ...preferences } = clientJson;
    assert.deepStrictEqual(decoded.client, decodeClient(preferences));
    assert.notProperty(sections.client as object, "fontSizeCode");

    const resolved = (items: ReadonlyArray<unknown>) =>
      items.map((item) => JSON.stringify(item)).toSorted();
    assert.deepStrictEqual(
      resolved(resolveKeybindingsWithLua([], decoded.keybindings)),
      resolved(resolveKeybindingsWithLua(customRules, undefined)),
    );

    const decodeServer = Schema.decodeUnknownSync(ServerSettings);
    assert.deepStrictEqual(
      decoded.server,
      decodeServer({
        worktreeManager: "worktrunk",
        newWorktreesStartFromOrigin: true,
        sourceControlWritingStyle: { mode: "conventional_commits" },
      }),
    );
    assert.strictEqual(sections.theme, "dark-night");
    assert.deepStrictEqual(sections.providers, settingsJson.providerInstances);
    const { id: _id, ...themeFile } = theme;
    assert.deepStrictEqual((sections.themes as Record<string, unknown>)["dark-night"], themeFile);
  });

  it("writes discovery code for dotfiles profiles.json", () => {
    const fixture = makeTempConfig();
    fixtures.push(fixture);
    writeJson(fixture.root, "dotfiles/profiles.json", {
      claudeLabels: { subscription: "work" },
      codexHomes: { foundry: "~/.codex-foundry" },
    });
    const plan = planMigration({ dotfilesDir: NodePath.join(fixture.root, "dotfiles") });
    const providers = plan.files.find((file) => file.path === "lua/providers.lua");
    assert.include(providers?.contents ?? "", 'foundry = "~/.codex-foundry"');
    assert.include(plan.files[0]?.contents ?? "", 'providers = require("providers")');
  });
});
