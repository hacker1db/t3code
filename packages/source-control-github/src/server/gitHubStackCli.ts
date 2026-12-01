import {
  NativeStackCliError,
  type NativeStackApi,
  type NativeStackCliFailure,
  type NativeStackRepositorySupport,
  type NativeStackTarget,
} from "@t3tools/source-control-core/server/NativeStacks";
import * as SourceControlHost from "@t3tools/source-control-core/server/SourceControlHost";
import * as Effect from "effect/Effect";
import * as Redacted from "effect/Redacted";
import * as Result from "effect/Result";

import * as GitHubCredentials from "./GitHubCredentials.ts";
import * as GitHubRest from "./GitHubRest.ts";
import { makeGhProcess } from "./gitHubCliProcess.ts";
import { decodePullRequestStacksJson } from "./gitHubPullRequestJson.ts";

const GH_STACK_TOOL = "gh stack";

const TIMEOUT_MS = {
  detect: 10_000,
  link: 120_000,
  unstack: 60_000,
} as const;

/** gh-stack's typed exit codes (cmd/utils.go). */
const EXIT_NOT_IN_STACK = 2;
const EXIT_CONFLICT = 3;
const EXIT_STACKS_UNAVAILABLE = 9;

type Run = SourceControlHost.SourceControlHost["Service"]["process"]["run"];

export interface GhStackCliDeps {
  readonly run: Run;
  /** The token of the account `host` routes to; null leaves gh to its own login. */
  readonly token: (host: string) => Effect.Effect<string | null>;
  readonly repositorySupport: (
    host: string,
    repository: string,
  ) => Effect.Effect<NativeStackRepositorySupport>;
  readonly stackNumberOf: (
    host: string,
    repository: string,
    number: number,
  ) => Effect.Effect<number | null>;
}

export function parseGhStackVersion(stdout: string): string | null {
  return /\bversion\s+v?(\d+\.\d+\.\d+[^\s]*)/iu.exec(stdout)?.[1] ?? null;
}

const isGitHubDotCom = (host: string) => host.trim().toLowerCase() === "github.com";

/**
 * gh-stack resolves its repository from `GH_REPO` and its token from gh's variables, so the
 * account and repository travel in the environment, never in argv.
 */
export function ghStackEnv(
  target: Pick<NativeStackTarget, "host" | "repository">,
  token: string | null,
): Record<string, string> {
  const host = target.host.trim().toLowerCase();
  const env: Record<string, string> = {
    GH_PROMPT_DISABLED: "1",
    GH_DEBUG: "",
    GH_STACK_HYPERLINKS: "0",
    NO_COLOR: "1",
    GH_REPO: `${host}/${target.repository}`,
  };
  if (token === null) return env;
  if (isGitHubDotCom(host)) return { ...env, GH_TOKEN: token };
  return { ...env, GH_HOST: host, GH_ENTERPRISE_TOKEN: token };
}

export function ghStackLinkArgs(input: {
  readonly pullRequests: ReadonlyArray<{ readonly url: string }>;
  readonly base?: string;
}): ReadonlyArray<string> {
  // URLs always resolve as pull requests, so nothing is read as a branch to push.
  return [
    "stack",
    "link",
    ...(input.base === undefined ? [] : [`--base=${input.base}`]),
    ...input.pullRequests.map((pr) => pr.url),
  ];
}

export function ghStackUnstackArgs(stackNumber: number): ReadonlyArray<string> {
  return ["stack", "unstack", String(stackNumber)];
}

export function classifyGhStackExit(exitCode: number, stderr: string): NativeStackCliFailure {
  if (/unknown command "stack"/u.test(stderr)) return "missing";
  if (exitCode === EXIT_STACKS_UNAVAILABLE) return "unavailable";
  if (exitCode === EXIT_CONFLICT || exitCode === EXIT_NOT_IN_STACK) return "conflict";
  return "failed";
}

const lastLine = (text: string) =>
  text
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line !== "")
    .at(-1) ?? "";

