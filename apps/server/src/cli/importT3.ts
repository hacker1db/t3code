import { CLI_NAME, PRODUCT_NAME } from "@t3tools/brand";
import { type T3ImportSummary, T3ImportError } from "@t3tools/contracts";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import * as Console from "effect/Console";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as References from "effect/References";
import { Command, Flag, GlobalFlag } from "effect/cli";

import { findStockHome } from "../import/t3/stockHome.ts";
import { expandHomePath } from "../os-jank.ts";
import * as ProcessRunner from "../processRunner.ts";
import * as ServerOwnership from "../serverOwnership.ts";
import {
  clearPersistedServerRuntimeState,
  readLiveServerRuntimeState,
} from "../serverRuntimeState.ts";
import { authLocationFlags, resolveCliAuthConfig } from "./config.ts";
import { jsonFlag, printJson } from "./thread.ts";

const formatSummary = (summary: T3ImportSummary): ReadonlyArray<string> => {
  const { counts } = summary;
  return [
    `${summary.dryRun ? "Would import" : "Imported"} from ${summary.sourceHome} (schema ${summary.sourceSchemaVersion}):`,
    `  projects     ${counts.projects} new, ${counts.projectsMatched} matched to existing folders`,
    `  threads      ${counts.threads}`,
    `  messages     ${counts.messages}`,
    `  turn items   ${counts.turnItems}`,
    `  runs         ${counts.runs}`,
    `  checkpoints  ${counts.checkpoints}`,
    `  attachments  ${counts.attachments}`,
    `  skipped      ${counts.skippedAlreadyImported} already imported, ${counts.skippedConflicts} id conflicts, ${counts.skippedUnreadable} unreadable`,
    ...(summary.error === null ? [] : [`Stopped: ${summary.error}`]),
  ];
};

const fail = (detail: string) => Effect.fail(new T3ImportError({ detail }));

const importT3Command = Command.make("t3", {
  ...authLocationFlags,
  from: Flag.String("from").pipe(
    Flag.withDescription(
      "Stock T3 Code home to import from. Defaults to T3CODE_HOME from your login shell, else the stock default home.",
    ),
    Flag.optional,
  ),
  dryRun: Flag.Boolean("dry-run").pipe(
    Flag.withDescription("Count what would be imported without writing anything."),
    Flag.withDefault(false),
  ),
  projects: Flag.String("projects").pipe(
    Flag.withDescription("Comma-separated stock project ids or folders to import. Default: all."),
    Flag.optional,
  ),
  json: jsonFlag,
}).pipe(
  Command.withDescription(
    `Import projects and threads from stock T3 Code into ${PRODUCT_NAME}. Reads T3 Code read-only; re-runs add only new threads.`,
  ),
  Command.withHandler(
    Effect.fn("cli.import.t3")(
      function* (flags) {
        // A dry run reads both homes and prepares nothing in either.
        const config = yield* resolveCliAuthConfig(flags, yield* GlobalFlag.LogLevel, {
          quietLogs: true,
          prepareDirectories: !flags.dryRun,
        });
        const path = yield* Path.Path;
        const fs = yield* FileSystem.FileSystem;
        const home = Option.isSome(flags.from)
          ? path.resolve(yield* expandHomePath(flags.from.value.trim()))
          : findStockHome({
              ownBaseDir: config.baseDir,
              platform: yield* HostProcess.Platform,
              homeDirectory: yield* HostProcess.HomeDirectory,
              shell: (yield* HostProcess.Environment).SHELL,
            });
        if (home === undefined) {
          return yield* fail(
            `No T3 Code home found. Pass --from <home> if T3 Code keeps its data elsewhere.`,
          );
        }
        if (path.resolve(home) === path.resolve(config.baseDir)) {
          return yield* fail(`${home} is ${PRODUCT_NAME}'s own home, not T3 Code's.`);
        }
        const projects = Option.match(flags.projects, {
          onNone: () => undefined,
          onSome: (value) =>
            value
              .split(",")
              .map((entry) => entry.trim())
              .filter((entry) => entry.length > 0),
        });
        const options = { home, projects, attachmentsDir: config.attachmentsDir };
        // Loaded on use, so other commands start without the orchestration modules.
        const [{ runT3Import }, SqlitePersistence] = yield* Effect.promise(() =>
          Promise.all([import("../import/t3/T3Importer.ts"), import("../persistence/Sqlite.ts")]),
        );

        const summary: T3ImportSummary = flags.dryRun
          ? // Read-only on both sides, whether or not a server runs.
            yield* runT3Import({ ...options, dryRun: true }).pipe(
              Effect.provide(
                (yield* fs.exists(config.dbPath))
                  ? NodeSqliteClient.layer({ filename: config.dbPath, readonly: true })
                  : SqlitePersistence.layerMemory,
              ),
            )
          : yield* Effect.gen(function* () {
              // A running server owns the database and its subscribers.
              if (Option.isSome(yield* readLiveServerRuntimeState(config.serverRuntimeStatePath))) {
                return yield* fail(
                  `${PRODUCT_NAME} is running. Quit it and run \`${CLI_NAME} import t3\` again.`,
                );
              }
              return yield* ServerOwnership.acquireServerOwnership(
                config.serverRuntimeStatePath,
              ).pipe(
                Effect.provide(ProcessRunner.layer),
                Effect.catchTags({
                  ServerAlreadyRunningError: () =>
                    fail(
                      `${PRODUCT_NAME} started meanwhile. Quit it and run \`${CLI_NAME} import t3\` again.`,
                    ),
                }),
                Effect.andThen(
                  Effect.gen(function* () {
                    const [EventSink, { layerEventSink }] = yield* Effect.promise(() =>
                      Promise.all([
                        import("../orchestration-v2/EventSink.ts"),
                        import("../orchestration-v2/runtimeLayer.ts"),
                      ]),
                    );
                    return yield* EventSink.EventSinkV2.pipe(
                      Effect.flatMap((eventSink) =>
                        runT3Import({ ...options, dryRun: false, eventSink }),
                      ),
                      Effect.provide(
                        layerEventSink.pipe(
                          Layer.provideMerge(SqlitePersistence.layerFromPath(config.dbPath)),
                        ),
                      ),
                    );
                  }),
                ),
                Effect.tap(() => clearPersistedServerRuntimeState(config.serverRuntimeStatePath)),
                Effect.scoped,
              );
            });

        if (flags.json) yield* printJson(summary);
        else for (const line of formatSummary(summary)) yield* Console.log(line);
        if (summary.error !== null) return yield* fail(summary.error);
      },
      Effect.provideService(References.MinimumLogLevel, "Error"),
    ),
  ),
);

export const importCommand = Command.make("import").pipe(
  Command.withDescription(`Import projects and threads into ${PRODUCT_NAME} from another app.`),
  Command.withSubcommands([importT3Command]),
);
