import { GitCommandError } from "@t3tools/contracts";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

import * as ProcessRunner from "../processRunner.ts";
import { unsetInheritedRepositoryEnv } from "./VcsProcess.ts";
import { PRODUCT_SHORT_NAME } from "@t3tools/brand";

/** The result `wt switch --format json` prints on stdout. */
const WorktrunkSwitchResult = Schema.Struct({
  action: Schema.String,
  branch: Schema.String,
  path: Schema.String,
});
const decodeSwitchResult = Schema.decodeUnknownOption(Schema.fromJsonString(WorktrunkSwitchResult));

export interface WorktrunkSwitchInput {
  /** Any folder of the repository: a worktree, or a bare container root. */
  readonly cwd: string;
  readonly branch: string;
  /** Creates `branch` from this ref; null switches to an existing branch. */
  readonly base: string | null;
}

/**
 * Creates a worktree with Worktrunk, so its `worktree-path` template and hooks apply. Never
 * passes --yes: an unapproved project hook makes `wt` fail with its own instructions, rather
 * than T3 approving commands a repository asked to run.
 */
export const worktrunkSwitch = Effect.fn("worktrunkSwitch")(function* (
  input: WorktrunkSwitchInput,
) {
  const runner = yield* ProcessRunner.ProcessRunner;
  const platform = yield* HostProcess.Platform;
  const operation = "GitVcsDriver.createWorktree.worktrunk";
  // Callers already refuse option-like refs; kept here so wt never reads a ref as a flag.
  if (input.branch.startsWith("-") || input.base?.startsWith("-")) {
    return yield* new GitCommandError({
      operation,
      command: "wt switch",
      cwd: input.cwd,
      detail: "Branch and base names cannot start with '-'.",
    });
  }
  const args = [
    "-C",
    input.cwd,
    "switch",
    ...(input.base === null ? [] : ["--create"]),
    input.branch,
    ...(input.base === null ? [] : [`--base=${input.base}`]),
    "--no-cd",
    "--format",
    "json",
  ];
  const fail = (detail: string, extra: { exitCode?: number; cause?: unknown } = {}) =>
    new GitCommandError({
      operation,
      command: "wt switch",
      cwd: input.cwd,
      argumentCount: args.length,
      detail,
      ...extra,
    });
  const result = yield* runner
    .run({
      command: "wt",
      args,
      env: { ...process.env, ...unsetInheritedRepositoryEnv(process.env, platform) },
      // Worktrunk's own hooks (such as installing dependencies) may take minutes.
      timeout: "30 minutes",
      stdin: "",
    })
    .pipe(
      Effect.mapError((cause) =>
        fail(
          cause._tag === "ProcessSpawnError"
            ? `Worktrunk (wt) is not installed or not on PATH. Install it, or set Worktree manager back to ${PRODUCT_SHORT_NAME} in Settings → Worktrees.`
            : `wt switch failed: ${cause.message}`,
          { cause },
        ),
      ),
    );
  if (result.code !== 0) {
    const stderr = result.stderr.trim().split("\n").slice(-6).join("\n");
    return yield* fail(
      stderr === "" ? "wt switch failed" : stderr,
      typeof result.code === "number" ? { exitCode: result.code } : {},
    );
  }
  const lastLine = result.stdout.trim().split("\n").at(-1) ?? "";
  const parsed = decodeSwitchResult(lastLine);
  if (parsed._tag === "None") {
    return yield* fail(
      "wt switch did not print a JSON result; Worktrunk 0.80 or newer is required.",
    );
  }
  if (parsed.value.action !== "created") {
    return yield* fail(
      `Branch "${input.branch}" already has a worktree at ${parsed.value.path}; Worktrunk did not create a new one.`,
    );
  }
  return parsed.value.path;
});
