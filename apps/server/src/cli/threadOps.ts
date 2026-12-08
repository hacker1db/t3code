import { ThreadId, type OrchestratorMcpThreadListItem } from "@t3tools/contracts";
import * as Console from "effect/Console";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { Argument, Command, Flag } from "effect/cli";
import * as NodeReadlinePromises from "node:readline/promises";

import { projectLocationFlags } from "./config.ts";
import {
  ACTIVE_THREAD_STATUSES,
  ThreadUsageError,
  decodeThreadId,
  jsonFlag,
  listThreads,
  printJson,
  reportThreadErrors,
  resolveProject,
  terminalSafe,
  threadArgument,
  threadCommandDescription,
  threadSubcommands,
  withThreadTools,
  type ThreadTools,
} from "./thread.ts";
import { threadExtraSubcommands } from "./threadExtra.ts";

export { terminalSafe };

export type OrganizeAction =
  | "settle"
  | "unsettle"
  | "archive"
  | "unarchive"
  | "pin"
  | "unpin"
  | "snooze"
  | "unsnooze"
  | "mark_unread";

const OrganizeResult = Schema.Unknown;

export const organizeThread = Effect.fn("cli.thread.organize")(function* (
  tools: ThreadTools,
  threadId: ThreadId,
  action: OrganizeAction,
  extra: { readonly snoozedUntil?: string } = {},
) {
  const result = yield* tools.call(
    "t3_thread_organize",
    { threadId, action, ...extra },
    OrganizeResult,
  );
  const deferred =
    typeof result === "object" &&
    result !== null &&
    "settlesWhenTurnEnds" in result &&
    result.settlesWhenTurnEnds === true;
  return { threadId, action, deferred };
});

const ORGANIZE_LABEL: Record<OrganizeAction, string> = {
  settle: "Settled",
  unsettle: "Unsettled",
  archive: "Archived",
  unarchive: "Unarchived",
  pin: "Pinned",
  unpin: "Unpinned",
  snooze: "Snoozed",
  unsnooze: "Unsnoozed",
  mark_unread: "Marked unread",
};

const isActive = (thread: OrchestratorMcpThreadListItem) =>
  (ACTIVE_THREAD_STATUSES as ReadonlyArray<string>).includes(thread.status);

/** The threads a bulk flag picks: finished, not yet settled, in one project or all. */
const pickFinishedThreads = Effect.fn("cli.thread.pickFinished")(function* (
  tools: ThreadTools,
  scope: { readonly all: boolean; readonly project: string },
) {
  const project = scope.all ? undefined : yield* resolveProject(tools, scope.project);
  const threads = yield* listThreads(tools, {
    ...(project === undefined ? {} : { projectId: project.id }),
    settled: false,
  });
  return threads.filter((thread) => !isActive(thread));
});

