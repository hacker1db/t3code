import { readMachineFingerprint } from "@t3tools/shared/machineFingerprint";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Schema from "effect/Schema";

import * as DesktopEnvironment from "../../app/DesktopEnvironment.ts";
import * as DesktopLifecycle from "../../app/DesktopLifecycle.ts";
import * as DesktopAppSettings from "../../settings/DesktopAppSettings.ts";
import * as IpcChannels from "../channels.ts";
import { makeIpcMethod, makeSyncIpcMethod } from "../DesktopIpc.ts";

export const getLocalEnvironmentEnabled = makeSyncIpcMethod({
  channel: IpcChannels.GET_LOCAL_ENVIRONMENT_ENABLED_CHANNEL,
  result: Schema.Boolean,
  handler: Effect.fn("desktop.ipc.localEnvironment.getEnabled")(function* () {
    const appSettings = yield* DesktopAppSettings.DesktopAppSettings;
    return (yield* appSettings.get).localEnvironmentEnabled;
  }),
});

export const setLocalEnvironmentEnabled = makeIpcMethod({
  channel: IpcChannels.SET_LOCAL_ENVIRONMENT_ENABLED_CHANNEL,
  payload: Schema.Boolean,
  result: Schema.Void,
  handler: Effect.fn("desktop.ipc.localEnvironment.setEnabled")(function* (enabled) {
    const appSettings = yield* DesktopAppSettings.DesktopAppSettings;
    const lifecycle = yield* DesktopLifecycle.DesktopLifecycle;
    const change = yield* appSettings.setLocalEnvironmentEnabled(enabled);
    if (change.changed) {
      yield* lifecycle.relaunch(`localEnvironmentEnabled=${enabled}`);
    }
  }),
});

// A background service sharing this app's T3 home records its environment ID in the same state dir.
export const getHostEnvironmentId = makeIpcMethod({
  channel: IpcChannels.GET_HOST_ENVIRONMENT_ID_CHANNEL,
  payload: Schema.Void,
  result: Schema.NullOr(Schema.String),
  handler: Effect.fn("desktop.ipc.localEnvironment.getHostEnvironmentId")(function* () {
    const environment = yield* DesktopEnvironment.DesktopEnvironment;
    const fileSystem = yield* FileSystem.FileSystem;
    const contents = yield* fileSystem
      .readFileString(environment.path.join(environment.stateDir, "environment-id"))
      .pipe(Effect.orElseSucceed(() => ""));
    return contents.trim() || null;
  }),
});

/** Servers on this machine report the same salted fingerprint in their authenticated config. */
export const getMachineFingerprint = makeIpcMethod({
  channel: IpcChannels.GET_MACHINE_FINGERPRINT_CHANNEL,
  payload: Schema.Void,
  result: Schema.NullOr(Schema.String),
  handler: Effect.fn("desktop.ipc.localEnvironment.getMachineFingerprint")(function* () {
    return yield* readMachineFingerprint;
  }),
});

// The renderer matches fingerprints against each environment's config, which only it receives.
let sameMachineEnvironmentIds: ReadonlySet<string> = new Set();

export const setSameMachineEnvironmentIds = makeIpcMethod({
  channel: IpcChannels.SET_SAME_MACHINE_ENVIRONMENT_IDS_CHANNEL,
  payload: Schema.Array(Schema.String),
  result: Schema.Void,
  handler: Effect.fn("desktop.ipc.localEnvironment.setSameMachineEnvironmentIds")(
    function* (environmentIds) {
      yield* Effect.sync(() => {
        sameMachineEnvironmentIds = new Set(environmentIds);
      });
    },
  ),
});

/** Whether a connected environment runs on this machine, so its paths are this machine's files. */
export const isSameMachineEnvironmentId = Effect.fn(
  "desktop.ipc.localEnvironment.isSameMachineEnvironmentId",
)(function* (environmentId: string) {
  if (sameMachineEnvironmentIds.has(environmentId)) return true;
  return (yield* getHostEnvironmentId.handler(undefined)) === environmentId;
});

/** Whether any connected environment runs on this machine, even with the Local environment off. */
export const hasSameMachineEnvironment = (): boolean => sameMachineEnvironmentIds.size > 0;
