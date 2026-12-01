// @effect-diagnostics nodeBuiltinImport:off -- Synchronous file reads keep the migration plan a pure function of its sources.
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

import {
  ClientSettingsSchema,
  DEFAULT_CLIENT_SETTINGS,
  EnvironmentThemeFile,
  KeybindingRule,
  type KeybindingRule as KeybindingRuleType,
} from "@t3tools/contracts";
import { fromLenientJson } from "@t3tools/shared/schemaJson";
import * as Exit from "effect/Exit";
import * as Schema from "effect/Schema";

import { sparseKeybindingRules } from "./keybindings.ts";
import { luaKey, luaString, toLua } from "./luaSerializer.ts";
import { redactSecrets } from "./redact.ts";

/** Server keys that describe this machine or its database, not preferences; settings.json keeps them. */
export const MACHINE_OWNED_SERVER_KEYS: ReadonlySet<string> = new Set([
  "previousWorktreesDirectories",
  "previousScratchDirectories",
  "projectSettingsOverrides",
  "projectSettingsFolded",
  "projectAgentBrowserAccessOverrides",
  "projectAutoPullOverrides",
  "projectScriptOverrides",
  "defaultThemeSetAt",
  "defaultAppearanceSetAt",
]);

/** Desktop keys that are window state rather than preferences. */
const EPHEMERAL_DESKTOP_KEYS = new Set([
  "mainWindowBounds",
  "mainWindowMaximized",
  "updateChannelConfiguredByUser",
]);
const EPHEMERAL_CLIENT_KEYS = new Set(["onboardingCompletedAt"]);
const SECRET_REDACTED = "••••••";

const decodeLenientJson = Schema.decodeUnknownExit(fromLenientJson(Schema.Unknown));
const decodeClientSettings = Schema.decodeUnknownExit(ClientSettingsSchema);
const encodeClientSettings = Schema.encodeUnknownSync(ClientSettingsSchema);
const decodeKeybindingRule = Schema.decodeUnknownExit(KeybindingRule);
const decodeThemeFile = Schema.decodeUnknownExit(EnvironmentThemeFile);
const encodeThemeFile = Schema.encodeUnknownSync(EnvironmentThemeFile);

const isPlainObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

export interface MigrationSources {
  /** Render secrets as `<redacted>`, for a plan shown on screen rather than written. */
  readonly redact?: boolean | undefined;
  /** `<dataDir>/userdata` of Zerobit (or stock T3 Code's `~/.t3/userdata`). */
  readonly userdataDir?: string | undefined;
  /** The dotfiles `config/t3code` directory. */
  readonly dotfilesDir?: string | undefined;
}

export interface MigrationFile {
  /** Relative to the output directory. */
  readonly path: string;
  readonly contents: string;
}

export interface MigrationPlan {
  readonly files: ReadonlyArray<MigrationFile>;
  readonly read: ReadonlyArray<string>;
  readonly notes: ReadonlyArray<string>;
}

function readJson(file: string, read: string[], notes: string[]): unknown {
  if (!NodeFS.existsSync(file)) return undefined;
  const exit = decodeLenientJson(NodeFS.readFileSync(file, "utf8"));
  if (Exit.isFailure(exit)) {
    notes.push(`skipped ${file}: not valid JSON`);
    return undefined;
  }
  read.push(file);
  return exit.value;
}

const jsonEquals = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

/** Only keys that differ from the defaults; unknown keys are dropped with a note. */
function sparseClientSettings(raw: unknown, notes: string[], file: string) {
  if (!isPlainObject(raw)) return {};
  const exit = decodeClientSettings(raw);
  if (Exit.isFailure(exit)) {
    notes.push(`skipped ${file}: it does not decode as client settings`);
    return {};
  }
  const encoded = encodeClientSettings(exit.value) as Record<string, unknown>;
  const defaults = encodeClientSettings(DEFAULT_CLIENT_SETTINGS) as Record<string, unknown>;
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(encoded)) {
    if (EPHEMERAL_CLIENT_KEYS.has(key) || jsonEquals(value, defaults[key])) continue;
    out[key] = value;
  }
  const dropped = Object.keys(raw).filter(
    (key) => !(key in encoded) && !EPHEMERAL_CLIENT_KEYS.has(key),
  );
  if (dropped.length > 0)
    notes.push(`${file}: dropped keys this build does not know: ${dropped.join(", ")}`);
  return out;
}

