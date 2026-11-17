import * as Schema from "effect/Schema";

/** A plan as the Plan Manager `plan` CLI reports it in `--json` mode. */
export const PlanSummary = Schema.Struct({
  id: Schema.String,
  title: Schema.String,
  status: Schema.String,
  path: Schema.String,
  url: Schema.optionalKey(Schema.String),
  created: Schema.optionalKey(Schema.String),
  updated: Schema.optionalKey(Schema.String),
  stage: Schema.optionalKey(Schema.String),
  tags: Schema.optionalKey(Schema.Array(Schema.String)),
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

export const PlansShowInput = Schema.Struct({
  id: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(256)),
});
export type PlansShowInput = typeof PlansShowInput.Type;

export const PlansServeInput = Schema.Struct({});
export type PlansServeInput = typeof PlansServeInput.Type;

export const PlansServeResult = Schema.Struct({
  dashboardUrl: Schema.String,
});
export type PlansServeResult = typeof PlansServeResult.Type;

export class PlansError extends Schema.TaggedError<PlansError>()("PlansError", {
  reason: Schema.String,
}) {
  override get message(): string {
    return `Plan Manager: ${this.reason}`;
  }
}
