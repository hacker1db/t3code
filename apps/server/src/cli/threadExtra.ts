import { OrchestratorMcpThreadReadResult, RunId } from "@t3tools/contracts";
import * as Console from "effect/Console";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { Argument, Command, Flag } from "effect/cli";

import { projectLocationFlags } from "./config.ts";
import {
  ThreadUsageError,
  decodeThreadId,
  finishRun,
  jsonFlag,
  launchModelSelection,
  printJson,
  reportThreadErrors,
  resolveProject,
  terminalSafe,
  threadArgument,
  withThreadTools,
} from "./thread.ts";

const RenameResult = Schema.Struct({ threadId: Schema.String, title: Schema.String });

const threadRenameCommand = Command.make("rename", {
  ...projectLocationFlags,
  thread: threadArgument,
  title: Argument.String("title").pipe(
    Argument.withDescription("New title. Omit with --generate."),
    Argument.optional,
  ),
  generate: Flag.Boolean("generate").pipe(
    Flag.withDescription("Generate a new title from the conversation instead."),
    Flag.withDefault(false),
  ),
  json: jsonFlag,
}).pipe(
  Command.withDescription("Rename a thread, or regenerate its title with --generate."),
  Command.withHandler((flags) =>
    Effect.gen(function* () {
      const threadId = yield* decodeThreadId(flags.thread);
      const title = Option.map(flags.title, (value) => value.trim());
      if (flags.generate === Option.isSome(title)) {
        return yield* new ThreadUsageError({
          detail: flags.generate
            ? "Pass a title or --generate, not both."
            : "Pass a new title, or --generate.",
        });
      }
      if (Option.isSome(title) && title.value.length === 0) {
        return yield* new ThreadUsageError({ detail: "The title is empty." });
      }
      yield* withThreadTools(
        flags,
        Effect.fn("cli.thread.rename")(function* (tools) {
          const args = Option.isSome(title)
            ? { threadId, action: "rename", title: title.value }
            : { threadId, action: "regenerate_title" };
          if (flags.json) {
            return yield* printJson(yield* tools.call("t3_thread_update", args, Schema.Unknown));
          }
          const result = yield* tools.call("t3_thread_update", args, RenameResult);
          yield* Console.log(
            Option.isSome(title)
              ? `Renamed ${result.threadId} to ${result.title}.`
              : `Regenerating the title of ${result.threadId}.`,
          );
        }),
      );
    }).pipe(reportThreadErrors),
  ),
);

const ThreadConfiguration = Schema.Struct({
  threadId: Schema.String,
  modelSelection: Schema.Struct({
    instanceId: Schema.String,
    model: Schema.String,
    options: Schema.optional(
      Schema.Array(Schema.Struct({ id: Schema.String, value: Schema.Unknown })),
    ),
  }),
  runtimeMode: Schema.String,
  interactionMode: Schema.String,
});

const threadConfigCommand = Command.make("config", {
  ...projectLocationFlags,
  thread: threadArgument,
  provider: Flag.String("provider").pipe(
    Flag.withDescription("Provider instance id to switch to. Pass with --model."),
    Flag.optional,
  ),
  model: Flag.String("model").pipe(
    Flag.withDescription("Model slug to switch to. Pass with --provider."),
    Flag.optional,
  ),
  option: Flag.String("option").pipe(
    Flag.withDescription("Model option as id=value, such as effort=high. Repeat for more."),
    Flag.atLeast(0),
  ),
  json: jsonFlag,
}).pipe(
  Command.withDescription(
    "Show a thread's provider, model, options, and modes, or switch its model with --provider and --model. Permission modes are not changed here.",
  ),
  Command.withHandler((flags) =>
    Effect.gen(function* () {
      const threadId = yield* decodeThreadId(flags.thread);
      const modelSelection = yield* launchModelSelection(flags);
      yield* withThreadTools(
        flags,
        Effect.fn("cli.thread.config")(function* (tools) {
          if (modelSelection !== undefined) {
            yield* tools.call("t3_thread_configure", { threadId, modelSelection }, Schema.Unknown);
          }
          const config = yield* tools.call(
            "t3_thread_configure",
            { threadId },
            ThreadConfiguration,
          );
          if (flags.json) return yield* printJson(config);
          const options = (config.modelSelection.options ?? [])
            .map((option) => `${option.id}=${String(option.value)}`)
            .join(" ");
          yield* Console.log(
            [
              `Model:       ${config.modelSelection.instanceId}/${config.modelSelection.model}`,
              ...(options.length > 0 ? [`Options:     ${options}`] : []),
              `Runtime:     ${config.runtimeMode}`,
              `Interaction: ${config.interactionMode}`,
            ].join("\n"),
          );
        }),
      );
    }).pipe(reportThreadErrors),
  ),
);

