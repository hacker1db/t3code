// @effect-diagnostics nodeBuiltinImport:off -- The WASM runtime reads files synchronously from inside Lua calls.
import * as NodeFS from "node:fs";
import * as NodeModule from "node:module";
import * as NodePath from "node:path";
import * as NodeURL from "node:url";

import * as Schema from "effect/Schema";

import { BOOTSTRAP_LUA } from "./bootstrap.ts";
import { chunkName, makeNativeApi, MAX_LUA_SOURCE_BYTES, type ZerobitHostInfo } from "./hostApi.ts";
import { fromWire, type LuaJson } from "./luaJson.ts";

export const DEFAULT_INSTRUCTION_LIMIT = 2_000_000;
export const DEFAULT_MEMORY_LIMIT_BYTES = 64 * 1024 * 1024;
const HOOK_INTERVAL = 1000;

export interface LuaEvaluateOptions {
  /** Absolute path of the entry file. */
  readonly entryFile: string;
  /** Overrides the file's contents, as for a buffer not yet saved. */
  readonly entrySource?: string | undefined;
  readonly host: ZerobitHostInfo;
  readonly env: Readonly<Record<string, string | undefined>>;
  readonly instructionLimit?: number | undefined;
  readonly memoryLimitBytes?: number | undefined;
}

export interface LuaEvaluation {
  readonly value: LuaJson;
  /** Every file the evaluation read, entry first, for the watcher. */
  readonly files: ReadonlyArray<string>;
}

export type LuaEvaluationErrorKind =
  | "syntax"
  | "runtime"
  | "limit"
  | "read"
  | "runtime-unavailable";

export class LuaEvaluationError extends Schema.TaggedError<LuaEvaluationError>()(
  "LuaEvaluationError",
  {
    kind: Schema.Literals(["syntax", "runtime", "limit", "read", "runtime-unavailable"]),
    message: Schema.String,
    file: Schema.optional(Schema.String),
    line: Schema.optional(Schema.Number),
    files: Schema.optional(Schema.Array(Schema.String)),
  },
) {}

export const isLuaEvaluationError = Schema.is(LuaEvaluationError);

/** The runtime seam: swap wasmoon for fengari here without touching the rest of the package. */
export interface LuaEvaluator {
  readonly evaluate: (options: LuaEvaluateOptions) => Promise<LuaEvaluation>;
}

const LOCATION = /^(.+?):(\d+): ([\s\S]*)$/;

function classify(
  message: string,
  fallbackKind: LuaEvaluationErrorKind,
  files: ReadonlyArray<string>,
  chunks: ReadonlyMap<string, string>,
): LuaEvaluationError {
  const located = LOCATION.exec(message);
  const chunk = located?.[1];
  const file =
    chunk === undefined || chunk === "zerobit" ? undefined : (chunks.get(chunk) ?? chunk);
  const kind =
    message.includes("instruction limit") || message.includes("not enough memory")
      ? "limit"
      : fallbackKind;
  return located
    ? new LuaEvaluationError({
        kind,
        message: located[3] ?? message,
        file,
        line: file === undefined ? undefined : Number(located[2]),
        files,
      })
    : new LuaEvaluationError({ kind, message, files });
}

/**
 * Where `glue.wasm` is, in order: `ZEROBIT_LUA_WASM`, a copy beside this module or the bundle
 * (packaged builds stage it there), then the installed `wasmoon` package.
 */
export function locateGlueWasm(env: Readonly<Record<string, string | undefined>> = process.env) {
  const candidates: string[] = [];
  const override = env.ZEROBIT_LUA_WASM ?? env.T3CODE_LUA_WASM;
  if (override) candidates.push(override);
  const here = NodePath.dirname(NodeURL.fileURLToPath(import.meta.url));
  candidates.push(NodePath.join(here, "glue.wasm"));
  try {
    candidates.push(NodeModule.createRequire(import.meta.url).resolve("wasmoon/dist/glue.wasm"));
  } catch {
    // Bundled without node_modules; the earlier candidates cover it.
  }
  return candidates.find((candidate) => NodeFS.existsSync(candidate));
}

type Wasmoon = typeof import("wasmoon");
type LuaFactoryInstance = InstanceType<Wasmoon["LuaFactory"]>;

