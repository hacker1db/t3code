import * as NodeOS from "node:os";

import {
  CommandId,
  ProjectId,
  type OrchestrationV2TurnItem,
  type RunId,
  type ThreadId,
} from "@t3tools/contracts";
import { randomUuidV4 } from "@t3tools/provider-core/server/randomUuid";
import * as KeyedLock from "@t3tools/shared/KeyedLock";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Stream from "effect/Stream";

import * as ServerConfig from "../config.ts";
import { isTerminalRunStatus } from "../orchestration-v2/ThreadManagementService.ts";
import * as ThreadManagementService from "../orchestration-v2/ThreadManagementService.ts";
import * as ProcessRunner from "../processRunner.ts";
import * as ScheduledTaskService from "../scheduledTasks/ScheduledTaskService.ts";
import { forkParked } from "../serverActivation.ts";
import { makeProcessRunnerGit, makeResolveWorktreeContainer } from "../vcs/worktreeContainer.ts";
import * as ProjectService from "./ProjectService.ts";
import * as RepositoryIdentityResolver from "./RepositoryIdentityResolver.ts";

type FileChange = Extract<OrchestrationV2TurnItem, { readonly type: "file_change" }>;

type ProjectPage = Effect.Success<ReturnType<ProjectService.ProjectService["Service"]["listPage"]>>;

const PROJECT_PAGE_SIZE = 200;

/**
 * Moves a thread whose agent edited files only in another Git checkout onto that checkout's
 * project, creating the project when none has it, so the thread's diff shows those edits.
 */
