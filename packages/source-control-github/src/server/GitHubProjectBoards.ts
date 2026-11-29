/**
 * GitHub Projects (v2) boards, read through GraphQL. Every Projects field needs the `read:project`
 * scope on a token (or the Projects permission on a GitHub App), which a plain `gh auth login`
 * does not grant, so a refusal for that reason is reported as such rather than as a failure.
 */
import * as Effect from "effect/Effect";
import { GraphQLClient, GraphQLClientError } from "effect/graphql";
import {
  ProjectBoardError,
  projectBoardUrl,
  type ProjectBoardField,
  type ProjectBoardItem,
  type ProjectBoardView,
  type ProjectBoardViewLayout,
} from "@t3tools/contracts";
import type { HostProjectBoard, ProjectBoardApi } from "@t3tools/source-control-core/server/driver";

import * as GitHubCredentials from "./GitHubCredentials.ts";
import * as GitHubGraphQlClient from "./gitHubGraphQlClient.ts";
import * as GitHubRequestPolicy from "./GitHubRequestPolicy.ts";
import {
  ProjectBoardsGraphQLGroup,
  type ProjectBoardHeader,
  type ProjectV2Item,
} from "./projectBoards.graphql.ts";

const PAGE_ROWS = 100;
/** GitHub's own page cap; more pages than this per read and the board is read in parts. */
const MAX_PAGES = 10;

const REQUIRED_SCOPE = "read:project";

const MISSING_SCOPE_DETAIL =
  "Reading GitHub Projects needs the read:project scope. Run `gh auth refresh -s read:project`, or grant the T3 Code GitHub App access to Projects, then refresh.";

const LAYOUT: Record<string, ProjectBoardViewLayout> = {
  BOARD_LAYOUT: "board",
  TABLE_LAYOUT: "table",
  ROADMAP_LAYOUT: "roadmap",
};

type ApiError = GitHubRequestPolicy.GitHubApiError | GraphQLClientError.GraphQLClientError;

function isMissingScope(error: ApiError): boolean {
  if (error._tag === "GitHubApiResponseError") {
    return (
      (error.githubErrorTypes ?? []).includes("INSUFFICIENT_SCOPES") ||
      (error.githubErrors ?? []).some((message) => message.includes(REQUIRED_SCOPE))
    );
  }
  return (
    GraphQLClientError.isGraphQLClientError(error) &&
    error.reason._tag === "ResponseError" &&
    error.reason.errors.some((entry) => entry["type"] === "INSUFFICIENT_SCOPES")
  );
}

function toProjectBoardError(error: ApiError): ProjectBoardError {
  if (isMissingScope(error)) {
    return new ProjectBoardError({
      reason: "missing-scope",
      requiredScope: REQUIRED_SCOPE,
      detail: MISSING_SCOPE_DETAIL,
      cause: error,
    });
  }
  switch (error._tag) {
    case "GitHubCliMissingError":
    case "GitHubNotSignedInError":
    case "GitHubHostDisabledError":
    case "GitHubApiAuthenticationError":
      return new ProjectBoardError({
        reason: "unauthenticated",
        detail: "GitHub authentication is unavailable. Sign in to GitHub and retry.",
        cause: error,
      });
    case "GitHubApiRateLimitError":
    case "SourceControlRateLimitPausedError":
      return new ProjectBoardError({
        reason: "rate-limited",
        detail: "GitHub API rate limit exceeded. Try again shortly.",
        ...("retryAt" in error && error.retryAt !== undefined ? { retryAt: error.retryAt } : {}),
        cause: error,
      });
    case "GitHubApiNotFoundError":
      return notFound(error);
    default:
      return new ProjectBoardError({
        reason: "failed",
        detail: GraphQLClientError.isGraphQLClientError(error)
          ? "GitHub returned an unreadable project board."
          : "The GitHub project board could not be read.",
        cause: error,
      });
  }
}

const notFound = (cause?: unknown) =>
  new ProjectBoardError({
    reason: "not-found",
    detail:
      "GitHub could not find that project board, or this account cannot see it. Check the URL and that the account has access.",
    ...(cause === undefined ? {} : { cause }),
  });

