// @effect-diagnostics nodeBuiltinImport:off -- Config loads run inside synchronous Lua callbacks and plain CLI code.
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

import { brandConfigDirectory, BRAND_ENV_PREFIX, INTERNAL_ENV_PREFIX } from "@t3tools/brand";

import type { ZerobitHostInfo } from "./hostApi.ts";
import { isLuaJsonTable, type LuaJson } from "./luaJson.ts";
import { isLuaEvaluationError, type LuaEvaluator, wasmoonEvaluator } from "./runtime.ts";
import {
  type ConfigPath,
  decodeSection,
  encodedSchemaAst,
  formatPath,
  locate,
  type LuaConfigDiagnostic,
  normalizeLua,
  type NormalizeContext,
} from "./schemaBridge.ts";
import {
  CONFIG_SECTIONS,
  type ConfigSectionName,
  type DecodedSections,
  isConfigSectionName,
} from "./sections.ts";

export const CONFIG_ENV_NAME = `${BRAND_ENV_PREFIX}CONFIG`;
const INTERNAL_CONFIG_ENV_NAME = `${INTERNAL_ENV_PREFIX}CONFIG`;

export interface LuaConfigLocation {
  readonly entryFile: string;
  readonly configDir: string;
  /** Named by `ZEROBIT_CONFIG` or `--config` rather than the default directory. */
  readonly explicit: boolean;
}

/** `ZEROBIT_CONFIG` may name a directory (its `init.lua`) or a `.lua` file. */
export function resolveConfigLocation(input: {
  readonly env: Readonly<Record<string, string | undefined>>;
  readonly homeDirectory: string;
  readonly platform: string;
  readonly override?: string | undefined;
}): LuaConfigLocation {
  const named =
    input.override?.trim() ||
    input.env[CONFIG_ENV_NAME]?.trim() ||
    input.env[INTERNAL_CONFIG_ENV_NAME]?.trim();
  if (named) {
    const absolute = NodePath.resolve(
      named.startsWith("~/") ? NodePath.join(input.homeDirectory, named.slice(2)) : named,
    );
    return absolute.endsWith(".lua")
      ? { entryFile: absolute, configDir: NodePath.dirname(absolute), explicit: true }
      : { entryFile: NodePath.join(absolute, "init.lua"), configDir: absolute, explicit: true };
  }
  const configDir = brandConfigDirectory({
    platform: input.platform,
    homeDirectory: input.homeDirectory,
    env: input.env,
  });
  return { entryFile: NodePath.join(configDir, "init.lua"), configDir, explicit: false };
}

export interface KeyLocation {
  readonly file: string;
  readonly line: number | undefined;
}

/** A config that decoded: each section's sparse value as the user wrote it, plus provenance. */
export interface LuaConfigSnapshot {
  readonly location: LuaConfigLocation;
  readonly files: ReadonlyArray<string>;
  /** Normalized JSON exactly as written (sparse); what overlays lower layers. */
  readonly sections: Readonly<Partial<Record<ConfigSectionName, unknown>>>;
  /** The same sections decoded, with schema defaults filled in. */
  readonly decoded: DecodedSections;
  /** Dot paths under `zerobit.lock()`, or every section when `meta.uiWrites = "readonly"`. */
  readonly locks: ReadonlyArray<string>;
  /** `section` or `section.key` → where it is assigned, for "Open in editor". */
  readonly locations: Readonly<Record<string, KeyLocation>>;
  readonly warnings: ReadonlyArray<LuaConfigDiagnostic>;
}

export type LuaConfigLoad =
  | { readonly _tag: "Absent"; readonly location: LuaConfigLocation }
  | { readonly _tag: "Loaded"; readonly snapshot: LuaConfigSnapshot }
  | {
      readonly _tag: "Failed";
      readonly location: LuaConfigLocation;
      readonly files: ReadonlyArray<string>;
      readonly diagnostics: ReadonlyArray<LuaConfigDiagnostic>;
    };

export const luaConfigExists = (location: LuaConfigLocation) => {
  try {
    return NodeFS.statSync(location.entryFile).isFile();
  } catch {
    return false;
  }
};

const SECRET_KEY = /(?:api[_-]?key|token|secret|password|passphrase)$/i;

function findInlineSecrets(value: unknown, path: ConfigPath, out: ConfigPath[]) {
  if (Array.isArray(value)) {
    value.forEach((item, index) => findInlineSecrets(item, [...path, index], out));
  } else if (value !== null && typeof value === "object") {
    for (const [key, entry] of Object.entries(value)) {
      if (typeof entry === "string" && entry.length > 0 && SECRET_KEY.test(key)) {
        out.push([...path, key]);
      } else {
        findInlineSecrets(entry, [...path, key], out);
      }
    }
  }
}