function keybindingRules(raw: unknown, notes: string[], file: string): KeybindingRuleType[] {
  if (!Array.isArray(raw)) return [];
  const rules: KeybindingRuleType[] = [];
  raw.forEach((entry, index) => {
    const exit = decodeKeybindingRule(entry);
    if (Exit.isSuccess(exit)) rules.push(exit.value);
    else notes.push(`${file}: skipped rule ${index}, which this build cannot read`);
  });
  return rules;
}

function containsRedacted(value: unknown): boolean {
  if (value === SECRET_REDACTED) return true;
  if (Array.isArray(value)) return value.some(containsRedacted);
  if (isPlainObject(value)) return Object.values(value).some(containsRedacted);
  return false;
}

function withoutRedacted(value: unknown): unknown {
  if (Array.isArray(value))
    return value.filter((item) => !containsRedacted(item)).map(withoutRedacted);
  if (isPlainObject(value)) {
    return Object.fromEntries(
      Object.entries(value)
        .filter(([, entry]) => entry !== SECRET_REDACTED)
        .map(([key, entry]) => [key, withoutRedacted(entry)]),
    );
  }
  return value;
}

const providersFromProfiles = (profiles: Record<string, unknown>) => {
  const claudeLabels = isPlainObject(profiles.claudeLabels) ? profiles.claudeLabels : {};
  const codexHomes = isPlainObject(profiles.codexHomes) ? profiles.codexHomes : {};
  return `local claude_labels = ${toLua(claudeLabels)}
local codex_homes = ${toLua({ default: "~/.codex", ...codexHomes })}

local claude_bin = zerobit.which("claude") or zerobit.expand_path("~/.local/bin/claude")
local codex_bin = zerobit.which("codex") or "codex"
local providers = {}

for _, dir in ipairs(zerobit.glob("~/.claude-*")) do
  local name = dir:match("%.claude%-([%w_-]+)$")
  if name then
    local id = name == "personal" and "claudeAgent" or ("dotfiles-claude-" .. name)
    local bin = zerobit.which("claude-" .. name) or claude_bin
    providers[id] = {
      driver = "claudeAgent",
      displayName = "Claude · " .. (claude_labels[name] or name),
      enabled = zerobit.is_file(dir .. "/settings.json") and zerobit.is_executable(bin),
      config = { binaryPath = bin, homePath = dir, launchArgs = "" },
    }
  end
end

for _, dir in ipairs(zerobit.glob("~/.codex-*")) do
  local name = dir:match("%.codex%-([%w_-]+)$")
  if name and not codex_homes[name] and zerobit.is_file(dir .. "/config.toml") then
    codex_homes[name] = dir
  end
end

for name, raw_dir in pairs(codex_homes) do
  local dir = zerobit.expand_path(raw_dir)
  local id = name == "default" and "codex" or ("dotfiles-codex-home-" .. name)
  local bin = zerobit.which("codex-" .. name) or codex_bin
  providers[id] = {
    driver = "codex",
    displayName = "Codex · " .. name,
    enabled = zerobit.is_file(dir .. "/config.toml") and zerobit.is_executable(bin),
    config = { binaryPath = bin, homePath = dir, shadowHomePath = "", setupMode = "existing", launchArgs = "" },
  }
end

return providers
`;
};

