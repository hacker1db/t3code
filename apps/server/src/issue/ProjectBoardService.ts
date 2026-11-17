// GitHub Projects boards, read-only. The board is the host's; each issue or pull request on it is
// matched to a T3 project that can open it, so a press on a row opens the same detail panel the
// Issues and Pull requests pages do.
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import {
  IssueTrackerKind,
  ProjectBoardError,
  parseProjectBoardUrl,
  type ProjectBoard,
  type ProjectBoardInput,
  type ProjectId,
} from "@t3tools/contracts";
import * as SourceControlRateLimit from "@t3tools/source-control-core/server/SourceControlRateLimit";

import * as BuiltInDrivers from "../sourceControl/builtInDrivers.ts";
import * as IssueService from "./IssueService.ts";

/** A whole board in one read for most boards; a larger one carries on from `nextCursor`. */
const ITEMS_PER_READ = 500;

export class ProjectBoardService extends Context.Service<
  ProjectBoardService,
  {
    readonly read: (input: ProjectBoardInput) => Effect.Effect<ProjectBoard, ProjectBoardError>;
  }
>()("t3/issue/ProjectBoardService") {}

const make = Effect.gen(function* () {
  const drivers = yield* BuiltInDrivers.SourceControlDrivers;
  const issues = yield* IssueService.IssueService;
  const github = drivers.find((entry) => entry.driver.kind === "github")?.instance.projectBoards;

  const read: ProjectBoardService["Service"]["read"] = Effect.fn("ProjectBoardService.read")(
    function* (input) {
      const ref = parseProjectBoardUrl(input.url);
      if (ref === null) {
        return yield* new ProjectBoardError({
          reason: "invalid-url",
          detail:
            "That is not a GitHub project URL. Use one like https://github.com/users/<owner>/projects/<number> or https://github.com/orgs/<owner>/projects/<number>.",
        });
      }
      if (github === undefined) {
        return yield* new ProjectBoardError({
          reason: "unsupported-host",
          detail: "This server cannot read GitHub project boards.",
        });
      }
      const board = yield* github
        .read({
          ref,
          filter: input.filter?.trim() ?? "",
          cursor: input.cursor,
          limit: ITEMS_PER_READ,
        })
        .pipe(Effect.provideService(SourceControlRateLimit.Interactive, true));

      // Which project serves each repository: its own, else any on the host, read-only there.
      const lenders = yield* issues
        .projectsOnHost(IssueTrackerKind.make("github"), ref.host)
        .pipe(Effect.orElseSucceed(() => []));
      const byScope = new Map<string, ProjectId>();
      for (const lender of lenders) {
        const key = lender.scope.toLowerCase();
        if (!byScope.has(key)) byScope.set(key, lender.projectId);
      }
      const fallback = lenders[0]?.projectId ?? null;
      return {
        ...board,
        items: board.items.map((item) => ({
          ...item,
          projectId:
            item.repository === null
              ? null
              : (byScope.get(item.repository.toLowerCase()) ?? fallback),
        })),
      };
    },
  );

  return ProjectBoardService.of({ read });
});

export const layer = Layer.effect(ProjectBoardService, make).pipe(
  Layer.provide(BuiltInDrivers.layer),
);
