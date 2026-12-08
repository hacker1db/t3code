/**
 * Project boards: a git host's planning boards (GitHub Projects), read as a list of items that
 * a single-select field such as Status sorts into columns. Read-only; an item that is an issue
 * opens through the issue tracker of a project that can serve it.
 */
import * as Schema from "effect/Schema";
import * as HttpServerRespondable from "effect/http/HttpServerRespondable";
import * as HttpServerResponse from "effect/http/HttpServerResponse";

import {
  IsoDateTime,
  NonNegativeInt,
  PositiveInt,
  ProjectId,
  TrimmedNonEmptyString,
} from "./baseSchemas.ts";
import { PullRequestActor, PullRequestLabel } from "./pullRequest.ts";

export const ProjectBoardOwnerKind = Schema.Literals(["user", "organization"]);
export type ProjectBoardOwnerKind = typeof ProjectBoardOwnerKind.Type;

/** Where a board lives, as its URL names it. */
export const ProjectBoardRef = Schema.Struct({
  host: TrimmedNonEmptyString,
  ownerKind: ProjectBoardOwnerKind,
  owner: TrimmedNonEmptyString,
  number: PositiveInt,
  /** The board view the URL pointed at, if any: `/views/3`. */
  view: Schema.optional(PositiveInt),
});
export type ProjectBoardRef = typeof ProjectBoardRef.Type;

const OWNER = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})$/;

/**
 * `https://github.com/users/<owner>/projects/<n>` or `…/orgs/<owner>/projects/<n>`, optionally
 * followed by `/views/<v>`. Any host, so a GitHub Enterprise board reads the same way. Null for
 * anything else.
 */
