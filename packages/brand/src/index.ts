/**
 * Every runtime identity value of Zerobit Code (the hacker1db fork) that must differ from stock
 * T3 Code, so both run side by side. Upstream code reads them through this one layer instead of
 * being renamed. Runs in Node, Electron, browsers and React Native: keep it free of imports.
 */

export const PRODUCT_NAME = "Zerobit Code";
/** Stands in for upstream's bare "T3" in copy such as "Zerobit home" and "Zerobit thread". */
export const PRODUCT_SHORT_NAME = "Zerobit";

/** Shown in About surfaces and release notes. T3 Code's MIT license requires the notice. */
export const UPSTREAM_PRODUCT_NAME = "T3 Code";
export const UPSTREAM_AUTHOR = "Ping Labs";
export const UPSTREAM_REPOSITORY_URL = "https://github.com/pingdotgg/t3code";
export const UPSTREAM_ATTRIBUTION = `${PRODUCT_NAME} is based on ${UPSTREAM_PRODUCT_NAME} by ${UPSTREAM_AUTHOR}, used under the MIT License (${UPSTREAM_REPOSITORY_URL}).`;

/** The fork's GitHub repository: its releases are the only update and install source. */
export const RELEASE_REPOSITORY = "hacker1db/t3code";
export const RELEASES_PAGE_URL = `https://github.com/${RELEASE_REPOSITORY}/releases`;

/**
 * Stable release tags are plain semver (`v0.1.0`, `v0.2.3`). They never collide with upstream's
 * tags in practice because the fork never follows an upstream feed; the upstream base a release was
 * synced from goes in its release notes.
 */
export const RELEASE_VERSION_PATTERN = /^\d+\.\d+\.\d+$/;
/**
 * Nightly release tags (`v0.1.0-nightly.20261201.1`) build Zerobit Code Nightly. They are semver
 * prereleases, so a nightly sorts below the stable release of the same version, and
 * electron-updater takes `nightly` from them as the update channel. scripts/fork-release-meta.sh
 * tells the two apart.
 */
export const NIGHTLY_VERSION_PATTERN = /^\d+\.\d+\.\d+-nightly\.\d{8}\.\d+$/;
export const RELEASE_TAG_GLOB = "v[0-9]*";

/** Commands. `zb` is a short alias for `zerobit`; `zerobitd` names the background server. */
export const CLI_NAME = "zerobit";
export const CLI_ALIAS = "zb";
export const DAEMON_NAME = "zerobitd";

/** Homebrew: `brew install hacker1db/tap/zerobit` (CLI) and `--cask hacker1db/tap/zerobit-code`. */
export const HOMEBREW_TAP = "hacker1db/tap";
export const HOMEBREW_FORMULA = "zerobit";
export const HOMEBREW_CASK = "zerobit-code";

/** Background service units. Stock T3 Code uses `com.t3tools.t3code.service` and `t3code.service`. */
export const SERVICE_LAUNCHD_LABEL = "dev.hacker1db.zerobitd";
export const SERVICE_SYSTEMD_NAME = DAEMON_NAME;
export const SERVICE_SYSTEMD_UNIT = `${SERVICE_SYSTEMD_NAME}.service`;
/** Folder under %LOCALAPPDATA% for the Windows scheduled task's copy. */
export const SERVICE_WINDOWS_DIRECTORY_NAME = "zerobit-code";

/**
 * Per-user state directory name (`~/.local/state/zerobit-code`, `%LOCALAPPDATA%\zerobit-code`),
 * which holds the same-machine key. Stock T3 Code uses `t3code`.
 */
export const STATE_DIRECTORY_NAME = "zerobit-code";
/** Prefix of the per-user temp directory holding the desktop control socket. */
export const TEMP_DIRECTORY_PREFIX = "zerobit-code";

/** Users configure Zerobit Code with `ZEROBIT_*` variables. */
export const BRAND_ENV_PREFIX = "ZEROBIT_";
/** The upstream code base reads `T3CODE_*` variables; entry points map one onto the other. */
export const INTERNAL_ENV_PREFIX = "T3CODE_";
/**
 * Set by `applyBrandEnvironment`. A child that inherits it was started by a Zerobit process whose
 * `T3CODE_*` values are already Zerobit's own, so they are kept.
 */
export const BRAND_ENV_ISOLATED_MARKER = `${BRAND_ENV_PREFIX}ENV_ISOLATED`;

