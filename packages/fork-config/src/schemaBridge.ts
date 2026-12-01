// @effect-diagnostics nodeBuiltinImport:off -- Error locations are read synchronously while formatting diagnostics.
import * as NodeFS from "node:fs";

import * as Exit from "effect/Exit";
import * as Schema from "effect/Schema";
import * as SchemaAST from "effect/SchemaAST";
import * as SchemaIssue from "effect/SchemaIssue";

import { type LuaJson, type LuaJsonTable, luaSequenceLength } from "./luaJson.ts";

export type ConfigPath = ReadonlyArray<string | number>;

export const formatPath = (path: ConfigPath) => path.map(String).join(".");

/** One problem with the config, pointed at the Lua line that caused it where we can find it. */
export interface LuaConfigDiagnostic {
  readonly severity: "error" | "warning";
  readonly message: string;
  readonly path?: string | undefined;
  readonly file?: string | undefined;
  readonly line?: number | undefined;
}

export const formatDiagnostic = (diagnostic: LuaConfigDiagnostic) =>
  [
    diagnostic.file === undefined
      ? undefined
      : `${diagnostic.file}${diagnostic.line === undefined ? "" : `:${diagnostic.line}`}`,
    diagnostic.path,
    diagnostic.message,
  ]
    .filter((part) => part !== undefined && part.length > 0)
    .join(": ");

export interface NormalizeContext {
  /** Dot paths wrapped in `zerobit.lock()`. */
  readonly locks: Set<string>;
  /** Dot path of a table → the file whose `require` returned it. */
  readonly origins: Map<string, string>;
}

const unwrap = (ast: SchemaAST.AST): SchemaAST.AST =>
  ast._tag === "Suspend" ? unwrap(ast.thunk()) : ast;

function unionMembers(ast: SchemaAST.AST): SchemaAST.AST[] {
  const resolved = unwrap(ast);
  return resolved._tag === "Union" ? resolved.types.flatMap(unionMembers) : [resolved];
}

function chooseTableShape(
  ast: SchemaAST.AST,
  table: LuaJsonTable,
): SchemaAST.Arrays | SchemaAST.Objects | undefined {
  const members = unionMembers(ast).filter(
    (member): member is SchemaAST.Arrays | SchemaAST.Objects =>
      member._tag === "Arrays" || member._tag === "Objects",
  );
  const arrays = members.find((member) => member._tag === "Arrays");
  const objects = members.filter(
    (member): member is SchemaAST.Objects => member._tag === "Objects",
  );
  const length = luaSequenceLength(table);
  if (length !== undefined && length > 0 && arrays) return arrays;
  if (length === 0 && objects.length === 0) return arrays;
  if (objects.length <= 1) return objects[0] ?? (length !== undefined ? arrays : undefined);
  // Several object shapes: the one declaring the most of the table's keys.
  const keys = table.entries.map(([key]) => String(key));
  const score = (candidate: SchemaAST.Objects) =>
    keys.filter((key) => candidate.propertySignatures.some((p) => p.name === key)).length;
  return objects.toSorted((a, b) => score(b) - score(a))[0];
}

function fieldAst(objects: SchemaAST.Objects, key: string): SchemaAST.AST | undefined {
  const property = objects.propertySignatures.find((candidate) => candidate.name === key);
  if (property) return property.type;
  return objects.indexSignatures[0]?.type;
}

/**
 * Lua has one table type, so `{}` is both `[]` and `{}`. The schema decides: a table at an array
 * node becomes an array, at a struct or record node an object. Unknown nodes fall back to shape.
 */
