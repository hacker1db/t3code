import {
  CommandId,
  type OrchestrationV2AppThread,
  type ThreadPullRequestLink,
} from "@t3tools/contracts";
import * as Cause from "effect/Cause";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Queue from "effect/Queue";
import type * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";

import * as GitManager from "../git/GitManager.ts";
import { forkParked } from "../serverActivation.ts";
import {
  normalizeThreadPullRequestKey,
  threadPullRequestKeyOf,
  threadPullRequestKeysEqual,
  visibleThreadPullRequests,
} from "../sourceControl/threadPullRequests.ts";
import * as Orchestrator from "./Orchestrator.ts";
import * as ProjectStore from "./ProjectStore.ts";

/**
 * Branch-chained ("derived") stacks: a newly linked pull request brings its other layers into
 * the thread, and a layer that merges has the layers built on it retargeted to its base.
 */
export class PullRequestStackReactor extends Context.Service<
  PullRequestStackReactor,
  { readonly start: () => Effect.Effect<void, never, Scope.Scope> }
>()("t3/orchestration-v2/PullRequestStackReactor") {}

interface StackJob {
  readonly kind: "link-layers" | "restack";
  readonly thread: OrchestrationV2AppThread;
  readonly link: ThreadPullRequestLink;
  readonly headBranch: string;
}

const jobKey = (job: StackJob) =>
  `${job.kind}:${job.thread.id}:${threadPullRequestKeyOf(job.link)}`;

/** @public */
export const make = Effect.gen(function* () {
  const engine = yield* Orchestrator.OrchestratorV2;
  const projects = yield* ProjectStore.ProjectStoreV2;
  const git = yield* GitManager.GitManager;
  const random = yield* SecureRandom.SecureRandom;
  const bootedAt = yield* Clock.currentTimeMillis;
  // Last state seen per thread link; a merge only counts when this server saw the link open.
  const states = new Map<string, string>();
  const queued = new Set<string>();

  const cwdOf = (thread: OrchestrationV2AppThread) =>
    projects.getShell(thread.projectId).pipe(
      Effect.map((shell) => Option.getOrNull(shell)?.workspaceRoot ?? thread.worktreePath),
      Effect.orElseSucceed(() => thread.worktreePath),
    );

  const linkLayers = Effect.fn("PullRequestStackReactor.linkLayers")(function* (
    job: StackJob,
    cwd: string,
  ) {
    const layers = yield* git.pullRequestStack({ cwd, branch: job.headBranch });
    const host = normalizeThreadPullRequestKey(job.link).host;
    for (const layer of layers) {
      const key = { host, repository: job.link.repository, number: layer.number };
      // Tombstones count as present: a dismissed layer is never re-added.
      if (
        (job.thread.pullRequests ?? []).some((existing) =>
          threadPullRequestKeysEqual(existing, key),
        )
      )
        continue;
      yield* engine.dispatch({
        type: "thread.pull-request.link",
        commandId: CommandId.make(
          `server:pr-derived-stack-link:${job.thread.id}:${yield* random.uuidV4()}`,
        ),
        threadId: job.thread.id,
        ...key,
        url: layer.url,
        source: "stack",
      });
    }
  });

  const restack = Effect.fn("PullRequestStackReactor.restack")(function* (
    job: StackJob,
    cwd: string,
  ) {
    const result = yield* git.syncPullRequestStack({ cwd, branch: job.headBranch });
    if (result.retargeted.length > 0 || result.rebaseNeeded.length > 0) {
      yield* Effect.logInfo("restacked pull requests after a merge", {
        threadId: job.thread.id,
        merged: job.link.number,
        retargeted: result.retargeted.map((entry) => entry.number),
        rebaseNeeded: result.rebaseNeeded.map((entry) => entry.number),
      });
    }
  });

  const run = Effect.fn("PullRequestStackReactor.run")(
    function* (job: StackJob) {
      const cwd = yield* cwdOf(job.thread);
      if (cwd === null) return;
      if (job.kind === "link-layers") yield* linkLayers(job, cwd);
      else yield* restack(job, cwd);
    },
    (effect, job) =>
      effect.pipe(
        Effect.catchCauseIf(
          (cause) => !Cause.hasInterruptsOnly(cause),
          (cause) =>
            Effect.logWarning("pull request stack update skipped", {
              kind: job.kind,
              threadId: job.thread.id,
              cause: Cause.pretty(cause),
            }),
        ),
        Effect.ensuring(Effect.sync(() => queued.delete(jobKey(job)))),
      ),
  );

  const jobsOf = (thread: OrchestrationV2AppThread): Array<StackJob> => {
    const jobs: Array<StackJob> = [];
    for (const link of visibleThreadPullRequests(thread.pullRequests ?? [])) {
      const snapshot = link.snapshot;
      if (snapshot === null) continue;
      const key = `${thread.id}:${threadPullRequestKeyOf(link)}`;
      const previous = states.get(key);
      states.set(key, snapshot.state);
      if (previous === "open" && snapshot.state === "merged") {
        jobs.push({ kind: "restack", thread, link, headBranch: snapshot.headBranch });
      } else if (
        previous === undefined &&
        thread.settledOverride !== "settled" &&
        thread.settledAt === null &&
        snapshot.state === "open" &&
        link.source !== "stack" &&
        Date.parse(link.linkedAt) >= bootedAt
      ) {
        jobs.push({ kind: "link-layers", thread, link, headBranch: snapshot.headBranch });
      }
    }
    return jobs;
  };

  const start: PullRequestStackReactor["Service"]["start"] = Effect.fn(
    "PullRequestStackReactor.start",
  )(function* () {
    const jobs = yield* Queue.unbounded<StackJob>();
    yield* forkParked(
      Stream.runForEach(engine.streamDomainEvents, (event) => {
        if (event.type !== "thread.pull-request-synced") return Effect.void;
        return Effect.forEach(
          jobsOf(event.payload),
          (job) => {
            const dedupe = jobKey(job);
            if (queued.has(dedupe)) return Effect.void;
            queued.add(dedupe);
            return Queue.offer(jobs, job);
          },
          { discard: true },
        );
      }).pipe(
        Effect.catchCause((cause) =>
          Effect.logWarning("pull request stack event stream failed", {
            cause: Cause.pretty(cause),
          }),
        ),
      ),
    );
    // One at a time: each job reads several pull requests from the host.
    yield* forkParked(Effect.forever(Queue.take(jobs).pipe(Effect.flatMap(run))));
  });

  return { start } satisfies PullRequestStackReactor["Service"];
});

export const layer = Layer.effect(PullRequestStackReactor, make);