/** `T3CODE_HOME` → `ZEROBIT_HOME`. Names without the internal prefix are returned unchanged. */
export function brandEnvName(internalName: string): string {
  return internalName.startsWith(INTERNAL_ENV_PREFIX)
    ? `${BRAND_ENV_PREFIX}${internalName.slice(INTERNAL_ENV_PREFIX.length)}`
    : internalName;
}

/**
 * Call first at every process entry point. Without the marker, inherited `T3CODE_*` values are
 * stock T3 Code's and are deleted. Each `ZEROBIT_X` then sets `T3CODE_X` (under a Zerobit parent,
 * only where the parent left it unset). The marker lets this process's children keep its values.
 */
export function applyBrandEnvironment(env: Record<string, string | undefined>): void {
  const trusted = env[BRAND_ENV_ISOLATED_MARKER] === "1";
  if (!trusted) {
    for (const name of Object.keys(env)) {
      if (name.startsWith(INTERNAL_ENV_PREFIX)) delete env[name];
    }
  }
  for (const [name, value] of Object.entries(env)) {
    if (!name.startsWith(BRAND_ENV_PREFIX) || name === BRAND_ENV_ISOLATED_MARKER) continue;
    if (value === undefined) continue;
    const internal = `${INTERNAL_ENV_PREFIX}${name.slice(BRAND_ENV_PREFIX.length)}`;
    if (!trusted || env[internal] === undefined) env[internal] = value;
  }
  env[BRAND_ENV_ISOLATED_MARKER] = "1";
}

/**
 * `stable` and `nightly` are separate installs with their own data, ports, bundle ids and URL
 * schemes. Neither reads or writes stock T3 Code's `~/.t3`.
 */
export type BrandChannel = "stable" | "nightly";
export const DEFAULT_BRAND_CHANNEL: BrandChannel = "stable";

export interface BrandChannelIdentity {
  readonly channel: BrandChannel;
  /** App bundle name, About panel and window titles. */
  readonly productName: string;
  /** macOS CFBundleIdentifier and Windows AppUserModelID. */
  readonly appId: string;
  /**
   * Name passed to Electron's `app.setName`. Chromium names the macOS Keychain item behind
   * `safeStorage` after it (`<name> Safe Storage`), so it must differ from stock T3 Code's
   * `T3 Code Beta` / `T3 Code Nightly` / `T3 Code Dev`.
   */
  readonly electronAppName: string;
  /** Electron userData folder under Application Support (macOS) or `$XDG_CONFIG_HOME` (Linux). */
  readonly userDataName: string;
  /** Data home folder name per platform; see `brandDataDirectory`. */
  readonly dataDirectoryName: {
    readonly darwin: string;
    readonly linux: string;
    readonly win32: string;
  };
  /** First port the server and desktop backend try. Stock T3 Code uses 3773. */
  readonly defaultPort: number;
  /** Desktop and mobile URL scheme (without `://`). */
  readonly urlScheme: string;
  /** Prefix of installer file names (`<prefix>-<version>-<arch>.<ext>`). */
  readonly artifactNamePrefix: string;
}

const BRAND_CHANNELS: Readonly<Record<BrandChannel, BrandChannelIdentity>> = {
  stable: {
    channel: "stable",
    productName: PRODUCT_NAME,
    appId: "dev.hacker1db.zerobitcode",
    electronAppName: PRODUCT_NAME,
    userDataName: "zerobit-code",
    dataDirectoryName: { darwin: PRODUCT_NAME, linux: "zerobit-code", win32: PRODUCT_NAME },
    defaultPort: 4873,
    urlScheme: "zerobit",
    artifactNamePrefix: "Zerobit-Code",
  },
  nightly: {
    channel: "nightly",
    productName: `${PRODUCT_NAME} Nightly`,
    appId: "dev.hacker1db.zerobitcode.nightly",
    electronAppName: `${PRODUCT_NAME} Nightly`,
    userDataName: "zerobit-code-nightly",
    dataDirectoryName: {
      darwin: `${PRODUCT_NAME} Nightly`,
      linux: "zerobit-code-nightly",
      win32: `${PRODUCT_NAME} Nightly`,
    },
    defaultPort: 4874,
    urlScheme: "zerobit-nightly",
    artifactNamePrefix: "Zerobit-Code-Nightly",
  },
};