let factoryPromise: Promise<{ wasmoon: Wasmoon; factory: LuaFactoryInstance }> | undefined;

function loadFactory() {
  factoryPromise ??= (async () => {
    const wasmPath = locateGlueWasm();
    if (wasmPath === undefined) {
      throw new LuaEvaluationError({
        kind: "runtime-unavailable",
        message: "the Lua runtime (wasmoon glue.wasm) is not installed with this build",
      });
    }
    const wasmoon = await import("wasmoon");
    const factory = new wasmoon.LuaFactory(wasmPath);
    await factory.getLuaModule();
    return { wasmoon, factory };
  })();
  factoryPromise.catch(() => {
    factoryPromise = undefined;
  });
  return factoryPromise;
}

function readEntry(options: LuaEvaluateOptions): string {
  if (options.entrySource !== undefined) return options.entrySource;
  const stat = NodeFS.statSync(options.entryFile);
  if (stat.size > MAX_LUA_SOURCE_BYTES) {
    throw new LuaEvaluationError({
      kind: "read",
      message: `${options.entryFile} is larger than ${MAX_LUA_SOURCE_BYTES} bytes`,
      file: options.entryFile,
    });
  }
  return NodeFS.readFileSync(options.entryFile, "utf8");
}

/** Each evaluation gets a fresh Lua state that is closed before it returns; only JSON leaves it. */
export const wasmoonEvaluator: LuaEvaluator = {
  evaluate: async (options) => {
    let entrySource: string;
    try {
      entrySource = readEntry(options);
    } catch (cause) {
      if (isLuaEvaluationError(cause)) throw cause;
      throw new LuaEvaluationError({
        kind: "read",
        message: cause instanceof Error ? cause.message : String(cause),
        file: options.entryFile,
      });
    }
    const { wasmoon, factory } = await loadFactory();
    const engine = await factory.createEngine({
      openStandardLibs: true,
      injectObjects: false,
      enableProxy: false,
      traceAllocations: true,
    });
    const files = [options.entryFile];
    const chunks = new Map([
      [chunkName(options.host.configDir, options.entryFile), options.entryFile],
    ]);
    const global = engine.global;
    const module = global.lua.module;
    const limit = options.instructionLimit ?? DEFAULT_INSTRUCTION_LIMIT;
    let executed = 0;
    const hook = module.addFunction(() => {
      executed += HOOK_INTERVAL;
      if (executed > limit) {
        global.pushValue(`instruction limit of ${limit} exceeded (infinite loop?)`);
        global.lua.lua_error(global.address);
      }
    }, "vii");
    try {
      global.setMemoryMax(options.memoryLimitBytes ?? DEFAULT_MEMORY_LIMIT_BYTES);
      global.set(
        "__zb_native",
        makeNativeApi({
          host: options.host,
          env: options.env,
          entrySource,
          entryPath: options.entryFile,
          onModuleLoaded: (path, chunk) => {
            if (!files.includes(path)) files.push(path);
            chunks.set(chunk, path);
          },
        }),
      );
      try {
        global.loadString(BOOTSTRAP_LUA, "=zerobit");
      } catch (cause) {
        throw classify(String((cause as Error).message ?? cause), "syntax", files, chunks);
      }
      global.lua.lua_sethook(global.address, hook, wasmoon.LuaEventMasks.Count, HOOK_INTERVAL);
      let encoded: unknown;
      try {
        encoded = global.runSync()[0];
      } catch (cause) {
        const message = String((cause as Error)?.message ?? cause);
        throw classify(
          message,
          /unexpected symbol|expected|near '|unfinished|malformed/.test(message)
            ? "syntax"
            : "runtime",
          files,
          chunks,
        );
      }
      if (typeof encoded !== "string") {
        throw new LuaEvaluationError({ kind: "runtime", message: "the config did not encode" });
      }
      const wire = JSON.parse(encoded) as { value: unknown; files: string[] };
      return { value: fromWire(wire.value, wire.files), files };
    } finally {
      global.lua.lua_sethook(global.address, null, 0, 0);
      module.removeFunction(hook);
      global.close();
    }
  },
};
