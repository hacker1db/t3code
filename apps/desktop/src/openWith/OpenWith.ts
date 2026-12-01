// @effect-diagnostics nodeBuiltinImport:off -- Pure POSIX path checks, kept free of Effect services so the host is injectable.
import * as NodePath from "node:path";

import {
  isOpenWithBundleId,
  type DiscoveredOpenWithApplication,
  type OpenPathWithApplicationInput,
  type OpenWithApplication,
  type OpenWithApplicationTarget,
} from "@t3tools/contracts";

type PathKind = "file" | "directory" | "other";

/** What Open with needs from the machine; injected so validation and argv are testable. */
export interface OpenWithHost {
  readonly platform: NodeJS.Platform;
  /** The user's home directory, for ~/Applications. */
  readonly home: string;
  readonly stat: (
    path: string,
  ) => Promise<{ readonly kind: PathKind; readonly mode: number } | null>;
  /** The path with every symlink resolved, or null when it cannot be resolved. */
  readonly realpath: (path: string) => Promise<string | null>;
  /** Runs a command with an argv array (never a shell) and resolves its stdout. */
  readonly execFile: (command: string, args: ReadonlyArray<string>) => Promise<string>;
  /** Starts a GUI program without waiting for it. */
  readonly spawnDetached: (command: string, args: ReadonlyArray<string>) => Promise<boolean>;
  /** Opens a path with its default application. */
  readonly openPath: (path: string) => Promise<boolean>;
  /** A PNG data URL of the path's icon at menu size, or null. */
  readonly fileIcon: (path: string) => Promise<string | null>;
  readonly now: () => number;
}

/** Always an absolute path main recorded or discovered; bundle ids are never launched by id. */
export type ValidatedApplication =
  | { readonly kind: "bundle-path"; readonly path: string }
  | { readonly kind: "executable"; readonly path: string };

const supportsOpenWith = (platform: NodeJS.Platform) =>
  platform === "darwin" || platform === "linux";

const isPlainAbsolutePath = (path: string) =>
  path.length > 0 && !path.includes("\0") && NodePath.posix.isAbsolute(path);

/** An absolute path that exists on this machine, normalized; null otherwise. */
export async function validateTargetPath(host: OpenWithHost, path: string): Promise<string | null> {
  if (!supportsOpenWith(host.platform) || !isPlainAbsolutePath(path)) return null;
  const normalized = NodePath.posix.normalize(path);
  return (await host.stat(normalized)) === null ? null : normalized;
}

/** macOS: an existing absolute `.app` bundle directory. Linux: an absolute executable file. */
export async function validateApplication(
  host: OpenWithHost,
  path: string | undefined,
): Promise<ValidatedApplication | null> {
  if (path === undefined || !isPlainAbsolutePath(path)) return null;
  const normalized = NodePath.posix.normalize(path);
  const stat = await host.stat(normalized);
  if (host.platform === "darwin" && normalized.endsWith(".app") && stat?.kind === "directory") {
    return { kind: "bundle-path", path: normalized };
  }
  if (host.platform === "linux" && stat?.kind === "file" && (stat.mode & 0o111) !== 0) {
    return { kind: "executable", path: normalized };
  }
  return null;
}

/** `open` reads `--` as the end of its options, so a path can never become a flag. */
export function macOpenArgs(application: ValidatedApplication, targetPath: string): string[] {
  return ["-a", application.path, "--", targetPath];
}

// Documents whose usual handlers display or edit them. Anything else (scripts, launchers,
// installers, location files, profiles) is refused, whichever app would open it.
const SAFE_DOCUMENT_EXTENSIONS = new Set(
  (
    "txt text md markdown mdx rst adoc org log diff patch " +
    "json jsonc json5 jsonl yaml yml toml ini cfg conf xml plist csv tsv sql graphql gql proto " +
    "html htm css scss sass less svg " +
    "ts tsx mts cts js jsx mjs cjs vue svelte astro c h cc cpp cxx hpp hh m mm swift go rs java kt " +
    "kts scala cs fs zig lua dart ex exs erl hs ml nix tf hcl gradle lock " +
    "png jpg jpeg gif webp heic heif bmp tif tiff ico avif pdf"
  )
    .split(" ")
    .map((extension) => `.${extension}`),
);

