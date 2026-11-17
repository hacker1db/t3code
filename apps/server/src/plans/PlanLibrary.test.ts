import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import type { PlansUpdateLifecycleInput } from "@t3tools/contracts";
import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";

import * as ProcessRunner from "../processRunner.ts";
import * as PlanLibrary from "./PlanLibrary.ts";

const REVISION = "a".repeat(64);
const NEWER_REVISION = "b".repeat(64);
const ID = "Y7T_Dt4t-tfpWF_ulHcrQ";

const envelope = (overrides: Record<string, unknown> = {}) => ({
  version: 1,
  id: ID,
  title: "Ship the plans page",
  status: "active",
  // Not a real file: progress is left out when it cannot be read.
  path: "/nonexistent/plan-library-test/ship.md",
  url: `http://plans.localhost:4173/plans/${ID}`,
  revision: REVISION,
  created: "2026-11-01T00:00:00.000Z",
  updated: "2026-11-02T00:00:00.000Z",
  tags: ["t3"],
  stage: "planning",
  ...overrides,
});

interface Reply {
  readonly code?: number;
  readonly stdout?: string;
  readonly stderr?: string;
}

/** A runner that answers each `plan` subcommand from `replies` and records every argv. */
function stubRunner(replies: Record<string, Reply>) {
  const calls: Array<ReadonlyArray<string>> = [];
  const runner = ProcessRunner.ProcessRunner.of({
    run: (input) => {
      calls.push(input.args);
      const subcommand = input.args[1] ?? "";
      const reply = replies[subcommand] ?? { code: 1, stderr: `unexpected ${subcommand}` };
      return Effect.succeed({
        stdout: reply.stdout ?? "",
        stderr: reply.stderr ?? "",
        code: ChildProcessSpawner.ExitCode(reply.code ?? 0),
        timedOut: false,
        stdoutTruncated: false,
        stderrTruncated: false,
        stdoutInvalidUtf8: false,
        stderrInvalidUtf8: false,
      });
    },
  });
  return { calls, runner };
}

const run = (replies: Record<string, Reply>, input: PlansUpdateLifecycleInput) => {
  const { calls, runner } = stubRunner(replies);
  return PlanLibrary.make({ resolvePlanPath: Effect.succeed("/stub/plan") }).pipe(
    Effect.flatMap((library) => Effect.exit(library.updateLifecycle(input))),
    Effect.map((exit) => ({ exit, calls })),
    Effect.provide(
      Layer.mergeAll(NodeServices.layer, Layer.succeed(ProcessRunner.ProcessRunner, runner)),
    ),
  );
};

/** The typed failure of an exit, or null. */
const failureOf = (exit: Exit.Exit<unknown, unknown>): Record<string, unknown> | null =>
  Exit.isFailure(exit)
    ? (Option.getOrNull(Cause.findErrorOption(exit.cause)) as Record<string, unknown> | null)
    : null;

const show = { stdout: JSON.stringify({ ...envelope(), body: "- [x] one\n- [ ] two\n" }) };

it("counts task items outside code fences", () => {
  assert.deepStrictEqual(
    PlanLibrary.countTaskProgress(
      [
        "- [x] done",
        "- [ ] open",
        "```md",
        "- [ ] example",
        "```",
        "1. [X] numbered",
        "* [ ]",
      ].join("\n"),
    ),
    { checked: 2, total: 4 },
  );
});

it.effect("archives through the CLI after the revision still matches", () =>
  Effect.gen(function* () {
    const { exit, calls } = yield* run(
      { show, archive: { stdout: JSON.stringify(envelope({ status: "archived" })) } },
      { id: ID, expectedRevision: REVISION, action: { kind: "archive" } },
    );
    assert.isTrue(Exit.isSuccess(exit));
    if (Exit.isSuccess(exit)) assert.equal(exit.value.status, "archived");
    assert.deepStrictEqual(calls, [
      ["--json", "show", "--", ID],
      ["--json", "archive", "--", ID],
    ]);
  }),
);

it.effect("writes nothing when the plan moved on before a status change", () =>
  Effect.gen(function* () {
    const { exit, calls } = yield* run(
      { show: { stdout: JSON.stringify({ ...envelope({ revision: NEWER_REVISION }), body: "" }) } },
      { id: ID, expectedRevision: REVISION, action: { kind: "status", status: "completed" } },
    );
    assert.equal(failureOf(exit)?._tag, "PlansRevisionConflictError");
    // Only the read ran.
    assert.deepStrictEqual(calls, [["--json", "show", "--", ID]]);
  }),
);

it.effect("passes the revision to plan stage and maps its conflict exit", () =>
  Effect.gen(function* () {
    const { exit, calls } = yield* run(
      {
        stage: {
          code: 5,
          stderr: JSON.stringify({
            error: "conflict",
            currentRevision: NEWER_REVISION,
            suppliedRevision: REVISION,
          }),
        },
      },
      { id: ID, expectedRevision: REVISION, action: { kind: "stage", stage: "in_progress" } },
    );
    assert.deepStrictEqual(calls, [
      ["--json", "stage", "--if-revision", REVISION, "--", ID, "in_progress"],
    ]);
    assert.equal(failureOf(exit)?._tag, "PlansRevisionConflictError");
    assert.equal(failureOf(exit)?.currentRevision, NEWER_REVISION);
  }),
);

it.effect("rejects a stage Plan Manager does not set and runs nothing", () =>
  Effect.gen(function* () {
    const { exit, calls } = yield* run(
      {},
      {
        id: ID,
        expectedRevision: REVISION,
        action: { kind: "stage", stage: "completed" as "planning" },
      },
    );
    assert.isTrue(Exit.isFailure(exit));
    assert.deepStrictEqual(calls, []);
  }),
);

it.effect("reports a refused status change with Plan Manager's reason", () =>
  Effect.gen(function* () {
    const { exit } = yield* run(
      { show, status: { code: 2, stderr: "Error: status completed contradicts stage planning" } },
      { id: ID, expectedRevision: REVISION, action: { kind: "status", status: "completed" } },
    );
    assert.include(String(failureOf(exit)?.reason), "contradicts stage planning");
  }),
);
