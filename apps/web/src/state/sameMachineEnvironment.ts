import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentId } from "@t3tools/contracts";
import { Atom } from "effect/reactivity";

import { environmentCatalog } from "../connection/catalog";
import { isDesktopLocalConnectionTarget } from "../connection/desktopLocal";
import { appAtomRegistry } from "../rpc/atomRegistry";
import {
  hostEnvironmentIdAtom,
  machineFingerprintAtom,
  sameMachineEnvironmentIdsAtom,
} from "./primaryEnvironment";
import { serverEnvironment } from "./server";

/**
 * Whether a saved connection reaches a server on the desktop's own machine: the service sharing
 * the app's T3 home, or a server whose authenticated config carries this machine's fingerprint.
 * The primary and WSL backends are handled as local elsewhere.
 */
function isSameMachineConnection(input: {
  readonly environmentId: EnvironmentId;
  readonly isPrimaryOrDesktopLocal: boolean;
  readonly hostEnvironmentId: string | null;
  readonly machineFingerprint: string | null;
  readonly serverMachineFingerprint: string | undefined;
}): boolean {
  if (input.isPrimaryOrDesktopLocal) return false;
  if (input.environmentId === input.hostEnvironmentId) return true;
  return (
    input.machineFingerprint !== null &&
    input.serverMachineFingerprint !== undefined &&
    input.serverMachineFingerprint === input.machineFingerprint
  );
}

const derivedSameMachineEnvironmentIdsAtom = Atom.make((get) => {
  const hostEnvironmentId = get(hostEnvironmentIdAtom);
  const machineFingerprint = get(machineFingerprintAtom);
  const environmentIds: Array<string> = [];
  for (const [environmentId, entry] of get(environmentCatalog.catalogValueAtom).entries) {
    if (
      isSameMachineConnection({
        environmentId,
        isPrimaryOrDesktopLocal:
          entry.target._tag === "PrimaryConnectionTarget" ||
          isDesktopLocalConnectionTarget(entry.target),
        hostEnvironmentId,
        machineFingerprint,
        serverMachineFingerprint: get(serverEnvironment.configValueAtom(environmentId))
          ?.machineFingerprint,
      })
    ) {
      environmentIds.push(environmentId);
    }
  }
  return environmentIds.toSorted();
}).pipe(Atom.withLabel("web-same-machine-environment-ids:derived"));

/** Keeps `sameMachineEnvironmentIdsAtom` current and tells the desktop main process about it. */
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
      void window.desktopBridge?.setSameMachineEnvironmentIds?.(environmentIds).catch(() => {});
    },
    { immediate: true },
  );
}

export function useIsSameMachineEnvironment(environmentId: EnvironmentId | null | undefined) {
  const environmentIds = useAtomValue(sameMachineEnvironmentIdsAtom);
  return environmentId != null && environmentIds.has(environmentId);
}
