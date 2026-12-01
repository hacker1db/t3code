import { assert, describe, it } from "@effect/vitest";

import { printableDiagnostic, renderDiff, renderDump, renderPromotion } from "./configLua.ts";

const SECRET = "sk-live-do-not-print";

describe("zerobit config output never prints secrets", () => {
  it("dump redacts in Lua and JSON", () => {
    const value = { providers: { codex: { config: { apiKey: SECRET, homePath: "/h" } } } };
    for (const json of [true, false]) {
      const output = renderDump(value, json);
      assert.notInclude(output, SECRET);
      assert.include(output, "/h");
    }
  });

  it("diff redacts both the init.lua and the override value", () => {
    const rows = [
      { path: "server.githubToken", init: SECRET, override: `${SECRET}-2` },
      { path: "providers.codex", init: { config: { apiKey: SECRET } }, override: null },
      { path: "client.diffLayout", init: "stacked", override: "split" },
    ];
    for (const json of [true, false]) {
      const output = renderDiff(rows, json);
      assert.notInclude(output, SECRET);
      assert.include(output, "split");
    }
  });

  it("promote prints redacted Lua but writes the real values", () => {
    const entries = { "server.githubToken": SECRET, "client.diffLayout": "split" };
    assert.notInclude(renderPromotion(entries, true), SECRET);
    assert.include(renderPromotion(entries, false), SECRET);
  });

  it("check hides decode errors inside env values and under secret parents", () => {
    for (const path of [
      "providers.codex.environment.2.value",
      "server.sourceControlHosts.github.tokens.x",
    ]) {
      const shown = printableDiagnostic({
        severity: "error",
        path,
        message: `Expected a string, got "${SECRET}"`,
      });
      assert.notInclude(shown.message, SECRET);
    }
  });

  it("check hides issue text for secret paths", () => {
    const diagnostic = printableDiagnostic({
      severity: "error",
      path: "providers.codex.config.apiKey",
      message: `Expected a shorter string, got "${SECRET}"`,
    });
    assert.notInclude(diagnostic.message, SECRET);
  });
});
