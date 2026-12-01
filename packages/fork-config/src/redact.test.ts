import { assert, describe, it } from "@effect/vitest";

import { isSecretPath, REDACTED, redactSecrets } from "./redact.ts";

describe("redactSecrets", () => {
  it("hides strings under secret-looking keys and sensitive environment values", () => {
    assert.deepStrictEqual(
      redactSecrets({
        apiKey: "sk-123",
        displayName: "Codex",
        config: { githubToken: "ghp_x", homePath: "/h", tokens: { "github.com": "t" } },
        environment: [
          { name: "OPENAI_API_KEY", value: "sk-env", sensitive: false },
          { name: "HOME_HINT", value: "visible", sensitive: false },
          { name: "OTHER", value: "hidden", sensitive: true },
        ],
      }),
      {
        apiKey: REDACTED,
        displayName: "Codex",
        config: { githubToken: REDACTED, homePath: "/h", tokens: { "github.com": REDACTED } },
        environment: [
          { name: "OPENAI_API_KEY", value: REDACTED, sensitive: false },
          { name: "HOME_HINT", value: "visible", sensitive: false },
          { name: "OTHER", value: REDACTED, sensitive: true },
        ],
      },
    );
  });

  it("uses the key a scalar sits under", () => {
    assert.strictEqual(redactSecrets("s3cret", "password"), REDACTED);
    assert.strictEqual(redactSecrets("split", "diffLayout"), "split");
    assert.isTrue(isSecretPath("providers.x.config.apiKey"));
    assert.isFalse(isSecretPath("client.diffLayout"));
    assert.deepStrictEqual(redactSecrets({ tokens: ["a", "b"], ["x-auth"]: "c" }), {
      tokens: [REDACTED, REDACTED],
      ["x-auth"]: REDACTED,
    });
  });
});

describe("planMigration with redact", () => {
  it("prints <redacted> for secrets in inline tables, arrays, env entries and quoted keys", async () => {
    const NodeFS = await import("node:fs");
    const NodeOS = await import("node:os");
    const NodePath = await import("node:path");
    const { planMigration } = await import("./migrate.ts");
    const dir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "zb-redact-"));
    try {
      const token = "ghp_super_secret_value";
      NodeFS.writeFileSync(
        NodePath.join(dir, "settings.json"),
        JSON.stringify({
          providerInstances: {
            codex_work: {
              driver: "codex",
              config: { "api-key": token, homePath: "/w" },
              environment: [
                { name: "GH_TOKEN", value: token, sensitive: false },
                { name: "SESSION_COOKIE", value: token, sensitive: false },
                { name: "EDITOR", value: "nvim", sensitive: false },
              ],
            },
          },
          sourceControlHosts: { github: { tokens: [{ token }] } },
        }),
      );
      const shown = planMigration({ userdataDir: dir, redact: true });
      const text = shown.files.map((file) => file.contents).join("\n");
      assert.notInclude(text, token);
      assert.include(text, REDACTED);
      assert.include(text, '"nvim"');
      const written = planMigration({ userdataDir: dir });
      assert.include(written.files.map((file) => file.contents).join("\n"), token);
    } finally {
      NodeFS.rmSync(dir, { recursive: true, force: true });
    }
  });
});
