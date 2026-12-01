// @effect-diagnostics nodeBuiltinImport:off - probes the user's login shell and home folder synchronously.
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

import {
  listLoginShellCandidates,
  readEnvironmentFromLoginShell,
  type ShellEnvironmentReader,
} from "@t3tools/shared/shell";

/** Stock T3 Code's default home folder name under the user's home. */
const STOCK_HOME_FOLDER = ".t3";
const STOCK_HOME_VARIABLE = "T3CODE_HOME";

function realPathOr(path: string): string {
  try {
    return NodeFS.realpathSync(path);
  } catch {
    return NodePath.resolve(path);
  }
}

export interface FindStockHomeOptions {
  /** This environment's own home: a stock home that resolves to it is never offered. */
  readonly ownBaseDir: string;
  readonly homeDirectory: string;
  readonly platform: NodeJS.Platform;
  /** The user's `SHELL`, tried first among login shells. */
  readonly shell?: string | undefined;
  readonly readShellEnvironment?: ShellEnvironmentReader;
}

/**
 * Zerobit drops inherited `T3CODE_*` variables at startup, so stock T3 Code's home is found from
 * the user's login shell (`T3CODE_HOME`) or the default `~/.t3`. Returns the home only when its
 * database exists.
 */
export function findStockHome(options: FindStockHomeOptions): string | undefined {
  const { platform, homeDirectory } = options;
  const readShell = options.readShellEnvironment ?? readEnvironmentFromLoginShell;
  let fromShell: string | undefined;
  if (platform !== "win32") {
    for (const shell of listLoginShellCandidates(platform, options.shell)) {
      try {
        fromShell = readShell(shell, [STOCK_HOME_VARIABLE])[STOCK_HOME_VARIABLE]?.trim();
        break;
      } catch {
        // Try the next login shell candidate.
      }
    }
  }
  const home =
    fromShell !== undefined && fromShell.length > 0
      ? NodePath.resolve(fromShell.replace(/^~(?=$|\/)/, homeDirectory))
      : NodePath.join(homeDirectory, STOCK_HOME_FOLDER);
  if (realPathOr(home) === realPathOr(options.ownBaseDir)) return undefined;
  return NodeFS.existsSync(NodePath.join(home, "userdata", "statev2.sqlite")) ? home : undefined;
}