function readThemes(directory: string, read: string[], notes: string[]) {
  const themes: Record<string, Record<string, unknown>> = {};
  let names: string[];
  try {
    names = NodeFS.readdirSync(directory)
      .filter((name) => name.endsWith(".json"))
      .toSorted();
  } catch {
    return themes;
  }
  for (const name of names) {
    const raw = readJson(NodePath.join(directory, name), read, notes);
    if (!isPlainObject(raw)) continue;
    const { id } = raw;
    const themeId = (typeof id === "string" ? id : name.slice(0, -".json".length)).toLowerCase();
    const exit = decodeThemeFile(raw);
    if (Exit.isFailure(exit)) {
      notes.push(`skipped themes/${name}: it does not decode as a theme`);
      continue;
    }
    const theme = encodeThemeFile(exit.value) as Record<string, unknown>;
    const dropped = Object.keys(raw).filter((key) => key !== "id" && !(key in theme));
    if (dropped.length > 0) notes.push(`themes/${name}: dropped ${dropped.join(", ")}`);
    themes[themeId] = theme;
  }
  return themes;
}

const tableBody = (value: Record<string, unknown>, indent: string) =>
  Object.keys(value)
    .toSorted()
    .map((key) => `${indent}${luaKey(key)} = ${toLua(value[key], indent)},`)
    .join("\n");

/**
 * Builds an init.lua plus `lua/` modules from JSON settings. Pure apart from reading the
 * sources; the caller decides whether to write the files, and the sources are never touched.
 */
