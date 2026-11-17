/**
 * Fork desktop channels: `stable` opens public T3 Code's `~/.t3` in place; `nightly` keeps its own
 * home. The build stamps the channel into package.json (`t3codeForkChannel`). Releases are
 * `<upstream>-h1db.<n>` so semver orders them after each other and never equals an upstream tag.
 */
export type DesktopForkChannel = "stable" | "nightly";

/** Builds made without `T3CODE_FORK_CHANNEL` keep the identity the fork has always used. */
export const DEFAULT_DESKTOP_FORK_CHANNEL: DesktopForkChannel = "nightly";

/** Build-time environment variable that selects the channel in scripts/build-desktop-artifact.ts. */
export const DESKTOP_FORK_CHANNEL_ENV = "T3CODE_FORK_CHANNEL";

/** package.json field the build script writes and the packaged app reads. */
export const DESKTOP_FORK_CHANNEL_PACKAGE_FIELD = "t3codeForkChannel";

export interface DesktopForkIdentity {
  readonly channel: DesktopForkChannel;
  /** macOS bundle name and the name shown in the About panel and window titles. */
  readonly productName: string;
  /** macOS CFBundleIdentifier and Windows AppUserModelID. */
  readonly appId: string;
  /** Folder under the home directory that holds the T3 home (`userdata/`, `worktrees/`, ...). */
  readonly homeDirectoryName: string;
  /** Electron userData folder name under Application Support (macOS) or XDG config (Linux). */
  readonly userDataName: string;
  /**
   * Name passed to `app.setName`. Chromium derives the macOS Keychain item that protects
   * `safeStorage` from it, so the stable channel keeps public T3 Code's name and can decrypt the
   * saved-environment secrets it shares with the public app through `~/.t3/userdata`.
   * Undefined keeps the name the app derives from its version, as builds before channels did.
   */
  readonly electronAppName: string | undefined;
  /**
   * Electron userData folders of other apps whose Local Storage is imported once, on the first
   * launch of an empty profile. Each entry names the folder and the renderer origin it used.
   */
  readonly localStorageImportSources: ReadonlyArray<{
    readonly userDataName: string;
    readonly origin: string;
  }>;
  /** Prefix of installer file names (`<prefix>-<version>-<arch>.<ext>`). */
  readonly artifactNamePrefix: string;
}

/** Renderer origin public T3 Code (V1 and V2) used for its Local Storage. */
const PUBLIC_T3_RENDERER_ORIGIN = "t3code://app";

const DESKTOP_FORK_IDENTITIES: Readonly<Record<DesktopForkChannel, DesktopForkIdentity>> = {
  stable: {
    channel: "stable",
    productName: "T3 Code (hacker1db)",
    appId: "dev.hacker1db.t3code",
    homeDirectoryName: ".t3",
    userDataName: "t3code-hacker1db",
    electronAppName: "T3 Code Beta",
    localStorageImportSources: [
      // Public T3 Code V2 (0.1.x), the app this channel replaces.
      { userDataName: "t3code-v2", origin: PUBLIC_T3_RENDERER_ORIGIN },
      // Public T3 Code V1, in case V2 never ran on this machine.
      { userDataName: "T3 Code (Alpha)", origin: PUBLIC_T3_RENDERER_ORIGIN },
      { userDataName: "t3code", origin: PUBLIC_T3_RENDERER_ORIGIN },
    ],
    artifactNamePrefix: "T3-Code-hacker1db",
  },
  nightly: {
    channel: "nightly",
    productName: "T3 Code (Hacker1db Nightly)",
    appId: "dev.hacker1db.t3code.nightly",
    homeDirectoryName: ".t3-hacker1db-nightly",
    userDataName: "t3code-hacker1db-nightly",
    electronAppName: undefined,
    localStorageImportSources: [],
    artifactNamePrefix: "T3-Code-hacker1db-Nightly",
  },
};

function isDesktopForkChannel(value: unknown): value is DesktopForkChannel {
  return value === "stable" || value === "nightly";
}

/** A channel name from the environment or package.json; anything else is the default channel. */
export function parseDesktopForkChannel(value: unknown): DesktopForkChannel {
  const normalized = typeof value === "string" ? value.trim().toLowerCase() : value;
  return isDesktopForkChannel(normalized) ? normalized : DEFAULT_DESKTOP_FORK_CHANNEL;
}

export function desktopForkIdentity(channel: DesktopForkChannel): DesktopForkIdentity {
  return DESKTOP_FORK_IDENTITIES[channel];
}
