import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import { AuthSessionId } from "@t3tools/contracts";
import * as NetService from "@t3tools/shared/Net";
import * as ConfigProvider from "effect/ConfigProvider";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as TestConsole from "effect/testing/TestConsole";
import { Command } from "effect/cli";
import { vi } from "vite-plus/test";

import * as McpBridge from "../mcp/AcpMcpStdioBridge.ts";
import {
  makePersistedServerRuntimeState,
  persistServerRuntimeState,
} from "../serverRuntimeState.ts";
import { answerFromInput, terminalSafe, threadCliCommand } from "./threadOps.ts";

vi.mock("../auth/EnvironmentAuth.ts", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../auth/EnvironmentAuth.ts")>();
  return {
    ...actual,
    layerRuntime: Layer.mock(actual.EnvironmentAuth)({
      issueMcpClientSession: () =>
        Effect.map(DateTime.now, (expiresAt) => ({
          sessionId: AuthSessionId.make("test-session"),
          token: "synthetic-token",
          expiresAt,
        })),
      revokeSession: () => Effect.succeed(true),
    }),
  };
});

const listItem = (threadId: string, status: string) => ({
  threadId,
  projectId: "project-1",
  title: `Thread ${threadId}`,
  createdBy: "user",
  creationSource: "web",
  status,
  latestRunId: null,
  providerInstanceId: "codex",
  model: "gpt",
  runtimeMode: "full-access",
  interactionMode: "default",
  linkedPullRequest: null,
  settled: false,
  settledAt: null,
  snoozed: false,
  snoozedUntil: null,
  parentThreadId: null,
  relationshipToParent: null,
  itemCount: 0,
  createdAt: "2026-01-01T00:00:00.000Z",
  updatedAt: "2026-01-01T00:00:00.000Z",
});

const layer = Layer.mergeAll(
  NodeServices.layer,
  NodeCrypto.layer,
  NetService.layer,
  ConfigProvider.layer(ConfigProvider.fromEnv({ env: { T3CODE_PORT: "3773" } })),
);

const withServer = Effect.fn("test.withServer")(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const baseDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-thread-ops-" });
  yield* persistServerRuntimeState({
    path: path.join(baseDir, "userdata", "server-runtime.json"),
    state: yield* makePersistedServerRuntimeState({
      config: { host: "127.0.0.1", devUrl: undefined },
      port: 3_773,
    }),
  });
  return baseDir;
});

describe("thread organize commands", () => {
  it.effect("settle --done --all settles only unsettled threads with no work in flight", () =>
    Effect.gen(function* () {
      const baseDir = yield* withServer();
      const calls: Array<{ tool: string; args: Record<string, unknown> }> = [];
      using _session = vi.spyOn(McpBridge, "mcpToolSession").mockReturnValue(
        Effect.succeed({
          call: (tool, args) => {
            calls.push({ tool, args });
            switch (tool) {
              case "t3_thread_list":
                return Effect.succeed({
                  structuredContent: {
                    projectId: null,
                    currentThreadId: null,
                    total: 4,
                    threads: [
                      listItem("done", "completed"),
                      listItem("busy", "running"),
                      listItem("asking", "waiting"),
                      listItem("idle", "idle"),
                    ],
                    nextCursor: null,
                  },
                });
              case "t3_thread_organize":
                return Effect.succeed({ structuredContent: { settlesWhenTurnEnds: true } });
              default:
                return Effect.die(`unexpected ${tool} call`);
            }
          },
        }),
      );
      yield* Command.runWith(threadCliCommand, { version: "0.0.0" })([
        "settle",
        "--done",
        "--all",
        "--json",
        "--base-dir",
        baseDir,
      ]);
      const list = calls.find((call) => call.tool === "t3_thread_list");
      assert.strictEqual(list?.args.allProjects, true);
      assert.strictEqual(list?.args.settled, false);
      assert.deepStrictEqual(
        calls.filter((call) => call.tool === "t3_thread_organize").map((call) => call.args),
        [
          { threadId: "done", action: "settle" },
          { threadId: "idle", action: "settle" },
        ],
      );
      assert.deepStrictEqual(JSON.parse((yield* TestConsole.logLines).at(-1) as string), [
        { threadId: "done", action: "settle", deferred: true },
        { threadId: "idle", action: "settle", deferred: true },
      ]);
    }).pipe(Effect.scoped, Effect.provide(layer)),
  );

  it.effect("list --all --running asks every project for threads with work in flight", () =>
    Effect.gen(function* () {
      const baseDir = yield* withServer();
      const listArgs: Array<Record<string, unknown>> = [];
      using _session = vi.spyOn(McpBridge, "mcpToolSession").mockReturnValue(
        Effect.succeed({
          call: (tool, args) => {
            switch (tool) {
              case "t3_project_list":
                return Effect.succeed({ structuredContent: { projects: [], nextCursor: null } });
              case "t3_thread_list":
                listArgs.push(args);
                return Effect.succeed({
                  structuredContent: {
                    projectId: null,
                    currentThreadId: null,
                    total: 0,
                    threads: [],
                    nextCursor: null,
                  },
                });
              default:
                return Effect.die(`unexpected ${tool} call`);
            }
          },
        }),
      );
      yield* Command.runWith(threadCliCommand, { version: "0.0.0" })([
        "list",
        "--all",
        "--running",
        "--active",
        "--base-dir",
        baseDir,
      ]);
      assert.strictEqual(listArgs.length, 1);
      assert.strictEqual(listArgs[0]?.allProjects, true);
      assert.strictEqual(listArgs[0]?.projectId, undefined);
      assert.strictEqual(listArgs[0]?.settled, false);
      assert.deepStrictEqual(listArgs[0]?.statuses, [
        "preparing",
        "queued",
        "starting",
        "running",
        "waiting",
      ]);
    }).pipe(Effect.scoped, Effect.provide(layer)),
  );
});

describe("answerFromInput", () => {
  const question = {
    id: "q",
    header: "Pick",
    question: "Which?",
    options: [
      { label: "Alpha", description: "", value: "a" },
      { label: "Beta", description: "" },
    ],
  };

  it("maps option numbers to values, falling back to labels", () => {
    assert.strictEqual(answerFromInput(question, "1"), "a");
    assert.strictEqual(answerFromInput(question, " 2 "), "Beta");
    assert.deepStrictEqual(answerFromInput({ ...question, multiSelect: true }, "2,1"), [
      "Beta",
      "a",
    ]);
  });

  it("treats anything that is not a valid option number as a custom answer", () => {
    assert.strictEqual(answerFromInput(question, "3"), "3");
    assert.strictEqual(answerFromInput(question, "1,x"), "1,x");
    assert.strictEqual(answerFromInput(question, "use gamma"), "use gamma");
  });
});

describe("terminalSafe", () => {
  it("drops escape and other control characters but keeps newlines and tabs", () => {
    assert.strictEqual(
      terminalSafe("a\u001b]52;c;Zm9v\u0007b\u001b[2Jc\u009bd\n\te"),
      "a]52;c;Zm9vb[2Jcd\n\te",
    );
  });
});
