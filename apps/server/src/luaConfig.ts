import {
  currentHostInfo,
  LuaConfigController,
  type LuaConfigState,
  resolveConfigLocation,
} from "@t3tools/fork-config";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Queue from "effect/Queue";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";

import type { ServerLuaConfig } from "@t3tools/contracts";

import * as ServerConfig from "./config.ts";

export class LuaConfigWriteError extends Schema.TaggedError<LuaConfigWriteError>()(
  "LuaConfigWriteError",
  {
    path: Schema.optional(Schema.String),
    locked: Schema.Boolean,
    cause: Schema.optional(Schema.Defect()),
  },
) {
  override get message(): string {
    return this.locked
      ? `${this.path ?? "This setting"} is locked by init.lua`
      : `Could not save the change to overrides.lua: ${String(this.cause)}`;
  }
}

/**
 * `~/.config/zerobit-code/init.lua` and the overrides the app writes beside its data. Status
 * `absent` (no init.lua) means every consumer behaves exactly as it does without Lua support.
 */
export class LuaConfig extends Context.Service<
  LuaConfig,
  {
    /** Synchronous so settings can be layered inside pure functions. */
    readonly currentUnsafe: () => LuaConfigState;
    readonly current: Effect.Effect<LuaConfigState>;
    /** Each state after a reload or an overrides write. */
    readonly changes: Stream.Stream<LuaConfigState>;
    readonly reload: Effect.Effect<LuaConfigState>;
    readonly writeOverrides: (
      writes: ReadonlyArray<{ readonly path: string; readonly value: unknown }>,
    ) => Effect.Effect<LuaConfigState, LuaConfigWriteError>;
    readonly resetOverrides: (
      paths?: ReadonlyArray<string>,
    ) => Effect.Effect<LuaConfigState, LuaConfigWriteError>;
  }
>()("t3/luaConfig") {}

const toWriteError = (cause: unknown) =>
  new LuaConfigWriteError({
    locked:
      typeof cause === "object" &&
      cause !== null &&
      "_tag" in cause &&
      cause._tag === "LockedByInitLuaError",
    path:
      typeof cause === "object" && cause !== null && "path" in cause
        ? String(cause.path)
        : undefined,
    cause,
  });

const SECTION_TO_SETTINGS_KEY: Readonly<Record<string, string>> = {
  theme: "defaultTheme",
  appearance: "defaultAppearance",
  providers: "providerInstances",
};

/** `server.x` → `x`, `theme` → `defaultTheme`; client and other sections are not server keys. */
function settingsKeyOf(path: string): string | undefined {
  if (path.startsWith("server.")) return path.slice("server.".length);
  return SECTION_TO_SETTINGS_KEY[path];
}

/** What Settings needs to badge rows; undefined when there is no init.lua. */
export function summarizeForClients(state: LuaConfigState): ServerLuaConfig | undefined {
  if (state.status === "absent") return undefined;
  const settings: Record<string, ServerLuaConfig["settings"][string]> = {};
  const locations: Record<string, ServerLuaConfig["locations"][string]> = {};
  const initValues: Record<string, unknown> = {};
  for (const [path, source] of Object.entries(state.effective?.provenance ?? {})) {
    const key = settingsKeyOf(path);
    if (key !== undefined) settings[key] = source;
  }
  for (const [path, location] of Object.entries(state.snapshot?.locations ?? {})) {
    const key = settingsKeyOf(path);
    if (key === undefined) continue;
    locations[key] =
      location.line === undefined
        ? { file: location.file }
        : { file: location.file, line: location.line };
    const [section, field] = path.split(/\.(.*)/s);
    const value = state.snapshot?.sections[section as keyof typeof state.snapshot.sections];
    initValues[key] =
      field === undefined
        ? value
        : value !== null && typeof value === "object"
          ? (value as Record<string, unknown>)[field]
          : undefined;
  }
  return {
    status: state.status,
    entryFile: state.location.entryFile,
    settings,
    locations,
    initValues,
    diagnostics: state.diagnostics.map((diagnostic) => ({
      severity: diagnostic.severity,
      message: diagnostic.message,
      ...(diagnostic.path === undefined ? {} : { path: diagnostic.path }),
      ...(diagnostic.file === undefined ? {} : { file: diagnostic.file }),
      ...(diagnostic.line === undefined ? {} : { line: diagnostic.line }),
    })),
  };
}

export const makeFromController = (controller: LuaConfigController) =>
  LuaConfig.of({
    currentUnsafe: () => controller.current,
    current: Effect.sync(() => controller.current),
    changes: Stream.callback<LuaConfigState>(
      (queue) =>
        Effect.acquireRelease(
          Effect.sync(() => controller.subscribe((state) => Queue.offerUnsafe(queue, state))),
          (unsubscribe) => Effect.sync(unsubscribe),
        ),
      { bufferSize: 1, strategy: "sliding" },
    ),
    reload: Effect.promise(() => controller.reload()),
    writeOverrides: Effect.fn("LuaConfig.writeOverrides")(function* (writes) {
      return yield* Effect.tryPromise({
        try: () => controller.writeOverrides(writes),
        catch: toWriteError,
      });
    }),
    resetOverrides: Effect.fn("LuaConfig.resetOverrides")(function* (paths) {
      return yield* Effect.tryPromise({
        try: () => controller.resetOverrides(paths),
        catch: toWriteError,
      });
    }),
  });

const make = Effect.gen(function* () {
  const { settingsPath } = yield* ServerConfig.ServerConfig;
  const path = yield* Path.Path;
  const env = yield* HostProcess.Environment;
  const homeDirectory = yield* HostProcess.HomeDirectory;
  const platform = yield* HostProcess.Platform;
  const arch = yield* HostProcess.Architecture;
  const userdataDir = path.dirname(settingsPath);
  const located = resolveConfigLocation({ env, homeDirectory, platform });
  // Test runs never pick up the developer's own init.lua unless a test names one.
  const location =
    env.VITEST !== undefined && !located.explicit
      ? { ...located, entryFile: path.join(userdataDir, "no-init.lua") }
      : located;
  const controller = new LuaConfigController({
    location,
    userdataDir,
    env,
    host: currentHostInfo({
      platform,
      arch,
      configDir: location.configDir,
      dataDir: path.dirname(userdataDir),
      homeDirectory,
    }),
  });
  const state = yield* Effect.promise(() => controller.reload());
  if (state.status === "error") {
    yield* Effect.logWarning("init.lua failed to load; using settings.json alone", {
      diagnostics: state.diagnostics,
    });
  }
  yield* Effect.acquireRelease(
    Effect.sync(() => controller.watch()),
    (stop) => Effect.sync(stop),
  );
  return makeFromController(controller);
});

export const layer = Layer.effect(LuaConfig, make);
