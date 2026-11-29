import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Sink from "effect/Sink";
import * as Stream from "effect/Stream";
import { ChildProcess, ChildProcessSpawner } from "effect/process";

import * as ProcessRunner from "../processRunner.ts";
import {
  makeProcessRunnerGit,
  makeResolveWorktreeContainer,
  pickContainerCheckout,
} from "./worktreeContainer.ts";

const git = Effect.fn("worktreeContainerTest.git")(function* (
  cwd: string,
  ...args: ReadonlyArray<string>
) {
  const processRunner = yield* ProcessRunner.ProcessRunner;
  return yield* processRunner.run({
    command: "git",
    args: ["-C", cwd, "-c", "user.email=t@t", "-c", "user.name=t", ...args],
  });
});

describe("pickContainerCheckout", () => {
  const basename = (path: string) => path.split("/").at(-1) ?? path;
  it.each([
    {
      name: "the worktree on the default branch",
      worktrees: [
        { path: "/r/feature", branch: "feature" },
        { path: "/r/trunk", branch: "develop" },
      ],
      defaultBranch: "develop",
      expected: "/r/trunk",
    },
    {
      name: "the folder named after the default branch when another branch is checked out there",
      worktrees: [
        { path: "/r/feat-x", branch: "feat/x" },
        { path: "/r/main", branch: "feat/personal" },
      ],
      defaultBranch: "main",
      expected: "/r/main",
    },
    {
      name: "a main or master folder without a known default branch",
      worktrees: [
        { path: "/r/feature", branch: "feature" },
        { path: "/r/master", branch: null },
      ],
      defaultBranch: null,
      expected: "/r/master",
    },
    {
      name: "the first worktree otherwise",
      worktrees: [
        { path: "/r/b", branch: "b" },
        { path: "/r/a", branch: "a" },
      ],
      defaultBranch: "trunk",
      expected: "/r/b",
    },
  ])("picks $name", ({ worktrees, defaultBranch, expected }) => {
    assert.equal(pickContainerCheckout(worktrees, defaultBranch, basename)?.path, expected);
  });
});

