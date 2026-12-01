/** A Lua value copied out of the VM. Tables keep their raw keys so the schema decides `{}` vs `[]`. */
export type LuaJson = null | boolean | number | string | LuaJsonTable | LuaJsonLocked;

export interface LuaJsonTable {
  readonly _tag: "table";
  readonly entries: ReadonlyArray<readonly [string | number, LuaJson]>;
  /** The file a `require`d module returned this table from. */
  readonly file?: string | undefined;
  /** Wrapped in `zerobit.lock()`. */
  readonly locked?: boolean | undefined;
}

/** A scalar wrapped in `zerobit.lock()`. */
export interface LuaJsonLocked {
  readonly _tag: "locked";
  readonly value: LuaJson;
}

export const isLuaJsonTable = (value: LuaJson): value is LuaJsonTable =>
  typeof value === "object" && value !== null && value._tag === "table";

export const luaTable = (
  entries: ReadonlyArray<readonly [string | number, LuaJson]>,
  options: { readonly file?: string; readonly locked?: boolean } = {},
): LuaJsonTable => ({ _tag: "table", entries, ...options });

export const luaTableGet = (table: LuaJsonTable, key: string | number): LuaJson | undefined =>
  table.entries.find(([candidate]) => candidate === key)?.[1];

/** 1..n integer keys with no gaps and no other keys. */
export function luaSequenceLength(table: LuaJsonTable): number | undefined {
  const count = table.entries.length;
  if (count === 0) return 0;
  const seen = new Set<number>();
  for (const [key] of table.entries) {
    if (typeof key !== "number" || !Number.isInteger(key) || key < 1 || key > count) {
      return undefined;
    }
    seen.add(key);
  }
  return seen.size === count ? count : undefined;
}

interface WireTable {
  readonly e: ReadonlyArray<readonly [string | number, unknown]>;
  readonly f?: number;
  readonly l?: 1;
}
interface WireLocked {
  readonly l: 1;
  readonly v: unknown;
}

/** Rebuilds the encoder's wire format (see `bootstrap.lua.ts`) into `LuaJson`. */
export function fromWire(value: unknown, files: ReadonlyArray<string>): LuaJson {
  if (value === null || typeof value !== "object") return value as LuaJson;
  if ("e" in value) {
    const table = value as WireTable;
    const file = table.f === undefined ? undefined : files[table.f - 1];
    return {
      _tag: "table",
      entries: table.e.map(([key, entry]) => [key, fromWire(entry, files)] as const),
      ...(file === undefined ? {} : { file }),
      ...(table.l === 1 ? { locked: true } : {}),
    };
  }
  return { _tag: "locked", value: fromWire((value as WireLocked).v, files) };
}

/** Plain JSON with Lua's ambiguity resolved without a schema: sequences become arrays. */
export function luaJsonToPlain(value: LuaJson): unknown {
  if (value === null || typeof value !== "object") return value;
  if (value._tag === "locked") return luaJsonToPlain(value.value);
  const length = luaSequenceLength(value);
  if (length !== undefined && length > 0) {
    const out: unknown[] = Array.from({ length });
    for (const [key, entry] of value.entries) out[(key as number) - 1] = luaJsonToPlain(entry);
    return out;
  }
  const out: Record<string, unknown> = {};
  for (const [key, entry] of value.entries) out[String(key)] = luaJsonToPlain(entry);
  return out;
}
