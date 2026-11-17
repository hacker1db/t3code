import { WS_METHODS } from "@t3tools/contracts";
import {
  createEnvironmentRpcCommand,
  createEnvironmentRpcQueryAtomFamily,
} from "@t3tools/client-runtime/state/runtime";

import { connectionAtomRuntime } from "../connection/runtime";

export const plansList = createEnvironmentRpcQueryAtomFamily(connectionAtomRuntime, {
  label: "environment-data:plans:list",
  tag: WS_METHODS.plansList,
  staleTimeMs: 15_000,
  idleTtlMs: 5 * 60_000,
});

export const planDetail = createEnvironmentRpcQueryAtomFamily(connectionAtomRuntime, {
  label: "environment-data:plans:show",
  tag: WS_METHODS.plansShow,
  staleTimeMs: 15_000,
  idleTtlMs: 5 * 60_000,
});

export const plansServe = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "environment-data:plans:serve",
  tag: WS_METHODS.plansServe,
});

/** Status, stage, or archive, through the `plan` CLI and only at the revision last read. */
export const plansUpdateLifecycle = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "environment-data:plans:update-lifecycle",
  tag: WS_METHODS.plansUpdateLifecycle,
});
