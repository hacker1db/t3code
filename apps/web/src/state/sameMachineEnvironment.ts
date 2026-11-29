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

/**
 * Asks the desktop main process for a single-use nonce, has the server answer it with its local
 * same-machine key, and lets the main process check that answer. Every outcome reaches the main
 * process, so a server that stops proving it loses its local-only actions there too.
 */
async function proveSameMachine(
  registry: AtomRegistry.AtomRegistry,
  environmentId: EnvironmentId,
): Promise<boolean> {
  const bridge = window.desktopBridge;
  if (bridge?.createSameMachineChallenge === undefined || !bridge.verifySameMachineProof) {
    return false;
  }
  const challenge = await bridge.createSameMachineChallenge().catch(() => null);
  if (challenge === null) return false;
  const result = await runAtomCommand(
    registry,
    proveSameMachineCommand,
    { environmentId, input: { nonce: challenge.nonce } },
    { reportFailure: false },
  );
  const proof =
    result._tag === "Success" && result.value._tag === "SameMachineProof" ? result.value.proof : "";
  return bridge
    .verifySameMachineProof({ challengeId: challenge.challengeId, environmentId, proof })
    .catch(() => false);
}

/**
 * Whether a connected server proved it runs on this machine. Proven again on every new
 * connection, such as after a reconnect or a route change, and false until it has.
 */
const sameMachineProofAtom = Atom.family((environmentId: EnvironmentId) =>
  Atom.make((get): boolean => {
    const connection = Option.getOrNull(
      AsyncResult.getOrElse(get(environmentSession.transportSessionAtom(environmentId)), () =>
        Option.none(),
      ),
    );
    if (connection === null) return false;
    let current = true;
    get.addFinalizer(() => {
      current = false;
    });
    void proveSameMachine(get.registry, environmentId).then((verified) => {
      if (current) get.setSelf(verified);
    });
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
