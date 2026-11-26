import { useAtomValue } from "@effect/atom-react";
import {
  AuthFilesystemReadScope,
  type EnvironmentId,
  type ObsidianVaultMode,
  type ProjectEntry,
  type ProjectId,
} from "@t3tools/contracts";
import {
  createObsidianVaultIndex,
  parseObsidianAppConfig,
  type ObsidianAppConfig,
  type ObsidianVaultIndex,
} from "@t3tools/shared/obsidianMarkdown";
import { resolveWorkspaceFilePath } from "@t3tools/shared/path";
import { resolveProjectSettings } from "@t3tools/shared/projectSettings";
import { Atom } from "effect/reactivity";

import type { MarkdownExtensions } from "./markdown/wordsHast";

import { filesystemEnvironment } from "./state/filesystem";
import { projectEnvironment } from "./state/projects";
import { useEnvironmentQuery } from "./state/query";
import { serverEnvironment } from "./state/server";
import { useEnvironmentScope } from "./state/session";

const OBSIDIAN_CONFIG_FOLDER = ".obsidian";
const OBSIDIAN_APP_CONFIG_PATH = `${OBSIDIAN_CONFIG_FOLDER}/app.json`;

export interface ObsidianVault {
  readonly cwd: string;
  readonly index: ObsidianVaultIndex;
  readonly config: ObsidianAppConfig;
  /**
   * `extensions` with this vault's syntax for a note in `sourceDirectory`. Stable per pair, so
   * each shares a renderer and its parse cache.
   */
  readonly markdownExtensions: (
    extensions: MarkdownExtensions,
    sourceDirectory?: string,
  ) => MarkdownExtensions;
}

const NO_MODE_ATOM = Atom.make<ObsidianVaultMode>("off").pipe(
  Atom.withLabel("obsidian-vault-mode:none"),
);

// Derived per project so a message rerenders only when this one setting changes.
const obsidianVaultModeAtom = Atom.family((key: string) => {
  const [environmentId, projectId] = JSON.parse(key) as [EnvironmentId, ProjectId | null];
  return Atom.make((get): ObsidianVaultMode => {
    const settings = get(serverEnvironment.settingsValueAtom(environmentId));
    return settings ? resolveProjectSettings(settings, projectId).settings.obsidianVault : "auto";
  }).pipe(Atom.withLabel(`obsidian-vault-mode:${key}`));
});

const vaults = new WeakMap<ReadonlyArray<ProjectEntry>, Map<string, ObsidianVault>>();

function vaultFor(
  cwd: string,
  entries: ReadonlyArray<ProjectEntry>,
  appConfig: string | null,
): ObsidianVault {
  let byConfig = vaults.get(entries);
  if (!byConfig) vaults.set(entries, (byConfig = new Map()));
  const key = `${cwd}\u0000${appConfig ?? ""}`;
  const cached = byConfig.get(key);
  if (cached) return cached;
  const config = parseObsidianAppConfig(appConfig);
  const index = createObsidianVaultIndex(
    entries.flatMap((entry) => (entry.kind === "file" ? [entry.path] : [])),
    config,
  );
  const withVault = new WeakMap<MarkdownExtensions, Map<string, MarkdownExtensions>>();
  const vault: ObsidianVault = {
    cwd,
    index,
    config,
    markdownExtensions: (extensions, sourceDirectory = "") => {
      let byDirectory = withVault.get(extensions);
      if (!byDirectory) withVault.set(extensions, (byDirectory = new Map()));
      let result = byDirectory.get(sourceDirectory);
      if (!result) {
        result = { ...extensions, obsidian: { index, cwd, sourceDirectory } };
        byDirectory.set(sourceDirectory, result);
      }
      return result;
    },
  };
  byConfig.set(key, vault);
  return vault;
}

function useObsidianVaultMode(
  environmentId: EnvironmentId | null,
  projectId: ProjectId | null,
): ObsidianVaultMode {
  return useAtomValue(
    environmentId === null
      ? NO_MODE_ATOM
      : obsidianVaultModeAtom(JSON.stringify([environmentId, projectId])),
  );
}

/**
 * The vault rooted at `cwd`, when the project marks it as one or, on "auto", when it has a
 * `.obsidian/` folder. Reads only: nothing here writes to the vault or its config folder.
 */
export function useObsidianVault(
  environmentId: EnvironmentId | null,
  projectId: ProjectId | null,
  cwd: string | undefined,
): ObsidianVault | null {
  const mode = useObsidianVaultMode(environmentId, projectId);
  const canRead = useEnvironmentScope(environmentId, AuthFilesystemReadScope);
  const target =
    environmentId !== null && cwd && canRead && mode !== "off" ? { environmentId, cwd } : null;
  const detected = useEnvironmentQuery(
    target && mode === "auto"
      ? filesystemEnvironment.getMetadata({
          environmentId: target.environmentId,
          input: { paths: [resolveWorkspaceFilePath(OBSIDIAN_CONFIG_FOLDER, target.cwd)] },
        })
      : null,
  );
  const isVault = mode === "on" || detected.data?.entries[0]?.kind === "directory";
  const vaultTarget = target && isVault ? target : null;
  const entries = useEnvironmentQuery(
    vaultTarget
      ? projectEnvironment.listEntries({
          environmentId: vaultTarget.environmentId,
          input: { cwd: vaultTarget.cwd },
        })
      : null,
  );
  const appConfig = useEnvironmentQuery(
    vaultTarget
      ? projectEnvironment.readFile({
          environmentId: vaultTarget.environmentId,
          input: {
            cwd: vaultTarget.cwd,
            relativePath: OBSIDIAN_APP_CONFIG_PATH,
            allowMissing: true,
          },
        })
      : null,
  );
  if (!vaultTarget || entries.data === null) return null;
  const configContents =
    appConfig.data?.exists === false ? null : (appConfig.data?.contents ?? null);
  return vaultFor(vaultTarget.cwd, entries.data.entries, configContents);
}

/** Whether `cwd` has a `.obsidian/` folder, for the settings row's auto-detect hint. */
export function useObsidianFolderDetected(
  environmentId: EnvironmentId | null,
  cwd: string | null,
): boolean | null {
  const canRead = useEnvironmentScope(environmentId, AuthFilesystemReadScope);
  const detected = useEnvironmentQuery(
    environmentId !== null && cwd && canRead
      ? filesystemEnvironment.getMetadata({
          environmentId,
          input: { paths: [resolveWorkspaceFilePath(OBSIDIAN_CONFIG_FOLDER, cwd)] },
        })
      : null,
  );
  return detected.data === null ? null : detected.data.entries[0]?.kind === "directory";
}
