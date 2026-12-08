// @effect-diagnostics nodeBuiltinImport:off -- zerobit.* probes run synchronously inside the Lua VM.
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

export const MAX_GLOB_RESULTS = 256;
export const MAX_LUA_SOURCE_BYTES = 2 * 1024 * 1024;

export type ZerobitOs = "macos" | "linux" | "windows";

/** What `zerobit.*` reports about the machine evaluating the config. */
export interface ZerobitHostInfo {
  readonly host: string;
  readonly hostname: string;
  readonly os: ZerobitOs;
  readonly arch: string;
  readonly channel: string;
  readonly home: string;
  readonly configDir: string;
  readonly dataDir: string;
}

export function normalizeOs(platform: string): ZerobitOs {
  return platform === "darwin" ? "macos" : platform === "win32" ? "windows" : "linux";
}

/** Lowercased short host name, `.local` and domain stripped: `Davids-MBP.local` → `davids-mbp`. */
export function shortHostName(hostname: string): string {
  return (hostname.split(".")[0] ?? hostname).trim().toLowerCase();
}

export function currentHostInfo(input: {
  readonly platform: string;
  readonly arch: string;
  readonly configDir: string;
  readonly dataDir: string;
  readonly channel?: string | undefined;
  readonly homeDirectory?: string | undefined;
}): ZerobitHostInfo {
  const hostname = NodeOS.hostname();
  return {
    host: shortHostName(hostname),
    hostname,
    os: normalizeOs(input.platform),
    arch: input.arch,
    channel: input.channel ?? "stable",
    home: input.homeDirectory ?? NodeOS.homedir(),
    configDir: input.configDir,
    dataDir: input.dataDir,
  };
}

export function expandHome(path: string, home: string): string {
  if (path === "~") return home;
  if (path.startsWith("~/") || path.startsWith("~\\")) return NodePath.join(home, path.slice(2));
  return path;
}

const statOrUndefined = (path: string) => {
  try {
    return NodeFS.statSync(path);
  } catch {
    return undefined;
  }
};

