// @effect-diagnostics nodeBuiltinImport:off -- Sandbox tests plant real files and symlinks.
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

import { afterEach, assert, describe, it } from "@effect/vitest";

import { luaJsonToPlain } from "./luaJson.ts";
import { type LuaEvaluation, type LuaEvaluationError, wasmoonEvaluator } from "./runtime.ts";
import { makeTempConfig } from "./testUtils.ts";

const fixtures: Array<{ cleanup: () => void }> = [];
afterEach(() => {
  for (const fixture of fixtures.splice(0)) fixture.cleanup();
});

function setup(files: Record<string, string> = {}) {
  const fixture = makeTempConfig(files);
  fixtures.push(fixture);
  return fixture;
}

async function evaluate(source: string, files: Record<string, string> = {}, env = {}) {
  const fixture = setup({ "init.lua": source, ...files });
  return wasmoonEvaluator.evaluate({
    entryFile: fixture.location.entryFile,
    host: fixture.host,
    env,
  });
}

async function evaluationError(source: string, files: Record<string, string> = {}) {
  try {
    await evaluate(source, files);
  } catch (cause) {
    return cause as LuaEvaluationError;
  }
  assert.fail(`expected ${source} to fail`);
}

const plain = (evaluation: LuaEvaluation) => luaJsonToPlain(evaluation.value);

describe("wasmoonEvaluator sandbox", () => {
  it("removes process, file and debug access", async () => {
    const result = await evaluate(`return {
      io = type(io), debug = type(debug), package = type(package),
      dofile = type(dofile), loadfile = type(loadfile), load = type(load),
      execute = type(os.execute), remove = type(os.remove), getenv = type(os.getenv),
      dump = type(string.dump), time = type(os.time),
    }`);
    assert.deepStrictEqual(plain(result), {
      io: "nil",
      debug: "nil",
      package: "nil",
      dofile: "nil",
      loadfile: "nil",
      load: "nil",
      execute: "nil",
      remove: "nil",
      getenv: "nil",
      dump: "nil",
      time: "function",
    });
  });

  it("fails os.execute and io.open at the calling line", async () => {
    const execute = await evaluationError('local x = 1\nreturn os.execute("touch /tmp/zb-pwned")');
    assert.strictEqual(execute.line, 2);
    assert.match(execute.message, /field 'execute'/);
    const open = await evaluationError('return io.open("/etc/passwd")');
    assert.match(open.message, /global 'io'/);
  });

  it("keeps require inside the config directory", async () => {
    const traversal = await evaluationError('return require("../secrets")');
    assert.match(traversal.message, /not found/);
    const fixture = setup({ "init.lua": 'return require("escape")' });
    const outside = NodePath.join(fixture.root, "outside.lua");
    NodeFS.writeFileSync(outside, "return { leaked = true }");
    NodeFS.mkdirSync(NodePath.join(fixture.configDir, "lua"), { recursive: true });
    NodeFS.symlinkSync(outside, NodePath.join(fixture.configDir, "lua", "escape.lua"));
    try {
      await wasmoonEvaluator.evaluate({
        entryFile: fixture.location.entryFile,
        host: fixture.host,
        env: {},
      });
      assert.fail("a symlink out of the config dir must not load");
    } catch (cause) {
      assert.match((cause as Error).message, /outside the config directory/);
    }
  });

  it("stops an infinite loop at the instruction limit", async () => {
    const error = await evaluationError("while true do end");
    assert.strictEqual(error.kind, "limit");
    assert.match(error.message, /instruction limit/);
  });

  it("loads modules from lua/ and reports their file and line", async () => {
    const ok = await evaluate('return { client = require("client") }', {
      "lua/client.lua": "return { composerVimMode = true }",
    });
    assert.deepStrictEqual(plain(ok), { client: { composerVimMode: true } });
    assert.isTrue(ok.files.some((file) => file.endsWith(NodePath.join("lua", "client.lua"))));

    const error = await evaluationError('return require("broken")', {
      "lua/broken.lua": "local a = 1\nlocal b = nil\nreturn b.c",
    });
    assert.isTrue(error.file?.endsWith(NodePath.join("lua", "broken.lua")));
    assert.strictEqual(error.line, 3);
  });

  it("reports syntax errors with file and line", async () => {
    const error = await evaluationError("return {\n  a = = 1,\n}");
    assert.isTrue(error.file?.endsWith("init.lua"));
    assert.strictEqual(error.line, 2);
  });

  it("exposes zerobit host values, env reads and lock", async () => {
    const result = await evaluate(
      `return {
        host = zerobit.host, os = zb.os, env = zerobit.env("ZB_TEST"), missing = zerobit.env("NOPE"),
        locked = zerobit.lock({ a = 1 }), scalar = zerobit.lock(3),
        merged = zerobit.merge({ a = { b = 1, c = 2 }, list = { 1, 2 } }, { a = { c = 3 }, list = { 9 } }),
      }`,
      {},
      { ZB_TEST: "yes" },
    );
    assert.deepStrictEqual(plain(result), {
      host: "test-host",
      os: "linux",
      env: "yes",
      locked: { a: 1 },
      scalar: 3,
      merged: { a: { b: 1, c: 3 }, list: [9] },
    });
    const value = result.value as { entries: ReadonlyArray<readonly [string, unknown]> };
    const entry = (key: string) => value.entries.find(([name]) => name === key)?.[1];
    assert.deepInclude(entry("locked") as object, { locked: true });
    assert.deepInclude(entry("scalar") as object, { _tag: "locked", value: 3 });
  });

  it("rejects writes to zerobit and values that are not data", async () => {
    assert.match((await evaluationError("zerobit.host = 'x'")).message, /read-only/);
    assert.match((await evaluationError("return { f = function() end }")).message, /function/);
  });
});
