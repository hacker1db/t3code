// @effect-diagnostics nodeBuiltinImport:off -- Fixtures write a real init.lua for the Lua runtime.
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import {
  type ManagedPolicyDocument,
  ProviderDriverKind,
  ProviderInstanceId,
  ServerSettingsPatch,
} from "@t3tools/contracts";
import { LuaConfigController } from "@t3tools/fork-config";
import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";

import * as ServerSecretStore from "./auth/ServerSecretStore.ts";
import * as ServerConfig from "./config.ts";
import * as LuaConfig from "./luaConfig.ts";
import * as SqlitePersistence from "./persistence/Sqlite.ts";
import * as ManagedPolicy from "./policy/ManagedPolicy.ts";
import * as ServerSettingsModule from "./serverSettings.ts";

const decodePatch = Schema.decodeUnknownEffect(ServerSettingsPatch);

/** A controller over a temp init.lua whose overrides live in the test's own userdata dir. */
const layerLuaConfig = (initLua: string | undefined) =>
  Layer.effect(
    LuaConfig.LuaConfig,
    Effect.gen(function* () {
      const { settingsPath } = yield* ServerConfig.ServerConfig;
      const root = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "zb-lua-server-"));
      yield* Effect.addFinalizer(() =>
        Effect.sync(() => NodeFS.rmSync(root, { recursive: true, force: true })),
      );
      if (initLua !== undefined) NodeFS.writeFileSync(NodePath.join(root, "init.lua"), initLua);
      const userdataDir = NodePath.dirname(settingsPath);
      const controller = new LuaConfigController({
        location: { entryFile: NodePath.join(root, "init.lua"), configDir: root, explicit: true },
        userdataDir,
        env: {},
        host: {
          host: "test",
          hostname: "test",
          os: "linux",
          arch: "x64",
          channel: "stable",
          home: root,
          configDir: root,
          dataDir: NodePath.dirname(userdataDir),
        },
      });
      yield* Effect.promise(() => controller.reload());
      return LuaConfig.makeFromController(controller);
    }),
  );

const layerSettings = (initLua: string | undefined, policy?: ManagedPolicyDocument) =>
  ServerSettingsModule.layer.pipe(
    Layer.provideMerge(layerLuaConfig(initLua)),
    Layer.provide(ServerSecretStore.layer),
    Layer.provide(ManagedPolicy.layerTest(policy)),
    Layer.provideMerge(Layer.fresh(SqlitePersistence.layerMemory)),
    Layer.provideMerge(
      Layer.fresh(ServerConfig.layerTest(process.cwd(), { prefix: "t3code-lua-config-test-" })),
    ),
  );

const files = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const { settingsPath } = yield* ServerConfig.ServerConfig;
  const read = (path: string) => fs.readFileString(path).pipe(Effect.orElseSucceed(() => ""));
  return {
    settings: yield* read(settingsPath),
    overrides: yield* read(NodePath.join(NodePath.dirname(settingsPath), "overrides.lua")),
  };
});

const LUA_SECRET = "sk-lua-secret-value";

const INIT_WITH_SECRET = `return {
  providers = {
    lua_codex = {
      driver = "codex",
      config = {},
      environment = { { name = "OPENAI_API_KEY", value = "${LUA_SECRET}", sensitive = true } },
    },
  },
}`;

const INIT = `return {
  theme = "dark-night",
  server = { defaultAutoPull = true, newWorktreesStartFromOrigin = zerobit.lock(true) },
  providers = { lua_codex = { driver = "codex", config = {} } },
}`;

