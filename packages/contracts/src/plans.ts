import * as Schema from "effect/Schema";

/** Statuses Plan Manager writes to a plan's frontmatter. */
export const PlanStatus = Schema.Literals(["active", "completed", "archived"]);
export type PlanStatus = typeof PlanStatus.Type;

/** Stages `plan stage` accepts; it refuses `completed`. */
export const PlanSettableStage = Schema.Literals([
  "planning",
  "awaiting_plan_review",
  "in_progress",
  "awaiting_pr_review",
]);
export type PlanSettableStage = typeof PlanSettableStage.Type;

/** Checked and total task-list items in a plan's body, outside code fences. */
export const PlanProgress = Schema.Struct({
  checked: Schema.Number,
  total: Schema.Number,
});
export type PlanProgress = typeof PlanProgress.Type;

/** A plan as the Plan Manager `plan` CLI reports it in `--json` mode. */
export const PlanSummary = Schema.Struct({
  id: Schema.String,
  title: Schema.String,
  status: Schema.String,
  path: Schema.String,
  url: Schema.optionalKey(Schema.String),
  /** SHA-256 of the whole file; mutations pass it back so a stale view cannot overwrite. */
  revision: Schema.optionalKey(Schema.String),
  created: Schema.optionalKey(Schema.String),
  updated: Schema.optionalKey(Schema.String),
  /** Null when Plan Manager cannot read the plan's tracking. */
  stage: Schema.optionalKey(Schema.NullOr(Schema.String)),
  tags: Schema.optionalKey(Schema.Array(Schema.String)),
  /** Counted by T3 from the plan file; absent when the file could not be read. */
  progress: Schema.optionalKey(PlanProgress),
});
export type PlanSummary = typeof PlanSummary.Type;

export const PlanDetail = Schema.Struct({
  ...PlanSummary.fields,
  body: Schema.String,
});
export type PlanDetail = typeof PlanDetail.Type;

export const PlansListInput = Schema.Struct({});
export type PlansListInput = typeof PlansListInput.Type;

export const PlansListResult = Schema.Struct({
  /** False when the `plan` CLI is not installed on this environment. */
  available: Schema.Boolean,
  planHome: Schema.NullOr(Schema.String),
  plans: Schema.Array(PlanSummary),
});
export type PlansListResult = typeof PlansListResult.Type;

const PlanId = Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(256));
const PlanRevision = Schema.String.check(Schema.isPattern(/^[0-9a-f]{64}$/));

export const PlansShowInput = Schema.Struct({
  id: PlanId,
});
export type PlansShowInput = typeof PlansShowInput.Type;

export const PlansServeInput = Schema.Struct({});
export type PlansServeInput = typeof PlansServeInput.Type;

export const PlansServeResult = Schema.Struct({
  dashboardUrl: Schema.String,
});
export type PlansServeResult = typeof PlansServeResult.Type;

/** A lifecycle change Plan Manager supports. Archive also moves the file into `archive/`. */
export const PlanLifecycleAction = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("status"),
    status: Schema.Literals(["active", "completed"]),
  }),
  Schema.Struct({ kind: Schema.Literal("stage"), stage: PlanSettableStage }),
  Schema.Struct({ kind: Schema.Literal("archive") }),
]);
export type PlanLifecycleAction = typeof PlanLifecycleAction.Type;

export const PlansUpdateLifecycleInput = Schema.Struct({
  id: PlanId,
  /** The revision the client last read; the change is refused when the file has moved on. */
  expectedRevision: PlanRevision,
  action: PlanLifecycleAction,
});
export type PlansUpdateLifecycleInput = typeof PlansUpdateLifecycleInput.Type;

export class PlansError extends Schema.TaggedError<PlansError>()("PlansError", {
  reason: Schema.String,
}) {
  override get message(): string {
    return `Plan Manager: ${this.reason}`;
  }
}

/** The plan changed since the client read it; nothing was written. */
export class PlansRevisionConflictError extends Schema.TaggedError<PlansRevisionConflictError>()(
  "PlansRevisionConflictError",
  {
    id: Schema.String,
    currentRevision: Schema.NullOr(Schema.String),
  },
) {
  override get message(): string {
    return "Plan Manager: this plan changed since it was loaded. Nothing was written; review the latest version and try again.";
  }
}
