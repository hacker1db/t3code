import {
  PlanDetail,
  PlansError,
  PlansShowInput,
  PlanSummary,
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

// Only read-only subcommands run here: list, show, doctor, and serve (starts or reuses the dashboard).
const decodeList = Schema.decodeUnknownOption(
  Schema.fromJsonString(Schema.Struct({ plans: Schema.Array(PlanSummary) })),
);
const decodeShow = Schema.decodeUnknownOption(Schema.fromJsonString(PlanDetail));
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
const decodeShowInput = Schema.decodeUnknownEffect(PlansShowInput);

const NOT_FOUND_EXIT_CODE = 3;

export class PlanLibrary extends Context.Service<
  PlanLibrary,
  {
    readonly list: Effect.Effect<PlansListResult, PlansError>;
    readonly show: (input: PlansShowInput) => Effect.Effect<PlanDetail, PlansError>;
    readonly serve: Effect.Effect<PlansServeResult, PlansError>;
  }
>()("t3/plans/PlanLibrary") {}

const make = Effect.fn("PlanLibrary.make")(function* () {
  const runner = yield* ProcessRunner.ProcessRunner;
  const pathContext = yield* Effect.context<FileSystem.FileSystem | Path.Path>();

  const runPlan = Effect.fn("PlanLibrary.runPlan")(function* (
    args: ReadonlyArray<string>,
    timeout: Duration.Input = Duration.seconds(15),
  ) {
    const planPath = yield* resolveCommandPath("plan").pipe(Effect.provideContext(pathContext));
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

  const list = Effect.gen(function* () {
    const [listed, doctor] = yield* Effect.all(
      [runPlan(["list", "--status", "all"]), runPlan(["doctor"]).pipe(Effect.option)],
      { concurrency: 2 },
    );
    if (Option.isNone(listed)) {
      return { available: false, planHome: null, plans: [] } satisfies PlansListResult;
    }
    if (listed.value.code !== 0) {
      return yield* new PlansError({
        reason: listed.value.stderr.trim() || `plan list exited with code ${listed.value.code}.`,
      });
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
    return { available: true, planHome, plans: decoded.value.plans } satisfies PlansListResult;
  }).pipe(Effect.withSpan("PlanLibrary.list"));

  const show = Effect.fn("PlanLibrary.show")(function* (input: PlansShowInput) {
    const { id } = yield* decodeShowInput(input).pipe(
      Effect.mapError(() => new PlansError({ reason: "invalid plan id." })),
    );
    // `--` keeps an id that starts with "-" from parsing as a flag.
    const output = yield* runPlan(["show", "--", id]);
    if (Option.isNone(output)) {
      return yield* new PlansError({ reason: "the plan CLI is not installed." });
    }
    if (output.value.code === NOT_FOUND_EXIT_CODE) {
      return yield* new PlansError({ reason: `no plan matches "${id}".` });
    }
    if (output.value.code !== 0) {
      return yield* new PlansError({
        reason: output.value.stderr.trim() || `plan show exited with code ${output.value.code}.`,
      });
    }
    const decoded = decodeShow(output.value.stdout);
    if (Option.isNone(decoded)) {
      return yield* new PlansError({ reason: "plan show returned unexpected JSON." });
    }
    return decoded.value;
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

  return PlanLibrary.of({ list, show, serve });
});

export const layer = Layer.effect(PlanLibrary, make()).pipe(Layer.provide(ProcessRunner.layer));