export function planMigration(sources: MigrationSources): MigrationPlan {
  const read: string[] = [];
  const notes: string[] = [];
  const files: MigrationFile[] = [];
  const config: Record<string, unknown> = {};
  let client: Record<string, unknown> = {};
  let fileRules: KeybindingRuleType[] = [];
  let themes: Record<string, Record<string, unknown>> = {};
  let staticProviders: Record<string, unknown> = {};
  let profiles: Record<string, unknown> | undefined;

  if (sources.userdataDir !== undefined) {
    const dir = sources.userdataDir;
    const settings = readJson(NodePath.join(dir, "settings.json"), read, notes);
    if (isPlainObject(settings)) {
      const server: Record<string, unknown> = {};
      for (const [key, value] of Object.entries(settings)) {
        if (MACHINE_OWNED_SERVER_KEYS.has(key)) continue;
        if (key === "providerInstances" && isPlainObject(value)) {
          staticProviders = withoutRedacted(value) as Record<string, unknown>;
        } else if (key === "defaultTheme" && typeof value === "string" && value.length > 0) {
          config.theme = value;
        } else if (key === "defaultAppearance" && typeof value === "string") {
          config.appearance = value;
        } else if (containsRedacted(value)) {
          notes.push(
            `settings.json: ${key} holds a secret; set it in the app or with zerobit.secret()`,
          );
          server[key] = withoutRedacted(value);
        } else {
          server[key] = value;
        }
      }
      if (Object.keys(server).length > 0) config.server = server;
    }
    client = {
      ...client,
      ...sparseClientSettings(
        readJson(NodePath.join(dir, "client-settings.json"), read, notes),
        notes,
        "client-settings.json",
      ),
    };
    fileRules = keybindingRules(
      readJson(NodePath.join(dir, "keybindings.json"), read, notes),
      notes,
      "keybindings.json",
    );
    const desktop = readJson(NodePath.join(dir, "desktop-settings.json"), read, notes);
    if (isPlainObject(desktop)) {
      const kept = Object.fromEntries(
        Object.entries(desktop).filter(([key]) => !EPHEMERAL_DESKTOP_KEYS.has(key)),
      );
      if (Object.keys(kept).length > 0) config.desktop = kept;
    }
    themes = { ...themes, ...readThemes(NodePath.join(dir, "themes"), read, notes) };
  }

  if (sources.dotfilesDir !== undefined) {
    const dir = sources.dotfilesDir;
    client = {
      ...client,
      ...sparseClientSettings(
        readJson(NodePath.join(dir, "client-settings.json"), read, notes),
        notes,
        "client-settings.json",
      ),
    };
    const dotfileRules = keybindingRules(
      readJson(NodePath.join(dir, "keybindings.json"), read, notes),
      notes,
      "keybindings.json",
    );
    if (dotfileRules.length > 0) fileRules = dotfileRules;
    const rawProfiles = readJson(NodePath.join(dir, "profiles.json"), read, notes);
    if (isPlainObject(rawProfiles)) profiles = rawProfiles;
    themes = { ...themes, ...readThemes(NodePath.join(dir, "themes"), read, notes) };
  }

  if (Object.keys(client).length > 0) config.client = client;
  if (sources.redact === true) {
    // Redact the data, not the rendered text, so no layout can let a value slip through.
    for (const key of Object.keys(config)) config[key] = redactSecrets(config[key], key);
    staticProviders = redactSecrets(staticProviders) as Record<string, unknown>;
    themes = redactSecrets(themes) as Record<string, Record<string, unknown>>;
  }

  const lines: string[] = ["---@type zerobit.Config", "local config = {"];
  const scalar = (key: string) => {
    if (config[key] !== undefined) lines.push(`  ${key} = ${toLua(config[key], "  ")},`);
  };
  scalar("theme");
  scalar("appearance");

  const themeIds = Object.keys(themes).toSorted();
  if (themeIds.length > 0) {
    lines.push("  themes = {");
    for (const id of themeIds) {
      lines.push(`    [${luaString(id)}] = require(${luaString(`themes.${id}`)}),`);
      files.push({ path: `lua/themes/${id}.lua`, contents: `return ${toLua(themes[id])}\n` });
    }
    lines.push("  },");
  }
  for (const section of ["client", "server", "desktop"] as const) {
    const value = config[section];
    if (!isPlainObject(value) || Object.keys(value).length === 0) continue;
    lines.push(`  ${section} = {`, tableBody(value, "    "), "  },");
  }

  if (profiles !== undefined) {
    files.push({ path: "lua/providers.lua", contents: providersFromProfiles(profiles) });
    if (Object.keys(staticProviders).length > 0) {
      files.push({
        path: "lua/providers_static.lua",
        contents: `return ${toLua(staticProviders)}\n`,
      });
      lines.push('  providers = zerobit.merge(require("providers"), require("providers_static")),');
    } else {
      lines.push('  providers = require("providers"),');
    }
  } else if (Object.keys(staticProviders).length > 0) {
    files.push({ path: "lua/providers.lua", contents: `return ${toLua(staticProviders)}\n` });
    lines.push('  providers = require("providers"),');
  }

  if (fileRules.length > 0) {
    const sparse = sparseKeybindingRules(fileRules);
    files.push({
      path: "lua/keybindings.lua",
      contents: `---@type zerobit.keybindings\nreturn {\n  mode = "merge",\n  rules = ${toLua(sparse, "  ")},\n}\n`,
    });
    lines.push('  keybindings = require("keybindings"),');
    notes.push(
      `keybindings: kept ${sparse.length} of ${fileRules.length} rules; the rest are defaults`,
    );
  }

  lines.push(
    "}",
    "",
    'local host_module = zerobit.config_dir .. "/lua/hosts/" .. zerobit.host .. ".lua"',
    "if zerobit.is_file(host_module) then",
    '  config = zerobit.merge(config, require("hosts." .. zerobit.host))',
    "end",
    "",
    "return config",
    "",
  );
  files.unshift({ path: "init.lua", contents: lines.join("\n") });
  return { files, read, notes };
}

/** Writes the plan; existing files are kept as `<name>.bak` unless `force`. Sources are not touched. */
export function writeMigration(
  plan: MigrationPlan,
  outDir: string,
  options: { readonly force?: boolean } = {},
) {
  const written: string[] = [];
  for (const file of plan.files) {
    const target = NodePath.join(outDir, file.path);
    NodeFS.mkdirSync(NodePath.dirname(target), { recursive: true });
    if (NodeFS.existsSync(target) && options.force !== true) {
      NodeFS.copyFileSync(target, `${target}.bak`);
    }
    NodeFS.writeFileSync(target, file.contents);
    written.push(target);
  }
  return written;
}