const makeOrganizeCommand = (
  name: string,
  action: OrganizeAction,
  description: string,
  bulk: boolean,
) =>
  Command.make(name, {
    ...projectLocationFlags,
    threads: Argument.String("thread").pipe(
      Argument.withDescription("Thread ids."),
      Argument.atLeast(0),
    ),
    ...(bulk
      ? {
          done: Flag.Boolean("done").pipe(
            Flag.withDescription(
              "Every unsettled thread with no work in flight, in --project or with --all.",
            ),
            Flag.withDefault(false),
          ),
          all: Flag.Boolean("all").pipe(
            Flag.withAlias("a"),
            Flag.withDescription("With --done, look in every project."),
            Flag.withDefault(false),
          ),
          project: Flag.String("project").pipe(
            Flag.withDescription("With --done, the project id or a path inside it."),
            Flag.withDefault("."),
          ),
          dryRun: Flag.Boolean("dry-run").pipe(
            Flag.withDescription("Print what would change, change nothing."),
            Flag.withDefault(false),
          ),
        }
      : {}),
    json: jsonFlag,
  }).pipe(
    Command.withDescription(description),
    Command.withHandler((flags) =>
      withThreadTools(
        flags,
        Effect.fn(`cli.thread.${name}`)(function* (tools) {
          const bulkFlags = flags as typeof flags & {
            readonly done?: boolean;
            readonly all?: boolean;
            readonly project?: string;
            readonly dryRun?: boolean;
          };
          const explicit = yield* Effect.forEach(flags.threads, decodeThreadId);
          const picked = bulkFlags.done
            ? yield* pickFinishedThreads(tools, {
                all: bulkFlags.all ?? false,
                project: bulkFlags.project ?? ".",
              })
            : [];
          const titles = new Map(picked.map((thread) => [thread.threadId, thread.title]));
          const targets = [...new Set([...explicit, ...picked.map((thread) => thread.threadId)])];
          if (targets.length === 0) {
            if (bulkFlags.done) {
              return yield* flags.json ? printJson([]) : Console.log("Nothing to change.");
            }
            return yield* new ThreadUsageError({
              detail: bulk ? "Pass thread ids or --done." : "Pass thread ids.",
            });
          }
          if (bulkFlags.dryRun) {
            if (flags.json) return yield* printJson(targets);
            for (const threadId of targets) {
              yield* Console.log(
                `would ${action}  ${threadId}  ${terminalSafe(titles.get(threadId) ?? "")}`,
              );
            }
            return;
          }
          const results = yield* Effect.forEach(targets, (threadId) =>
            organizeThread(tools, threadId, action),
          );
          if (flags.json) return yield* printJson(results);
          for (const result of results) {
            const suffix = result.deferred ? " when its turn ends" : "";
            yield* Console.log(
              `${ORGANIZE_LABEL[action]}${suffix}  ${result.threadId}  ${terminalSafe(titles.get(result.threadId) ?? "")}`.trimEnd(),
            );
          }
        }),
      ).pipe(reportThreadErrors),
    ),
  );

const threadSettleCommand = makeOrganizeCommand(
  "settle",
  "settle",
  "Settle threads, moving them out of the active list. A running thread settles when its turn ends.",
  true,
);
const threadUnsettleCommand = makeOrganizeCommand(
  "unsettle",
  "unsettle",
  "Move settled threads back to the active list.",
  false,
);
const threadArchiveCommand = makeOrganizeCommand("archive", "archive", "Archive threads.", true);
const threadUnarchiveCommand = makeOrganizeCommand(
  "unarchive",
  "unarchive",
  "Restore archived threads.",
  false,
);
const threadPinCommand = makeOrganizeCommand("pin", "pin", "Pin threads.", false);
const threadUnpinCommand = makeOrganizeCommand("unpin", "unpin", "Unpin threads.", false);
const threadMarkUnreadCommand = makeOrganizeCommand(
  "mark-unread",
  "mark_unread",
  "Mark threads unread, so they show as new in the app.",
  false,
);
const threadUnsnoozeCommand = makeOrganizeCommand(
  "unsnooze",
  "unsnooze",
  "Wake snoozed threads now.",
  false,
);

const SNOOZE_UNIT_MINUTES = { m: 1, h: 60, d: 1_440, w: 10_080 } as const;

/** `30m`, `2h`, `1d`, `1w` after `now`, or an ISO date-time, as an ISO string. */
const snoozeUntil = (value: string, now: DateTime.Utc) => {
  const trimmed = value.trim();
  const relative = /^(\d+)\s*([mhdw])$/i.exec(trimmed);
  if (relative !== null) {
    const unit = relative[2]!.toLowerCase() as keyof typeof SNOOZE_UNIT_MINUTES;
    return DateTime.formatIso(
      DateTime.add(now, { minutes: Number(relative[1]) * SNOOZE_UNIT_MINUTES[unit] }),
    );
  }
  return Option.match(DateTime.make(trimmed), {
    onNone: () => undefined,
    onSome: (date) => DateTime.formatIso(DateTime.toUtc(date)),
  });
};

