import {
  PlanDetail,
  PlansError,
  PlansRevisionConflictError,
  PlansShowInput,
  PlansUpdateLifecycleInput,
  PlanSummary,
  type PlanProgress,
  type PlansListResult,
  type PlansServeResult,
} from "@t3tools/contracts";
import { resolveCommandPath } from "@t3tools/shared/shell";
import * as Context from "effect/Context";
import * as Duration from "effect/Duration";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import * as ProcessRunner from "../processRunner.ts";

// Read-only subcommands: list, show, doctor, and serve (starts or reuses the dashboard).
// Mutating subcommands run only from `updateLifecycle`: status, stage, and archive.
const decodeList = Schema.decodeUnknownOption(
  Schema.fromJsonString(Schema.Struct({ plans: Schema.Array(PlanSummary) })),
);
const decodeShow = Schema.decodeUnknownOption(Schema.fromJsonString(PlanDetail));
const decodeEnvelope = Schema.decodeUnknownOption(Schema.fromJsonString(PlanSummary));
const decodeDoctor = Schema.decodeUnknownOption(
  Schema.fromJsonString(
    Schema.Struct({
      planHome: Schema.optionalKey(Schema.Struct({ path: Schema.optionalKey(Schema.String) })),
    }),
  ),
);
const decodeServe = Schema.decodeUnknownOption(
  Schema.fromJsonString(Schema.Struct({ dashboardUrl: Schema.String })),
);
const decodeConflict = Schema.decodeUnknownOption(
  Schema.fromJsonString(
    Schema.Struct({ error: Schema.Literal("conflict"), currentRevision: Schema.String }),
  ),
);
const decodeShowInput = Schema.decodeUnknownEffect(PlansShowInput);
const decodeLifecycleInput = Schema.decodeUnknownEffect(PlansUpdateLifecycleInput);

// Plan Manager's exit codes (cli/internal/exitcode).
const INVALID_INPUT_EXIT_CODE = 2;
const NOT_FOUND_EXIT_CODE = 3;
const AMBIGUOUS_EXIT_CODE = 4;
const CONFLICT_EXIT_CODE = 5;

const MAX_PLAN_FILE_BYTES = 4 * 1024 * 1024;
const PLAN_FILE_EXTENSION = /\.mdx?$/i;