const ForkResult = Schema.Struct({ targetThreadId: Schema.String });

const threadForkCommand = Command.make("fork", {
  ...projectLocationFlags,
  thread: threadArgument,
  title: Flag.String("title").pipe(
    Flag.withDescription("Title for the new thread."),
    Flag.optional,
  ),
  run: Flag.String("run").pipe(
    Flag.withDescription("Fork from this run id. Defaults to the latest stable run."),
    Flag.optional,
  ),
  json: jsonFlag,
}).pipe(
  Command.withDescription(
    "Fork a thread into a new thread with the same setup and context. No turn runs until you send to it.",
  ),
  Command.withHandler((flags) =>
    Effect.gen(function* () {
      const threadId = yield* decodeThreadId(flags.thread);
      const title = Option.map(flags.title, (value) => value.trim());
      if (Option.isSome(title) && title.value.length === 0) {
        return yield* new ThreadUsageError({ detail: "The title is empty." });
      }
      yield* withThreadTools(
        flags,
        Effect.fn("cli.thread.fork")(function* (tools) {
          const forked = yield* tools.call(
            "t3_thread_transfer",
            {
              action: "fork",
              threadId,
              ...Option.match(flags.run, {
                onNone: () => ({}),
                onSome: (runId) => ({
                  sourcePoint: { type: "run", runId: RunId.make(runId.trim()) },
                }),
              }),
              ...Option.match(title, { onNone: () => ({}), onSome: (value) => ({ title: value }) }),
            },
            ForkResult,
          );
          yield* flags.json ? printJson(forked) : Console.log(forked.targetThreadId);
        }),
      );
    }).pipe(reportThreadErrors),
  ),
);

const SearchResult = Schema.Struct({
  matches: Schema.Array(
    Schema.Struct({
      threadId: Schema.String,
      projectId: Schema.String,
      title: Schema.String,
      source: Schema.String,
      snippet: Schema.optional(Schema.String),
    }),
  ),
});

const threadSearchCommand = Command.make("search", {
  ...projectLocationFlags,
  query: Argument.String("query").pipe(
    Argument.withDescription("Words to find in titles, branches, PRs, and messages."),
  ),
  project: Flag.String("project").pipe(
    Flag.withDescription("Only this project: an id or a path inside it. Default: every project."),
    Flag.optional,
  ),
  limit: Flag.Int("limit").pipe(
    Flag.withDescription("Most matches to print (1-50)."),
    Flag.withDefault(20),
  ),
  json: jsonFlag,
}).pipe(
  Command.withDescription("Search unsettled threads by title, branch, PR, and message text."),
  Command.withHandler((flags) =>
    Effect.gen(function* () {
      const query = flags.query.trim();
      if (query.length < 2) {
        return yield* new ThreadUsageError({ detail: "The query needs at least 2 characters." });
      }
      if (flags.limit < 1 || flags.limit > 50) {
        return yield* new ThreadUsageError({ detail: "--limit must be between 1 and 50." });
      }
      yield* withThreadTools(
        flags,
        Effect.fn("cli.thread.search")(function* (tools) {
          const project = Option.isSome(flags.project)
            ? yield* resolveProject(tools, flags.project.value)
            : undefined;
          const { matches } = yield* tools.call(
            "t3_thread_search",
            {
              query,
              limit: flags.limit,
              ...(project === undefined ? {} : { projectId: project.id }),
            },
            SearchResult,
          );
          if (flags.json) return yield* printJson(matches);
          if (matches.length === 0) return yield* Console.log("No matches.");
          for (const match of matches) {
            const snippet =
              match.snippet === undefined || match.source === "title"
                ? ""
                : `  ${terminalSafe(match.snippet.replaceAll(/\s+/g, " "))}`;
            yield* Console.log(`${match.threadId}  ${terminalSafe(match.title)}${snippet}`);
          }
        }),
      );
    }).pipe(reportThreadErrors),
  ),
);

const threadWaitCommand = Command.make("wait", {
  ...projectLocationFlags,
  thread: threadArgument,
  json: jsonFlag,
}).pipe(
  Command.withDescription(
    "Wait for a thread's latest run to finish and print its reply. Exits 1 if the run fails and 2 if it waits for an answer.",
  ),
  Command.withHandler((flags) =>
    Effect.gen(function* () {
      const threadId = yield* decodeThreadId(flags.thread);
      yield* withThreadTools(
        flags,
        Effect.fn("cli.thread.wait")(function* (tools) {
          const { thread } = yield* tools.call(
            "t3_thread_read",
            { threadId, limit: 1, runLimit: 1 },
            OrchestratorMcpThreadReadResult,
          );
          if (thread.latestRunId === null) {
            return yield* flags.json
              ? printJson({ threadId, runId: null, status: thread.status })
              : Console.log("Nothing to wait for.");
          }
          return yield* finishRun(tools, {
            threadId,
            runId: thread.latestRunId,
            json: flags.json,
            followWakes: false,
          });
        }),
      );
    }).pipe(reportThreadErrors),
  ),
);

