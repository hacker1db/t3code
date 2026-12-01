// @effect-diagnostics nodeBuiltinImport:off - read synchronously before any app service exists, so the T3 home and userData folder are known when Electron starts.
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

import {
  DEFAULT_DESKTOP_FORK_CHANNEL,
  DESKTOP_FORK_CHANNEL_PACKAGE_FIELD,
  parseDesktopForkChannel,
  type DesktopForkChannel,
} from "@t3tools/shared/forkIdentity";

const cache = new Map<string, DesktopForkChannel>();

/**
 * The fork channel stamped into the app's package.json by scripts/build-desktop-artifact.ts.
 * Development runs and builds made before channels existed read as the default channel.
 */
export function readDesktopForkChannel(appPath: string): DesktopForkChannel {
  const cached = cache.get(appPath);
  if (cached !== undefined) return cached;
  let channel = DEFAULT_DESKTOP_FORK_CHANNEL;
  try {
    const parsed: unknown = JSON.parse(
      NodeFS.readFileSync(NodePath.join(appPath, "package.json"), "utf8"),
    );
    if (typeof parsed === "object" && parsed !== null) {
      channel = parseDesktopForkChannel(
        (parsed as Record<string, unknown>)[DESKTOP_FORK_CHANNEL_PACKAGE_FIELD],
      );
    }
  } catch {
    // A missing or unreadable package.json keeps the default channel.
  }
  cache.set(appPath, channel);
  return channel;
}