function singleSelectFields(header: ProjectBoardHeader): ReadonlyArray<ProjectBoardField> {
  return (header.fields.nodes ?? []).flatMap((node) =>
    node !== null && node.__typename === "ProjectV2SingleSelectField"
      ? [
          {
            id: node.id,
            name: node.name,
            options: node.options.map((option) => ({
              id: option.id,
              name: option.name,
              color: option.color,
              description: option.description,
            })),
          },
        ]
      : [],
  );
}

function views(
  header: ProjectBoardHeader,
  fieldIds: ReadonlySet<string>,
): ReadonlyArray<ProjectBoardView> {
  return (header.views.nodes ?? []).flatMap((view) => {
    if (view === null) return [];
    const layout = LAYOUT[view.layout] ?? "table";
    // Board columns are its vertical grouping; a table groups into horizontal sections.
    const grouping =
      layout === "board"
        ? [...(view.verticalGroupByFields?.nodes ?? []), ...(view.groupByFields?.nodes ?? [])]
        : [...(view.groupByFields?.nodes ?? []), ...(view.verticalGroupByFields?.nodes ?? [])];
    const group = grouping.find(
      (field) =>
        field !== null &&
        field.__typename === "ProjectV2SingleSelectField" &&
        fieldIds.has(field.id),
    );
    return [
      {
        number: view.number,
        name: view.name,
        layout,
        filter: view.filter ?? "",
        groupFieldId:
          group !== undefined && group !== null && group.__typename === "ProjectV2SingleSelectField"
            ? group.id
            : null,
      },
    ];
  });
}

type ActorNode = { readonly login: string; readonly avatarUrl: string } | null;

const actors = (nodes: ReadonlyArray<ActorNode> | null) =>
  (nodes ?? []).flatMap((node) =>
    node === null || node.login.trim() === ""
      ? []
      : [{ login: node.login, name: null, avatarUrl: node.avatarUrl }],
  );

const labels = (nodes: ReadonlyArray<{ name: string; color: string } | null> | null | undefined) =>
  (nodes ?? []).flatMap((node) =>
    node === null || node.name.trim() === "" ? [] : [{ name: node.name, color: node.color }],
  );

function toItem(item: ProjectV2Item): Omit<ProjectBoardItem, "projectId"> | null {
  if (item.isArchived) return null;
  const values: Record<string, string> = {};
  for (const value of item.fieldValues.nodes ?? []) {
    if (
      value !== null &&
      value.__typename === "ProjectV2ItemFieldSingleSelectValue" &&
      value.optionId !== null &&
      value.field.__typename === "ProjectV2SingleSelectField"
    ) {
      values[value.field.id] = value.optionId;
    }
  }
  const content = item.content;
  const base = {
    id: item.id,
    values,
    updatedAt: item.updatedAt,
  };
  if (content === null) {
    return {
      ...base,
      kind: "redacted",
      title: "Item you cannot see",
      number: null,
      repository: null,
      url: null,
      state: null,
      stateReason: null,
      author: null,
      assignees: [],
      labels: [],
      commentCount: null,
    };
  }
  switch (content.__typename) {
    case "DraftIssue":
      return {
        ...base,
        kind: "draft",
        title: content.title,
        number: null,
        repository: null,
        url: null,
        state: null,
        stateReason: null,
        author: null,
        assignees: actors(content.assignees.nodes),
        labels: [],
        commentCount: null,
        updatedAt: content.updatedAt,
      };
    case "Issue":
      return {
        ...base,
        kind: "issue",
        title: content.title,
        number: content.number,
        repository: content.repository.nameWithOwner,
        url: content.url,
        state: content.state === "OPEN" ? "open" : "closed",
        stateReason: content.stateReason?.toLowerCase().replace("_", "-") ?? null,
        author:
          content.author === null
            ? null
            : { login: content.author.login, name: null, avatarUrl: content.author.avatarUrl },
        assignees: actors(content.assignees.nodes),
        labels: labels(content.labels?.nodes),
        commentCount: content.comments.totalCount,
        updatedAt: content.updatedAt,
      };
    case "PullRequest":
      return {
        ...base,
        kind: "pull-request",
        title: content.title,
        number: content.number,
        repository: content.repository.nameWithOwner,
        url: content.url,
        state:
          content.pullRequestState === "MERGED"
            ? "merged"
            : content.pullRequestState === "CLOSED"
              ? "closed"
              : content.isDraft
                ? "draft"
                : "open",
        stateReason: null,
        author:
          content.author === null
            ? null
            : { login: content.author.login, name: null, avatarUrl: content.author.avatarUrl },
        assignees: actors(content.assignees.nodes),
        labels: labels(content.labels?.nodes),
        commentCount: content.comments.totalCount,
        updatedAt: content.updatedAt,
      };
    default:
      return null;
  }
}