/** Desktop development runs (`vp run dev`): their own userData, keychain item and scheme. */
export const DEVELOPMENT_IDENTITY = {
  productName: `${PRODUCT_NAME} (Dev)`,
  appId: "dev.hacker1db.zerobitcode.dev",
  electronAppName: `${PRODUCT_NAME} Dev`,
  userDataName: "zerobit-code-dev",
  urlScheme: "zerobit-dev",
  /** Linux desktop entry used while developing. */
  linuxDesktopEntryName: "dev.hacker1db.ZerobitCode.Development.desktop",
} as const;

/** Where administrators deploy Zerobit's managed policy; stock T3 Code's never applies. */
export const MANAGED_POLICY = {
  darwinFile: "/Library/Application Support/ZerobitCode/policy.json",
  win32File: "C:\\Program Files\\ZerobitCode\\policy.json",
  linuxFile: "/etc/zerobit-code/policy.json",
  /** macOS configuration-profile domain (PayloadType and Managed Preferences file name). */
  macosDomain: BRAND_CHANNELS.stable.appId,
  windowsRegistrySubkey: "SOFTWARE\\Policies\\hacker1db\\ZerobitCode",
} as const;

/**
 * Repository folder of Zerobit's app icons, favicons and Icon Composer projects, with a `prod`,
 * `nightly` and `dev` folder. scripts/lib/brand-assets.ts builds every icon path from it, so
 * desktop, web and fork mobile builds ship this art instead of stock T3 Code's `assets/prod`.
 */
export const BRAND_ASSET_DIRECTORY = "assets/zerobit";

/** Vim keys in the composer and file viewers start on in Zerobit Code; stock T3 Code has no vim mode. */
export const DEFAULT_COMPOSER_VIM_MODE = true;
/** Zerobit Code is dark-only; stock T3 Code offers system, light and dark appearances. */
export const BRAND_DARK_ONLY = true;
/** Built-in default theme for Zerobit Code (`""` in stock T3 Code, which uses the standard palette). */
export const DEFAULT_BRAND_THEME = "dark-night";
/** Pre-load window and boot splash background hex matching `dark-night`'s chrome. */
export const DEFAULT_DARK_WINDOW_BACKGROUND = "#0b0b11";

/** Linux window class of packaged builds; Electron derives it from the desktop entry name. */
export const LINUX_WM_CLASS = "dev.hacker1db.ZerobitCode";
/** Linux desktop entry of packaged builds. Stock T3 Code uses `com.t3tools.T3Code.desktop`. */
export const LINUX_DESKTOP_ENTRY_NAME = `${LINUX_WM_CLASS}.desktop`;
/** Linux executable and package name (`/opt/...`, `/usr/bin/...`, the deb). Stock uses `t3code`. */
export const LINUX_EXECUTABLE_NAME = "zerobit-code";

/** Every URL scheme a Zerobit desktop build registers, across channels and development. */
export const DESKTOP_URL_SCHEMES: ReadonlyArray<string> = [
  BRAND_CHANNELS.stable.urlScheme,
  BRAND_CHANNELS.nightly.urlScheme,
  DEVELOPMENT_IDENTITY.urlScheme,
];

function isBrandChannel(value: unknown): value is BrandChannel {
  return value === "stable" || value === "nightly";
}

/** A channel from the environment or package.json; anything else is the default channel. */
export function parseBrandChannel(value: unknown): BrandChannel {
  const normalized = typeof value === "string" ? value.trim().toLowerCase() : value;
  return isBrandChannel(normalized) ? normalized : DEFAULT_BRAND_CHANNEL;
}

export function brandChannelIdentity(
  channel: BrandChannel = DEFAULT_BRAND_CHANNEL,
): BrandChannelIdentity {
  return BRAND_CHANNELS[channel];
}

/** Default server port of the stable channel, used by the CLI and the background service. */
export const DEFAULT_PORT = BRAND_CHANNELS.stable.defaultPort;

function isAbsoluteFor(platform: string, value: string): boolean {
  return platform === "win32" ? /^(?:[A-Za-z]:[\\/]|\\\\)/.test(value) : value.startsWith("/");
}

function joinFor(platform: string, ...segments: ReadonlyArray<string>): string {
  const separator = platform === "win32" ? "\\" : "/";
  return segments
    .map((segment, index) =>
      index === 0 ? segment.replace(/[\\/]+$/, "") : segment.replace(/^[\\/]+|[\\/]+$/g, ""),
    )
    .filter((segment, index) => index === 0 || segment.length > 0)
    .join(separator);
}

function absoluteEnv(platform: string, value: string | undefined): string | undefined {
  const trimmed = value?.trim();
  return trimmed && isAbsoluteFor(platform, trimmed) ? trimmed : undefined;
}