// Directories that are bundles: opening one runs or installs it.
const PACKAGE_DIRECTORY_EXTENSIONS = new Set([
  ".app",
  ".bundle",
  ".plugin",
  ".prefpane",
  ".saver",
  ".workflow",
  ".kext",
  ".action",
  ".scptd",
  ".osax",
  ".pkg",
  ".mpkg",
  ".framework",
  ".appex",
  ".xpc",
]);

async function isSafeTargetName(host: OpenWithHost, path: string): Promise<boolean> {
  const stat = await host.stat(path);
  if (stat === null || stat.kind === "other") return false;
  const extension = NodePath.posix.extname(path).toLowerCase();
  if (stat.kind === "directory") {
    if (PACKAGE_DIRECTORY_EXTENSIONS.has(extension)) return false;
    return (await host.stat(NodePath.posix.join(path, "Contents", "Info.plist"))) === null;
  }
  if ((stat.mode & 0o111) !== 0) return false;
  const name = NodePath.posix.basename(path);
  const dot = name.lastIndexOf(".");
  // Launch Services reads the text after the last dot, even in a dotfile such as ".command".
  if (dot === -1) return true;
  if (dot === 0 && SAFE_DOTFILE_NAMES.has(name.toLowerCase())) return true;
  return SAFE_DOCUMENT_EXTENSIONS.has(name.slice(dot).toLowerCase());
}

const SAFE_DOTFILE_NAMES = new Set([
  ".gitignore",
  ".gitattributes",
  ".gitmodules",
  ".editorconfig",
  ".npmrc",
  ".nvmrc",
  ".prettierrc",
  ".prettierignore",
  ".eslintrc",
  ".eslintignore",
  ".dockerignore",
  ".env",
  ".envrc",
]);

/**
 * Plain folders and known document types only, never executables or bundles. Checks both the
 * name given and the symlink-resolved path, so a link named notes.md to run.command is refused.
 */
export async function isOpenTargetAllowed(host: OpenWithHost, targetPath: string) {
  return (await resolveAllowedTarget(host, targetPath)) !== null;
}

/** The symlink-resolved path to launch, or null when the name or its target is not allowed. */
async function resolveAllowedTarget(
  host: OpenWithHost,
  targetPath: string,
): Promise<string | null> {
  const resolved = await host.realpath(targetPath);
  if (resolved === null) return null;
  if (!(await isSafeTargetName(host, targetPath))) return null;
  if (resolved !== targetPath && !(await isSafeTargetName(host, resolved))) return null;
  return resolved;
}

// Apps that run what they open. Launch Services may list them for a document type, but only a
// pick in the native dialog adds one, and even then only for an allowed target.
const CODE_RUNNER_BUNDLE_IDS = new Set([
  "com.apple.terminal",
  "com.googlecode.iterm2",
  "com.apple.scripteditor2",
  "com.apple.installer",
  "com.apple.automator",
  "com.apple.automator.runner",
  "com.apple.automatorinstaller",
  "org.python.pythonlauncher",
  "com.apple.archiveutility",
  "com.apple.shortcuts",
  "com.apple.shortcuts.droplet",
  "com.apple.systemevents",
  "com.apple.scriptmenuapp",
  "com.apple.applescriptutility",
  "com.apple.ticketviewer",
  "com.apple.directoryutility",
  "com.mitchellh.ghostty",
  "net.kovidgoyal.kitty",
  "io.alacritty",
  "com.github.wez.wezterm",
  "dev.warp.warp-stable",
  "co.zeit.hyper",
]);
const CODE_RUNNER_NAME =
  /terminal|iterm|script editor|installer|automator|launcher|archive utility|shortcuts|osascript|applescript|console/i;

const isCodeRunner = (application: { readonly name: string; readonly bundleId?: string | null }) =>
  (application.bundleId != null &&
    CODE_RUNNER_BUNDLE_IDS.has(application.bundleId.toLowerCase())) ||
  CODE_RUNNER_NAME.test(application.name);

const trustedApplicationRoots = (host: OpenWithHost) => [
  "/Applications/",
  "/System/Applications/",
  "/System/Library/CoreServices/",
  NodePath.posix.join(host.home, "Applications") + "/",
];

