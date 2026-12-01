// @effect-diagnostics nodeBuiltinImport:off -- overrides.lua is written by the controller, shared by server and desktop.
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

import * as Equal from "effect/Equal";
import * as Schema from "effect/Schema";

import { PRODUCT_NAME } from "@t3tools/brand";

import { luaModule } from "./luaSerializer.ts";
import { CONFIG_SECTIONS, type ConfigSectionName, isConfigSectionName } from "./sections.ts";

export const OVERRIDES_FILE_NAME = "overrides.lua";
export const OVERRIDES_META_FILE_NAME = "overrides.meta.json";
export const ABSENT_BASELINE = "<absent>";

/**
 * UI writes made while init.lua is in charge. Keys are `section.key` (or `section` for scalar
 * sections such as `theme`); each replaces that whole value from init.lua.
 */
export type OverrideEntries = Readonly<Record<string, unknown>>;

export interface OverridesMeta {
  readonly version: 1;
  /** Override path → hash of init.lua's value when the override was saved. */
  readonly baselines: Readonly<Record<string, string>>;
}

export interface OverridesState {
  readonly entries: OverrideEntries;
  readonly meta: OverridesMeta;
}

export const EMPTY_OVERRIDES: OverridesState = { entries: {}, meta: { version: 1, baselines: {} } };

export const overridesPaths = (userdataDir: string) => ({
  overrides: NodePath.join(userdataDir, OVERRIDES_FILE_NAME),
  meta: NodePath.join(userdataDir, OVERRIDES_META_FILE_NAME),
});

const isPlainObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

function stableJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stableJson).join(",")}]`;
  if (isPlainObject(value)) {
    return `{${Object.keys(value)
      .filter((key) => value[key] !== undefined)
      .toSorted()
      .map((key) => `${JSON.stringify(key)}:${stableJson(value[key])}`)
      .join(",")}}`;
  }
  return JSON.stringify(value) ?? "null";
}

export const baselineHash = (value: unknown) =>
  value === undefined
    ? ABSENT_BASELINE
    : `sha256:${NodeCrypto.createHash("sha256").update(stableJson(value)).digest("hex")}`;

const jsonEquals = (a: unknown, b: unknown) => stableJson(a) === stableJson(b);

export function splitOverridePath(path: string): readonly [ConfigSectionName, string | undefined] {
  const dot = path.indexOf(".");
  const section = dot === -1 ? path : path.slice(0, dot);
  if (!isConfigSectionName(section)) throw new Error(`unknown config section in '${path}'`);
  return [section, dot === -1 ? undefined : path.slice(dot + 1)];
}

/** init.lua's value at an override path, or undefined when init.lua does not set it. */
export function initValueAt(
  sections: Readonly<Partial<Record<ConfigSectionName, unknown>>>,
  path: string,
): unknown {
  const [section, key] = splitOverridePath(path);
  const value = sections[section];
  if (key === undefined) return value;
  return isPlainObject(value) ? value[key] : undefined;
}

/** A lock on the path, an ancestor (`providers`) or a descendant (`server.x.y` locks `server.x`). */
export function isLockedPath(locks: ReadonlyArray<string>, path: string): boolean {
  return locks.some(
    (lock) => lock === path || path.startsWith(`${lock}.`) || lock.startsWith(`${path}.`),
  );
}

export function overridePathFor(section: ConfigSectionName, key?: string): string {
  return key === undefined ? section : `${section}.${key}`;
}

export const isWritableSection = (section: ConfigSectionName) => CONFIG_SECTIONS[section].writable;

export class LockedByInitLuaError extends Schema.TaggedError<LockedByInitLuaError>()(
  "LockedByInitLuaError",
  { path: Schema.String },
) {
  override get message() {
    return `${this.path} is locked by init.lua`;
  }
}

/**
 * Applies UI writes. A write equal to init.lua's value drops the override instead of storing a
 * copy, so the override file only ever holds real differences.
 */
export function setOverrides(
  state: OverridesState,
  writes: ReadonlyArray<{ readonly path: string; readonly value: unknown }>,
  init: {
    readonly sections: Readonly<Partial<Record<ConfigSectionName, unknown>>>;
    readonly locks: ReadonlyArray<string>;
  },
): OverridesState {
  const entries: Record<string, unknown> = { ...state.entries };
  const baselines: Record<string, string> = { ...state.meta.baselines };
  for (const write of writes) {
    if (isLockedPath(init.locks, write.path)) throw new LockedByInitLuaError({ path: write.path });
    const initial = initValueAt(init.sections, write.path);
    if (write.value === undefined || (initial !== undefined && jsonEquals(initial, write.value))) {
      delete entries[write.path];
      delete baselines[write.path];
    } else {
      entries[write.path] = write.value;
      baselines[write.path] = baselineHash(initial);
    }
  }
  return { entries, meta: { version: 1, baselines } };
}

export function resetOverrides(state: OverridesState, paths?: ReadonlyArray<string>) {
  if (paths === undefined) return EMPTY_OVERRIDES;
  const entries: Record<string, unknown> = { ...state.entries };
  const baselines: Record<string, string> = { ...state.meta.baselines };
  for (const path of paths) {
    for (const key of Object.keys(entries)) {
      if (key === path || key.startsWith(`${path}.`)) {
        delete entries[key];
        delete baselines[key];
      }
    }
  }
  return { entries, meta: { version: 1 as const, baselines } };
}

export interface ReconcileResult {
  readonly state: OverridesState;
  /** Overrides dropped because init.lua changed underneath them, now equals them, or locks them. */
  readonly pruned: ReadonlyArray<{ readonly path: string; readonly reason: string }>;
}

/** Run after every init.lua load: an edit to init.lua wins over an older UI write. */
export function reconcileOverrides(
  state: OverridesState,
  init: {
    readonly sections: Readonly<Partial<Record<ConfigSectionName, unknown>>>;
    readonly locks: ReadonlyArray<string>;
  },
): ReconcileResult {
  const pruned: Array<{ path: string; reason: string }> = [];
  const entries: Record<string, unknown> = {};
  const baselines: Record<string, string> = {};
  for (const [path, value] of Object.entries(state.entries)) {
    let initial: unknown;
    try {
      initial = initValueAt(init.sections, path);
    } catch {
      pruned.push({ path, reason: "unknown section" });
      continue;
    }
    if (isLockedPath(init.locks, path)) {
      pruned.push({ path, reason: "locked by init.lua" });
      continue;
    }
    const baseline = state.meta.baselines[path];
    if (baseline !== undefined && baseline !== baselineHash(initial)) {
      pruned.push({ path, reason: "init.lua changed" });
      continue;
    }
    if (initial !== undefined && jsonEquals(initial, value)) {
      pruned.push({ path, reason: "same as init.lua" });
      continue;
    }
    entries[path] = value;
    baselines[path] = baseline ?? baselineHash(initial);
  }
  return { state: { entries, meta: { version: 1, baselines } }, pruned };
}

export type OverrideSource = "init.lua" | "overrides.lua" | "locked";

export interface EffectiveConfig {
  readonly sections: Readonly<Partial<Record<ConfigSectionName, unknown>>>;
  /** `section.key` (or `section`) → which layer supplies it. */
  readonly provenance: Readonly<Record<string, OverrideSource>>;
}

/** init.lua with overrides.lua on top; locked paths keep init.lua's value. */
export function applyOverrides(
  init: {
    readonly sections: Readonly<Partial<Record<ConfigSectionName, unknown>>>;
    readonly locks: ReadonlyArray<string>;
  },
  overrides: OverrideEntries,
): EffectiveConfig {
  const sections: Partial<Record<ConfigSectionName, unknown>> = { ...init.sections };
  const provenance: Record<string, OverrideSource> = {};
  for (const [section, value] of Object.entries(init.sections) as Array<
    [ConfigSectionName, unknown]
  >) {
    if (isPlainObject(value) && section !== "providers" && section !== "themes") {
      for (const key of Object.keys(value)) {
        const path = overridePathFor(section, key);
        provenance[path] = isLockedPath(init.locks, path) ? "locked" : "init.lua";
      }
    } else {
      provenance[section] = isLockedPath(init.locks, section) ? "locked" : "init.lua";
    }
  }
  for (const [path, value] of Object.entries(overrides)) {
    if (isLockedPath(init.locks, path)) continue;
    const [section, key] = splitOverridePath(path);
    if (key === undefined) {
      sections[section] = value;
    } else {
      const current = sections[section];
      sections[section] = { ...(isPlainObject(current) ? current : {}), [key]: value };
    }
    provenance[path] = "overrides.lua";
  }
  return { sections, provenance };
}

const nestEntries = (entries: OverrideEntries) => {
  const out: Record<string, unknown> = {};
  for (const [path, value] of Object.entries(entries)) {
    const [section, key] = splitOverridePath(path);
    if (key === undefined) {
      out[section] = value;
    } else {
      const current = out[section];
      out[section] = { ...(isPlainObject(current) ? current : {}), [key]: value };
    }
  }
  return out;
};

/** Flattens a decoded overrides.lua table back into override paths. */
export function flattenOverrides(document: Readonly<Record<string, unknown>>): OverrideEntries {
  const entries: Record<string, unknown> = {};
  for (const [section, value] of Object.entries(document)) {
    if (!isConfigSectionName(section)) continue;
    if (isPlainObject(value) && section !== "theme" && section !== "appearance") {
      for (const [key, entry] of Object.entries(value)) entries[`${section}.${key}`] = entry;
    } else {
      entries[section] = value;
    }
  }
  return entries;
}

export const renderOverridesLua = (entries: OverrideEntries) =>
  luaModule(nestEntries(entries), [
    `Written by ${PRODUCT_NAME} when settings change in the app while init.lua is in use.`,
    "See `zerobit config diff`; fold into init.lua with `zerobit config promote`.",
  ]);

let temporaryFileCounter = 0;

function writeAtomically(file: string, contents: string) {
  NodeFS.mkdirSync(NodePath.dirname(file), { recursive: true });
  temporaryFileCounter += 1;
  const temp = `${file}.${process.pid}.${temporaryFileCounter}.tmp`;
  NodeFS.writeFileSync(temp, contents, { mode: 0o600 });
  NodeFS.renameSync(temp, file);
}

/** Removes both files when there is nothing to keep, so the default state leaves no trace. */
export function writeOverridesFiles(userdataDir: string, state: OverridesState) {
  const paths = overridesPaths(userdataDir);
  if (Object.keys(state.entries).length === 0) {
    NodeFS.rmSync(paths.overrides, { force: true });
    NodeFS.rmSync(paths.meta, { force: true });
    return;
  }
  writeAtomically(paths.overrides, renderOverridesLua(state.entries));
  writeAtomically(paths.meta, `${JSON.stringify(state.meta, null, 2)}\n`);
}

export function readOverridesMeta(userdataDir: string): OverridesMeta {
  try {
    const parsed = JSON.parse(NodeFS.readFileSync(overridesPaths(userdataDir).meta, "utf8")) as {
      readonly baselines?: unknown;
    };
    if (isPlainObject(parsed.baselines)) {
      return {
        version: 1,
        baselines: Object.fromEntries(
          Object.entries(parsed.baselines).filter(
            (entry): entry is [string, string] => typeof entry[1] === "string",
          ),
        ),
      };
    }
  } catch {
    // Missing or unreadable: overrides without baselines get fresh ones on the next save.
  }
  return EMPTY_OVERRIDES.meta;
}

export const overridesEqual = (a: OverridesState, b: OverridesState) =>
  Equal.equals(stableJson(a.entries), stableJson(b.entries)) &&
  Equal.equals(stableJson(a.meta.baselines), stableJson(b.meta.baselines));
