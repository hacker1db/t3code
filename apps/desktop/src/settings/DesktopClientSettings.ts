import {
  ClientSettingsSchema,
  DEFAULT_CLIENT_SETTINGS,
  type ClientSettings,
} from "@t3tools/contracts";
import {
  currentHostInfo,
  LuaConfigController,
  luaClientSettingsSection,
  luaConfigExists,
  resolveConfigLocation,
} from "@t3tools/fork-config";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { fromLenientJson } from "@t3tools/shared/schemaJson";
import { resolveSymlinkTarget } from "@t3tools/shared/symlink";
import * as Context from "effect/Context";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as Ref from "effect/Ref";

import * as DesktopEnvironment from "../app/DesktopEnvironment.ts";

const ClientSettingsJson = fromLenientJson(ClientSettingsSchema);
const decodeClientSettingsDocument = Schema.decodeEffect(
  fromLenientJson(Schema.Record(Schema.String, Schema.Unknown)),
);
const decodeClientSettingsValue = Schema.decodeUnknownEffect(ClientSettingsSchema);
const decodeClientSettingsJson = Effect.fnUntraced(function* (raw: string) {
  const document = yield* decodeClientSettingsDocument(raw);
  // Select the shape before validation so invalid legacy settings cannot become defaults.
  return yield* decodeClientSettingsValue(
    Object.hasOwn(document, "settings") ? document.settings : document,
  );
});
const encodeClientSettingsJson = Schema.encodeEffect(ClientSettingsJson);
const encodeClientSettingsUnknownSync = Schema.encodeUnknownSync(ClientSettingsSchema);
const decodeClientSettingsExit = Schema.decodeUnknownExit(ClientSettingsSchema);

const isPlainObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** init.lua's `client` section (with overrides.lua) over client-settings.json. */
function withLuaClientSettings(
  stored: Option.Option<ClientSettings>,
  luaConfig: LuaConfigController | undefined,
): Option.Option<ClientSettings> {
  const luaClient = luaClientSettingsSection(luaConfig?.current.effective);
  if (!isPlainObject(luaClient)) return stored;
  const base = encodeClientSettingsUnknownSync(
    Option.getOrElse(stored, () => DEFAULT_CLIENT_SETTINGS),
  ) as Record<string, unknown>;
  const decoded = decodeClientSettingsExit({ ...base, ...luaClient });
  return decoded._tag === "Success" ? Option.some(decoded.value) : stored;
}

export class DesktopClientSettingsReadError extends Schema.TaggedError<DesktopClientSettingsReadError>()(
  "DesktopClientSettingsReadError",
  {
    operation: Schema.Literals(["read-file", "decode-document"]),
    path: Schema.String,
    cause: Schema.Defect(),
  },
) {
  override get message(): string {
    return `Desktop client settings read failed during ${this.operation} at ${this.path}.`;
  }
}

const DesktopClientSettingsWriteOperation = Schema.Literals([
  "create-temporary-file-name",
  "resolve-symlink",
  "encode-document",
  "create-directory",
  "write-temporary-file",
  "replace-settings-file",
]);

export class DesktopClientSettingsWriteError extends Schema.TaggedError<DesktopClientSettingsWriteError>()(
  "DesktopClientSettingsWriteError",
  {
    operation: DesktopClientSettingsWriteOperation,
    path: Schema.String,
    cause: Schema.Defect(),
  },
) {
  override get message(): string {
    return `Desktop client settings write failed during ${this.operation} at ${this.path}.`;
  }
}

export class DesktopClientSettings extends Context.Service<
  DesktopClientSettings,
  {
    readonly get: Effect.Effect<Option.Option<ClientSettings>, DesktopClientSettingsReadError>;
    readonly set: (
      settings: ClientSettings,
    ) => Effect.Effect<void, DesktopClientSettingsWriteError>;
  }
>()("@t3tools/desktop/settings/DesktopClientSettings") {}

const readClientSettings = (
  fileSystem: FileSystem.FileSystem,
  settingsPath: string,
): Effect.Effect<Option.Option<ClientSettings>, DesktopClientSettingsReadError> =>
  fileSystem.readFileString(settingsPath).pipe(
    Effect.asSome,
    Effect.catchTags({
      PlatformError: (cause) =>
        cause.reason._tag === "NotFound"
          ? Effect.succeed(Option.none<string>())
          : Effect.logWarning("Could not read desktop client settings.", cause).pipe(
              Effect.annotateLogs({ settingsPath }),
              Effect.andThen(
                Effect.fail(
                  new DesktopClientSettingsReadError({
                    operation: "read-file",
                    path: settingsPath,
                    cause,
                  }),
                ),
              ),
            ),
    }),
    Effect.flatMap(
      Option.match({
        onNone: () => Effect.succeed(Option.none<ClientSettings>()),
        onSome: (raw) =>
          decodeClientSettingsJson(raw).pipe(
            Effect.asSome,
            Effect.catchTags({
              SchemaError: (cause) =>
                Effect.logWarning("Could not decode desktop client settings.", cause).pipe(
                  Effect.annotateLogs({ settingsPath }),
                  Effect.andThen(
                    Effect.fail(
                      new DesktopClientSettingsReadError({
                        operation: "decode-document",
                        path: settingsPath,
                        cause,
                      }),
                    ),
                  ),
                ),
            }),
          ),
      }),
    ),
  );