/** A Launch Services app main may offer and launch: in a trusted folder and not a code runner. */
export function isTrustedDiscoveredApplication(
  host: OpenWithHost,
  application: { readonly name: string; readonly path: string; readonly bundleId?: string | null },
): boolean {
  return (
    !isCodeRunner(application) &&
    isPlainAbsolutePath(application.path) &&
    trustedApplicationRoots(host).some((root) =>
      NodePath.posix.normalize(application.path).startsWith(root),
    )
  );
}

/** Where main gets the applications it is willing to launch; the renderer never adds to them. */
export interface OpenWithAllowlist {
  /** Launch Services' applications for the target's content type (macOS; empty elsewhere). */
  readonly listApplications: (
    targetPath: string,
  ) => Promise<ReadonlyArray<DiscoveredOpenWithApplication>>;
  /** Applications the user picked in the native dialog, recorded by main with absolute paths. */
  readonly readPicked: () => Promise<ReadonlyArray<OpenWithApplication>>;
}

/**
 * Resolves the renderer's choice against main's allowlist and launches main's own recorded path
 * of that app. A bundle id only selects an entry; it is never launched by id, since any app can
 * claim one.
 */
async function resolveAllowedApplication(
  host: OpenWithHost,
  targetPath: string,
  requested: OpenWithApplicationTarget,
  allowlist: OpenWithAllowlist,
): Promise<ValidatedApplication | null> {
  const discovered = (await allowlist.listApplications(targetPath)).filter((entry) =>
    isTrustedDiscoveredApplication(host, entry),
  );
  const candidates: ReadonlyArray<{ readonly path?: string; readonly bundleId?: string | null }> = [
    ...discovered,
    ...(await allowlist.readPicked()),
  ];
  const requestedPath =
    requested.path !== undefined && isPlainAbsolutePath(requested.path)
      ? NodePath.posix.normalize(requested.path)
      : undefined;
  const match = candidates.find(
    (candidate) =>
      (requested.bundleId !== undefined && candidate.bundleId === requested.bundleId) ||
      (requestedPath !== undefined && candidate.path === requestedPath),
  );
  return match === undefined ? null : validateApplication(host, match.path);
}

export async function openPathWithApplication(
  host: OpenWithHost,
  input: OpenPathWithApplicationInput,
  allowlist: OpenWithAllowlist,
): Promise<boolean> {
  const requestedPath = await validateTargetPath(host, input.path);
  if (requestedPath === null) return false;
  const targetPath = await resolveAllowedTarget(host, requestedPath);
  if (targetPath === null) return false;
  // Launch the checked, resolved path, and refuse if a link was swapped in since the check.
  const stillResolves = async () => (await host.realpath(requestedPath)) === targetPath;
  if (input.application === null) return (await stillResolves()) && host.openPath(targetPath);
  const application = await resolveAllowedApplication(
    host,
    targetPath,
    input.application,
    allowlist,
  );
  if (application === null) return false;
  if (!(await stillResolves())) return false;
  if (host.platform === "darwin") {
    return host.execFile("/usr/bin/open", macOpenArgs(application, targetPath)).then(
      () => true,
      () => false,
    );
  }
  // Arbitrary programs may not honour `--`; the validated absolute path cannot read as a flag.
  return application.kind === "executable"
    ? host.spawnDetached(application.path, [targetPath])
    : false;
}

// NSWorkspace through JXA: ships with macOS, answers "which apps open this file" directly, and
// returns in about 0.1s. The path arrives as argv, never spliced into the script.
const MAC_LIST_APPLICATIONS_SCRIPT = `function run(argv) {
  ObjC.import("AppKit");
  const workspace = $.NSWorkspace.sharedWorkspace;
  const url = $.NSURL.fileURLWithPath(argv[0]);
  const describe = (appUrl, isDefault) => {
    if (!appUrl || appUrl.isNil()) return null;
    const path = ObjC.unwrap(appUrl.path);
    const bundle = $.NSBundle.bundleWithURL(appUrl);
    const bundleId = bundle && !bundle.isNil() ? ObjC.unwrap(bundle.bundleIdentifier) : null;
    const name = ObjC.unwrap($.NSFileManager.defaultManager.displayNameAtPath(path));
    return { path, bundleId: bundleId || null, name: String(name).replace(/\\.app$/, ""), isDefault };
  };
  const result = [describe(workspace.URLForApplicationToOpenURL(url), true)];
  const all = workspace.URLsForApplicationsToOpenURL(url);
  for (let index = 0; index < all.count; index++) result.push(describe(all.objectAtIndex(index), false));
  return JSON.stringify(result.filter(Boolean));
}`;

