import * as Option from "effect/Option";

import {
  DEFAULT_DESKTOP_FORK_CHANNEL,
  desktopForkIdentity,
  type DesktopForkChannel,
} from "@t3tools/shared/forkIdentity";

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
  /** The stable channel uses public T3 Code's `~/.t3`; the nightly keeps its own home. */
  readonly forkChannel?: DesktopForkChannel | undefined;
}): string {
  const { homeDirectoryName } = desktopForkIdentity(
    input.forkChannel ?? DEFAULT_DESKTOP_FORK_CHANNEL,
  );
  return Option.getOrElse(normalizeConfiguredBaseDir(input.t3Home), () =>
    input.joinPath(input.homeDirectory, homeDirectoryName),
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
