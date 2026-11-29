import type { EnvironmentId } from "@t3tools/contracts";
import { Atom } from "effect/reactivity";

import { environmentCatalog } from "../connection/catalog";
import { appAtomRegistry } from "../rpc/atomRegistry";

export const primaryEnvironmentIdAtom = Atom.make((get) => {
  for (const [environmentId, entry] of get(environmentCatalog.catalogValueAtom).entries) {
    if (entry.target._tag === "PrimaryConnectionTarget") {
      return environmentId;
    }
  }
  return null;
}).pipe(Atom.withLabel("web-primary-environment-id"));

export const hostEnvironmentIdAtom = Atom.make<string | null>(null).pipe(
  Atom.keepAlive,
  Atom.withLabel("web-host-environment-id"),
);

/** The desktop's salted machine fingerprint; null outside the desktop app. */
export const machineFingerprintAtom = Atom.make<string | null>(null).pipe(
  Atom.keepAlive,
  Atom.withLabel("web-machine-fingerprint"),
);

const NO_SAME_MACHINE_ENVIRONMENTS: ReadonlySet<string> = new Set();

/**
 * Connected environments, other than the primary and WSL backends, whose server runs on this
 * machine: the service sharing the app's T3 home, or any server reporting this machine's
 * fingerprint, over whatever route. Kept by `startSameMachineEnvironmentSync`, which reads
 * server configs this module cannot import.
 */
export const sameMachineEnvironmentIdsAtom = Atom.make(NO_SAME_MACHINE_ENVIRONMENTS).pipe(
  Atom.keepAlive,
  Atom.withLabel("web-same-machine-environment-ids"),
);

// This computer's environment: the primary, else a connection to the service sharing the app's
// T3 home, else another connected server on this machine.
export function createLocalEnvironmentIdAtom(input: {
  readonly primaryEnvironmentIdAtom: Atom.Atom<EnvironmentId | null>;
  readonly hostEnvironmentIdAtom: Atom.Atom<string | null>;
  readonly sameMachineEnvironmentIdsAtom?: Atom.Atom<ReadonlySet<string>>;
  readonly catalogValueAtom: Atom.Atom<{ readonly entries: ReadonlyMap<EnvironmentId, unknown> }>;
}) {
  return Atom.make((get) => {
    const primaryEnvironmentId = get(input.primaryEnvironmentIdAtom);
    if (primaryEnvironmentId !== null) return primaryEnvironmentId;
    const hostEnvironmentId = get(input.hostEnvironmentIdAtom);
    const environmentIds = [...get(input.catalogValueAtom).entries.keys()];
    const hostEnvironment = environmentIds.find((id) => id === hostEnvironmentId);
    if (hostEnvironment !== undefined) return hostEnvironment;
    const sameMachine =
      input.sameMachineEnvironmentIdsAtom === undefined
        ? NO_SAME_MACHINE_ENVIRONMENTS
        : get(input.sameMachineEnvironmentIdsAtom);
    return environmentIds.find((id) => sameMachine.has(id)) ?? null;
  }).pipe(Atom.withLabel("web-local-environment-id"));
}

export const localEnvironmentIdAtom = createLocalEnvironmentIdAtom({
  primaryEnvironmentIdAtom,
  hostEnvironmentIdAtom,
  sameMachineEnvironmentIdsAtom,
  catalogValueAtom: environmentCatalog.catalogValueAtom,
});

export function startHostEnvironmentLookup(): void {
  void window.desktopBridge
    ?.getHostEnvironmentId?.()
    .then((environmentId) => appAtomRegistry.set(hostEnvironmentIdAtom, environmentId))
    .catch(() => {});
  void window.desktopBridge
    ?.getMachineFingerprint?.()
    .then((fingerprint) => appAtomRegistry.set(machineFingerprintAtom, fingerprint))
    .catch(() => {});
}
