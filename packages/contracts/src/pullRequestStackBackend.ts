import * as Schema from "effect/Schema";

import { PositiveInt, ProjectId, TrimmedNonEmptyString } from "./baseSchemas.ts";

/** Opens the stack list the builtin backend writes into each description. */
export const BUILTIN_STACK_SECTION_START = "<!-- t3code:stack:start -->";

/**
 * How linked pull requests become a stack. `gh-stack` uses GitHub's native stacks through the
 * `gh stack` CLI extension; `builtin` chains bases and lists the stack in each description;
 * `auto` uses `gh-stack` wherever the extension is installed and the repository has stacks.
 */
export const PullRequestStackBackendSetting = Schema.Literals(["auto", "gh-stack", "builtin"]);
export type PullRequestStackBackendSetting = typeof PullRequestStackBackendSetting.Type;

export const PullRequestStackBackendKind = Schema.Literals(["gh-stack", "builtin"]);
export type PullRequestStackBackendKind = typeof PullRequestStackBackendKind.Type;

export const PullRequestNativeStackSupport = Schema.Literals([
  "supported",
  "unsupported",
  "unknown",
  /** The project's checkout is not on a host with native stacks. */
  "not-applicable",
]);
export type PullRequestNativeStackSupport = typeof PullRequestNativeStackSupport.Type;

export const PullRequestStackBackendStatusInput = Schema.Struct({ projectId: ProjectId });
export type PullRequestStackBackendStatusInput = typeof PullRequestStackBackendStatusInput.Type;

export const PullRequestStackBackendStatus = Schema.Struct({
  setting: PullRequestStackBackendSetting,
  /** The backend stacks in this project use now. */
  backend: PullRequestStackBackendKind,
  cli: Schema.Struct({
    installed: Schema.Boolean,
    version: Schema.NullOr(Schema.String),
  }),
  repository: PullRequestNativeStackSupport,
  /** Why `backend` is not the one the setting asked for, or why native stacks are off. */
  reason: Schema.NullOr(Schema.String),
});
export type PullRequestStackBackendStatus = typeof PullRequestStackBackendStatus.Type;

/** Bottom to top. */
export const PullRequestStackLinkInput = Schema.Struct({
  projectId: ProjectId,
  host: Schema.optional(TrimmedNonEmptyString),
  /** Absent means the project's own repository. */
  repository: Schema.optional(TrimmedNonEmptyString),
  numbers: Schema.Array(PositiveInt).check(Schema.isMinLength(2), Schema.isMaxLength(12)),
});
export type PullRequestStackLinkInput = typeof PullRequestStackLinkInput.Type;

export const PullRequestStackLinkResult = Schema.Struct({
  backend: PullRequestStackBackendKind,
  numbers: Schema.Array(PositiveInt),
  /** The GitHub stack's number; null for a builtin stack. */
  stackNumber: Schema.NullOr(PositiveInt),
  /** Layers whose base moved to the layer below. */
  retargeted: Schema.Array(PositiveInt),
  /** Set when `auto` or `gh-stack` fell back to the builtin backend. */
  fallbackReason: Schema.NullOr(Schema.String),
});
export type PullRequestStackLinkResult = typeof PullRequestStackLinkResult.Type;

export const PullRequestUnstackInput = Schema.Struct({
  projectId: ProjectId,
  stackNumber: PositiveInt,
});
export type PullRequestUnstackInput = typeof PullRequestUnstackInput.Type;