/**
 * The default data home (upstream's "T3 home"): `~/Library/Application Support/Zerobit Code` on
 * macOS, `$XDG_DATA_HOME/zerobit-code` (else `~/.local/share/zerobit-code`) on Linux, and
 * `%LOCALAPPDATA%\Zerobit Code` on Windows. Nightly is suffixed. Never stock T3 Code's `~/.t3`.
 */
export function brandDataDirectory(input: {
  readonly platform: string;
  readonly homeDirectory: string;
  readonly env?: Readonly<Record<string, string | undefined>>;
  readonly channel?: BrandChannel | undefined;
}): string {
  const names = brandChannelIdentity(input.channel).dataDirectoryName;
  const env = input.env ?? {};
  if (input.platform === "darwin") {
    return joinFor("darwin", input.homeDirectory, "Library", "Application Support", names.darwin);
  }
  if (input.platform === "win32") {
    const localAppData =
      absoluteEnv("win32", env.LOCALAPPDATA) ??
      joinFor("win32", input.homeDirectory, "AppData", "Local");
    return joinFor("win32", localAppData, names.win32);
  }
  const dataHome =
    absoluteEnv(input.platform, env.XDG_DATA_HOME) ??
    joinFor(input.platform, input.homeDirectory, ".local", "share");
  return joinFor(input.platform, dataHome, names.linux);
}

/** POSIX shell that sets `ZEROBIT_HOME_DIR` to `brandDataDirectory` of the host it runs on. */
export function brandDataDirectoryShellScript(channel?: BrandChannel): string {
  const names = brandChannelIdentity(channel).dataDirectoryName;
  return [
    'case "$(uname -s)" in',
    `  Darwin) ZEROBIT_HOME_DIR="$HOME/Library/Application Support/${names.darwin}" ;;`,
    '  *) case "${XDG_DATA_HOME:-}" in',
    `      /*) ZEROBIT_HOME_DIR="$XDG_DATA_HOME/${names.linux}" ;;`,
    `      *) ZEROBIT_HOME_DIR="$HOME/.local/share/${names.linux}" ;;`,
    "    esac ;;",
    "esac",
  ].join("\n");
}

/** A Node expression for `brandDataDirectory` of the host it runs on (`os` and `path` in scope). */
export function brandDataDirectoryNodeExpression(channel?: BrandChannel): string {
  const names = brandChannelIdentity(channel).dataDirectoryName;
  return `(process.platform === "darwin" ? path.join(os.homedir(), "Library", "Application Support", ${JSON.stringify(names.darwin)}) : path.join(process.env.XDG_DATA_HOME && path.isAbsolute(process.env.XDG_DATA_HOME) ? process.env.XDG_DATA_HOME : path.join(os.homedir(), ".local", "share"), ${JSON.stringify(names.linux)}))`;
}

/** `$XDG_CONFIG_HOME/zerobit-code`, else `~/.config/zerobit-code` (Linux Electron userData). */
export function brandConfigDirectory(input: {
  readonly platform: string;
  readonly homeDirectory: string;
  readonly env?: Readonly<Record<string, string | undefined>>;
}): string {
  const configHome =
    absoluteEnv(input.platform, input.env?.XDG_CONFIG_HOME) ??
    joinFor(input.platform, input.homeDirectory, ".config");
  return joinFor(input.platform, configHome, BRAND_CHANNELS.stable.userDataName);
}

export type BrandMobileVariant = "development" | "preview" | "production";

export const MOBILE_BUNDLE_IDENTIFIER = "dev.hacker1db.zerobitcode.mobile";

/** Distinct names, schemes and bundle ids let Zerobit's app sit beside stock T3 Code's. */
export const MOBILE_VARIANTS: Readonly<
  Record<
    BrandMobileVariant,
    { readonly appName: string; readonly scheme: string; readonly iosBundleIdentifier: string }
  >
> = {
  development: {
    appName: `${PRODUCT_NAME} Dev`,
    scheme: "zerobit-dev",
    iosBundleIdentifier: `${MOBILE_BUNDLE_IDENTIFIER}.dev`,
  },
  preview: {
    appName: `${PRODUCT_NAME} Preview`,
    scheme: "zerobit-preview",
    iosBundleIdentifier: `${MOBILE_BUNDLE_IDENTIFIER}.preview`,
  },
  production: {
    appName: PRODUCT_NAME,
    scheme: "zerobit",
    iosBundleIdentifier: MOBILE_BUNDLE_IDENTIFIER,
  },
};
