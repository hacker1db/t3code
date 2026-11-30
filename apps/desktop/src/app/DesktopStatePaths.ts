import * as Option from "effect/Option";

import { brandDataDirectory } from "@t3tools/brand";
import type { DesktopForkChannel } from "@t3tools/shared/forkIdentity";

export type JoinPath = (first: string, ...segments: string[]) => string;

function normalizeConfiguredBaseDir(t3Home: Option.Option<string>): Option.Option<string> {
  if (Option.isNone(t3Home)) {
    return Option.none();
  }
  const trimmed = t3Home.value.trim();
  return trimmed.length > 0 ? Option.some(trimmed) : Option.none();
}

export function resolveDesktopBaseDir(input: {
  readonly homeDirectory: string;
  readonly joinPath: JoinPath;
  readonly t3Home: Option.Option<string>;
  /** Each channel has its own Zerobit data home; none is stock T3 Code's `~/.t3`. */
  readonly forkChannel?: DesktopForkChannel | undefined;
  readonly platform: NodeJS.Platform;
  /** `XDG_DATA_HOME` (Linux) and `LOCALAPPDATA` (Windows) move the default data home. */
  readonly env?: Readonly<Record<string, string | undefined>>;
}): string {
  return Option.getOrElse(normalizeConfiguredBaseDir(input.t3Home), () =>
    brandDataDirectory({
      platform: input.platform,
      homeDirectory: input.homeDirectory,
      env: input.env ?? {},
      channel: input.forkChannel,
    }),
  );
}

export function resolveDesktopStateDir(input: {
  readonly baseDir: string;
  readonly isDevelopment: boolean;
  readonly joinPath: JoinPath;
  readonly t3Home: Option.Option<string>;
}): string {
  const useDevSubdir =
    input.isDevelopment && Option.isNone(normalizeConfiguredBaseDir(input.t3Home));
  return input.joinPath(input.baseDir, useDevSubdir ? "dev" : "userdata");
}
