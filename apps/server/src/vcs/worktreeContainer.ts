import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Cache from "effect/Cache";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";

import * as ProcessRunner from "../processRunner.ts";
import { explicitBareRepositoryEnv, unsetInheritedRepositoryEnv } from "./VcsProcess.ts";

/** Runs Git in `cwd` and returns stdout, or null when it fails for any reason. */
export type RunGitStdout = (
  cwd: string,
  args: ReadonlyArray<string>,
) => Effect.Effect<string | null>;

export const WORKTREE_CONTAINER_INIT_DETAIL =
  "This folder holds a repository's worktrees. Initializing Git here would make it a checkout and show its worktrees as untracked files.";

/** A {@link RunGitStdout} for services that do not hold a Git driver. */
export const makeProcessRunnerGit = Effect.gen(function* () {
  const processRunner = yield* ProcessRunner.ProcessRunner;
  const platform = yield* HostProcess.Platform;
  const env = {
    ...unsetInheritedRepositoryEnv(process.env, platform),
    ...explicitBareRepositoryEnv(process.env, platform),
  };
  const runGit: RunGitStdout = (cwd, args) =>
    processRunner
      .run({ command: "git", args: ["-C", cwd, ...args], env, timeoutBehavior: "timedOutResult" })
      .pipe(
        Effect.map((result) => (result.code === 0 && !result.timedOut ? result.stdout : null)),
        Effect.orElseSucceed(() => null),
      );
  return runGit;
});

export interface ContainerWorktree {
  readonly path: string;
  readonly branch: string | null;
}

/**
 * A folder that only holds a repository's metadata (such as `.bare/`, named by a `.git` gitfile)
 * and linked worktrees as its children. Git cannot run work-tree commands there, so they run in
 * `checkout`, the worktree that stands in for the folder.
 */
export interface WorktreeContainer {
  readonly root: string;
  /** False once `core.bare` was cleared, as Initialize Git used to do; siblings then look untracked. */
  readonly isBare: boolean;
  readonly defaultBranch: string | null;
  readonly worktrees: ReadonlyArray<ContainerWorktree>;
  readonly checkout: string;
}

const parseGitfileTarget = (contents: string): string | undefined => {
  const firstLine = contents.split(/\r?\n/u, 1)[0] ?? "";
  if (!firstLine.startsWith("gitdir:")) return undefined;
  const target = firstLine.slice("gitdir:".length).trim();
  return target === "" ? undefined : target;
};

const parseWorktreeRecords = (stdout: string) =>
  stdout
    .split("\0\0")
    .map((record) => record.split("\0").filter((field) => field !== ""))
    .filter((fields) => fields.length > 0)
    .map((fields) => ({
      path: fields.find((field) => field.startsWith("worktree "))?.slice("worktree ".length),
      branch:
        fields
          .find((field) => field.startsWith("branch refs/heads/"))
          ?.slice("branch refs/heads/".length) ?? null,
      bare: fields.includes("bare"),
      prunable: fields.some((field) => field.startsWith("prunable")),
    }));

const branchFromSymbolicRef = (ref: string | null) => {
  const value = ref?.trim() ?? "";
  for (const prefix of ["refs/remotes/origin/", "refs/heads/"]) {
    if (value.startsWith(prefix) && value.length > prefix.length) return value.slice(prefix.length);
  }
  return null;
};

/** The sibling folder name worktree tools such as Worktrunk give a branch. */
export const containerFolderName = (branch: string) => branch.replaceAll("/", "-");

/**
 * Prefers the worktree on the default branch, then the folder named after it, then `main` or
 * `master`, then the first worktree Git lists.
 */
export const pickContainerCheckout = (
  worktrees: ReadonlyArray<ContainerWorktree>,
  defaultBranch: string | null,
  basename: (path: string) => string,
): ContainerWorktree | undefined => {
  const conventional = new Set(["main", "master"]);
  const onDefault =
    defaultBranch === null
      ? undefined
      : (worktrees.find((worktree) => worktree.branch === defaultBranch) ??
        worktrees.find(
          (worktree) => basename(worktree.path) === containerFolderName(defaultBranch),
        ));
  return (
    onDefault ??
    worktrees.find((worktree) => worktree.branch !== null && conventional.has(worktree.branch)) ??
    worktrees.find((worktree) => conventional.has(basename(worktree.path))) ??
    worktrees[0]
  );
};

/**
 * Resolves a folder that only holds a repository's metadata and worktrees: its `.git` file points
 * at metadata inside it, a linked worktree lives inside it, and either the repository is bare or
 * it has commits but no index. A checkout whose tracked files are all deleted keeps its index, and
 * a fresh one has no commit. Anything this cannot establish answers null.
 */