const threadSnoozeCommand = Command.make("snooze", {
  ...projectLocationFlags,
  threads: Argument.String("thread").pipe(
    Argument.withDescription("Thread ids."),
    Argument.atLeast(1),
  ),
  until: Flag.String("until").pipe(
    Flag.withDescription("When it wakes: 30m, 2h, 1d, 1w from now, or an ISO date-time."),
  ),
  json: jsonFlag,
}).pipe(
  Command.withDescription("Snooze threads out of the active list until a time."),
  Command.withHandler((flags) =>
    Effect.gen(function* () {
      const targets = yield* Effect.forEach(flags.threads, decodeThreadId);
      const snoozedUntil = snoozeUntil(flags.until, yield* DateTime.now);
      if (snoozedUntil === undefined) {
        return yield* new ThreadUsageError({
          detail: `--until '${flags.until}' is not a duration such as 2h or an ISO date-time.`,
        });
      }
      yield* withThreadTools(
        flags,
        Effect.fn("cli.thread.snooze")(function* (tools) {
          const results = yield* Effect.forEach(targets, (threadId) =>
            organizeThread(tools, threadId, "snooze", { snoozedUntil }),
          );
          if (flags.json) return yield* printJson(results.map((r) => ({ ...r, snoozedUntil })));
          for (const result of results) {
            yield* Console.log(`Snoozed until ${snoozedUntil}  ${result.threadId}`);
          }
        }),
      );
    }).pipe(reportThreadErrors),
  ),
);

const PendingIds = Schema.Struct({ requestIds: Schema.Array(Schema.String) });
const PendingQuestion = Schema.Struct({
  id: Schema.String,
  header: Schema.String,
  question: Schema.String,
  options: Schema.Array(
    Schema.Struct({
      label: Schema.String,
      description: Schema.String,
      value: Schema.optional(Schema.String),
    }),
  ),
  multiSelect: Schema.optional(Schema.Boolean),
  allowCustomAnswer: Schema.optional(Schema.Boolean),
});
const PendingRead = Schema.Struct({
  requestId: Schema.String,
  questions: Schema.Array(PendingQuestion),
});
export type PendingRequest = typeof PendingRead.Type;

export const readPendingRequests = Effect.fn("cli.thread.readPending")(function* (
  tools: ThreadTools,
  threadId: ThreadId,
) {
  const { requestIds } = yield* tools.call(
    "t3_pending_request",
    { action: "list", threadId },
    PendingIds,
  );
  return yield* Effect.forEach(requestIds, (requestId) =>
    tools.call("t3_pending_request", { action: "read", threadId, requestId }, PendingRead),
  );
});

export const respondPendingRequest = (
  tools: ThreadTools,
  threadId: ThreadId,
  requestId: string,
  answers: Readonly<Record<string, unknown>>,
) =>
  tools.call(
    "t3_pending_request",
    { action: "respond", threadId, requestId, answers },
    Schema.Unknown,
  );

export const formatQuestion = (question: PendingRequest["questions"][number]) => {
  const lines = [terminalSafe(`[${question.id}] ${question.header}: ${question.question}`)];
  question.options.forEach((option, index) => {
    const detail = option.description.length > 0 ? ` - ${option.description}` : "";
    lines.push(terminalSafe(`   ${index + 1}. ${option.label}${detail}`));
  });
  if (question.multiSelect) lines.push("   (several: 1,3)");
  if (question.allowCustomAnswer !== false) lines.push("   (or type your own answer)");
  return lines.join("\n");
};

/** "2" or "1,3" picks options by number; anything else is a custom answer. */
export const answerFromInput = (question: PendingRequest["questions"][number], input: string) => {
  const trimmed = input.trim();
  const picks = trimmed.split(",").map((part) => Number.parseInt(part.trim(), 10));
  const valid =
    trimmed.length > 0 &&
    picks.every((pick) => Number.isInteger(pick) && pick >= 1 && pick <= question.options.length);
  if (!valid) return trimmed;
  const values = picks.map((pick) => {
    const option = question.options[pick - 1]!;
    return option.value ?? option.label;
  });
  return question.multiSelect ? values : values[0];
};

