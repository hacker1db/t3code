import { WS_METHODS } from "@t3tools/contracts";
import {
  createEnvironmentRpcCommand,
  createEnvironmentRpcQueryAtomFamily,
} from "@t3tools/client-runtime/state/runtime";

import { connectionAtomRuntime } from "../connection/runtime";

/** A board's first slice under one filter. Boards change on the host, so reads go stale soon. */
export const projectBoardRead = createEnvironmentRpcQueryAtomFamily(connectionAtomRuntime, {
  label: "environment-data:project-boards:read",
  tag: WS_METHODS.projectBoardsRead,
  staleTimeMs: 60_000,
  idleTtlMs: 5 * 60_000,
});

/** Later slices of a board past the first read's cursor; the page lays each over what it holds. */
export const projectBoardReadMore = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "environment-data:project-boards:read-more",
  tag: WS_METHODS.projectBoardsRead,
});
