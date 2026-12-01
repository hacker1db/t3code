import { useAtomValue } from "@effect/atom-react";
import { createEnvironmentRpcCommand, runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import { type EnvironmentId, WS_METHODS } from "@t3tools/contracts";
import * as Option from "effect/Option";
import { AsyncResult, Atom, type AtomRegistry } from "effect/reactivity";

import { environmentCatalog } from "../connection/catalog";
import { isDesktopLocalConnectionTarget } from "../connection/desktopLocal";
import { connectionAtomRuntime } from "../connection/runtime";
import { appAtomRegistry } from "../rpc/atomRegistry";
import { sameMachineEnvironmentIdsAtom } from "./primaryEnvironment";
import { environmentSession } from "./session";

const proveSameMachineCommand = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "environment-data:server:prove-same-machine",
  tag: WS_METHODS.serverProveSameMachine,
});

/** Proving again this often keeps the main process's 15-minute record from lapsing mid-session. */
const SAME_MACHINE_REPROVE_INTERVAL_MS = 10 * 60_000;

let sameMachineSessionCount = 0;

/** Unique per connection within this page load; the page's start time keeps reloads apart. */
function nextSameMachineSessionId(): string {
  sameMachineSessionCount += 1;
  return `${performance.timeOrigin}:${sameMachineSessionCount}`;
}

/** Withdraws the main process's record: only `sessionId`'s when given, else any. */
function revokeSameMachineEnvironment(environmentId: EnvironmentId, sessionId?: string): void {
  void window.desktopBridge
    ?.revokeSameMachineEnvironment?.(
      sessionId === undefined ? { environmentId } : { environmentId, sessionId },
    )
    .catch(() => undefined);
}

/**
 * Asks the desktop main process for a single-use nonce, has the server answer it with its local
 * same-machine key, and lets the main process check that answer for this transport session. Every
 * outcome reaches the main process, so a server that stops proving it loses its local-only
 * actions there too: a failed check withdraws the record, and so does any step that cannot run.
 */
async function proveSameMachine(
  registry: AtomRegistry.AtomRegistry,
  environmentId: EnvironmentId,
  sessionId: string,
): Promise<boolean> {
  const bridge = window.desktopBridge;
  if (bridge?.createSameMachineChallenge === undefined || !bridge.verifySameMachineProof) {
    return false;
  }
  const challenge = await bridge.createSameMachineChallenge().catch(() => null);
  if (challenge === null) {
    revokeSameMachineEnvironment(environmentId, sessionId);
    return false;
  }
  const result = await runAtomCommand(
    registry,
    proveSameMachineCommand,
    { environmentId, input: { nonce: challenge.nonce } },
    { reportFailure: false },
  );
  const proof =
    result._tag === "Success" && result.value._tag === "SameMachineProof" ? result.value.proof : "";
  const verified = await bridge
    .verifySameMachineProof({ challengeId: challenge.challengeId, environmentId, sessionId, proof })
    .catch(() => false);
  if (!verified) revokeSameMachineEnvironment(environmentId, sessionId);
  return verified;
}

/**
 * Whether a connected server proved it runs on this machine. Proven again on every new
 * connection, such as after a reconnect or a route change, and on a timer while it lasts; false
 * until it has. The main process's record ends with the connection.
 */
const sameMachineProofAtom = Atom.family((environmentId: EnvironmentId) =>
  Atom.make((get): boolean => {
    const connection = Option.getOrNull(
      AsyncResult.getOrElse(get(environmentSession.transportSessionAtom(environmentId)), () =>
        Option.none(),
      ),
    );
    if (connection === null) {
      revokeSameMachineEnvironment(environmentId);
      return false;
    }
    const sessionId = nextSameMachineSessionId();
    let current = true;
    const prove = () => {
      void proveSameMachine(get.registry, environmentId, sessionId).then((verified) => {
        if (current) get.setSelf(verified);
      });
    };
    const reprove = setInterval(prove, SAME_MACHINE_REPROVE_INTERVAL_MS);
    get.addFinalizer(() => {
      current = false;
      clearInterval(reprove);
      revokeSameMachineEnvironment(environmentId, sessionId);
    });
    prove();
    return false;
  }).pipe(Atom.withLabel(`web-same-machine-proof:${environmentId}`)),
);

/** Saved connections, other than the primary and WSL backends, that proved they run here. */
const derivedSameMachineEnvironmentIdsAtom = Atom.make((get) => {
  const environmentIds: Array<string> = [];
  for (const [environmentId, entry] of get(environmentCatalog.catalogValueAtom).entries) {
    if (
      entry.target._tag === "PrimaryConnectionTarget" ||
      isDesktopLocalConnectionTarget(entry.target)
    ) {
      continue;
    }
    if (get(sameMachineProofAtom(environmentId))) environmentIds.push(environmentId);
  }
  return environmentIds.toSorted();
}).pipe(Atom.withLabel("web-same-machine-environment-ids:derived"));

/** Keeps `sameMachineEnvironmentIdsAtom` current. Only the desktop app can prove a connection is local. */
export function startSameMachineEnvironmentSync(): void {
  if (window.desktopBridge === undefined) return;
  let previousKey = "";
  appAtomRegistry.subscribe(
    derivedSameMachineEnvironmentIdsAtom,
    (environmentIds) => {
      const key = environmentIds.join("\n");
      if (key === previousKey) return;
      previousKey = key;
      appAtomRegistry.set(sameMachineEnvironmentIdsAtom, new Set(environmentIds));
    },
    { immediate: true },
  );
}

export function useIsSameMachineEnvironment(environmentId: EnvironmentId | null | undefined) {
  const environmentIds = useAtomValue(sameMachineEnvironmentIdsAtom);
  return environmentId != null && environmentIds.has(environmentId);
}