const BranchList = Schema.Struct({
  refs: Schema.Array(
    Schema.Struct({
      name: Schema.String,
      current: Schema.Boolean,
      isDefault: Schema.Boolean,
      isRemote: Schema.optional(Schema.Boolean),
      worktreePath: Schema.NullOr(Schema.String),
    }),
  ),
  isRepo: Schema.Boolean,
});

const threadBranchesCommand = Command.make("branches", {
  ...projectLocationFlags,
  thread: threadArgument,
  query: Flag.String("query").pipe(
    Flag.withDescription("Only branches whose name contains this."),
    Flag.optional,
  ),
  worktrees: Flag.Boolean("worktrees").pipe(
    Flag.withDescription("Only branches checked out in a worktree."),
    Flag.withDefault(false),
  ),
  json: jsonFlag,
}).pipe(
  Command.withDescription(
    "List branches in a thread's repository and the worktree each is checked out in.",
  ),
  Command.withHandler((flags) =>
    Effect.gen(function* () {
      const threadId = yield* decodeThreadId(flags.thread);
      yield* withThreadTools(
        flags,
        Effect.fn("cli.thread.branches")(function* (tools) {
          const listed = yield* tools.call(
            "t3_worktree_list",
            {
              threadId,
              limit: 200,
              ...Option.match(flags.query, {
                onNone: () => ({}),
                onSome: (query) => ({ query }),
              }),
            },
            BranchList,
          );
          const refs = flags.worktrees
            ? listed.refs.filter((ref) => ref.worktreePath !== null)
            : listed.refs;
          if (flags.json) return yield* printJson(refs);
          if (!listed.isRepo) return yield* Console.log("Not a repository.");
          for (const ref of refs) {
            const marker = ref.current ? "*" : " ";
            const tags = [ref.isDefault ? "default" : "", ref.isRemote ? "remote" : ""]
              .filter((tag) => tag.length > 0)
              .join(",");
            yield* Console.log(
              [`${marker} ${terminalSafe(ref.name)}`, tags, terminalSafe(ref.worktreePath ?? "")]
                .filter((column) => column.length > 0)
                .join("  "),
            );
          }
        }),
      );
    }).pipe(reportThreadErrors),
  ),
);

const ThreadPullRequests = Schema.Struct({
  pullRequests: Schema.Array(
    Schema.Struct({
      number: Schema.Int,
      url: Schema.String,
      state: Schema.NullOr(Schema.String),
      title: Schema.NullOr(Schema.String),
      headBranch: Schema.NullOr(Schema.String),
      watching: Schema.Boolean,
    }),
  ),
});

const threadPullRequestsCommand = Command.make("prs", {
  ...projectLocationFlags,
  thread: threadArgument,
  json: jsonFlag,
}).pipe(
  Command.withDescription(
    "List the pull requests linked to a thread, with their last known state.",
  ),
  Command.withHandler((flags) =>
    Effect.gen(function* () {
      const threadId = yield* decodeThreadId(flags.thread);
      yield* withThreadTools(
        flags,
        Effect.fn("cli.thread.prs")(function* (tools) {
          if (flags.json) {
            return yield* printJson(
              yield* tools.call("list_thread_pull_requests", { threadId }, Schema.Unknown),
            );
          }
          const { pullRequests } = yield* tools.call(
            "list_thread_pull_requests",
            { threadId },
            ThreadPullRequests,
          );
          if (pullRequests.length === 0) return yield* Console.log("No linked pull requests.");
          for (const pr of pullRequests) {
            yield* Console.log(
              [
                `#${pr.number}`,
                terminalSafe(pr.state ?? "unknown").padEnd(7),
                terminalSafe(pr.title ?? ""),
                terminalSafe(pr.headBranch ?? ""),
                pr.watching ? "(watching)" : "",
                terminalSafe(pr.url),
              ]
                .filter((column) => column.length > 0)
                .join("  "),
            );
          }
        }),
      );
    }).pipe(reportThreadErrors),
  ),
);

/** Thread commands backed by the orchestrator's MCP tools, beyond start/send/show and organize. */
export const threadExtraSubcommands = [
  threadRenameCommand,
  threadConfigCommand,
  threadForkCommand,
  threadSearchCommand,
  threadWaitCommand,
  threadBranchesCommand,
  threadPullRequestsCommand,
] as const;
