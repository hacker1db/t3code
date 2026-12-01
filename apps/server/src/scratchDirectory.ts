import * as Effect from "effect/Effect";
import type * as Path from "effect/Path";

import * as ServerSettings from "./serverSettings.ts";
import { managedWorktreesDirectories, resolveWorktreesDirectory } from "./worktreesDirectory.ts";

/** Where No project threads keep their folders by default, whether or not this T3 home allows them. */
export const scratchFolderRoot = (baseDir: string, path: Path.Path) =>
  path.resolve(baseDir, "scratch");

interface ScratchSettings {
  readonly scratchDirectory: string;
  readonly previousScratchDirectories: ReadonlyArray<string>;
}

/**
 * The configured scratch location (`~` expanded), the default for an empty setting, or null when
 * the setting is not an absolute folder on this host or names a filesystem root.
 */
export const resolveScratchDirectory = (
  setting: string,
  baseDir: string,
  path: Path.Path,
  home: string,
): string | null =>
  resolveWorktreesDirectory(setting, scratchFolderRoot(baseDir, path), path, home);

/** Every location No project folders may sit in: the default, the configured one, and earlier ones. */
export const scratchDirectories = (
  settings: ScratchSettings,
  baseDir: string,
  path: Path.Path,
  home: string,
): ReadonlyArray<string> =>
  managedWorktreesDirectories(
    {
      worktreesDirectory: settings.scratchDirectory,
      previousWorktreesDirectories: settings.previousScratchDirectories,
    },
    scratchFolderRoot(baseDir, path),
    path,
    home,
  );

const NO_SCRATCH_SETTINGS: ScratchSettings = {
  scratchDirectory: "",
  previousScratchDirectories: [],
};

/** The scratch folder settings, or the defaults when they cannot be read. */
export const readScratchSettings = Effect.gen(function* () {
  const serverSettings = yield* ServerSettings.ServerSettingsService;
  return yield* serverSettings.getSettings.pipe(
    Effect.map((settings): ScratchSettings => ({
      scratchDirectory: settings.scratchDirectory,
      previousScratchDirectories: settings.previousScratchDirectories,
    })),
    Effect.orElseSucceed((): ScratchSettings => NO_SCRATCH_SETTINGS),
  );
});