const group = ProjectBoardsGraphQLGroup.middleware(GitHubGraphQlClient.GitHubGraphQlAuth);

export const make = Effect.gen(function* () {
  const client = yield* GraphQLClient.make(group).pipe(Effect.provide(GitHubGraphQlClient.layer));
  const credentials = yield* GitHubCredentials.GitHubCredentials;

  // gh's token is cached for minutes, so after `gh auth refresh -s read:project` a Refresh would
  // still send the old one. Drop it on a scope refusal so the next read asks gh again.
  const forgetUnscopedToken = (host: string) => (error: ProjectBoardError) =>
    error.reason === "missing-scope" ? credentials.invalidate(host) : Effect.void;

  const read: ProjectBoardApi["read"] = Effect.fn("GitHubProjectBoards.read")(function* (input) {
    const { ref } = input;
    const limit = Math.min(Math.max(Math.trunc(input.limit), 1), PAGE_ROWS * MAX_PAGES);
    let cursor: string | null = input.cursor ?? null;
    let header: ProjectBoardHeader | null = null;
    let totalCount = 0;
    const items: Array<Omit<ProjectBoardItem, "projectId">> = [];
    let read = 0;
    do {
      const variables = {
        owner: ref.owner,
        number: ref.number,
        rows: Math.min(PAGE_ROWS, limit - read),
        cursor,
        filter: input.filter,
      };
      const call = GitHubGraphQlClient.call({
        host: ref.host,
        operation: "readProjectBoard",
        // A whole board can be large; allow it past the default answer cap.
        maxResponseBytes: 32 * 1024 * 1024,
      });
      const project =
        ref.ownerKind === "user"
          ? (yield* client
              .UserProjectBoard(variables)
              .pipe(
                call,
                Effect.mapError(toProjectBoardError),
                Effect.tapError(forgetUnscopedToken(ref.host)),
              )).user?.projectV2
          : (yield* client
              .OrganizationProjectBoard(variables)
              .pipe(
                call,
                Effect.mapError(toProjectBoardError),
                Effect.tapError(forgetUnscopedToken(ref.host)),
              )).organization?.projectV2;
      if (project == null) return yield* notFound();
      header ??= project;
      totalCount = project.items.totalCount;
      const nodes = project.items.nodes ?? [];
      read += nodes.length;
      for (const node of nodes) {
        const item = node === null ? null : toItem(node);
        if (item !== null) items.push(item);
      }
      cursor = project.items.pageInfo.hasNextPage ? project.items.pageInfo.endCursor : null;
      if (nodes.length === 0) break;
    } while (cursor !== null && read < limit);

    if (header === null) return yield* notFound();
    const fields = singleSelectFields(header);
    return {
      ref,
      title: header.title,
      url: header.url || projectBoardUrl(ref),
      shortDescription: header.shortDescription,
      closed: header.closed,
      fields,
      views: views(header, new Set(fields.map((field) => field.id))),
      items,
      totalCount,
      nextCursor: cursor,
    } satisfies HostProjectBoard;
  });

  return { read } satisfies ProjectBoardApi;
});
