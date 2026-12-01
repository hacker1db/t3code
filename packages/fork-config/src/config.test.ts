import { afterEach, assert, describe, it } from "@effect/vitest";

import { loadLuaConfig, type LuaConfigLoad, resolveConfigLocation } from "./config.ts";
import { generateLuaLsStubs } from "./lualsGenerator.ts";
import { makeTempConfig } from "./testUtils.ts";

const fixtures: Array<{ cleanup: () => void }> = [];
afterEach(() => {
  for (const fixture of fixtures.splice(0)) fixture.cleanup();
});

async function load(files: Record<string, string>) {
  const fixture = makeTempConfig(files);
  fixtures.push(fixture);
  return {
    fixture,
    result: await loadLuaConfig({ location: fixture.location, host: fixture.host, env: {} }),
  };
}

function loaded(result: LuaConfigLoad) {
  if (result._tag !== "Loaded") {
    assert.fail(`expected a loaded config, got ${JSON.stringify(result)}`);
  }
  return result.snapshot;
}

function failed(result: LuaConfigLoad) {
  if (result._tag !== "Failed") assert.fail(`expected a failure, got ${result._tag}`);
  return result.diagnostics;
}

describe("resolveConfigLocation", () => {
  it("uses ZEROBIT_CONFIG as a directory or a file, else the brand config dir", () => {
    assert.deepStrictEqual(
      resolveConfigLocation({
        env: { ZEROBIT_CONFIG: "/x/cfg" },
        homeDirectory: "/home/u",
        platform: "linux",
      }),
      { entryFile: "/x/cfg/init.lua", configDir: "/x/cfg", explicit: true },
    );
    assert.deepStrictEqual(
      resolveConfigLocation({
        env: { ZEROBIT_CONFIG: "~/c/main.lua" },
        homeDirectory: "/home/u",
        platform: "linux",
      }),
      { entryFile: "/home/u/c/main.lua", configDir: "/home/u/c", explicit: true },
    );
    assert.strictEqual(
      resolveConfigLocation({ env: {}, homeDirectory: "/home/u", platform: "linux" }).entryFile,
      "/home/u/.config/zerobit-code/init.lua",
    );
  });
});

describe("loadLuaConfig", () => {
  it("is Absent without init.lua, so callers keep their JSON behaviour", async () => {
    const { result } = await load({});
    assert.strictEqual(result._tag, "Absent");
  });

  it("turns {} into [] or {} by the schema at that position", async () => {
    const { result } = await load({
      "init.lua": `return {
        client = { browserProfiles = {}, loadBalancingWeights = {}, composerVimMode = false },
        server = { favorites = {} },
      }`,
    });
    const snapshot = loaded(result);
    assert.deepStrictEqual(snapshot.sections.client, {
      browserProfiles: [],
      loadBalancingWeights: {},
      composerVimMode: false,
    });
    assert.deepStrictEqual(snapshot.sections.server, { favorites: [] });
    assert.strictEqual(snapshot.decoded.client?.composerVimMode, false);
  });

  it("points a schema error at the Lua file and line", async () => {
    const { result } = await load({
      "init.lua": [
        "return {",
        "  client = {",
        "    composerVimMode = true,",
        '    diffLayout = "sideways",',
        "  },",
        "}",
      ].join("\n"),
    });
    const [diagnostic] = failed(result);
    assert.strictEqual(diagnostic?.path, "client.diffLayout");
    assert.isTrue(diagnostic?.file?.endsWith("init.lua"));
    assert.strictEqual(diagnostic?.line, 4);
  });

  it("points an error inside a required module at that module", async () => {
    const { result } = await load({
      "init.lua": 'return { client = require("client") }',
      "lua/client.lua": "return {\n  composerVimMode = true,\n  fontSzieCode = 13,\n}",
    });
    const [diagnostic] = failed(result);
    assert.strictEqual(diagnostic?.path, "client.fontSzieCode");
    assert.isTrue(diagnostic?.file?.endsWith("client.lua"));
    assert.strictEqual(diagnostic?.line, 3);
  });

  it("rejects unknown sections and records locks and key locations", async () => {
    const unknown = await load({ "init.lua": "return { clinet = {} }" });
    assert.match(failed(unknown.result)[0]?.message ?? "", /unknown section/);

    const { result } = await load({
      "init.lua":
        'return {\n  theme = "dark-night",\n  client = { composerVimMode = zerobit.lock(true) },\n}',
    });
    const snapshot = loaded(result);
    assert.deepStrictEqual(snapshot.locks, ["client.composerVimMode"]);
    assert.strictEqual(snapshot.locations.theme?.line, 2);
  });

  it("locks every section under meta.uiWrites = readonly", async () => {
    const { result } = await load({
      "init.lua": 'return { meta = { uiWrites = "readonly" }, theme = "x" }',
    });
    assert.sameMembers([...loaded(result).locks], ["meta", "theme"]);
  });
});

describe("generateLuaLsStubs", () => {
  it("describes every section from the schemas", () => {
    const stubs = generateLuaLsStubs();
    assert.include(stubs, "---@class zerobit.Config");
    assert.include(stubs, "---@field composerVimMode? boolean");
    assert.match(stubs, /---@field client\? zerobit\.client/);
    assert.match(stubs, /---@field worktreeManager\? "/);
  });
});