function isExecutableFile(path: string, os: ZerobitOs): boolean {
  const stat = statOrUndefined(path);
  if (stat === undefined || !stat.isFile()) return false;
  if (os === "windows") return true;
  try {
    NodeFS.accessSync(path, NodeFS.constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

function which(
  command: string,
  env: Readonly<Record<string, string | undefined>>,
  os: ZerobitOs,
): string | null {
  if (command.length === 0) return null;
  if (command.includes("/") || command.includes("\\")) {
    return isExecutableFile(command, os) ? command : null;
  }
  const extensions = os === "windows" ? (env.PATHEXT ?? ".EXE;.CMD;.BAT").split(";") : [""];
  for (const directory of (env.PATH ?? "").split(NodePath.delimiter)) {
    if (directory.length === 0) continue;
    for (const extension of extensions) {
      const candidate = NodePath.join(directory, command + extension);
      if (isExecutableFile(candidate, os)) return candidate;
    }
  }
  return null;
}

function segmentPattern(segment: string): RegExp {
  const source = segment
    .split("")
    .map((char) =>
      char === "*"
        ? "[^/\\\\]*"
        : char === "?"
          ? "[^/\\\\]"
          : char.replace(/[.+^${}()|[\]\\]/g, "\\$&"),
    )
    .join("");
  return new RegExp(`^${source}$`);
}

/** `*` and `?` within path segments, no `**`; hidden entries only match a pattern starting with `.`. */
export function boundedGlob(pattern: string, home: string): string[] {
  const expanded = expandHome(pattern, home);
  if (!NodePath.isAbsolute(expanded)) return [];
  const { root } = NodePath.parse(expanded);
  const segments = expanded
    .slice(root.length)
    .split(/[\\/]+/)
    .filter(Boolean);
  let current = [root];
  for (const segment of segments) {
    if (segment === "**") return [];
    const next: string[] = [];
    if (!/[*?]/.test(segment)) {
      for (const base of current) next.push(NodePath.join(base, segment));
    } else {
      const matcher = segmentPattern(segment);
      for (const base of current) {
        let names: string[];
        try {
          names = NodeFS.readdirSync(base).toSorted();
        } catch {
          continue;
        }
        for (const name of names) {
          if (name.startsWith(".") && !segment.startsWith(".")) continue;
          if (matcher.test(name)) next.push(NodePath.join(base, name));
          if (next.length >= MAX_GLOB_RESULTS) break;
        }
      }
    }
    current = next;
    if (current.length === 0) return [];
  }
  return current.filter((path) => statOrUndefined(path) !== undefined).slice(0, MAX_GLOB_RESULTS);
}

/** Lua cuts chunk names to 60 bytes in messages, so chunks are named relative to the config dir. */
export function chunkName(configDir: string, file: string): string {
  const relative = NodePath.relative(configDir, file);
  return relative.startsWith("..") || NodePath.isAbsolute(relative)
    ? NodePath.basename(file)
    : relative;
}

const MODULE_NAME = /^[A-Za-z0-9_-]+(?:\.[A-Za-z0-9_-]+)*$/;

function isInside(parent: string, child: string): boolean {
  const relative = NodePath.relative(parent, child);
  return relative === "" || (!relative.startsWith("..") && !NodePath.isAbsolute(relative));
}

export type ResolvedModule =
  | { readonly source: string; readonly path: string; readonly chunk: string }
  | { readonly error: string };

/**
 * `require("a.b")` searches `<dir>/a/b.lua`, `<dir>/lua/a/b.lua` and `<dir>/lua/a/b/init.lua`.
 * A file must stay inside the config directory after symlinks resolve, so a link may move the
 * whole directory (a dotfiles checkout) but no module can reach outside it.
 */
export function resolveModule(name: string, configDir: string): ResolvedModule {
  if (!MODULE_NAME.test(name)) {
    return { error: `module '${name}' not found: names are dot-separated words, without paths` };
  }
  let root: string;
  try {
    root = NodeFS.realpathSync(configDir);
  } catch {
    return { error: `module '${name}' not found: ${configDir} does not exist` };
  }
  const relative = name.split(".");
  const candidates = [
    NodePath.join(configDir, ...relative) + ".lua",
    NodePath.join(configDir, "lua", ...relative) + ".lua",
    NodePath.join(configDir, "lua", ...relative, "init.lua"),
  ];
  for (const candidate of candidates) {
    let real: string;
    try {
      real = NodeFS.realpathSync(candidate);
    } catch {
      continue;
    }
    if (!isInside(root, real)) {
      return { error: `module '${name}' resolves outside the config directory (${real})` };
    }
    const stat = statOrUndefined(real);
    if (stat === undefined || !stat.isFile()) continue;
    if (stat.size > MAX_LUA_SOURCE_BYTES) {
      return { error: `module '${name}' is larger than ${MAX_LUA_SOURCE_BYTES} bytes` };
    }
    return {
      source: NodeFS.readFileSync(real, "utf8"),
      path: candidate,
      chunk: chunkName(configDir, candidate),
    };
  }
  return {
    error: `module '${name}' not found:${candidates.map((candidate) => `\n\tno file '${candidate}'`).join("")}`,
  };
}

/** The functions and values the bootstrap reads from `__zb_native`. */
export function makeNativeApi(input: {
  readonly host: ZerobitHostInfo;
  readonly env: Readonly<Record<string, string | undefined>>;
  readonly entrySource: string;
  readonly entryPath: string;
  readonly onModuleLoaded: (path: string, chunk: string) => void;
}) {
  const { host, env } = input;
  const expand = (path: string) => expandHome(path, host.home);
  return {
    host: host.host,
    hostname: host.hostname,
    os: host.os,
    arch: host.arch,
    channel: host.channel,
    home: host.home,
    config_dir: host.configDir,
    data_dir: host.dataDir,
    entry_source: input.entrySource,
    entry_path: input.entryPath,
    entry_chunk: chunkName(host.configDir, input.entryPath),
    // wasmoon inspects returned values for `then`, so absence must be undefined, not null.
    env: (name: string) => env[name] ?? undefined,
    expand_path: expand,
    path_exists: (path: string) => statOrUndefined(expand(path)) !== undefined,
    is_file: (path: string) => statOrUndefined(expand(path))?.isFile() === true,
    is_executable: (path: string) => isExecutableFile(expand(path), host.os),
    which: (command: string) => which(command, env, host.os) ?? undefined,
    glob: (pattern: string) => boundedGlob(pattern, host.home),
    resolve: (name: string) => {
      const resolved = resolveModule(name, host.configDir);
      if ("path" in resolved) input.onModuleLoaded(resolved.path, resolved.chunk);
      return resolved;
    },
  };
}