const make = Effect.gen(function* () {
  const threads = yield* ThreadManagementService.ThreadManagementService;
  const projects = yield* ProjectService.ProjectService;
  const scheduledTasks = yield* ScheduledTaskService.ScheduledTaskService;
  const identities = yield* RepositoryIdentityResolver.RepositoryIdentityResolver;
  const config = yield* ServerConfig.ServerConfig;
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const runGit = yield* makeProcessRunnerGit.pipe(Effect.provide(ProcessRunner.layer));
  const resolveContainer = yield* makeResolveWorktreeContainer(runGit);

  const realPath = (target: string) =>
    fileSystem.realPath(target).pipe(Effect.orElseSucceed(() => path.resolve(target)));
  const isInside = (parent: string, child: string) => {
    const relative = path.relative(parent, child);
    return (
      relative === "" ||
      (relative !== ".." && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative))
    );
  };

  const t3Home = yield* realPath(config.baseDir);
  const worktreesDir = yield* realPath(config.worktreesDir);
  const tempDir = yield* realPath(NodeOS.tmpdir());
  // T3's own state and scratch folders are never a project, but its managed worktrees are.
  const isIgnored = (file: string) =>
    isInside(tempDir, file) || (isInside(t3Home, file) && !isInside(worktreesDir, file));

  const toplevel = Effect.fn("ExternalCheckoutAdoption.toplevel")(function* (folder: string) {
    let current = folder;
    // A deleted file's folder can be gone too, so ask from the nearest folder that exists.
    while (!(yield* fileSystem.exists(current).pipe(Effect.orElseSucceed(() => false)))) {
      const parent = path.dirname(current);
      if (parent === current) return null;
      current = parent;
    }
    const output = yield* runGit(current, ["rev-parse", "--show-toplevel"]);
    const root = output?.trim() ?? "";
    return root === "" ? null : yield* realPath(root);
  });

  /** The one checkout outside `own` that holds every edited Git file, if the edits allow one. */
  const soleExternalCheckout = Effect.fn("ExternalCheckoutAdoption.soleExternalCheckout")(
    function* (items: ReadonlyArray<FileChange>, cwd: string, own: string | null) {
      const files = new Set<string>();
      for (const item of items) {
        for (const file of [item.fileName, ...(item.changes ?? []).map((change) => change.path)]) {
          files.add(path.resolve(cwd, file));
        }
      }
      const folders = new Map<string, string | null>();
      const checkouts = new Set<string>();
      for (const file of files) {
        const real = yield* realPath(file);
        if (isIgnored(real)) continue;
        const folder = path.dirname(real);
        const known = folders.get(folder);
        const root = known === undefined ? yield* toplevel(folder) : known;
        folders.set(folder, root);
        if (root === null) continue;
        if (root === own) return undefined;
        checkouts.add(root);
        if (checkouts.size > 1) return undefined;
      }
      const [checkout] = checkouts;
      return checkout === undefined || isIgnored(checkout) ? undefined : checkout;
    },
  );

  const fileChanges = (threadId: ThreadId, runId?: RunId) =>
    threads
      .getThreadRecords(threadId, ["turnItems"], {
        turnItemTypes: ["file_change"],
        ...(runId === undefined ? {} : { turnItemRunIds: [runId] }),
      })
      .pipe(
        Effect.map(({ turnItems }) =>
          turnItems.filter(
            (item): item is FileChange =>
              item.type === "file_change" && item.status === "completed",
          ),
        ),
      );

  /** The project that holds `checkout`: its root, its worktree container, or its repository. */
  const projectFor = Effect.fn("ExternalCheckoutAdoption.projectFor")(function* (checkout: string) {
    const container = yield* resolveContainer(path.dirname(checkout));
    const containerRoot = container?.worktrees.some((worktree) => worktree.path === checkout)
      ? container.root
      : undefined;
    const identity = yield* identities.resolve(checkout);
    let byContainer: ProjectId | undefined;
    let byRepository: ProjectId | undefined;
    let cursor: number | null = 0;
    while (cursor !== null) {
      const page: ProjectPage = yield* projects.listPage({ cursor, limit: PROJECT_PAGE_SIZE });
      for (const project of page.projects) {
        const root = yield* realPath(project.workspaceRoot);
        if (root === checkout) return project.id;
        if (root === containerRoot) byContainer ??= project.id;
        if (
          byRepository === undefined &&
          identity !== null &&
          project.repositoryIdentity?.canonicalKey === identity.canonicalKey
        ) {
          byRepository = project.id;
        }
      }
      cursor = page.nextCursor;
    }
    const existing = byContainer ?? byRepository;
    if (existing !== undefined) return existing;
    // Projects reject a container whose repository is no longer bare, so that one gets its checkout.
    const root =
      containerRoot !== undefined && container?.isBare === true ? containerRoot : checkout;
    const id = yield* randomUuidV4;
    return yield* projects
      .bootstrap({
        commandId: CommandId.make(`server:external-checkout-project:${id}`),
        projectId: ProjectId.make(id),
        title: path.basename(root),
        workspaceRoot: root,
      })
      .pipe(
        Effect.map(({ project }) => project.id),
        Effect.catchTags({
          ProjectConflictError: (conflict) => Effect.succeed(conflict.conflictingProjectId),
        }),
      );
  });

  // Each thread moves onto a checkout at most once per server run.
  const attempted = new Set<string>();

  const adopt = Effect.fn("ExternalCheckoutAdoption.adopt")(function* (
    threadId: ThreadId,
    runId: RunId,
  ) {
    const shell = yield* threads.getThreadShell(threadId);
    if (shell === null || shell.archivedAt !== null || shell.lineage.sideChat === true) return;
    // Below full access the workspace bounds which edits run unasked, so moving it would widen that.
    if (shell.runtimeMode !== "full-access") return;
    const cwd =
      shell.worktreePath ??
      Option.getOrUndefined(yield* projects.getById(shell.projectId))?.workspaceRoot;
    if (cwd === undefined) return;
    const runChanges = yield* fileChanges(threadId, runId);
    if (runChanges.length === 0) return;
    const own =
      (yield* toplevel(cwd)) ??
      (yield* resolveContainer(cwd).pipe(Effect.map((container) => container?.checkout ?? null)));
    const checkout = yield* soleExternalCheckout(runChanges, cwd, own);
    if (checkout === undefined) return;
    const key = `${threadId}\0${checkout}`;
    if (attempted.has(key)) return;
    // Every edit the thread ever made must be there too, so a thread never moves back and forth.
    if ((yield* soleExternalCheckout(yield* fileChanges(threadId), cwd, own)) !== checkout) return;

    const projectId = yield* projectFor(checkout);
    const branch = yield* runGit(checkout, ["symbolic-ref", "--quiet", "--short", "HEAD"]).pipe(
      Effect.map((output) => output?.trim() || null),
    );
    if (projectId !== shell.projectId) {
      yield* scheduledTasks.moveThreadTasks({ threadIds: [threadId], projectId });
    }
    yield* threads.dispatch({
      type: "thread.project.adopt-folder",
      commandId: CommandId.make(`server:external-checkout:${threadId}:${runId}`),
      threadId,
      projectId,
      checkout: { worktreePath: checkout, branch },
    });
    attempted.add(key);
    yield* Effect.logInfo("Moved thread onto the checkout its agent edited", {
      threadId,
      projectId,
      checkout,
    });
  });

  return { adopt };
});

export const layer = Layer.effectDiscard(
  Effect.gen(function* () {
    const threads = yield* ThreadManagementService.ThreadManagementService;
    const { adopt } = yield* make;
    const threadLocks = yield* KeyedLock.makeRunner<ThreadId>();
    const handledRuns = new Set<RunId>();
    yield* forkParked(
      Stream.runForEach(threads.streamDomainEvents, (event) => {
        if (
          event.type !== "run.updated" ||
          !isTerminalRunStatus(event.payload.status) ||
          event.payload.status === "rolled_back" ||
          handledRuns.has(event.payload.id)
        ) {
          return Effect.void;
        }
        handledRuns.add(event.payload.id);
        const { threadId } = event;
        return threadLocks.run(
          threadId,
          adopt(threadId, event.payload.id).pipe(
            Effect.catchCause((cause) =>
              Effect.logWarning("Could not move thread onto the checkout its agent edited", {
                threadId,
                cause,
              }),
            ),
          ),
        );
      }).pipe(
        Effect.catchCause((cause) =>
          Effect.logWarning("External checkout adoption stream failed", { cause }),
        ),
      ),
    );
  }),
);