export function makeGhStackCli(deps: GhStackCliDeps): NativeStackApi {
  const invoke = Effect.fnUntraced(function* (
    operation: "link" | "unstack",
    target: NativeStackTarget,
    args: ReadonlyArray<string>,
  ) {
    const token = yield* deps.token(target.host);
    const output = yield* deps
      .run({
        operation: `GitHubStackCli.${operation}`,
        command: "gh",
        args,
        cwd: target.cwd,
        env: ghStackEnv(target, token),
        allowNonZeroExit: true,
        timeoutMs: TIMEOUT_MS[operation],
        concurrency: GitHubCredentials.GH_PROCESS_CONCURRENCY,
      })
      .pipe(
        Effect.mapError(
          (error) =>
            new NativeStackCliError({
              operation,
              reason:
                error._tag === "VcsProcessTimeoutError"
                  ? "timeout"
                  : error._tag === "VcsProcessSpawnError"
                    ? "missing"
                    : "failed",
              detail:
                error._tag === "VcsProcessTimeoutError"
                  ? `${GH_STACK_TOOL} ${operation} did not finish in time.`
                  : error._tag === "VcsProcessSpawnError"
                    ? "The GitHub CLI is not installed on the server."
                    : `${GH_STACK_TOOL} ${operation} failed to run.`,
            }),
        ),
      );
    if (output.exitCode === 0) return output;
    const reason = classifyGhStackExit(output.exitCode, output.stderr);
    return yield* new NativeStackCliError({
      operation,
      reason,
      exitCode: output.exitCode,
      detail:
        reason === "missing"
          ? "The gh stack extension is not installed. Run `gh extension install github/gh-stack`."
          : reason === "unavailable"
            ? "Stacked pull requests are not enabled for this repository."
            : lastLine(output.stderr) || `${GH_STACK_TOOL} ${operation} exited ${output.exitCode}.`,
    });
  });

  return {
    tool: GH_STACK_TOOL,
    detect: deps
      .run({
        operation: "GitHubStackCli.detect",
        command: "gh",
        args: ["stack", "--version"],
        cwd: ".",
        env: { GH_PROMPT_DISABLED: "1", GH_DEBUG: "", NO_COLOR: "1" },
        allowNonZeroExit: true,
        timeoutMs: TIMEOUT_MS.detect,
        concurrency: GitHubCredentials.GH_PROCESS_CONCURRENCY,
      })
      .pipe(
        Effect.map((output) =>
          output.exitCode === 0
            ? { installed: true, version: parseGhStackVersion(output.stdout) }
            : { installed: false, version: null },
        ),
        Effect.orElseSucceed(() => ({ installed: false, version: null })),
      ),
    repositorySupport: (target) => deps.repositorySupport(target.host, target.repository),
    link: Effect.fn("GitHubStackCli.link")(function* (input) {
      const [bottom] = input.pullRequests;
      if (bottom === undefined || input.pullRequests.length < 2) {
        return yield* new NativeStackCliError({
          operation: "link",
          reason: "failed",
          detail: "A stack needs at least two pull requests.",
        });
      }
      yield* invoke("link", input, ghStackLinkArgs(input));
      return {
        stackNumber: yield* deps.stackNumberOf(input.host, input.repository, bottom.number),
      };
    }),
    unstack: Effect.fn("GitHubStackCli.unstack")(function* (input) {
      yield* invoke("unstack", input, ghStackUnstackArgs(input.stackNumber));
    }),
  };
}

/** @public */
export const make = Effect.gen(function* () {
  const process = yield* makeGhProcess;
  const credentials = yield* GitHubCredentials.GitHubCredentials;
  const api = yield* GitHubRest.GitHubRest;
  return makeGhStackCli({
    run: process.run,
    token: (host) =>
      credentials.get(host).pipe(
        Effect.map((credential) => Redacted.value(credential.token)),
        Effect.orElseSucceed(() => null),
      ),
    // 404 is GitHub's answer for a repository without stacks; anything else says nothing.
    repositorySupport: (host, repository) =>
      api
        .rest({
          host,
          operation: "GitHubStackCli.repositorySupport",
          path: `repos/${repository}/stacks?per_page=1`,
        })
        .pipe(
          Effect.as<NativeStackRepositorySupport>("supported"),
          Effect.catchTags({
            GitHubApiNotFoundError: () =>
              Effect.succeed<NativeStackRepositorySupport>("unsupported"),
          }),
          Effect.orElseSucceed((): NativeStackRepositorySupport => "unknown"),
        ),
    stackNumberOf: (host, repository, number) =>
      api
        .rest({
          host,
          operation: "GitHubStackCli.stackNumberOf",
          path: `repos/${repository}/stacks?pull_request=${number}`,
        })
        .pipe(
          Effect.map((response) => {
            const decoded = decodePullRequestStacksJson(response.body);
            return Result.isSuccess(decoded) ? (decoded.success?.number ?? null) : null;
          }),
          Effect.orElseSucceed(() => null),
        ),
  });
});
