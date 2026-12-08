import { VcsProcessSpawnError } from "@t3tools/contracts";
import type * as SourceControlHost from "@t3tools/source-control-core/server/SourceControlHost";
import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import { ChildProcessSpawner } from "effect/process";

import {
  classifyGhStackExit,
  ghStackEnv,
  ghStackLinkArgs,
  ghStackUnstackArgs,
  makeGhStackCli,
  parseGhStackVersion,
  type GhStackCliDeps,
} from "./gitHubStackCli.ts";

type Spawn = Parameters<SourceControlHost.SourceControlHost["Service"]["process"]["run"]>[0];

const output = (exitCode: number, stdout = "", stderr = "") => ({
  exitCode: ChildProcessSpawner.ExitCode(exitCode),
  stdout,
  stderr,
  stdoutTruncated: false,
  stderrTruncated: false,
});

function fakeCli(
  answer: (spawn: Spawn) => ReturnType<typeof output> | "spawn-error",
  overrides: Partial<GhStackCliDeps> = {},
) {
  const spawns: Array<Spawn> = [];
  const cli = makeGhStackCli({
    run: (spawn) =>
      Effect.suspend(() => {
        spawns.push(spawn);
        const result = answer(spawn);
        return result === "spawn-error"
          ? Effect.fail(
              new VcsProcessSpawnError({
                operation: spawn.operation,
                command: spawn.command,
                cwd: spawn.cwd,
                cause: new Error("ENOENT"),
              }),
            )
          : Effect.succeed(result);
      }),
    token: () => Effect.succeed("work-token"),
    repositorySupport: () => Effect.succeed("supported"),
    stackNumberOf: () => Effect.succeed(7),
    ...overrides,
  });
  return { cli, spawns };
}

const target = { cwd: "/repo", host: "github.com", repository: "acme/web" };
const prs = [
  { number: 41, url: "https://github.com/acme/web/pull/41" },
  { number: 42, url: "https://github.com/acme/web/pull/42" },
];

describe("gh stack argv", () => {
  it("links by URL so no argument reads as a branch to push", () => {
    expect(ghStackLinkArgs({ pullRequests: prs, base: "main" })).toEqual([
      "stack",
      "link",
      "--base=main",
      "https://github.com/acme/web/pull/41",
      "https://github.com/acme/web/pull/42",
    ]);
    expect(ghStackLinkArgs({ pullRequests: prs })).toEqual([
      "stack",
      "link",
      ...prs.map((pr) => pr.url),
    ]);
  });

  it("unstacks by stack number", () => {
    expect(ghStackUnstackArgs(7)).toEqual(["stack", "unstack", "7"]);
  });
});

describe("gh stack environment", () => {
  it("routes github.com through GH_TOKEN and names the repository", () => {
    expect(ghStackEnv(target, "t")).toMatchObject({
      GH_REPO: "github.com/acme/web",
      GH_TOKEN: "t",
      GH_PROMPT_DISABLED: "1",
    });
  });

  it("routes an enterprise host through GH_HOST and GH_ENTERPRISE_TOKEN", () => {
    const env = ghStackEnv({ host: "GHE.Example.com", repository: "acme/web" }, "t");
    expect(env).toMatchObject({
      GH_REPO: "ghe.example.com/acme/web",
      GH_HOST: "ghe.example.com",
      GH_ENTERPRISE_TOKEN: "t",
    });
    expect(env.GH_TOKEN).toBeUndefined();
  });

  it("leaves the token to gh when the account has none", () => {
    expect(ghStackEnv(target, null).GH_TOKEN).toBeUndefined();
  });
});

describe("gh stack output", () => {
  it("reads the version", () => {
    expect(parseGhStackVersion("gh stack version 0.3.0\n")).toBe("0.3.0");
    expect(parseGhStackVersion("garbage")).toBeNull();
  });

  it("maps gh-stack's exit codes", () => {
    expect(classifyGhStackExit(9, "")).toBe("unavailable");
    expect(classifyGhStackExit(3, "")).toBe("conflict");
    expect(classifyGhStackExit(1, 'unknown command "stack" for "gh"')).toBe("missing");
    expect(classifyGhStackExit(4, "")).toBe("failed");
  });
});

describe("makeGhStackCli", () => {
  it.effect("detects an installed extension", () =>
    Effect.gen(function* () {
      const { cli, spawns } = fakeCli(() => output(0, "gh stack version 0.3.0\n"));
      expect(yield* cli.detect).toEqual({ installed: true, version: "0.3.0" });
      expect(spawns[0]?.args).toEqual(["stack", "--version"]);
    }),
  );

  it.effect("reports a missing extension or a missing gh as not installed", () =>
    Effect.gen(function* () {
      const missingExtension = fakeCli(() => output(1, "", 'unknown command "stack" for "gh"'));
      expect(yield* missingExtension.cli.detect).toEqual({ installed: false, version: null });
      const missingGh = fakeCli(() => "spawn-error");
      expect(yield* missingGh.cli.detect).toEqual({ installed: false, version: null });
    }),
  );

  it.effect("links with the routed account's token and reads the stack number back", () =>
    Effect.gen(function* () {
      const { cli, spawns } = fakeCli(() => output(0));
      const result = yield* cli.link({ ...target, pullRequests: prs, base: "main" });
      expect(result).toEqual({ stackNumber: 7 });
      expect(spawns[0]).toMatchObject({
        command: "gh",
        cwd: "/repo",
        args: ghStackLinkArgs({ pullRequests: prs, base: "main" }),
        allowNonZeroExit: true,
      });
      expect(spawns[0]?.env).toMatchObject({
        GH_TOKEN: "work-token",
        GH_REPO: "github.com/acme/web",
      });
      expect(spawns[0]?.timeoutMs).toBeGreaterThan(0);
    }),
  );

  it.effect("fails as unavailable when the repository has no stacks", () =>
    Effect.gen(function* () {
      const { cli } = fakeCli(() =>
        output(9, "", "Stacked PRs are not enabled for this repository"),
      );
      const error = yield* Effect.flip(cli.link({ ...target, pullRequests: prs }));
      expect(error).toMatchObject({ reason: "unavailable", exitCode: 9 });
    }),
  );

  it.effect("refuses a single pull request without running gh", () =>
    Effect.gen(function* () {
      const { cli, spawns } = fakeCli(() => output(0));
      const error = yield* Effect.flip(cli.link({ ...target, pullRequests: prs.slice(0, 1) }));
      expect(error.reason).toBe("failed");
      expect(spawns).toHaveLength(0);
    }),
  );

  it.effect("surfaces gh's last error line", () =>
    Effect.gen(function* () {
      const { cli } = fakeCli(() =>
        output(4, "", "Checking...\nFailed to unstack (HTTP 422): nope\n"),
      );
      const error = yield* Effect.flip(cli.unstack({ ...target, stackNumber: 7 }));
      expect(error).toMatchObject({
        reason: "failed",
        detail: "Failed to unstack (HTTP 422): nope",
      });
    }),
  );
});