const FENCE = /^ {0,3}(`{3,}|~{3,})/;
const TASK_ITEM = /^\s*(?:[-*+]|\d+[.)])\s+\[([ xX])\](?:\s|$)/;

/** Checked and total task-list items, skipping fenced code. */
export function countTaskProgress(markdown: string): PlanProgress {
  let checked = 0;
  let total = 0;
  let fence: string | null = null;
  for (const line of markdown.split(/\r?\n/)) {
    const fenceMatch = FENCE.exec(line);
    if (fenceMatch) {
      const marker = fenceMatch[1] ?? "";
      if (fence === null) fence = marker;
      else if (marker[0] === fence[0] && marker.length >= fence.length) fence = null;
      continue;
    }
    if (fence !== null) continue;
    const task = TASK_ITEM.exec(line);
    if (!task) continue;
    total += 1;
    if (task[1] !== " ") checked += 1;
  }
  return { checked, total };
}

export class PlanLibrary extends Context.Service<
  PlanLibrary,
  {
    readonly list: Effect.Effect<PlansListResult, PlansError>;
    readonly show: (input: PlansShowInput) => Effect.Effect<PlanDetail, PlansError>;
    readonly serve: Effect.Effect<PlansServeResult, PlansError>;
    /**
     * Changes status or stage, or archives, only through the `plan` CLI and only while the plan
     * still has `expectedRevision`. `plan stage` checks that itself (`--if-revision`); `plan status`
     * and `plan archive` have no such flag, so the revision is read with `plan show` first.
     */
    readonly updateLifecycle: (
      input: PlansUpdateLifecycleInput,
    ) => Effect.Effect<PlanSummary, PlansError | PlansRevisionConflictError>;
  }
>()("t3/plans/PlanLibrary") {}

export interface PlanLibraryOptions {
  /** Where the `plan` CLI is; null when it is not installed. Defaults to a PATH lookup. */
  readonly resolvePlanPath?: Effect.Effect<string | null>;
}

function failureReason(output: ProcessRunner.ProcessRunOutput, command: string): string {
  const stderr = output.stderr.replace(/^Error:\s*/, "").trim();
  return stderr || `plan ${command} exited with code ${output.code}.`;
}

export const make = Effect.fn("PlanLibrary.make")(function* (options: PlanLibraryOptions = {}) {
  const runner = yield* ProcessRunner.ProcessRunner;
  const fs = yield* FileSystem.FileSystem;
  const pathContext = yield* Effect.context<FileSystem.FileSystem | Path.Path>();
  const resolvePlanPath =
    options.resolvePlanPath ?? resolveCommandPath("plan").pipe(Effect.provideContext(pathContext));

  const runPlan = Effect.fn("PlanLibrary.runPlan")(function* (
    args: ReadonlyArray<string>,
    timeout: Duration.Input = Duration.seconds(15),
  ) {
    const planPath = yield* resolvePlanPath;
    if (planPath === null) return Option.none();
    const output = yield* runner
      .run({
        command: planPath,
        // Flags lead so a trailing `--` cannot turn `--json` into a positional argument.
        args: ["--json", ...args],
        timeout,
        maxOutputBytes: 8 * 1024 * 1024,
      })
      .pipe(
        Effect.tapError((error) => Effect.logInfo("plan CLI failed", { tag: error._tag })),
        Effect.mapError(() => new PlansError({ reason: "the plan CLI could not run." })),
      );
    if (output.timedOut || output.stdoutTruncated || output.stdoutInvalidUtf8) {
      return yield* new PlansError({ reason: "the plan CLI returned an incomplete response." });
    }
    return Option.some(output);
  });

  const runInstalled = Effect.fn("PlanLibrary.runInstalled")(function* (
    args: ReadonlyArray<string>,
  ) {
    const output = yield* runPlan(args);
    if (Option.isNone(output)) {
      return yield* new PlansError({ reason: "the plan CLI is not installed." });
    }
    return output.value;
  });

  // Progress is read from the file the CLI names; a file that cannot be read has none.
  const readProgress = Effect.fn("PlanLibrary.readProgress")(
    function* (path: string) {
      if (!PLAN_FILE_EXTENSION.test(path)) return Option.none<PlanProgress>();
      const info = yield* fs.stat(path);
      if (info.type !== "File" || Number(info.size) > MAX_PLAN_FILE_BYTES) {
        return Option.none<PlanProgress>();
      }
      return Option.some(countTaskProgress(yield* fs.readFileString(path)));
    },
    Effect.orElseSucceed(() => Option.none<PlanProgress>()),
  );

  const withProgress = (plan: PlanSummary) =>
    readProgress(plan.path).pipe(
      Effect.map((progress): PlanSummary =>
        Option.isSome(progress) ? { ...plan, progress: progress.value } : plan,
      ),
    );

  const list = Effect.gen(function* () {
    const [listed, doctor] = yield* Effect.all(
      [runPlan(["list", "--status", "all"]), runPlan(["doctor"]).pipe(Effect.option)],
      { concurrency: 2 },
    );
    if (Option.isNone(listed)) {
      return { available: false, planHome: null, plans: [] } satisfies PlansListResult;
    }
    if (listed.value.code !== 0) {
      return yield* new PlansError({ reason: failureReason(listed.value, "list") });
    }
    const decoded = decodeList(listed.value.stdout);
    if (Option.isNone(decoded)) {
      return yield* new PlansError({ reason: "plan list returned unexpected JSON." });
    }
    // Doctor exits non-zero when any check warns, but still prints the plan home.
    const doctorOutput = Option.flatten(doctor).pipe(Option.getOrUndefined);
    const planHome = doctorOutput
      ? (Option.getOrUndefined(decodeDoctor(doctorOutput.stdout))?.planHome?.path ?? null)
      : null;
    const plans = yield* Effect.forEach(decoded.value.plans, withProgress, { concurrency: 8 });
    return { available: true, planHome, plans } satisfies PlansListResult;
  }).pipe(Effect.withSpan("PlanLibrary.list"));

  const showPlan = Effect.fn("PlanLibrary.showPlan")(function* (id: string) {
    // `--` keeps an id that starts with "-" from parsing as a flag.
    const output = yield* runInstalled(["show", "--", id]);
    if (output.code === NOT_FOUND_EXIT_CODE) {
      return yield* new PlansError({ reason: `no plan matches "${id}".` });
    }
    if (output.code !== 0) {
      return yield* new PlansError({ reason: failureReason(output, "show") });
    }
    const decoded = decodeShow(output.stdout);
    if (Option.isNone(decoded)) {
      return yield* new PlansError({ reason: "plan show returned unexpected JSON." });
    }
    return {
      ...decoded.value,
      progress: countTaskProgress(decoded.value.body),
    } satisfies PlanDetail;
  });

  const show = Effect.fn("PlanLibrary.show")(function* (input: PlansShowInput) {
    const { id } = yield* decodeShowInput(input).pipe(
      Effect.mapError(() => new PlansError({ reason: "invalid plan id." })),
    );
    return yield* showPlan(id);
  });

  const serve = Effect.gen(function* () {
    // Serve backgrounds itself, or reuses a running dashboard after checking its identity.
    const output = yield* runPlan(["serve"], Duration.seconds(30));
    if (Option.isNone(output)) {
      return yield* new PlansError({ reason: "the plan CLI is not installed." });
    }
    const decoded = decodeServe(output.value.stdout);
    if (output.value.code !== 0 || Option.isNone(decoded)) {
      return yield* new PlansError({
        reason: output.value.stderr.trim() || "plan serve did not report a dashboard URL.",
      });
    }
    return { dashboardUrl: decoded.value.dashboardUrl } satisfies PlansServeResult;
  }).pipe(Effect.withSpan("PlanLibrary.serve"));

  const updateLifecycle = Effect.fn("PlanLibrary.updateLifecycle")(function* (
    rawInput: PlansUpdateLifecycleInput,
  ) {
    const { id, expectedRevision, action } = yield* decodeLifecycleInput(rawInput).pipe(
      Effect.mapError(() => new PlansError({ reason: "invalid plan change." })),
    );
    let args: ReadonlyArray<string>;
    if (action.kind === "stage") {
      args = ["stage", "--if-revision", expectedRevision, "--", id, action.stage];
    } else {
      // These commands take no `--if-revision`, so refuse here when the file has moved on.
      const current = yield* showPlan(id);
      if (current.revision !== expectedRevision) {
        return yield* new PlansRevisionConflictError({
          id,
          currentRevision: current.revision ?? null,
        });
      }
      // The resolved id, so a slug cannot reach a different plan than the one just checked.
      args =
        action.kind === "archive"
          ? ["archive", "--", current.id]
          : ["status", "--", current.id, action.status];
    }
    const command = args[0] ?? "plan";
    const output = yield* runInstalled(args);
    if (output.code === CONFLICT_EXIT_CODE) {
      const conflict = Option.getOrUndefined(decodeConflict(output.stderr.trim()));
      return yield* new PlansRevisionConflictError({
        id,
        currentRevision: conflict?.currentRevision ?? null,
      });
    }
    if (output.code === NOT_FOUND_EXIT_CODE) {
      return yield* new PlansError({ reason: `no plan matches "${id}".` });
    }
    if (output.code === AMBIGUOUS_EXIT_CODE) {
      return yield* new PlansError({ reason: `"${id}" matches more than one plan.` });
    }
    if (output.code === INVALID_INPUT_EXIT_CODE) {
      return yield* new PlansError({
        reason: `plan ${command} refused: ${failureReason(output, command)}`,
      });
    }
    if (output.code !== 0) {
      return yield* new PlansError({ reason: failureReason(output, command) });
    }
    // Tracking commands add keys to the envelope; decoding keeps the summary's.
    const envelope = decodeEnvelope(output.stdout);
    if (Option.isNone(envelope)) {
      return yield* new PlansError({ reason: `plan ${command} returned unexpected JSON.` });
    }
    return yield* withProgress(envelope.value);
  });

  return PlanLibrary.of({ list, show, serve, updateLifecycle });
});

export const layer = Layer.effect(PlanLibrary, make()).pipe(Layer.provide(ProcessRunner.layer));
