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

/**
 * The environment ID recorded in the desktop app's T3 home, as its main process read it. Any
 * server can report that ID, so it is not proof on its own: see `hostEnvironmentIdAtom`.
 */
export const recordedHostEnvironmentIdAtom = Atom.make<string | null>(null).pipe(
  Atom.keepAlive,
  Atom.withLabel("web-recorded-host-environment-id"),
);

const NO_SAME_MACHINE_ENVIRONMENTS: ReadonlySet<string> = new Set();

/**
 * Connected environments, other than the primary and WSL backends, whose server proved to the
 * desktop main process that it runs on this machine as this OS user, over whatever route. Kept by
 * `startSameMachineEnvironmentSync`, which reads connections this module cannot import.
 */
export const sameMachineEnvironmentIdsAtom = Atom.make(NO_SAME_MACHINE_ENVIRONMENTS).pipe(
  Atom.keepAlive,
  Atom.withLabel("web-same-machine-environment-ids"),
);

/**
 * The environment of the app's own T3 home: the primary backend, or the service sharing that home
 * once it proved it runs on this machine. Null until then, so a remote reporting the same ID gets
 * no local-only actions.
 */
export const hostEnvironmentIdAtom = Atom.make((get): string | null => {
  const recorded = get(recordedHostEnvironmentIdAtom);
  if (recorded === null) return null;
  if (recorded === get(primaryEnvironmentIdAtom)) return recorded;
  return get(sameMachineEnvironmentIdsAtom).has(recorded) ? recorded : null;
}).pipe(Atom.withLabel("web-host-environment-id"));

// This computer's environment: the primary, else a connection to the service sharing the app's
// T3 home, else another connected server that proved it runs on this machine.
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
    .then((environmentId) => appAtomRegistry.set(recordedHostEnvironmentIdAtom, environmentId))
    .catch(() => {});
}
