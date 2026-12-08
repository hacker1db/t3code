import {
  OrchestratorMcpThreadInterruptResult,
  OrchestratorMcpThreadSendResult,
  ProjectId,
  type OrchestratorMcpThreadListItem,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { Command, Flag } from "effect/cli";
import * as NodeReadline from "node:readline";
import * as NodeReadlinePromises from "node:readline/promises";

import { projectLocationFlags } from "./config.ts";
import {
  ACTIVE_THREAD_STATUSES,
  ThreadUsageError,
  listAllProjects,
  listThreads,
  readFullText,
  readLatestMessages,
  reportThreadErrors,
  resolveProject,
  titleFromMessage,
  withThreadTools,
  type ThreadTools,
} from "./thread.ts";
import {
  answerFromInput,
  formatQuestion,
  organizeThread,
  readPendingRequests,
  respondPendingRequest,
  terminalSafe,
} from "./threadOps.ts";
import { CLI_NAME } from "@t3tools/brand";

const REFRESH_MS = 3_000;
const ESC = "\u001b[";
const color = (code: number, text: string) => `${ESC}${code}m${text}${ESC}0m`;
const dim = (text: string) => color(2, text);
const bold = (text: string) => color(1, text);

const STATUS_STYLE: Record<string, { glyph: string; code: number }> = {
  running: { glyph: "●", code: 32 },
  starting: { glyph: "●", code: 32 },
  preparing: { glyph: "●", code: 32 },
  queued: { glyph: "◌", code: 36 },
  waiting: { glyph: "?", code: 33 },
  failed: { glyph: "✗", code: 31 },
  interrupted: { glyph: "■", code: 35 },
  cancelled: { glyph: "■", code: 35 },
  completed: { glyph: "✓", code: 34 },
  idle: { glyph: "·", code: 37 },
  rolled_back: { glyph: "↺", code: 35 },
};

const isActive = (thread: OrchestratorMcpThreadListItem) =>
  (ACTIVE_THREAD_STATUSES as ReadonlyArray<string>).includes(thread.status);

const truncate = (raw: string, width: number) => {
  const text = terminalSafe(raw);
  return width <= 1 ? "" : text.length <= width ? text : `${text.slice(0, width - 1)}…`;
};

type Key = { readonly sequence: string; readonly name: string | undefined; readonly ctrl: boolean };

const nextKey = Effect.callback<Key>((resume) => {
  const onKey = (sequence: string | undefined, key: Partial<NodeReadline.Key> | undefined) =>
    resume(
      Effect.succeed({
        sequence: sequence ?? key?.sequence ?? "",
        name: key?.name,
        ctrl: key?.ctrl === true,
      }),
    );
  process.stdin.once("keypress", onKey);
  return Effect.sync(() => void process.stdin.off("keypress", onKey));
});

const setRaw = (raw: boolean) =>
  Effect.sync(() => {
    if (process.stdin.isTTY) process.stdin.setRawMode(raw);
    process.stdout.write(raw ? `${ESC}?25l` : `${ESC}?25h`);
  });

/** Leaves raw mode for one line of input; an empty answer means cancel. */
const prompt = (question: string) =>
  Effect.acquireUseRelease(
    setRaw(false).pipe(
      Effect.map(() =>
        NodeReadlinePromises.createInterface({ input: process.stdin, output: process.stdout }),
      ),
    ),
    (rl) => Effect.promise(() => rl.question(`\n${question}`)),
    (rl) =>
      Effect.andThen(
        Effect.sync(() => {
          rl.close();
          // Closing readline pauses stdin, which would stop keypress events.
          process.stdin.resume();
        }),
        setRaw(true),
      ),
  ).pipe(Effect.map((answer) => answer.trim()));

const waitForAnyKey = Effect.asVoid(nextKey);

const write = (text: string) => Effect.sync(() => void process.stdout.write(text));

type View = {
  readonly threads: ReadonlyArray<OrchestratorMcpThreadListItem>;
  readonly projectTitles: ReadonlyMap<string, string>;
  readonly selected: number;
  readonly showSettled: boolean;
  readonly scopeLabel: string;
  readonly status: string;
};

const render = (view: View) => {
  const width = process.stdout.columns ?? 100;
  const height = process.stdout.rows ?? 30;
  const header = `${bold("T3")}  ${view.scopeLabel}  ${dim(view.showSettled ? "settled" : "active")}  ${dim(`${view.threads.length} threads`)}`;
  const rows = height - 5;
  const start = Math.max(
    0,
    Math.min(view.selected - Math.floor(rows / 2), view.threads.length - rows),
  );
  const lines = view.threads.slice(start, start + rows).map((thread, offset) => {
    const index = start + offset;
    const style = STATUS_STYLE[thread.status] ?? { glyph: " ", code: 37 };
    const project = truncate(view.projectTitles.get(thread.projectId) ?? "", 18).padEnd(18);
    const status = thread.status.padEnd(11);
    const pin = thread.pinned ? "★ " : "";
    const title = truncate(`${pin}${thread.title}`, width - 40);
    const line = `${color(style.code, style.glyph)} ${color(style.code, status)} ${dim(project)} ${title}`;
    return index === view.selected ? `${ESC}7m${line}${ESC}27m` : line;
  });
  const help =
    "j/k move  ⏎ open  m steer  i send  n new  x stop  a answer  s settle  S unsettle  A archive  P pin  t settled  p scope  r refresh  q quit";
  return [
    `${ESC}H${ESC}2J${header}`,
    "",
    ...(lines.length === 0 ? [dim("  No threads.")] : lines),
    "",
    truncate(view.status, width),
    dim(truncate(help, width)),
  ].join("\n");
};

const showThread = Effect.fn("cli.tui.showThread")(function* (
  tools: ThreadTools,
  thread: OrchestratorMcpThreadListItem,
) {
  yield* write(
    `${ESC}H${ESC}2J${bold(terminalSafe(thread.title))}\n${dim(terminalSafe(`${thread.threadId}  ${thread.status}  ${thread.providerInstanceId}/${thread.model}`))}\n`,
  );
  const { messages } = yield* readLatestMessages(tools, thread.threadId, 6);
  const width = process.stdout.columns ?? 100;
  for (const item of messages) {
    const text = yield* readFullText(tools, thread.threadId, item);
    const role = item.type === "user_message" ? color(36, "you") : color(32, "agent");
    const body = text
      .split("\n")
      .slice(-40)
      .map((line) => truncate(line, width))
      .join("\n");
    yield* write(`\n${role}\n${body}\n`);
  }
  if (thread.status === "waiting")
    yield* write(color(33, "\nWaiting on you: press a in the list to answer.\n"));
  yield* write(dim("\n(any key to go back)"));
  yield* waitForAnyKey;
});

const answerThread = Effect.fn("cli.tui.answer")(function* (
  tools: ThreadTools,
  thread: OrchestratorMcpThreadListItem,
) {
  const pending = yield* readPendingRequests(tools, thread.threadId);
  if (pending.length === 0) return "No questions waiting (approvals must be answered in the app).";
  for (const request of pending) {
    const answers: Record<string, unknown> = {};
    for (const question of request.questions) {
      yield* write(`\n${formatQuestion(question)}`);
      const input = yield* prompt("> ");
      if (input.length === 0) return "Cancelled.";
      answers[question.id] = answerFromInput(question, input);
    }
    yield* respondPendingRequest(tools, thread.threadId, request.requestId, answers);
  }
  return `Answered ${pending.length} request(s).`;
});

const ThreadLaunchResult = Schema.Struct({ threadId: Schema.String });

export const tuiCommand = Command.make("tui", {
  ...projectLocationFlags,
  project: Flag.String("project").pipe(
    Flag.withDescription("Start scoped to this project (id or path). Defaults to every project."),
    Flag.optional,
  ),
}).pipe(
  Command.withDescription(
    "Browse and drive threads in this terminal: watch running work, steer, stop, answer, and settle.",
  ),
  Command.withHandler((flags) =>
    withThreadTools(
      { ...flags, json: false },
      Effect.fn("cli.tui")(function* (tools) {
        if (!process.stdin.isTTY || !process.stdout.isTTY) {
          return yield* new ThreadUsageError({
            detail: `${CLI_NAME} tui needs an interactive terminal.`,
          });
        }
        let scope: { id: ProjectId; title: string } | undefined = Option.isSome(flags.project)
          ? yield* resolveProject(tools, flags.project.value)
          : undefined;
        const cwdProject = yield* resolveProject(tools, ".").pipe(Effect.option);
        let showSettled = false;
        let selected = 0;
        let status = "";
        let threads: ReadonlyArray<OrchestratorMcpThreadListItem> = [];
        let projectTitles = new Map<string, string>();

        const refresh = Effect.gen(function* () {
          const projects = yield* listAllProjects(tools);
          projectTitles = new Map(projects.map((project) => [project.id, project.title]));
          const listed = yield* listThreads(tools, {
            ...(scope === undefined ? {} : { projectId: scope.id }),
            settled: showSettled,
          });
          // Work in flight first, then newest.
          threads = listed.toSorted(
            (left, right) => Number(isActive(right)) - Number(isActive(left)),
          );
          selected = Math.min(selected, Math.max(0, threads.length - 1));
        });
        let lastFrame = "";
        const draw = Effect.suspend(() => {
          const frame = render({
            threads,
            projectTitles,
            selected,
            showSettled,
            scopeLabel: scope === undefined ? "all projects" : scope.title,
            status,
          });
          if (frame === lastFrame) return Effect.void;
          lastFrame = frame;
          return write(frame);
        });
        const current = () => threads[selected];
        const guarded = <E, R>(action: Effect.Effect<string, E, R>) =>
          action.pipe(
            Effect.catch((error) =>
              Effect.succeed(error instanceof Error ? error.message : String(error)),
            ),
            Effect.map((message) => {
              status = message;
            }),
          );

        NodeReadline.emitKeypressEvents(process.stdin);
        yield* Effect.acquireRelease(setRaw(true), () =>
          Effect.andThen(setRaw(false), write(`${ESC}H${ESC}2J`)).pipe(
            // A flowing stdin keeps the process alive after the loop ends.
            Effect.andThen(Effect.sync(() => void process.stdin.pause())),
          ),
        );
        yield* guarded(Effect.as(refresh, ""));
        while (true) {
          yield* draw;
          const key = yield* Effect.timeoutOption(nextKey, REFRESH_MS);
          if (Option.isNone(key)) {
            yield* guarded(Effect.as(refresh, status));
            continue;
          }
          // Prompts and the detail view draw over the list, so a key always redraws.
          lastFrame = "";
          const { name, sequence, ctrl } = key.value;
          const thread = current();
          if ((ctrl && name === "c") || sequence === "q") break;
          if (name === "down" || sequence === "j")
            selected = Math.min(selected + 1, threads.length - 1);
          else if (name === "up" || sequence === "k") selected = Math.max(selected - 1, 0);
          else if (sequence === "g") selected = 0;
          else if (sequence === "G") selected = Math.max(0, threads.length - 1);
          else if (sequence === "r") yield* guarded(Effect.as(refresh, "Refreshed."));
          else if (sequence === "t") {
            showSettled = !showSettled;
            selected = 0;
            yield* guarded(Effect.as(refresh, ""));
          } else if (sequence === "p") {
            scope =
              scope === undefined
                ? (Option.getOrUndefined(cwdProject) ??
                  (thread === undefined
                    ? undefined
                    : { id: thread.projectId, title: projectTitles.get(thread.projectId) ?? "" }))
                : undefined;
            selected = 0;
            yield* guarded(Effect.as(refresh, ""));
          } else if (sequence === "n") {
            const projectId =
              scope?.id ?? thread?.projectId ?? Option.getOrUndefined(cwdProject)?.id;
            if (projectId === undefined) {
              status = "No project to start in. Press p inside a project or select a thread.";
              continue;
            }
            const message = yield* prompt(
              `New thread in ${projectTitles.get(projectId) ?? projectId}: `,
            );
            if (message.length === 0) continue;
            yield* guarded(
              tools
                .call(
                  "t3_thread_launch",
                  { projectId, title: titleFromMessage(message), message },
                  ThreadLaunchResult,
                )
                .pipe(
                  Effect.tap(() => refresh),
                  Effect.map((launched) => `Started ${launched.threadId}.`),
                ),
            );
          } else if (thread === undefined) {
            continue;
          } else if (name === "return" || name === "enter") {
            yield* guarded(Effect.as(showThread(tools, thread), ""));
          } else if (sequence === "m" || sequence === "i") {
            const mode = sequence === "m" ? "auto" : "queue";
            const message = yield* prompt(sequence === "m" ? "Steer: " : "Send (queued): ");
            if (message.length === 0) continue;
            yield* guarded(
              tools
                .call(
                  "t3_thread_send",
                  { threadId: thread.threadId, message, mode },
                  OrchestratorMcpThreadSendResult,
                )
                .pipe(
                  Effect.tap(() => refresh),
                  Effect.map((sent) => `Message ${sent.delivery}.`),
                ),
            );
          } else if (sequence === "x") {
            yield* guarded(
              tools
                .call(
                  "t3_thread_interrupt",
                  { threadId: thread.threadId, stop: true },
                  OrchestratorMcpThreadInterruptResult,
                )
                .pipe(
                  Effect.tap(() => refresh),
                  Effect.map((stopped) =>
                    stopped.status === "no_active_run" ? "Nothing was running." : "Stopped.",
                  ),
                ),
            );
          } else if (sequence === "a") {
            yield* guarded(answerThread(tools, thread).pipe(Effect.tap(() => refresh)));
          } else if (sequence === "s" || sequence === "S" || sequence === "A" || sequence === "P") {
            const action =
              sequence === "s"
                ? "settle"
                : sequence === "S"
                  ? "unsettle"
                  : sequence === "A"
                    ? "archive"
                    : thread.pinned
                      ? "unpin"
                      : "pin";
            yield* guarded(
              organizeThread(tools, thread.threadId, action).pipe(
                Effect.tap(() => refresh),
                Effect.map((result) =>
                  result.deferred
                    ? `Will ${action} when its turn ends.`
                    : `${action}: ${thread.title}`,
                ),
              ),
            );
          }
        }
      }),
    ).pipe(Effect.scoped, reportThreadErrors),
  ),
);