const writeClientSettings = Effect.fnUntraced(function* (input: {
  readonly fileSystem: FileSystem.FileSystem;
  readonly path: Path.Path;
  readonly settingsPath: string;
  readonly settings: ClientSettings;
  readonly suffix: string;
}): Effect.fn.Return<void, DesktopClientSettingsWriteError> {
  const targetPath = yield* resolveSymlinkTarget(input.settingsPath).pipe(
    Effect.provideService(FileSystem.FileSystem, input.fileSystem),
    Effect.provideService(Path.Path, input.path),
    Effect.mapError(
      (cause) =>
        new DesktopClientSettingsWriteError({
          operation: "resolve-symlink",
          path: input.settingsPath,
          cause,
        }),
    ),
  );
  const directory = input.path.dirname(targetPath);
  const tempPath = `${targetPath}.${process.pid}.${input.suffix}.tmp`;
  const encoded = yield* encodeClientSettingsJson(input.settings).pipe(
    Effect.mapError(
      (cause) =>
        new DesktopClientSettingsWriteError({
          operation: "encode-document",
          path: input.settingsPath,
          cause,
        }),
    ),
  );
  yield* input.fileSystem.makeDirectory(directory, { recursive: true }).pipe(
    Effect.mapError(
      (cause) =>
        new DesktopClientSettingsWriteError({
          operation: "create-directory",
          path: directory,
          cause,
        }),
    ),
  );
  yield* Effect.gen(function* () {
    yield* input.fileSystem.writeFileString(tempPath, `${encoded}\n`).pipe(
      Effect.mapError(
        (cause) =>
          new DesktopClientSettingsWriteError({
            operation: "write-temporary-file",
            path: tempPath,
            cause,
          }),
      ),
    );
    yield* input.fileSystem.rename(tempPath, targetPath).pipe(
      Effect.mapError(
        (cause) =>
          new DesktopClientSettingsWriteError({
            operation: "replace-settings-file",
            path: input.settingsPath,
            cause,
          }),
      ),
    );
  }).pipe(Effect.ensuring(input.fileSystem.remove(tempPath, { force: true }).pipe(Effect.ignore)));
});

export const make = Effect.gen(function* () {
  const environment = yield* DesktopEnvironment.DesktopEnvironment;
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const random = yield* SecureRandom.SecureRandom;
  const env = yield* HostProcess.Environment;
  const arch = yield* HostProcess.Architecture;
  const location = resolveConfigLocation({
    env,
    homeDirectory: environment.homeDirectory,
    platform: environment.platform,
  });
  const userdataDir = path.dirname(environment.clientSettingsPath);
  // Without init.lua nothing below runs and client settings are exactly the JSON file.
  const luaConfig =
    env.VITEST === undefined && luaConfigExists(location)
      ? new LuaConfigController({
          location,
          userdataDir,
          env,
          host: currentHostInfo({
            platform: environment.platform,
            arch,
            configDir: location.configDir,
            dataDir: path.dirname(userdataDir),
            homeDirectory: environment.homeDirectory,
          }),
        })
      : undefined;
  const reloadLua =
    luaConfig === undefined ? Effect.void : Effect.promise(() => luaConfig.reload());

  // Keys init.lua sets are saved to overrides.lua, so init.lua stays the source of truth.
  const writeLuaClientKeys = (settings: ClientSettings) =>
    Effect.promise(async () => {
      const luaClient = luaClientSettingsSection(luaConfig?.current.effective);
      const snapshot = luaConfig?.current.snapshot;
      if (luaConfig === undefined || snapshot === undefined || !isPlainObject(luaClient)) return;
      const encoded = encodeClientSettingsUnknownSync(settings) as Record<string, unknown>;
      const writes = Object.keys(luaClient)
        .filter((key) => JSON.stringify(encoded[key]) !== JSON.stringify(luaClient[key]))
        .map((key) => ({ path: `client.${key}`, value: encoded[key] }));
      if (writes.length > 0) await luaConfig.writeOverrides(writes);
    });

  return DesktopClientSettings.of({
    get: reloadLua.pipe(
      Effect.andThen(readClientSettings(fileSystem, environment.clientSettingsPath)),
      Effect.map((stored) => withLuaClientSettings(stored, luaConfig)),
      Effect.withSpan("desktop.clientSettings.get"),
    ),
    set: Effect.fn("desktop.clientSettings.set")(function (settings) {
      return writeLuaClientKeys(settings).pipe(
        Effect.ignoreCause({ log: true }),
        Effect.andThen(random.uuidV4()),
        Effect.map((uuid: string) => uuid.replace(/-/g, "")),
        Effect.flatMap((suffix) =>
          writeClientSettings({
            fileSystem,
            path,
            settingsPath: environment.clientSettingsPath,
            settings,
            suffix,
          }),
        ),
      );
    }),
  });
});

export const layer = Layer.effect(DesktopClientSettings, make);

export const layerTest = (initialSettings: Option.Option<ClientSettings> = Option.none()) =>
  Layer.effect(
    DesktopClientSettings,
    Effect.gen(function* () {
      const settingsRef = yield* Ref.make(initialSettings);
      return DesktopClientSettings.of({
        get: Ref.get(settingsRef),
        set: Effect.fn("DesktopClientSettings.set")(function (settings) {
          return Ref.set(settingsRef, Option.some(settings));
        }),
      });
    }),
  );
