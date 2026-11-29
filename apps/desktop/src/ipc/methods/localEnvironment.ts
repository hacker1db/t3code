import {
  createSameMachineNonce,
  isValidSameMachineProof,
  readSameMachineKey,
} from "@t3tools/shared/sameMachineKey";
import * as Clock from "effect/Clock";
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

// Same-machine proof: the main process alone holds this OS user's same-machine key, issues
// single-use nonces, and checks each server's HMAC answer itself. The renderer only relays them,
// so it can never mark an environment as this machine on its own say-so.
const SAME_MACHINE_CHALLENGE_TTL_MS = 60_000;
const SAME_MACHINE_CHALLENGE_LIMIT = 64;

interface SameMachineChallenge {
  readonly nonce: string;
  readonly expiresAt: number;
}

const sameMachineChallenges = new Map<string, SameMachineChallenge>();
const verifiedSameMachineEnvironmentIds = new Set<string>();

export const createSameMachineChallenge = makeIpcMethod({
  channel: IpcChannels.CREATE_SAME_MACHINE_CHALLENGE_CHANNEL,
  payload: Schema.Void,
  result: Schema.NullOr(Schema.Struct({ challengeId: Schema.String, nonce: Schema.String })),
  handler: Effect.fn("desktop.ipc.localEnvironment.createSameMachineChallenge")(function* () {
    if ((yield* readSameMachineKey) === null) return null;
    const now = yield* Clock.currentTimeMillis;
    for (const [id, challenge] of sameMachineChallenges) {
      if (challenge.expiresAt <= now) sameMachineChallenges.delete(id);
    }
    // Oldest first, so a flood of requests cannot keep more than a bounded set alive.
    while (sameMachineChallenges.size >= SAME_MACHINE_CHALLENGE_LIMIT) {
      const oldest = sameMachineChallenges.keys().next().value;
      if (oldest === undefined) break;
      sameMachineChallenges.delete(oldest);
    }
    const challengeId = createSameMachineNonce();
    const nonce = createSameMachineNonce();
    sameMachineChallenges.set(challengeId, {
      nonce,
      expiresAt: now + SAME_MACHINE_CHALLENGE_TTL_MS,
    });
    return { challengeId, nonce };
  }),
});

export const verifySameMachineProof = makeIpcMethod({
  channel: IpcChannels.VERIFY_SAME_MACHINE_PROOF_CHANNEL,
  payload: Schema.Struct({
    challengeId: Schema.String,
    environmentId: Schema.String,
    proof: Schema.String,
  }),
  result: Schema.Boolean,
  handler: Effect.fn("desktop.ipc.localEnvironment.verifySameMachineProof")(function* (input) {
    const challenge = sameMachineChallenges.get(input.challengeId);
    sameMachineChallenges.delete(input.challengeId);
    const key = yield* readSameMachineKey;
    const now = yield* Clock.currentTimeMillis;
    const verified =
      challenge !== undefined &&
      challenge.expiresAt > now &&
      key !== null &&
      isValidSameMachineProof(key, challenge.nonce, input.environmentId, input.proof);
    // Any failed check, such as after a reconnect to another route, withdraws an earlier proof.
    if (verified) verifiedSameMachineEnvironmentIds.add(input.environmentId);
    else verifiedSameMachineEnvironmentIds.delete(input.environmentId);
    return verified;
  }),
});

/**
 * Whether a connected environment runs on this machine, so its paths are this machine's files:
 * one that proved it holds this user's same-machine key, or the app's own backend.
 */
export const isSameMachineEnvironmentId = Effect.fn(
  "desktop.ipc.localEnvironment.isSameMachineEnvironmentId",
)(function* (environmentId: string) {
  if (verifiedSameMachineEnvironmentIds.has(environmentId)) return true;
  // With the Local environment on, the ID in the app's T3 home is its own backend's.
  const appSettings = yield* DesktopAppSettings.DesktopAppSettings;
  if (!(yield* appSettings.get).localEnvironmentEnabled) return false;
  return (yield* getHostEnvironmentId.handler(undefined)) === environmentId;
});

/** Whether any connected environment proved it runs on this machine, even with the Local environment off. */
export const hasSameMachineEnvironment = (): boolean => verifiedSameMachineEnvironmentIds.size > 0;