/** Decodes an evaluated config table; shared by init.lua, overrides.lua and migrate's check. */
export function decodeConfigValue(
  value: LuaJson,
  location: LuaConfigLocation,
  files: ReadonlyArray<string>,
): LuaConfigLoad {
  const sourceCache = new Map<string, string | undefined>();
  const readSource = (file: string) => {
    if (!sourceCache.has(file)) {
      try {
        sourceCache.set(file, NodeFS.readFileSync(file, "utf8"));
      } catch {
        sourceCache.set(file, undefined);
      }
    }
    return sourceCache.get(file);
  };
  const at = (path: ConfigPath, context: NormalizeContext): KeyLocation =>
    locate(path, context.origins, location.entryFile, readSource);

  if (!isLuaJsonTable(value)) {
    return {
      _tag: "Failed",
      location,
      files,
      diagnostics: [
        {
          severity: "error",
          message: "init.lua must return a table, for example `return { client = { ... } }`",
          file: location.entryFile,
        },
      ],
    };
  }
  const context: NormalizeContext = { locks: new Set(), origins: new Map() };
  if (value.file !== undefined) context.origins.set("", value.file);
  const diagnostics: LuaConfigDiagnostic[] = [];
  const warnings: LuaConfigDiagnostic[] = [];
  const sections: Partial<Record<ConfigSectionName, unknown>> = {};
  const decoded: Record<string, unknown> = {};
  const locations: Record<string, KeyLocation> = {};

  for (const [key, entry] of value.entries) {
    const name = String(key);
    if (!isConfigSectionName(name)) {
      const where = at([name], context);
      diagnostics.push({
        severity: "error",
        path: name,
        message: `unknown section; expected one of ${Object.keys(CONFIG_SECTIONS).join(", ")}`,
        ...where,
      });
      continue;
    }
    const { schema } = CONFIG_SECTIONS[name];
    const normalized = normalizeLua(entry, encodedSchemaAst(schema), [name], context);
    const result = decodeSection(schema, normalized);
    if (result._tag === "Failure") {
      for (const issue of result.issues) {
        const path = [name, ...issue.path];
        diagnostics.push({
          severity: "error",
          path: formatPath(path),
          message: issue.message,
          ...at(path, context),
        });
      }
      continue;
    }
    sections[name] = normalized;
    decoded[name] = result.value;
    locations[name] = at([name], context);
    if (normalized !== null && typeof normalized === "object" && !Array.isArray(normalized)) {
      for (const field of Object.keys(normalized)) {
        locations[`${name}.${field}`] = at([name, field], context);
      }
    }
    const secrets: ConfigPath[] = [];
    findInlineSecrets(normalized, [name], secrets);
    for (const path of secrets) {
      warnings.push({
        severity: "warning",
        path: formatPath(path),
        message: "looks like an inline secret; use zerobit.secret(provider, reference) instead",
        ...at(path, context),
      });
    }
  }

  if (diagnostics.length > 0) {
    return { _tag: "Failed", location, files, diagnostics };
  }
  const meta = decoded.meta as DecodedSections["meta"];
  const locks =
    meta?.uiWrites === "readonly" ? Object.keys(sections) : [...context.locks].filter(Boolean);
  return {
    _tag: "Loaded",
    snapshot: {
      location,
      files,
      sections,
      decoded: decoded as DecodedSections,
      locks,
      locations,
      warnings,
    },
  };
}

export interface LoadLuaConfigOptions {
  readonly location: LuaConfigLocation;
  readonly host: ZerobitHostInfo;
  readonly env: Readonly<Record<string, string | undefined>>;
  readonly evaluator?: LuaEvaluator | undefined;
  readonly entrySource?: string | undefined;
}

/** Absent when there is no init.lua: callers then behave exactly as without Lua support. */
export async function loadLuaConfig(options: LoadLuaConfigOptions): Promise<LuaConfigLoad> {
  const { location } = options;
  if (options.entrySource === undefined && !luaConfigExists(location)) {
    return { _tag: "Absent", location };
  }
  const evaluator = options.evaluator ?? wasmoonEvaluator;
  try {
    const evaluation = await evaluator.evaluate({
      entryFile: location.entryFile,
      entrySource: options.entrySource,
      host: options.host,
      env: options.env,
    });
    return decodeConfigValue(evaluation.value, location, evaluation.files);
  } catch (cause) {
    if (isLuaEvaluationError(cause)) {
      return {
        _tag: "Failed",
        location,
        files:
          cause.files !== undefined && cause.files.length > 0 ? cause.files : [location.entryFile],
        diagnostics: [
          {
            severity: "error",
            message: cause.message,
            file: cause.file ?? location.entryFile,
            line: cause.line,
          },
        ],
      };
    }
    return {
      _tag: "Failed",
      location,
      files: [location.entryFile],
      diagnostics: [
        {
          severity: "error",
          message: cause instanceof Error ? cause.message : String(cause),
          file: location.entryFile,
        },
      ],
    };
  }
}