it.layer(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer))(
  "server settings with init.lua",
  (it) => {
    it.effect("behaves exactly as settings.json alone when there is no init.lua", () =>
      Effect.gen(function* () {
        const service = yield* ServerSettingsModule.ServerSettingsService;
        const updated = yield* service.updateSettings({ defaultAutoPull: true });
        assert.isTrue(updated.defaultAutoPull);
        const { settings, overrides } = yield* files;
        assert.propertyVal(JSON.parse(settings), "defaultAutoPull", true);
        assert.strictEqual(overrides, "");
      }).pipe(Effect.provide(layerSettings(undefined))),
    );

    it.effect("lays init.lua over settings.json and saves its keys to overrides.lua", () =>
      Effect.gen(function* () {
        const service = yield* ServerSettingsModule.ServerSettingsService;
        const before = yield* service.getSettings;
        assert.isTrue(before.defaultAutoPull);
        assert.strictEqual(before.defaultTheme, "dark-night");
        assert.property(before.providerInstances, "lua_codex");

        const after = yield* service.updateSettings({
          defaultAutoPull: false,
          keepAwakeWhileAgentsWork: false,
        });
        assert.isFalse(after.defaultAutoPull);
        const { settings, overrides } = yield* files;
        assert.include(overrides, "defaultAutoPull = false");
        assert.notProperty(JSON.parse(settings), "defaultAutoPull");
        assert.propertyVal(JSON.parse(settings), "keepAwakeWhileAgentsWork", false);
      }).pipe(Effect.provide(layerSettings(INIT))),
    );

    it.effect("refuses writes init.lua locks, and edits to its provider instances", () =>
      Effect.gen(function* () {
        const service = yield* ServerSettingsModule.ServerSettingsService;
        const locked = yield* Effect.flip(
          service.updateSettings({ newWorktreesStartFromOrigin: false }),
        );
        assert.deepInclude(locked, { operation: "write-managed-setting", managedBy: "init.lua" });
        const provider = yield* Effect.flip(
          service.updateProviderInstance({
            operation: "remove",
            instanceId: ProviderInstanceId.make("lua_codex"),
          }),
        );
        assert.deepInclude(provider, { managedBy: "init.lua" });
        assert.strictEqual((yield* files).overrides, "");
      }).pipe(Effect.provide(layerSettings(INIT))),
    );

    it.effect(
      "runs the secret provider check on the whole patch before any overrides.lua write",
      () =>
        Effect.gen(function* () {
          const service = yield* ServerSettingsModule.ServerSettingsService;
          const patch = yield* decodePatch({
            defaultAutoPull: false,
            secretProviders: {
              personal: { kind: "openbao", label: "Vault", config: { address: "https://x" } },
            },
          });
          const error = yield* Effect.flip(service.updateSettings(patch));
          assert.deepInclude(error, { operation: "write-secret-provider" });
          assert.strictEqual((yield* files).overrides, "");
          assert.isTrue((yield* service.getSettings).defaultAutoPull);
        }).pipe(Effect.provide(layerSettings(INIT))),
    );

    it.effect("lets a managed policy lock win over init.lua and refuse the override", () =>
      Effect.gen(function* () {
        const service = yield* ServerSettingsModule.ServerSettingsService;
        assert.isFalse((yield* service.getSettings).defaultAutoPull);
        const error = yield* Effect.flip(service.updateSettings({ defaultAutoPull: true }));
        assert.deepInclude(error, {
          operation: "write-managed-setting",
          managedBy: "Example Corp",
        });
        assert.strictEqual((yield* files).overrides, "");
      }).pipe(
        Effect.provide(
          layerSettings(INIT, {
            schemaVersion: 1,
            organization: "Example Corp",
            settings: { defaultAutoPull: { value: false, locked: true } },
          }),
        ),
      ),
    );

    it.effect("summarizes init.lua provenance for Settings badges", () =>
      Effect.gen(function* () {
        const service = yield* ServerSettingsModule.ServerSettingsService;
        yield* service.updateSettings({ defaultAutoPull: false });
        const summary = LuaConfig.summarizeForClients((yield* LuaConfig.LuaConfig).currentUnsafe());
        assert.strictEqual(summary?.settings.defaultAutoPull, "overrides.lua");
        assert.strictEqual(summary?.settings.newWorktreesStartFromOrigin, "locked");
        assert.strictEqual(summary?.settings.defaultTheme, "init.lua");
        assert.strictEqual(summary?.settings.providerInstances, "init.lua");
        assert.notProperty(summary, "initValues");
        assert.strictEqual(summary?.locations.defaultAutoPull?.line, 3);
      }).pipe(Effect.provide(layerSettings(INIT))),
    );

    it.effect("resets an override through resetLuaOverrides so init.lua applies again", () =>
      Effect.gen(function* () {
        const service = yield* ServerSettingsModule.ServerSettingsService;
        yield* service.updateSettings({ defaultAutoPull: false });
        assert.include((yield* files).overrides, "defaultAutoPull");
        const reset = yield* service.resetLuaOverrides!(["defaultAutoPull"]);
        assert.isTrue(reset.defaultAutoPull);
        assert.strictEqual((yield* files).overrides, "");
      }).pipe(Effect.provide(layerSettings(INIT))),
    );

    it.effect(
      "sends clients no secret from init.lua, in settings or in the provenance summary",
      () =>
        Effect.gen(function* () {
          const service = yield* ServerSettingsModule.ServerSettingsService;
          const lua = yield* LuaConfig.LuaConfig;
          const settings = ServerSettingsModule.redactServerSettingsForClient(
            yield* service.getSettings,
            { secretReferences: true },
          );
          const summary = LuaConfig.summarizeForClients(lua.currentUnsafe());
          const wire = JSON.stringify({ settings, summary });
          assert.notInclude(wire, LUA_SECRET);
          assert.include(wire, "OPENAI_API_KEY");
        }).pipe(Effect.provide(layerSettings(INIT_WITH_SECRET))),
    );

    it("never echoes a secret value in diagnostics sent to clients", () => {
      const summary = LuaConfig.summarizeForClients({
        status: "error",
        location: { entryFile: "/c/init.lua", configDir: "/c", explicit: true },
        overridesFile: "/d/overrides.lua",
        snapshot: undefined,
        overrides: { entries: {}, meta: { version: 1, baselines: {} } },
        effective: undefined,
        diagnostics: [
          {
            severity: "error",
            path: "providers.codex.config.apiKey",
            message: `Expected a string shorter than 8, got "${LUA_SECRET}"`,
            file: "/c/init.lua",
            line: 4,
          },
          {
            severity: "error",
            path: "providers.codex.environment.0.value",
            message: `Expected a string, got "${LUA_SECRET}"`,
          },
          {
            severity: "error",
            path: "client.diffLayout",
            message: `Expected "stacked" | "split", got "${LUA_SECRET}"`,
          },
        ],
        pruned: [],
        revision: 1,
      });
      assert.notInclude(JSON.stringify(summary), LUA_SECRET);
      assert.strictEqual(summary?.diagnostics[0]?.line, 4);
    });

    it.effect("loads provider instances from init.lua", () =>
      Effect.gen(function* () {
        const service = yield* ServerSettingsModule.ServerSettingsService;
        const settings = yield* service.getSettings;
        assert.strictEqual(
          settings.providerInstances[ProviderInstanceId.make("lua_codex")]?.driver,
          ProviderDriverKind.make("codex"),
        );
      }).pipe(Effect.provide(layerSettings(INIT))),
    );
  },
);
