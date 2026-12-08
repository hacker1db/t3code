import { MACHINE_OWNED_SERVER_KEYS } from "./migrate.ts";
import type { EffectiveConfig } from "./overrides.ts";

const isPlainObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** Objects merge key by key; arrays and scalars replace. */
export function deepMergeJson(base: unknown, layer: unknown): unknown {
  if (!isPlainObject(base) || !isPlainObject(layer)) return layer;
  const out: Record<string, unknown> = { ...base };
  for (const [key, value] of Object.entries(layer)) {
    out[key] = key in out ? deepMergeJson(out[key], value) : value;
  }
  return out;
}

/**
 * Keys holding secrets or secret references. Writes to them always take the settings.json path,
 * which moves secrets into the secret store; overrides.lua never stores them.
 */
export const SECRET_BEARING_SERVER_KEYS: ReadonlySet<string> = new Set([
  "providerInstances",
  "secretProviders",
  "sourceControlHosts",
  "textGenerators",
  "usageLimitSources",
]);

/** Top-level sections that map onto keys of ServerSettings other than `server` itself. */
const SCALAR_SERVER_ALIASES = { theme: "defaultTheme", appearance: "defaultAppearance" } as const;

/**
 * The settings keys init.lua (with overrides.lua) decides, as ServerSettings keys. A UI write to
 * one of these goes to overrides.lua; every other key keeps going to settings.json.
 */
export function luaManagedServerKeys(effective: EffectiveConfig | undefined): ReadonlySet<string> {
  const keys = new Set<string>();
  if (effective === undefined) return keys;
  const server = effective.sections.server;
  if (isPlainObject(server)) {
    for (const key of Object.keys(server)) {
      if (!MACHINE_OWNED_SERVER_KEYS.has(key) && !SECRET_BEARING_SERVER_KEYS.has(key)) {
        keys.add(key);
      }
    }
  }
  for (const [section, key] of Object.entries(SCALAR_SERVER_ALIASES)) {
    if (effective.sections[section as keyof typeof SCALAR_SERVER_ALIASES] !== undefined) {
      keys.add(key);
    }
  }
  return keys;
}

/** The override path for a ServerSettings key that init.lua manages. */
export function serverOverridePath(key: string): string {
  for (const [section, alias] of Object.entries(SCALAR_SERVER_ALIASES)) {
    if (alias === key) return section;
  }
  return `server.${key}`;
}

/** Instance ids init.lua defines; the app may not edit or remove these. */
export function luaProviderInstanceIds(
  effective: EffectiveConfig | undefined,
): ReadonlySet<string> {
  const providers = effective?.sections.providers;
  return new Set(isPlainObject(providers) ? Object.keys(providers) : []);
}

/**
 * Lays init.lua over encoded ServerSettings (settings.json and defaults): `server` merges key by
 * key, each `providers` entry replaces the instance with that id, and `theme`/`appearance` set
 * the environment theme. Managed policy is applied after this by the caller, so it still wins.
 */
export function overlayServerSettings(
  encodedBase: Readonly<Record<string, unknown>>,
  effective: EffectiveConfig | undefined,
): Record<string, unknown> {
  if (effective === undefined) return { ...encodedBase };
  let out = { ...encodedBase };
  const server = effective.sections.server;
  if (isPlainObject(server)) {
    out = deepMergeJson(out, server) as Record<string, unknown>;
  }
  const providers = effective.sections.providers;
  if (isPlainObject(providers)) {
    out.providerInstances = {
      ...(isPlainObject(out.providerInstances) ? out.providerInstances : {}),
      ...providers,
    };
  }
  for (const [section, key] of Object.entries(SCALAR_SERVER_ALIASES)) {
    const value = effective.sections[section as keyof typeof SCALAR_SERVER_ALIASES];
    if (typeof value === "string") out[key] = value;
  }
  return out;
}

/** init.lua's `client` section with overrides applied, for the desktop shell's client settings. */
export function luaClientSettingsSection(
  effective: EffectiveConfig | undefined,
): Record<string, unknown> | undefined {
  const section = effective?.sections.client;
  return isPlainObject(section) ? section : undefined;
}