const threadQuestionsCommand = Command.make("questions", {
  ...projectLocationFlags,
  thread: threadArgument,
  json: jsonFlag,
}).pipe(
  Command.withDescription(
    "Show the questions a thread is waiting on you to answer. Permission approvals are not listed.",
  ),
  Command.withHandler((flags) =>
    Effect.gen(function* () {
      const threadId = yield* decodeThreadId(flags.thread);
      yield* withThreadTools(
        flags,
        Effect.fn("cli.thread.questions")(function* (tools) {
          const pending = yield* readPendingRequests(tools, threadId);
          if (flags.json) return yield* printJson(pending);
          if (pending.length === 0) return yield* Console.log("No questions waiting.");
          for (const request of pending) {
            yield* Console.log(`request ${request.requestId}`);
            for (const question of request.questions) yield* Console.log(formatQuestion(question));
          }
        }),
      );
    }).pipe(reportThreadErrors),
  ),
);

const askLine = (prompt: string) =>
  Effect.acquireUseRelease(
    Effect.sync(() =>
      NodeReadlinePromises.createInterface({ input: process.stdin, output: process.stderr }),
    ),
    (rl) => Effect.promise(() => rl.question(prompt)),
    (rl) => Effect.sync(() => rl.close()),
  );

const threadAnswerCommand = Command.make("answer", {
  ...projectLocationFlags,
  thread: threadArgument,
  request: Flag.String("request").pipe(
    Flag.withDescription("Request id. Defaults to the only waiting request."),
    Flag.optional,
  ),
  answer: Flag.String("answer").pipe(
    Flag.withDescription(
      "Answer as question-id=value; value may be an option number. Repeat per question. Omit to be asked.",
    ),
    Flag.atLeast(0),
  ),
  json: jsonFlag,
}).pipe(
  Command.withDescription("Answer a question a thread is waiting on, so its run carries on."),
  Command.withHandler((flags) =>
    Effect.gen(function* () {
      const threadId = yield* decodeThreadId(flags.thread);
      yield* withThreadTools(
        flags,
        Effect.fn("cli.thread.answer")(function* (tools) {
          const pending = yield* readPendingRequests(tools, threadId);
          const request = Option.match(flags.request, {
            onNone: () => (pending.length === 1 ? pending[0] : undefined),
            onSome: (id) => pending.find((candidate) => candidate.requestId === id),
          });
          if (request === undefined) {
            return yield* new ThreadUsageError({
              detail:
                pending.length === 0
                  ? "No questions waiting."
                  : `Several requests wait: ${pending.map((entry) => entry.requestId).join(", ")}. Pass --request.`,
            });
          }
          const given = new Map<string, string>();
          for (const entry of flags.answer) {
            const separator = entry.indexOf("=");
            if (separator <= 0) {
              return yield* new ThreadUsageError({
                detail: `--answer '${entry}' is not id=value.`,
              });
            }
            given.set(entry.slice(0, separator).trim(), entry.slice(separator + 1));
          }
          const answers: Record<string, unknown> = {};
          for (const question of request.questions) {
            let input = given.get(question.id);
            if (input === undefined) {
              if (!process.stdin.isTTY) {
                return yield* new ThreadUsageError({
                  detail: `No --answer for question '${question.id}'.`,
                });
              }
              yield* Console.error(formatQuestion(question));
              input = yield* askLine("> ");
            }
            answers[question.id] = answerFromInput(question, input);
          }
          const result = yield* respondPendingRequest(tools, threadId, request.requestId, answers);
          yield* flags.json ? printJson(result) : Console.log("Answered.");
        }),
      );
    }).pipe(reportThreadErrors),
  ),
);

/** `t3 thread` with the fork's organize and answer commands. */
export const threadCliCommand = Command.make("thread").pipe(
  Command.withDescription(threadCommandDescription),
  Command.withSubcommands([
    ...threadSubcommands,
    threadSettleCommand,
    threadUnsettleCommand,
    threadArchiveCommand,
    threadUnarchiveCommand,
    threadPinCommand,
    threadUnpinCommand,
    threadSnoozeCommand,
    threadUnsnoozeCommand,
    threadMarkUnreadCommand,
    threadQuestionsCommand,
    threadAnswerCommand,
    ...threadExtraSubcommands,
  ]),
);
