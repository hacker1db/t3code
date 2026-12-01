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
/** How long one proof counts; the renderer proves again well before, while its session lasts. */
export const SAME_MACHINE_VERIFICATION_TTL_MS = 15 * 60_000;

interface SameMachineChallenge {
  readonly nonce: string;
  readonly expiresAt: number;
}

/** A proof holds only for the renderer's transport session that made it, and only until it expires. */
interface SameMachineVerification {
  readonly sessionId: string;
  readonly expiresAt: number;
}

const sameMachineChallenges = new Map<string, SameMachineChallenge>();
const verifiedSameMachineEnvironments = new Map<string, SameMachineVerification>();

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
    sessionId: Schema.String,
    proof: Schema.String,
  }),
  result: Schema.Boolean,
  handler: Effect.fn("desktop.ipc.localEnvironment.verifySameMachineProof")(function* (input) {
    const challenge = sameMachineChallenges.get(input.challengeId);
    sameMachineChallenges.delete(input.challengeId);
    const key = yield* readSameMachineKey;
    const now = yield* Clock.currentTimeMillis;
    const verified =
      input.sessionId.length > 0 &&
      challenge !== undefined &&
      challenge.expiresAt > now &&
      key !== null &&
      isValidSameMachineProof(key, challenge.nonce, input.environmentId, input.proof);
    // A proof replaces any earlier one, from this session or another; any failed check, such as
    // after a reconnect to another route, withdraws it.
    if (verified) {
      verifiedSameMachineEnvironments.set(input.environmentId, {
        sessionId: input.sessionId,
        expiresAt: now + SAME_MACHINE_VERIFICATION_TTL_MS,
      });
    } else {
      verifiedSameMachineEnvironments.delete(input.environmentId);
    }
    return verified;
  }),
});

/**
 * Withdraws an environment's proof when the renderer's session for it ends. With a session ID,
 * only that session's proof goes, so a closing old connection cannot drop a newer one's; without
 * one, such as once the environment has no connection at all, any proof goes.
 */
export const revokeSameMachineEnvironment = makeIpcMethod({
  channel: IpcChannels.REVOKE_SAME_MACHINE_ENVIRONMENT_CHANNEL,
  payload: Schema.Struct({
    environmentId: Schema.String,
    sessionId: Schema.optionalKey(Schema.String),
  }),
  result: Schema.Void,
  handler: (input) =>
    Effect.sync(() => {
      const verification = verifiedSameMachineEnvironments.get(input.environmentId);
      if (verification === undefined) return;
      if (input.sessionId === undefined || input.sessionId === verification.sessionId) {
        verifiedSameMachineEnvironments.delete(input.environmentId);
      }
    }).pipe(Effect.withSpan("desktop.ipc.localEnvironment.revokeSameMachineEnvironment")),
});

/** Whether an environment holds an unexpired proof; an expired one is dropped on the way. */
const hasVerifiedSameMachineProof = Effect.fn(
  "desktop.ipc.localEnvironment.hasVerifiedSameMachineProof",
)(function* (environmentId: string) {
  const verification = verifiedSameMachineEnvironments.get(environmentId);
  if (verification === undefined) return false;
  if (verification.expiresAt > (yield* Clock.currentTimeMillis)) return true;
  verifiedSameMachineEnvironments.delete(environmentId);
  return false;
});

/**
 * Whether a connected environment runs on this machine, so its paths are this machine's files:
 * one that proved it holds this user's same-machine key, or the app's own backend.
 */
export const isSameMachineEnvironmentId = Effect.fn(
  "desktop.ipc.localEnvironment.isSameMachineEnvironmentId",
)(function* (environmentId: string) {
  if (yield* hasVerifiedSameMachineProof(environmentId)) return true;
  // With the Local environment on, the ID in the app's T3 home is its own backend's.
  const appSettings = yield* DesktopAppSettings.DesktopAppSettings;
  if (!(yield* appSettings.get).localEnvironmentEnabled) return false;
  return (yield* getHostEnvironmentId.handler(undefined)) === environmentId;
});

/** Whether any connected environment holds an unexpired proof, even with the Local environment off. */
export const hasSameMachineEnvironment = Effect.fn(
  "desktop.ipc.localEnvironment.hasSameMachineEnvironment",
)(function* () {
  for (const environmentId of verifiedSameMachineEnvironments.keys()) {
    if (yield* hasVerifiedSameMachineProof(environmentId)) return true;
  }
  return false;
});