export const makeResolveWorktreeContainer = Effect.fn("makeResolveWorktreeContainer")(function* (
  runGit: RunGitStdout,
) {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;

  const realPath = (target: string) => fileSystem.realPath(target).pipe(Effect.option);
  const isInside = (parent: string, child: string) => {
    const relative = path.relative(parent, child);
    return (
      relative !== "" &&
      relative !== ".." &&
      !relative.startsWith(`..${path.sep}`) &&
      !path.isAbsolute(relative)
    );
  };

  return Effect.fn("WorktreeContainer.resolve")(function* (workspaceRoot: string) {
    // A `.git` directory is an ordinary checkout, so only a gitfile costs any Git process.
    const gitfileTarget = yield* fileSystem.readFileString(path.join(workspaceRoot, ".git")).pipe(
      Effect.map(parseGitfileTarget),
      Effect.orElseSucceed(() => undefined),
    );
    if (gitfileTarget === undefined) return null;
    const root = yield* realPath(workspaceRoot);
    const gitDir = yield* realPath(path.resolve(workspaceRoot, gitfileTarget));
    if (root._tag === "None" || gitDir._tag === "None") return null;
    if (!isInside(root.value, gitDir.value)) return null;

    const git = (args: ReadonlyArray<string>) => runGit(workspaceRoot, args);

    const isBareOutput = yield* git(["rev-parse", "--is-bare-repository"]);
    if (isBareOutput === null) return null;
    const isBare = isBareOutput.trim() === "true";
    if (!isBare) {
      const hasCommit = yield* git(["rev-parse", "--quiet", "--verify", "HEAD^{commit}"]);
      if (hasCommit === null) return null;
      const hasIndex = yield* fileSystem
        .exists(path.join(gitDir.value, "index"))
        .pipe(Effect.orElseSucceed(() => true));
      if (hasIndex) return null;
    }

    // Pre-2.36 Git rejects worktree list -z; normalize its line output to NUL records.
    const worktreeList =
      (yield* git(["worktree", "list", "--porcelain", "-z"])) ??
      (yield* git(["worktree", "list", "--porcelain"]))?.replaceAll("\n", "\0") ??
      null;
    if (worktreeList === null) return null;
    const worktrees: Array<ContainerWorktree> = [];
    // The first record is the main worktree: the metadata directory, or the folder itself.
    for (const record of parseWorktreeRecords(worktreeList).slice(1)) {
      if (record.path === undefined || record.bare || record.prunable) continue;
      const worktree = yield* realPath(record.path);
      if (worktree._tag === "Some" && isInside(root.value, worktree.value)) {
        worktrees.push({ path: worktree.value, branch: record.branch });
      }
    }

    // A bare clone has no remote-tracking refs; its HEAD names the remote's default branch.
    const originHead = yield* git(["symbolic-ref", "--quiet", "refs/remotes/origin/HEAD"]);
    const defaultBranch = branchFromSymbolicRef(
      originHead ?? (yield* git(["symbolic-ref", "--quiet", "HEAD"])),
    );
    const checkout = pickContainerCheckout(worktrees, defaultBranch, path.basename);
    if (checkout === undefined) return null;
    return {
      root: root.value,
      isBare,
      defaultBranch,
      worktrees,
      checkout: checkout.path,
    } satisfies WorktreeContainer;
  });
});

const CONTAINER_CACHE_TTL = Duration.seconds(10);
const CONTAINER_CACHE_CAPACITY = 512;

/**
 * Maps a worktree container to the worktree that answers its work-tree commands and leaves any
 * other folder as it is. Runs before each Git operation, so found containers are cached briefly.
 */
export const makeContainerCheckouts = Effect.fn("makeContainerCheckouts")(function* (
  runGit: RunGitStdout,
) {
  const path = yield* Path.Path;
  const resolve = yield* makeResolveWorktreeContainer(runGit);
  // Only containers are kept; most other folders are settled by reading `.git` alone.
  const cache = yield* Cache.makeWith(resolve, {
    capacity: CONTAINER_CACHE_CAPACITY,
    timeToLive: Exit.match({
      onSuccess: (container) => (container === null ? Duration.zero : CONTAINER_CACHE_TTL),
      onFailure: () => Duration.zero,
    }),
  });
  const container = (cwd: string) => Cache.get(cache, path.normalize(path.resolve(cwd)));
  const checkout = (cwd: string) =>
    container(cwd).pipe(Effect.map((resolved) => resolved?.checkout ?? cwd));
  return {
    container,
    checkout,
    /** Runs `f` with the container's checkout in place of `cwd`. */
    viaCheckout:
      <Args extends ReadonlyArray<unknown>, A, E, R>(
        f: (cwd: string, ...rest: Args) => Effect.Effect<A, E, R>,
      ) =>
      (cwd: string, ...rest: Args) =>
        Effect.flatMap(checkout(cwd), (resolved) => f(resolved, ...rest)),
    /** Runs `f` with the container's checkout in place of `input.cwd`. */
    inputViaCheckout:
      <I extends { readonly cwd: string }, Args extends ReadonlyArray<unknown>, A, E, R>(
        f: (input: I, ...rest: Args) => Effect.Effect<A, E, R>,
      ) =>
      (input: I, ...rest: Args) =>
        Effect.flatMap(checkout(input.cwd), (cwd) =>
          f(cwd === input.cwd ? input : { ...input, cwd }, ...rest),
        ),
  };
});
