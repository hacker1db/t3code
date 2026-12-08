import { useAtomValue } from "@effect/atom-react";
import {
  isSameOpenWithApplication,
  rememberOpenWithApplication,
  type DiscoveredOpenWithApplication,
  type EnvironmentId,
  type OpenWithApplication,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import { Atom, AsyncResult } from "effect/reactivity";

import { persistClientSettingsUpdate, useClientSettings } from "./hooks/useSettings";
import { isMacPlatform } from "./lib/utils";
import { useRemoteOpenState } from "./remoteOpen";
import { clientHostEnvironmentAtom } from "./state/clientHostEnvironment";

export interface OpenWithEntry {
  readonly key: string;
  readonly name: string;
  readonly iconDataUrl: string | null;
  readonly isDefault: boolean;
  readonly application: OpenWithApplication;
}

const NO_ENVIRONMENT_ATOM = Atom.make(false);

/** Windows keeps the editor list only; elsewhere the desktop opens local paths itself. */
export function isOpenWithPlatform(platform: string): boolean {
  return isMacPlatform(platform) || /linux/i.test(platform);
}

/**
 * Open with launches on the machine showing the UI, so it needs the desktop bridge and a server on
 * this machine. Remote environments keep their editor links: their files are not here.
 */
export function useOpenWithEnabled(environmentId: EnvironmentId | null): boolean {
  const isClientHost = useAtomValue(
    environmentId === null ? NO_ENVIRONMENT_ATOM : clientHostEnvironmentAtom(environmentId),
  );
  const remote = useRemoteOpenState(environmentId);
  const bridge = typeof window === "undefined" ? undefined : window.desktopBridge;
  return (
    isClientHost &&
    remote.mode === "local-exec" &&
    bridge?.openPathWithApplication !== undefined &&
    isOpenWithPlatform(navigator.platform)
  );
}

export function useRecentOpenWithApplications(): ReadonlyArray<OpenWithApplication> {
  return useClientSettings((settings) => settings.openWithApplications);
}

const EMPTY_APPLICATIONS: ReadonlyArray<DiscoveredOpenWithApplication> = [];

function fetchOpenWithApplications(
  path: string,
): Promise<ReadonlyArray<DiscoveredOpenWithApplication>> {
  const list = window.desktopBridge?.listOpenWithApplications;
  return list === undefined ? Promise.resolve(EMPTY_APPLICATIONS) : list(path).catch(() => []);
}

// Not kept alive: a menu reads it while open, and the desktop caches answers per file type.
const discoveredApplicationsAtom = Atom.family((path: string) =>
  Atom.make(Effect.promise(() => fetchOpenWithApplications(path))),
);

const NO_PATH_ATOM = Atom.make(AsyncResult.success(EMPTY_APPLICATIONS));

export function useDiscoveredOpenWithApplications(
  path: string | null,
): ReadonlyArray<DiscoveredOpenWithApplication> {
  const result = useAtomValue(path === null ? NO_PATH_ATOM : discoveredApplicationsAtom(path));
  return AsyncResult.getOrElse(result, () => EMPTY_APPLICATIONS);
}

const applicationKey = (application: OpenWithApplication) =>
  application.bundleId ?? application.path ?? application.name;

/** Remembered apps first (most recent first), then the ones Launch Services offers for the path. */
export function openWithEntries(
  recent: ReadonlyArray<OpenWithApplication>,
  discovered: ReadonlyArray<DiscoveredOpenWithApplication>,
): {
  readonly recent: ReadonlyArray<OpenWithEntry>;
  readonly suggested: ReadonlyArray<OpenWithEntry>;
} {
  const toApplication = (entry: DiscoveredOpenWithApplication): OpenWithApplication => ({
    name: entry.name,
    path: entry.path,
    ...(entry.bundleId === null ? {} : { bundleId: entry.bundleId }),
  });
  const recentEntries = recent.map((application) => {
    const match = discovered.find((entry) =>
      isSameOpenWithApplication(toApplication(entry), application),
    );
    return {
      key: `recent:${applicationKey(application)}`,
      name: application.name,
      iconDataUrl: match?.iconDataUrl ?? null,
      isDefault: match?.isDefault ?? false,
      application,
    };
  });
  const suggested = discovered
    .filter(
      (entry) =>
        !recent.some((application) => isSameOpenWithApplication(toApplication(entry), application)),
    )
    .map((entry) => ({
      key: `app:${entry.bundleId ?? entry.path}`,
      name: entry.name,
      iconDataUrl: entry.iconDataUrl,
      isDefault: entry.isDefault,
      application: toApplication(entry),
    }));
  return { recent: recentEntries, suggested };
}

function remember(application: OpenWithApplication): void {
  void persistClientSettingsUpdate((settings) => ({
    ...settings,
    openWithApplications: rememberOpenWithApplication(settings.openWithApplications, application),
  })).catch(() => undefined);
}

export function forgetOpenWithApplications(): void {
  void persistClientSettingsUpdate((settings) => ({ ...settings, openWithApplications: [] })).catch(
    () => undefined,
  );
}

/** Opens a local path with an application, or its default app when null, and remembers the app. */
export async function openPathWith(
  path: string,
  application: OpenWithApplication | null,
): Promise<boolean> {
  const open = window.desktopBridge?.openPathWithApplication;
  if (open === undefined) return false;
  const opened = await open({
    path,
    application:
      application === null
        ? null
        : {
            ...(application.path === undefined ? {} : { path: application.path }),
            ...(application.bundleId === undefined ? {} : { bundleId: application.bundleId }),
          },
  }).catch(() => false);
  if (opened && application !== null) remember(application);
  return opened;
}

/** Shows the native application picker, opens the path with the choice and remembers it. */
export async function choosePathOpenWith(path: string): Promise<boolean> {
  const choose = window.desktopBridge?.chooseOpenWithApplication;
  if (choose === undefined) return false;
  const application = await choose(path).catch(() => null);
  if (application === null) return false;
  remember(application);
  return true;
}

export interface OpenWithContextMenuLabels {
  readonly openWith: string;
  readonly defaultApplication: string;
  readonly chooseApplication: string;
  readonly clearRecent: string;
}

const OPEN_WITH_ID_PREFIX = "open-with:";

/**
 * A native context menu submenu for one local path. Its `select` handles the ids this item
 * produced and returns false for every other id.
 */
export async function openWithContextMenu(
  path: string,
  recentApplications: ReadonlyArray<OpenWithApplication>,
  labels: OpenWithContextMenuLabels,
) {
  const discovered = await fetchOpenWithApplications(path);
  const { recent, suggested } = openWithEntries(recentApplications, discovered);
  const entries = [...recent, ...suggested];
  const children = [
    ...entries.map((entry, index) => ({
      id: `${OPEN_WITH_ID_PREFIX}${index}`,
      label: entry.name,
      ...(entry.iconDataUrl === null ? {} : { iconImage: entry.iconDataUrl }),
      ...(index === recent.length && index > 0 ? { separatorBefore: true } : {}),
    })),
    ...(discovered.length === 0
      ? [{ id: `${OPEN_WITH_ID_PREFIX}default`, label: labels.defaultApplication }]
      : []),
    {
      id: `${OPEN_WITH_ID_PREFIX}choose`,
      label: labels.chooseApplication,
      separatorBefore: true,
    },
    ...(recent.length > 0
      ? [{ id: `${OPEN_WITH_ID_PREFIX}clear`, label: labels.clearRecent }]
      : []),
  ];
  return {
    item: { id: "open-with", label: labels.openWith, children },
    /** Resolves null when `id` is not an Open with entry, else whether the path opened. */
    select: async (id: string | null): Promise<boolean | null> => {
      if (id === null || !id.startsWith(OPEN_WITH_ID_PREFIX)) return null;
      const action = id.slice(OPEN_WITH_ID_PREFIX.length);
      if (action === "clear") {
        forgetOpenWithApplications();
        return true;
      }
      if (action === "choose") {
        await choosePathOpenWith(path);
        return true;
      }
      if (action === "default") return openPathWith(path, null);
      const entry = entries[Number(action)];
      return entry === undefined ? null : openPathWith(path, entry.application);
    },
  };
}