export function parseProjectBoardUrl(raw: string): ProjectBoardRef | null {
  let url: URL;
  try {
    url = new URL(raw.trim());
  } catch {
    return null;
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") return null;
  const segments = url.pathname.split("/").filter((segment) => segment.length > 0);
  const [kind, owner, projects, number, views, view] = segments;
  if (kind !== "users" && kind !== "orgs") return null;
  if (owner === undefined || !OWNER.test(owner) || projects !== "projects") return null;
  if (number === undefined || !/^[1-9]\d{0,8}$/.test(number)) return null;
  const viewNumber =
    views === "views" && view !== undefined && /^[1-9]\d{0,8}$/.test(view)
      ? Number(view)
      : undefined;
  if (segments.length > (viewNumber === undefined ? 4 : 6)) return null;
  return {
    host: url.host.toLowerCase(),
    ownerKind: kind === "users" ? "user" : "organization",
    owner,
    number: Number(number),
    ...(viewNumber === undefined ? {} : { view: viewNumber }),
  };
}

/** The board's canonical URL, without a view. */
export function projectBoardUrl(ref: ProjectBoardRef): string {
  return `https://${ref.host}/${ref.ownerKind === "user" ? "users" : "orgs"}/${ref.owner}/projects/${ref.number}`;
}

export const ProjectBoardFieldOption = Schema.Struct({
  id: TrimmedNonEmptyString,
  name: Schema.String,
  /** The host's colour name, `GREEN` or `PURPLE` on GitHub. */
  color: Schema.NullOr(Schema.String),
  description: Schema.String,
});
export type ProjectBoardFieldOption = typeof ProjectBoardFieldOption.Type;

/** A single-select field, the kind a board groups its items by. */
export const ProjectBoardField = Schema.Struct({
  id: TrimmedNonEmptyString,
  name: Schema.String,
  options: Schema.Array(ProjectBoardFieldOption),
});
export type ProjectBoardField = typeof ProjectBoardField.Type;

export const ProjectBoardViewLayout = Schema.Literals(["board", "table", "roadmap"]);
export type ProjectBoardViewLayout = typeof ProjectBoardViewLayout.Type;

/** One of the views saved on the board, as the host shows it in its tabs. */
export const ProjectBoardView = Schema.Struct({
  number: PositiveInt,
  name: Schema.String,
  layout: ProjectBoardViewLayout,
  /** The view's own filter, in the host's filter syntax; empty for none. */
  filter: Schema.String,
  /** The single-select field the view groups by, if it groups by one. */
  groupFieldId: Schema.NullOr(TrimmedNonEmptyString),
});
export type ProjectBoardView = typeof ProjectBoardView.Type;

export const ProjectBoardItemKind = Schema.Literals(["issue", "pull-request", "draft", "redacted"]);
export type ProjectBoardItemKind = typeof ProjectBoardItemKind.Type;

export const ProjectBoardItemState = Schema.Literals(["open", "closed", "merged", "draft"]);
export type ProjectBoardItemState = typeof ProjectBoardItemState.Type;

export const ProjectBoardItem = Schema.Struct({
  id: TrimmedNonEmptyString,
  kind: ProjectBoardItemKind,
  title: Schema.String,
  number: Schema.NullOr(PositiveInt),
  /** `owner/name` of an issue or pull request; null for a draft. */
  repository: Schema.NullOr(TrimmedNonEmptyString),
  url: Schema.NullOr(TrimmedNonEmptyString),
  state: Schema.NullOr(ProjectBoardItemState),
  /** Why a closed issue was closed, `not-planned` or `completed`. */
  stateReason: Schema.NullOr(Schema.String),
  author: Schema.NullOr(PullRequestActor),
  assignees: Schema.Array(PullRequestActor),
  labels: Schema.Array(PullRequestLabel),
  commentCount: Schema.NullOr(NonNegativeInt),
  updatedAt: IsoDateTime,
  /** The option each single-select field is set to, by field id. */
  values: Schema.Record(Schema.String, Schema.String),
  /**
   * A T3 project whose credentials can open the item: its own repository's project when there
   * is one, else any project on the same host (read-only there). Null when no project can.
   */
  projectId: Schema.NullOr(ProjectId),
});
export type ProjectBoardItem = typeof ProjectBoardItem.Type;

export const ProjectBoardInput = Schema.Struct({
  url: TrimmedNonEmptyString.check(Schema.isMaxLength(500)),
  /** The host's own item filter, `status:Todo label:bug`; a view's filter goes here. */
  filter: Schema.optional(Schema.String.check(Schema.isMaxLength(500))),
  /** Where an earlier read stopped. */
  cursor: Schema.optional(Schema.String.check(Schema.isMaxLength(500))),
});
export type ProjectBoardInput = typeof ProjectBoardInput.Type;

export const ProjectBoard = Schema.Struct({
  ref: ProjectBoardRef,
  title: Schema.String,
  url: TrimmedNonEmptyString,
  shortDescription: Schema.NullOr(Schema.String),
  closed: Schema.Boolean,
  fields: Schema.Array(ProjectBoardField),
  views: Schema.Array(ProjectBoardView),
  items: Schema.Array(ProjectBoardItem),
  /** Items matching the filter on the host, which can be more than `items` holds. */
  totalCount: NonNegativeInt,
  nextCursor: Schema.NullOr(Schema.String),
});
export type ProjectBoard = typeof ProjectBoard.Type;

export const ProjectBoardErrorReason = Schema.Literals([
  "invalid-url",
  "unsupported-host",
  "missing-scope",
  "unauthenticated",
  "not-found",
  "rate-limited",
  "failed",
]);
export type ProjectBoardErrorReason = typeof ProjectBoardErrorReason.Type;

export class ProjectBoardError extends Schema.TaggedError<ProjectBoardError>()(
  "ProjectBoardError",
  {
    reason: ProjectBoardErrorReason,
    detail: TrimmedNonEmptyString,
    /** The OAuth scope the credential lacks, `read:project`, when `reason` is `missing-scope`. */
    requiredScope: Schema.optional(Schema.String),
    retryAt: Schema.optional(Schema.Number),
    cause: Schema.optional(Schema.Defect()),
  },
  { httpApiStatus: 502 },
) {
  [HttpServerRespondable.symbol]() {
    return HttpServerResponse.schemaJson(ProjectBoardError)(this, { status: 502 });
  }

  override get message(): string {
    return `Project board read failed (${this.reason}): ${this.detail}`;
  }
}