export function normalizeLua(
  value: LuaJson,
  ast: SchemaAST.AST | undefined,
  path: ConfigPath,
  context: NormalizeContext,
): unknown {
  if (value === null || typeof value !== "object") return value;
  if (value._tag === "locked") {
    context.locks.add(formatPath(path));
    return normalizeLua(value.value, ast, path, context);
  }
  if (value.locked) context.locks.add(formatPath(path));
  if (value.file !== undefined) context.origins.set(formatPath(path), value.file);
  const shape = ast === undefined ? undefined : chooseTableShape(ast, value);
  const length = luaSequenceLength(value);
  if (shape?._tag === "Arrays" || (shape === undefined && length !== undefined && length > 0)) {
    if (length === undefined) {
      // Not a sequence; keep the keys so the decoder reports the mismatch at this path.
      return Object.fromEntries(
        value.entries.map(([key, entry]) => [
          String(key),
          normalizeLua(entry, undefined, [...path, key], context),
        ]),
      );
    }
    const out: unknown[] = Array.from({ length });
    for (const [key, entry] of value.entries) {
      const index = (key as number) - 1;
      const element =
        shape?._tag === "Arrays" ? (shape.elements[index] ?? shape.rest[0]) : undefined;
      out[index] = normalizeLua(entry, element, [...path, index], context);
    }
    return out;
  }
  const out: Record<string, unknown> = {};
  for (const [key, entry] of value.entries) {
    const name = String(key);
    out[name] = normalizeLua(
      entry,
      shape?._tag === "Objects" ? fieldAst(shape, name) : undefined,
      [...path, name],
      context,
    );
  }
  return out;
}

const issueFormatter = SchemaIssue.makeFormatterStandardSchemaV1();

export type SectionDecodeResult<A> =
  | { readonly _tag: "Success"; readonly value: A; readonly encoded: unknown }
  | {
      readonly _tag: "Failure";
      readonly issues: ReadonlyArray<{ path: ConfigPath; message: string }>;
    };

/** Decode a normalized section strictly: an unknown key is a typo, not something to drop. */
export function decodeSection<S extends Schema.Top>(
  schema: S,
  encoded: unknown,
): SectionDecodeResult<S["Type"]> {
  const exit = Schema.decodeUnknownExit(schema as unknown as Schema.Codec<S["Type"], unknown>)(
    encoded,
    { errors: "all", onExcessProperty: "error" },
  );
  if (Exit.isSuccess(exit)) return { _tag: "Success", value: exit.value, encoded };
  const error = exit.cause.reasons.find((reason) => reason._tag === "Fail")?.error as
    | { readonly issue?: SchemaIssue.Issue }
    | undefined;
  if (error?.issue === undefined) {
    return { _tag: "Failure", issues: [{ path: [], message: String(exit.cause) }] };
  }
  return {
    _tag: "Failure",
    issues: issueFormatter(error.issue).issues.map((issue) => ({
      message: issue.message,
      path: (issue.path ?? []).map((segment) =>
        typeof segment === "object" && segment !== null && "key" in segment
          ? (segment.key as string | number)
          : (segment as string | number),
      ),
    })),
  };
}

export const encodedSchemaAst = (schema: Schema.Top) => SchemaAST.toEncoded(schema.ast);

/** The nearest table along `path` that a `require` returned, else the entry file. */
export function originOf(path: ConfigPath, origins: ReadonlyMap<string, string>, entry: string) {
  for (let length = path.length; length >= 0; length--) {
    const origin = origins.get(formatPath(path.slice(0, length)));
    if (origin !== undefined) return origin;
  }
  return entry;
}

const escapeRegExp = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/**
 * Finds the line that assigns `path` in `file` by scanning for each key in order. Tables built
 * in loops or merged at runtime may have no such line; then the file alone is reported.
 */
export function locateKeyLine(source: string, path: ConfigPath): number | undefined {
  const lines = source.split("\n");
  let from = 0;
  let found: number | undefined;
  for (const key of path) {
    if (typeof key !== "string") continue;
    const name = escapeRegExp(key);
    const pattern = new RegExp(
      `(?:^|[^\\w.])${name}\\s*=(?!=)|\\[\\s*(?:"${name}"|'${name}')\\s*\\]\\s*=(?!=)`,
    );
    for (let index = from; index < lines.length; index++) {
      if (pattern.test(lines[index] ?? "")) {
        found = index + 1;
        from = index;
        break;
      }
    }
  }
  return found;
}

export function locate(
  path: ConfigPath,
  origins: ReadonlyMap<string, string>,
  entry: string,
  readSource: (file: string) => string | undefined = (file) => {
    try {
      return NodeFS.readFileSync(file, "utf8");
    } catch {
      return undefined;
    }
  },
): { readonly file: string; readonly line: number | undefined } {
  const file = originOf(path, origins, entry);
  const source = readSource(file);
  return { file, line: source === undefined ? undefined : locateKeyLine(source, path) };
}