const MAX_LISTED_APPLICATIONS = 12;
const LIST_CACHE_TTL_MS = 60_000;

interface RawApplication {
  readonly path: string;
  readonly bundleId: string | null;
  readonly name: string;
  readonly isDefault: boolean;
}

const isRawApplication = (value: unknown): value is RawApplication => {
  if (typeof value !== "object" || value === null) return false;
  const entry = value as Record<string, unknown>;
  return (
    typeof entry.path === "string" &&
    typeof entry.name === "string" &&
    typeof entry.isDefault === "boolean" &&
    (entry.bundleId === null || typeof entry.bundleId === "string")
  );
};

// Browser test harnesses (Playwright, Puppeteer) register bundles under caches and dot folders.
const isUserFacingApplicationPath = (path: string) =>
  path.endsWith(".app") && !path.includes("/.") && !path.includes("/Library/Caches/");

/** Default app first, then Launch Services order; one entry per bundle id, test harnesses dropped. */
export function parseMacApplications(stdout: string): RawApplication[] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(stdout.trim());
  } catch {
    return [];
  }
  if (!Array.isArray(parsed)) return [];
  const seen = new Set<string>();
  const applications: RawApplication[] = [];
  for (const entry of parsed) {
    if (!isRawApplication(entry) || !isUserFacingApplicationPath(entry.path)) continue;
    const bundleId =
      entry.bundleId !== null && isOpenWithBundleId(entry.bundleId) ? entry.bundleId : null;
    const key = bundleId ?? entry.path;
    if (seen.has(key) || seen.has(entry.path)) continue;
    seen.add(key);
    seen.add(entry.path);
    applications.push({ ...entry, bundleId });
    if (applications.length === MAX_LISTED_APPLICATIONS) break;
  }
  return applications;
}

// Launch Services answers by content type, which on macOS follows the extension.
const listCacheKey = (path: string, kind: "file" | "directory" | "other") =>
  kind === "directory" ? "directory" : NodePath.posix.extname(path).toLowerCase() || null;

export function makeApplicationLister(host: OpenWithHost) {
  const cache = new Map<
    string,
    { readonly at: number; readonly value: ReadonlyArray<DiscoveredOpenWithApplication> }
  >();
  return async (path: string): Promise<ReadonlyArray<DiscoveredOpenWithApplication>> => {
    if (host.platform !== "darwin") return [];
    const targetPath = await validateTargetPath(host, path);
    const stat = targetPath === null ? null : await host.stat(targetPath);
    if (targetPath === null || stat === null) return [];
    const key = listCacheKey(targetPath, stat.kind);
    const cached = key === null ? undefined : cache.get(key);
    if (cached !== undefined && host.now() - cached.at < LIST_CACHE_TTL_MS) return cached.value;
    const stdout = await host
      .execFile("/usr/bin/osascript", [
        "-l",
        "JavaScript",
        "-e",
        MAC_LIST_APPLICATIONS_SCRIPT,
        targetPath,
      ])
      .catch(() => "");
    const value = await Promise.all(
      parseMacApplications(stdout)
        .filter((application) => isTrustedDiscoveredApplication(host, application))
        .map(async (application) => ({
          ...application,
          iconDataUrl: await host.fileIcon(application.path).catch(() => null),
        })),
    );
    if (key !== null) cache.set(key, { at: host.now(), value });
    return value;
  };
}

/** Name and bundle id of a picked application; null when it is not one this platform can launch. */
export async function describeApplication(
  host: OpenWithHost,
  path: string,
): Promise<OpenWithApplication | null> {
  const application = await validateApplication(host, path);
  if (application === null) return null;
  if (application.kind === "executable") {
    return { name: NodePath.posix.basename(application.path), path: application.path };
  }
  const bundleId = (
    await host
      .execFile("/usr/bin/plutil", [
        "-extract",
        "CFBundleIdentifier",
        "raw",
        "-o",
        "-",
        "--",
        NodePath.posix.join(application.path, "Contents", "Info.plist"),
      ])
      .catch(() => "")
  ).trim();
  return {
    name: NodePath.posix.basename(application.path, ".app"),
    path: application.path,
    ...(isOpenWithBundleId(bundleId) ? { bundleId } : {}),
  };
}
