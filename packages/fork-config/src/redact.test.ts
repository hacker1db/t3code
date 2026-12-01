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
        config: { githubToken: REDACTED, homePath: "/h", tokens: { "github.com": "t" } },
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
  });
});