it.layer(ProcessRunner.layer.pipe(Layer.provideMerge(NodeServices.layer)))(
  "resolveWorktreeContainer",
  (it) => {
    it.effect("resolves only a folder of worktrees around metadata that is no checkout", () =>
      Effect.gen(function* () {
        const fileSystem = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const resolve = yield* makeProcessRunnerGit.pipe(
          Effect.flatMap(makeResolveWorktreeContainer),
        );
        const isWorktreeContainer = (root: string) =>
          resolve(root).pipe(Effect.map((container) => container !== null));
        const fixture = yield* fileSystem.makeTempDirectoryScoped({ prefix: "t3-container-test-" });

        const source = path.join(fixture, "source");
        yield* fileSystem.makeDirectory(source);
        yield* git(source, "init", "-b", "develop");
        yield* fileSystem.writeFileString(path.join(source, "README.md"), "readme\n");
        yield* git(source, "add", "README.md");
        yield* git(source, "commit", "-m", "init");
        yield* git(source, "branch", "feature");

        const makeContainer = Effect.fn(function* (
          name: string,
          coreBare: boolean,
          metadata = ".bare",
        ) {
          const root = path.join(fixture, name);
          yield* fileSystem.makeDirectory(root);
          yield* git(fixture, "clone", "--bare", source, path.join(root, metadata));
          yield* fileSystem.writeFileString(path.join(root, ".git"), `gitdir: ./${metadata}\n`);
          yield* git(root, "worktree", "add", "feature", "feature");
          yield* git(root, "worktree", "add", "develop", "develop");
          yield* git(root, "config", "core.bare", String(coreBare));
          return root;
        });
        const makeSeparateGitDirCheckout = Effect.fn(function* (name: string) {
          const root = path.join(fixture, name);
          yield* fileSystem.makeDirectory(root);
          yield* git(root, "init", "-b", "develop", "--separate-git-dir", ".metadata", ".");
          return root;
        });

        // The issue's steps leave core.bare set; Initialize Git used to clear it.
        const bare = yield* makeContainer("bare", true);
        const resolved = yield* resolve(bare);
        const physicalBare = yield* fileSystem.realPath(bare);
        assert.deepStrictEqual(resolved, {
          root: physicalBare,
          isBare: true,
          defaultBranch: "develop",
          worktrees: [
            { path: path.join(physicalBare, "develop"), branch: "develop" },
            { path: path.join(physicalBare, "feature"), branch: "feature" },
          ],
          checkout: path.join(physicalBare, "develop"),
          fromMetadataDir: false,
        });
        assert.isFalse(yield* isWorktreeContainer(path.join(bare, "develop")), "its worktree");
        // Repository identity names the metadata directory as the root; it stands for the container.
        assert.deepStrictEqual(yield* resolve(path.join(bare, ".bare")), {
          ...resolved,
          fromMetadataDir: true,
        });

        const container = yield* makeContainer("container", false);
        assert.isFalse((yield* resolve(container))?.isBare ?? true, "core.bare cleared");
        const spaced = yield* makeContainer("spaced", false, ".bare\u00a0");
        assert.isTrue(
          yield* isWorktreeContainer(spaced),
          "container with whitespace in metadata path",
        );
        assert.isFalse(
          yield* isWorktreeContainer(path.join(spaced, "develop")),
          "its spaced worktree",
        );

        const linked = path.join(fixture, "link");
        yield* fileSystem.symlink(container, linked);
        assert.isTrue(yield* isWorktreeContainer(linked), "container through a symlink");

        // Git allows an orphan worktree before the first commit: no index, yet a valid checkout.
        const fresh = yield* makeSeparateGitDirCheckout("fresh");
        yield* git(fresh, "worktree", "add", "--orphan", "-b", "feature", "../fresh-feature");
        assert.isFalse(yield* isWorktreeContainer(fresh), "fresh checkout with an orphan worktree");

        const checkout = yield* makeSeparateGitDirCheckout("checkout");
        yield* fileSystem.writeFileString(path.join(checkout, "README.md"), "readme\n");
        yield* git(checkout, "add", "README.md");
        yield* git(checkout, "commit", "-m", "init");
        yield* git(checkout, "worktree", "add", "worktrees/feature", "-b", "feature");
        assert.isFalse(yield* isWorktreeContainer(checkout), "checkout with a nested worktree");
        assert.isFalse(
          yield* isWorktreeContainer(path.join(checkout, ".metadata")),
          "a checkout's separate Git directory",
        );

        const outside = path.join(fixture, "outside");
        yield* git(
          fixture,
          "clone",
          "--no-checkout",
          "--separate-git-dir",
          path.join(outside, ".metadata"),
          source,
          outside,
        );
        yield* git(outside, "worktree", "add", "../outside-feature", "-b", "other");
        assert.isFalse(yield* isWorktreeContainer(outside), "worktrees outside the folder");
      }),
    );
    it.effect("finds a container with Git that rejects worktree list -z", () =>
      Effect.gen(function* () {
        const fileSystem = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const delegate = yield* ChildProcessSpawner.ChildProcessSpawner;
        // Git before 2.36 has no `worktree list -z` and exits with a usage error.
        const oldGitSpawner = ChildProcessSpawner.make((command) =>
          Effect.gen(function* () {
            if (!ChildProcess.isStandardCommand(command)) {
              return yield* Effect.die("expected a standard Git command");
            }
            if (command.args.includes("worktree") && command.args.includes("-z")) {
              return ChildProcessSpawner.makeHandle({
                pid: ChildProcessSpawner.ProcessId(1),
                exitCode: Effect.succeed(ChildProcessSpawner.ExitCode(129)),
                isRunning: Effect.succeed(false),
                kill: () => Effect.void,
                unref: Effect.succeed(Effect.void),
                stdin: Sink.drain,
                stdout: Stream.empty,
                stderr: Stream.encodeText(Stream.make("error: unknown switch `z'")),
                all: Stream.empty,
                getInputFd: () => Sink.drain,
                getOutputFd: () => Stream.empty,
              });
            }
            return yield* delegate.spawn(command);
          }),
        );
        const resolve = yield* makeProcessRunnerGit.pipe(
          Effect.flatMap(makeResolveWorktreeContainer),
          Effect.provideServiceEffect(
            ProcessRunner.ProcessRunner,
            ProcessRunner.make().pipe(
              Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, oldGitSpawner),
            ),
          ),
        );
        const isWorktreeContainer = (root: string) =>
          resolve(root).pipe(Effect.map((container) => container !== null));
        const fixture = yield* fileSystem.makeTempDirectoryScoped({ prefix: "t3-container-test-" });
        const source = path.join(fixture, "source");
        yield* fileSystem.makeDirectory(source);
        yield* git(source, "init", "-b", "develop");
        yield* fileSystem.writeFileString(path.join(source, "README.md"), "readme\n");
        yield* git(source, "add", "README.md");
        yield* git(source, "commit", "-m", "init");
        const root = path.join(fixture, "container");
        yield* fileSystem.makeDirectory(root);
        yield* git(fixture, "clone", "--bare", source, path.join(root, ".bare"));
        yield* fileSystem.writeFileString(path.join(root, ".git"), "gitdir: ./.bare\n");
        yield* git(root, "worktree", "add", "develop", "develop");

        assert.isTrue(yield* isWorktreeContainer(root));
      }),
    );
  },
);
