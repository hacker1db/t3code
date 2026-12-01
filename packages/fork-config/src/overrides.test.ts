// @effect-diagnostics nodeBuiltinImport:off -- The controller tests edit real files and wait for the watcher.
import * as NodeFS from "node:fs";

import { afterEach, assert, describe, it } from "@effect/vitest";

import { LuaConfigController, type LuaConfigState } from "./controller.ts";
import {
  ABSENT_BASELINE,
  applyOverrides,
  EMPTY_OVERRIDES,
  LockedByInitLuaError,
  overridesPaths,
  reconcileOverrides,
  setOverrides,
} from "./overrides.ts";
import { makeTempConfig } from "./testUtils.ts";

const fixtures: Array<{ cleanup: () => void }> = [];
const stops: Array<() => void> = [];
afterEach(() => {
  for (const stop of stops.splice(0)) stop();
  for (const fixture of fixtures.splice(0)) fixture.cleanup();
});

const init = {
  sections: {
    client: { diffLayout: "stacked", composerVimMode: true },
    theme: "dark-night",
    providers: { codex: { driver: "codex", config: {} } },
  },
  locks: ["providers", "client.composerVimMode"],
};

describe("overrides", () => {
  it("layers defaults < init.lua < overrides.lua, except where init.lua locks", () => {
    const state = setOverrides(
      EMPTY_OVERRIDES,
      [
        { path: "client.diffLayout", value: "split" },
        { path: "client.wordWrap", value: false },
        { path: "theme", value: "eldritch" },
      ],
      init,
    );
    const effective = applyOverrides(init, {
      ...state.entries,
      "client.composerVimMode": false,
    });
    assert.deepStrictEqual(effective.sections.client, {
      diffLayout: "split",
      composerVimMode: true,
      wordWrap: false,
    });
    assert.strictEqual(effective.sections.theme, "eldritch");
    assert.strictEqual(effective.provenance["client.diffLayout"], "overrides.lua");
    assert.strictEqual(effective.provenance["client.composerVimMode"], "locked");
    assert.strictEqual(effective.provenance.providers, "locked");
    assert.strictEqual(state.meta.baselines["client.wordWrap"], ABSENT_BASELINE);
  });

  it("refuses UI writes to locked paths", () => {
    assert.throws(
      () => setOverrides(EMPTY_OVERRIDES, [{ path: "providers.codex", value: {} }], init),
      LockedByInitLuaError,
    );
    assert.throws(
      () => setOverrides(EMPTY_OVERRIDES, [{ path: "client.composerVimMode", value: false }], init),
      LockedByInitLuaError,
    );
  });

  it("drops an override set back to init.lua's value", () => {
    const set = setOverrides(
      EMPTY_OVERRIDES,
      [{ path: "client.diffLayout", value: "split" }],
      init,
    );
    const back = setOverrides(set, [{ path: "client.diffLayout", value: "stacked" }], init);
    assert.deepStrictEqual(back.entries, {});
  });

  it("prunes an override when init.lua changes that key", () => {
    const state = setOverrides(
      EMPTY_OVERRIDES,
      [
        { path: "client.diffLayout", value: "split" },
        { path: "theme", value: "eldritch" },
      ],
      init,
    );
    const edited = { ...init, sections: { ...init.sections, theme: "solarized" } };
    const result = reconcileOverrides(state, edited);
    assert.deepStrictEqual(result.state.entries, { "client.diffLayout": "split" });
    assert.deepStrictEqual(result.pruned, [{ path: "theme", reason: "init.lua changed" }]);
  });
});

function nextState(controller: LuaConfigController, predicate: (state: LuaConfigState) => boolean) {
  return new Promise<LuaConfigState>((resolve) => {
    const unsubscribe = controller.subscribe((state) => {
      if (!predicate(state)) return;
      unsubscribe();
      resolve(state);
    });
  });
}

function setupController(files: Record<string, string>) {
  const fixture = makeTempConfig(files);
  fixtures.push(fixture);
  const controller = new LuaConfigController({
    location: fixture.location,
    userdataDir: fixture.userdataDir,
    host: fixture.host,
    env: {},
    debounceMs: 20,
    pollMs: 50,
  });
  return { fixture, controller };
}

describe("LuaConfigController", () => {
  it("writes overrides.lua beside the data, reads it back and prunes it on init.lua edits", async () => {
    const { fixture, controller } = setupController({
      "init.lua": 'return { client = { diffLayout = "stacked" }, theme = "dark-night" }',
    });
    await controller.reload();
    await controller.writeOverrides([
      { path: "client.diffLayout", value: "split" },
      { path: "theme", value: "eldritch" },
    ]);
    const paths = overridesPaths(fixture.userdataDir);
    assert.include(NodeFS.readFileSync(paths.overrides, "utf8"), 'diffLayout = "split"');
    assert.isFalse(NodeFS.existsSync(`${fixture.configDir}/overrides.lua`));

    const reread = await controller.reload();
    assert.deepStrictEqual(reread.overrides.entries, {
      "client.diffLayout": "split",
      theme: "eldritch",
    });

    fixture.write(
      "init.lua",
      'return { client = { diffLayout = "stacked" }, theme = "solarized" }',
    );
    const pruned = await controller.reload();
    assert.deepStrictEqual(pruned.overrides.entries, { "client.diffLayout": "split" });
    assert.deepStrictEqual(pruned.effective?.sections.theme, "solarized");

    await controller.resetOverrides();
    assert.isFalse(NodeFS.existsSync(paths.overrides));
  });

  it("keeps the last good config while init.lua is broken, then recovers", async () => {
    const { fixture, controller } = setupController({
      "init.lua": "return { client = { composerVimMode = false } }",
    });
    await controller.reload();
    stops.push(controller.watch());

    const broken = nextState(controller, (state) => state.status === "error");
    fixture.write("init.lua", "return { client = { composerVimMode = false }");
    const failed = await broken;
    assert.strictEqual(failed.diagnostics[0]?.severity, "error");
    assert.isTrue(failed.diagnostics[0]?.file?.endsWith("init.lua"));
    assert.deepStrictEqual(failed.effective?.sections.client, { composerVimMode: false });

    const fixed = nextState(
      controller,
      (state) =>
        state.status === "loaded" &&
        (state.effective?.sections.client as { composerVimMode?: boolean } | undefined)
          ?.composerVimMode === true,
    );
    fixture.write("init.lua", "return { client = { composerVimMode = true } }");
    const recovered = await fixed;
    assert.deepStrictEqual(recovered.diagnostics, []);
  });

  it("reloads a module that init.lua requires", async () => {
    const { fixture, controller } = setupController({
      "init.lua": 'return { theme = require("theme") }',
      "lua/theme.lua": 'return "a"',
    });
    await controller.reload();
    stops.push(controller.watch());
    const changed = nextState(controller, (state) => state.effective?.sections.theme === "b");
    fixture.write("lua/theme.lua", 'return "b"');
    assert.strictEqual((await changed).status, "loaded");
  });
});
