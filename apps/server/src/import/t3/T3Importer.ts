// @effect-diagnostics nodeBuiltinImport:off - copies attachment files beside synchronous SQLite reads.
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

import {
  CommandId,
  EventId,
  ModelSelection,
  OrchestrationV2AppThreadJson,
  OrchestrationV2CheckpointJson,
  OrchestrationV2CheckpointScopeJson,
  OrchestrationV2ConversationMessageJson,
  OrchestrationV2ExecutionNodeJson,
  OrchestrationV2PlanArtifact,
  OrchestrationV2RunAttemptJson,
  OrchestrationV2RunJson,
  OrchestrationV2SubagentJson,
  OrchestrationV2TurnItemJson,
  ProjectId,
  ProjectScript,
  ProjectTrackedFolders,
  StoredProjectIcon,
  ThreadEnvMode,
  emptyT3ImportCounts,
  T3ImportError,
  T3ImportSummary,
  type OrchestrationV2AppThread,
  type OrchestrationV2DomainEvent,
  type T3ImportCounts,
  type T3ImportProgress,
  type T3ImportStatus,
} from "@t3tools/contracts";
import { randomUuidV4 } from "@t3tools/provider-core/server/randomUuid";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import * as SqlClient from "effect/sql/SqlClient";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";

import { toSafeThreadAttachmentSegment } from "../../attachmentStore.ts";
import * as ServerConfig from "../../config.ts";
import * as EventSink from "../../orchestration-v2/EventSink.ts";
import { findStockHome } from "./stockHome.ts";
import {
  openStockSource,
  StockSourceError,
  type StockProjectRow,
  type StockSource,
  type StockThreadRows,
} from "./stockSource.ts";

/** Ids of imported rows: events, commands and mapping rows say where they came from. */
const IMPORT_PREFIX = "t3-import";

const decodeThread = Schema.decodeUnknownSync(Schema.fromJsonString(OrchestrationV2AppThreadJson));
const decodeRun = Schema.decodeUnknownSync(Schema.fromJsonString(OrchestrationV2RunJson));
const decodeAttempt = Schema.decodeUnknownSync(
  Schema.fromJsonString(OrchestrationV2RunAttemptJson),
);
const decodeNode = Schema.decodeUnknownSync(
  Schema.fromJsonString(OrchestrationV2ExecutionNodeJson),
);
const decodeSubagent = Schema.decodeUnknownSync(Schema.fromJsonString(OrchestrationV2SubagentJson));
const decodeMessage = Schema.decodeUnknownSync(
  Schema.fromJsonString(OrchestrationV2ConversationMessageJson),
);
const decodeTurnItem = Schema.decodeUnknownSync(Schema.fromJsonString(OrchestrationV2TurnItemJson));
const decodePlan = Schema.decodeUnknownSync(Schema.fromJsonString(OrchestrationV2PlanArtifact));
const decodeCheckpointScope = Schema.decodeUnknownSync(
  Schema.fromJsonString(OrchestrationV2CheckpointScopeJson),
);
const decodeCheckpoint = Schema.decodeUnknownSync(
  Schema.fromJsonString(OrchestrationV2CheckpointJson),
);
const optionalJson =
  <A>(decode: (json: string) => Option.Option<A>) =>
  (json: string | null): A | undefined =>
    json === null ? undefined : Option.getOrUndefined(decode(json));
const decodeModelSelection = optionalJson(
  Schema.decodeUnknownOption(Schema.fromJsonString(ModelSelection)),
);
const decodeScripts = optionalJson(
  Schema.decodeUnknownOption(Schema.fromJsonString(Schema.Array(ProjectScript))),
);
const decodeTrackedFolders = optionalJson(
  Schema.decodeUnknownOption(Schema.fromJsonString(ProjectTrackedFolders)),
);
const decodeProjectIcon = optionalJson(
  Schema.decodeUnknownOption(Schema.fromJsonString(StoredProjectIcon)),
);
const isThreadEnvMode = Schema.is(ThreadEnvMode);
const encodeSummary = Schema.encodeSync(Schema.fromJsonString(T3ImportSummary));
const decodeSummary = Schema.decodeUnknownOption(Schema.fromJsonString(T3ImportSummary));
const isT3ImportError = Schema.is(T3ImportError);
const isStockSourceError = Schema.is(StockSourceError);

type ImportedThread = ReturnType<typeof decodeThreadRows>;

// Work that was live in stock T3 Code cannot continue here; it is shown as interrupted.
const LIVE_STATUSES = new Set(["preparing", "queued", "starting", "pending", "running", "waiting"]);
const settle = <A extends { readonly status: string }>(entity: A): A =>
  LIVE_STATUSES.has(entity.status) ? { ...entity, status: "interrupted" } : entity;

/** Decodes one stock thread; throws when any row does not match this build's contracts. */
function decodeThreadRows(payloadJson: string, rows: StockThreadRows, projectId: ProjectId) {
  const stored = decodeThread(payloadJson);
  // Provider sessions stay with stock T3 Code, so nothing here is bound to one.
  const thread: OrchestrationV2AppThread = {
    ...stored,
    projectId,
    activeProviderThreadId: null,
  };
  return {
    thread,
    runs: rows.runs.map((row) => {
      const run = settle(decodeRun(row.payload_json));
      return run.completedAt === null && run.status === "interrupted"
        ? { ...run, completedAt: run.startedAt ?? run.requestedAt }
        : run;
    }),
    attempts: rows.attempts.map((row) => settle(decodeAttempt(row.payload_json))),
    nodes: rows.nodes.map((row) => settle(decodeNode(row.payload_json))),
    subagents: rows.subagents.map((row) => settle(decodeSubagent(row.payload_json))),
    messages: rows.messages.map((row) => {
      const message = decodeMessage(row.payload_json);
      return message.streaming ? { ...message, streaming: false } : message;
    }),
    turnItems: rows.turnItems.map((row) => settle(decodeTurnItem(row.payload_json))),
    plans: rows.plans.map((row) => decodePlan(row.payload_json)),
    checkpointScopes: rows.checkpointScopes.map((row) => decodeCheckpointScope(row.payload_json)),
    checkpoints: rows.checkpoints.map((row) => decodeCheckpoint(row.payload_json)),
    positions: rows.positions,
  };
}

/** Projection tables whose ids must be free here before a thread's rows are written. */
function idClaims(imported: ImportedThread): ReadonlyArray<{
  readonly table: string;
  readonly column: string;
  readonly ids: ReadonlyArray<string>;
}> {
  return [
    { table: "orchestration_v2_projection_runs", column: "run_id", ids: imported.runs },
    {
      table: "orchestration_v2_projection_run_attempts",
      column: "attempt_id",
      ids: imported.attempts,
    },
    { table: "orchestration_v2_projection_nodes", column: "node_id", ids: imported.nodes },
    {
      table: "orchestration_v2_projection_subagents",
      column: "subagent_id",
      ids: imported.subagents,
    },
    { table: "orchestration_v2_projection_messages", column: "message_id", ids: imported.messages },
    {
      table: "orchestration_v2_projection_turn_items",
      column: "turn_item_id",
      ids: imported.turnItems,
    },
    { table: "orchestration_v2_projection_plans", column: "plan_id", ids: imported.plans },
    {
      table: "orchestration_v2_projection_checkpoint_scopes",
      column: "scope_id",
      ids: imported.checkpointScopes,
    },
    {
      table: "orchestration_v2_projection_checkpoints",
      column: "checkpoint_id",
      ids: imported.checkpoints,
    },
  ].map((claim) => ({
    ...claim,
    ids: claim.ids.map((entity: { readonly id: string }) => entity.id),
  }));
}

const eventId = (...parts: ReadonlyArray<string>) =>
  EventId.make([IMPORT_PREFIX, ...parts].join(":"));

/** Native events in the order a live thread produces them; the thread row is restored last. */
function threadEvents(imported: ImportedThread): Array<OrchestrationV2DomainEvent> {
  const { thread } = imported;
  const threadId = thread.id;
  const at = thread.updatedAt;
  const base = { threadId, occurredAt: at };
  return [
    {
      id: eventId("thread", threadId, "created"),
      type: "thread.created",
      threadId,
      providerInstanceId: thread.providerInstanceId,
      occurredAt: thread.createdAt,
      payload: thread,
    },
    ...imported.runs.map((run): OrchestrationV2DomainEvent => ({
      ...base,
      id: eventId("run", run.id),
      type: "run.created",
      runId: run.id,
      payload: run,
    })),
    ...imported.attempts.map((attempt): OrchestrationV2DomainEvent => ({
      ...base,
      id: eventId("run-attempt", attempt.id),
      type: "run-attempt.created",
      runId: attempt.runId,
      payload: attempt,
    })),
    ...imported.nodes.map((node): OrchestrationV2DomainEvent => ({
      ...base,
      id: eventId("node", node.id),
      type: "node.updated",
      payload: node,
    })),
    ...imported.subagents.map((subagent): OrchestrationV2DomainEvent => ({
      ...base,
      id: eventId("subagent", subagent.id),
      type: "subagent.updated",
      payload: subagent,
    })),
    ...imported.checkpointScopes.map((scope): OrchestrationV2DomainEvent => ({
      ...base,
      id: eventId("checkpoint-scope", scope.id),
      type: "checkpoint-scope.created",
      payload: scope,
    })),
    ...imported.checkpoints.map((checkpoint): OrchestrationV2DomainEvent => ({
      ...base,
      id: eventId("checkpoint", checkpoint.id),
      type: "checkpoint.captured",
      payload: checkpoint,
    })),
    ...imported.plans.map((plan): OrchestrationV2DomainEvent => ({
      ...base,
      id: eventId("plan", plan.id),
      type: "plan.updated",
      payload: plan,
    })),
    ...imported.messages.map((message): OrchestrationV2DomainEvent => ({
      ...base,
      id: eventId("message", message.id),
      type: "message.updated",
      payload: message,
    })),
    ...imported.turnItems.map((item): OrchestrationV2DomainEvent => ({
      ...base,
      id: eventId("turn-item", item.id),
      type: "turn-item.updated",
      payload: item,
    })),
    {
      id: eventId("thread", threadId, "restored"),
      type: "thread.metadata-updated",
      threadId,
      providerInstanceId: thread.providerInstanceId,
      occurredAt: at,
      payload: thread,
    },
  ];
}

function normalizeRoot(path: string): string {
  const resolved = NodePath.resolve(path);
  return resolved.length > 1 ? resolved.replace(/[\\/]+$/, "") : resolved;
}

/** Which stock projects `--projects` names: ids or folders. */
function selectProjects(
  projects: ReadonlyArray<StockProjectRow>,
  filters: ReadonlyArray<string> | undefined,
): ReadonlyArray<StockProjectRow> {
  if (filters === undefined || filters.length === 0) return projects;
  const selected = new Set<StockProjectRow>();
  for (const filter of filters) {
    const root = normalizeRoot(filter);
    const matches = projects.filter(
      (project) => project.project_id === filter || normalizeRoot(project.workspace_root) === root,
    );
    if (matches.length === 0) {
      throw new StockSourceError({
        detail: `No T3 Code project has the id or folder "${filter}".`,
      });
    }
    for (const match of matches) selected.add(match);
  }
  return projects.filter((project) => selected.has(project));
}

const ensureStateTables = Effect.fn("T3Importer.ensureStateTables")(function* (
  sql: SqlClient.SqlClient,
) {
  // Kept outside the numbered migrations, which mirror stock T3 Code's history.
  yield* sql`
      CREATE TABLE IF NOT EXISTS zerobit_t3_import_items (
        kind TEXT NOT NULL,
        source_id TEXT NOT NULL,
        target_id TEXT NOT NULL,
        imported_at TEXT NOT NULL,
        PRIMARY KEY (kind, source_id)
      )
    `;
  yield* sql`
      CREATE TABLE IF NOT EXISTS zerobit_t3_import_runs (
        run_id TEXT PRIMARY KEY,
        finished_at TEXT NOT NULL,
        summary_json TEXT NOT NULL
      )
    `;
});

const stateTablesExist = (sql: SqlClient.SqlClient) =>
  sql<{ readonly count: number }>`
    SELECT COUNT(*) AS count FROM sqlite_master
    WHERE type = 'table' AND name IN ('zerobit_t3_import_items', 'zerobit_t3_import_runs')
  `.pipe(
    NodeSqliteClient.readOnly,
    Effect.map((rows) => (rows[0]?.count ?? 0) === 2),
  );

export interface T3ImportRunOptions {
  readonly home: string;
  readonly dryRun: boolean;
  readonly projects?: ReadonlyArray<string> | undefined;
  readonly attachmentsDir: string;
  /** Required unless `dryRun`; a dry run never writes. */
  readonly eventSink?: EventSink.EventSinkV2Shape | undefined;
  readonly onProgress?: (progress: T3ImportProgress) => Effect.Effect<void>;
  /** Test seam: runs before each thread's commit, inside its transaction. */
  readonly beforeThreadCommit?: (threadId: string) => Effect.Effect<void, T3ImportError>;
}

const sourceError = (cause: unknown) =>
  new T3ImportError({
    detail: isStockSourceError(cause)
      ? cause.detail
      : `Could not read T3 Code's database: ${cause instanceof Error ? cause.message : String(cause)}`,
  });

/**
 * Imports one stock T3 Code home. Each project and each thread commits in its own transaction
 * with its mapping row, so a failure leaves earlier threads whole and later ones absent, never
 * half of one; a re-run skips everything the mapping names.
 */
export const runT3Import = Effect.fn("T3Importer.run")(
  function* (options: T3ImportRunOptions) {
    const sql = yield* SqlClient.SqlClient;
    const startedAt = DateTime.formatIso(yield* DateTime.now);
    const progress = options.onProgress ?? (() => Effect.void);
    const eventSink = options.eventSink;
    if (!options.dryRun && eventSink === undefined) {
      return yield* new T3ImportError({ detail: "Importing needs the server's event sink." });
    }
    yield* progress({ phase: "reading", done: 0, total: 0 });

    const source = yield* Effect.acquireRelease(
      Effect.try({ try: () => openStockSource(options.home), catch: sourceError }),
      (opened) => Effect.sync(() => opened.close()),
    );
    const counts: { -readonly [K in keyof T3ImportCounts]: T3ImportCounts[K] } = {
      ...emptyT3ImportCounts,
    };
    const finish = Effect.fnUntraced(function* (error: string | null) {
      const summary: T3ImportSummary = {
        dryRun: options.dryRun,
        sourceHome: options.home,
        sourceSchemaVersion: source.schemaVersion,
        startedAt,
        finishedAt: DateTime.formatIso(yield* DateTime.now),
        counts: { ...counts },
        error,
      };
      if (!options.dryRun) {
        yield* sql`
          INSERT INTO zerobit_t3_import_runs (run_id, finished_at, summary_json)
          VALUES (${yield* randomUuidV4}, ${summary.finishedAt}, ${encodeSummary(summary)})
        `;
      }
      return summary;
    });

    const work = Effect.gen(function* () {
      const read = <A>(f: (opened: StockSource) => A) =>
        Effect.try({ try: () => f(source), catch: sourceError });
      if (!options.dryRun) yield* ensureStateTables(sql);
      const mappings = new Map<string, string>();
      if (yield* stateTablesExist(sql)) {
        const rows = yield* sql<{ kind: string; source_id: string; target_id: string }>`
        SELECT kind, source_id, target_id FROM zerobit_t3_import_items
      `.pipe(NodeSqliteClient.readOnly);
        for (const row of rows) mappings.set(`${row.kind}:${row.source_id}`, row.target_id);
      }

      // Projects first: every imported thread needs its project here.
      const projects = yield* read((opened) =>
        selectProjects(opened.listProjects(), options.projects),
      );
      const projectTargets = new Map<string, ProjectId>();
      for (const [index, project] of projects.entries()) {
        yield* progress({ phase: "projects", done: index, total: projects.length });
        const mapped = mappings.get(`project:${project.project_id}`);
        if (mapped !== undefined) {
          projectTargets.set(project.project_id, ProjectId.make(mapped));
          continue;
        }
        const sameFolder = yield* sql<{ readonly project_id: string }>`
        SELECT project_id FROM projection_projects
        WHERE workspace_root = ${project.workspace_root} AND deleted_at IS NULL
        LIMIT 1
      `.pipe(NodeSqliteClient.readOnly);
        const importedAt = DateTime.formatIso(yield* DateTime.now);
        if (sameFolder[0] !== undefined) {
          const target = ProjectId.make(sameFolder[0].project_id);
          projectTargets.set(project.project_id, target);
          counts.projectsMatched += 1;
          if (!options.dryRun) {
            yield* sql`
            INSERT INTO zerobit_t3_import_items (kind, source_id, target_id, imported_at)
            VALUES ('project', ${project.project_id}, ${target}, ${importedAt})
          `;
          }
          continue;
        }
        const idTaken = yield* sql<{ readonly project_id: string }>`
        SELECT project_id FROM projection_projects WHERE project_id = ${project.project_id} LIMIT 1
      `.pipe(NodeSqliteClient.readOnly);
        const target = ProjectId.make(
          idTaken.length === 0 ? project.project_id : yield* randomUuidV4,
        );
        projectTargets.set(project.project_id, target);
        counts.projects += 1;
        if (options.dryRun || eventSink === undefined) continue;
        yield* sql.withTransaction(
          Effect.gen(function* () {
            yield* sql`
            INSERT INTO zerobit_t3_import_items (kind, source_id, target_id, imported_at)
            VALUES ('project', ${project.project_id}, ${target}, ${importedAt})
          `;
            yield* commitProject(eventSink, project, target);
          }),
        );
      }
      yield* progress({ phase: "projects", done: projects.length, total: projects.length });

      const threads = (yield* read((opened) => opened.listThreads())).filter((thread) =>
        projectTargets.has(thread.project_id),
      );
      const pendingLegacy = yield* read((opened) => opened.pendingLegacyThreadIds());
      const existingThreadIds = new Set(
        (yield* sql<{ readonly thread_id: string }>`
        SELECT thread_id FROM orchestration_v2_projection_threads
      `.pipe(NodeSqliteClient.readOnly)).map((row) => row.thread_id),
      );

      for (const [index, row] of threads.entries()) {
        yield* progress({ phase: "threads", done: index, total: threads.length });
        if (mappings.has(`thread:${row.thread_id}`)) {
          counts.skippedAlreadyImported += 1;
          continue;
        }
        // Stock T3 Code fills these transcripts in when they are opened there.
        if (pendingLegacy.has(row.thread_id)) {
          counts.skippedUnreadable += 1;
          continue;
        }
        if (existingThreadIds.has(row.thread_id)) {
          counts.skippedConflicts += 1;
          continue;
        }
        const stockRows = yield* read((opened) => opened.threadRows(row.thread_id));
        const projectId = projectTargets.get(row.project_id)!;
        const decoded = Option.getOrUndefined(
          yield* Effect.option(
            Effect.try({
              try: () => decodeThreadRows(row.payload_json, stockRows, projectId),
              catch: () => new T3ImportError({ detail: `Thread ${row.thread_id} is unreadable.` }),
            }),
          ),
        );
        if (decoded === undefined) {
          counts.skippedUnreadable += 1;
          continue;
        }
        if (yield* hasIdConflict(sql, decoded)) {
          counts.skippedConflicts += 1;
          continue;
        }
        const segment = toSafeThreadAttachmentSegment(row.thread_id);
        const attachmentNames =
          segment === null
            ? []
            : yield* read((opened) => opened.attachmentFiles(row.thread_id, segment));

        if (options.dryRun || eventSink === undefined) {
          addThreadCounts(counts, decoded, attachmentNames.length);
          continue;
        }
        // Files first, removed again if the thread does not commit; the database decides.
        const copied = yield* Effect.try({
          try: () => copyAttachments(source, attachmentNames, options.attachmentsDir),
          catch: (cause) =>
            new T3ImportError({
              detail: `Could not copy attachments: ${cause instanceof Error ? cause.message : String(cause)}`,
            }),
        });
        const importedAt = DateTime.formatIso(yield* DateTime.now);
        yield* sql
          .withTransaction(
            Effect.gen(function* () {
              for (const position of decoded.positions) {
                yield* sql`
                INSERT INTO orchestration_v2_turn_item_positions (thread_id, turn_item_id, ordinal)
                VALUES (${decoded.thread.id}, ${position.turn_item_id}, ${position.ordinal})
                ON CONFLICT(thread_id, turn_item_id) DO NOTHING
              `;
              }
              yield* sql`
              INSERT INTO zerobit_t3_import_items (kind, source_id, target_id, imported_at)
              VALUES ('thread', ${row.thread_id}, ${decoded.thread.id}, ${importedAt})
            `;
              if (options.beforeThreadCommit !== undefined) {
                yield* options.beforeThreadCommit(row.thread_id);
              }
              // Last, so subscribers hear of the thread only once nothing else can fail before it.
              yield* eventSink.write({ events: threadEvents(decoded) });
            }),
          )
          .pipe(
            Effect.tapError(() => Effect.sync(() => removeFiles(copied))),
            Effect.mapError(
              (cause) =>
                new T3ImportError({
                  detail: `Importing thread ${row.thread_id} failed, so it was rolled back: ${
                    cause instanceof Error ? cause.message : String(cause)
                  }`,
                }),
            ),
          );
        addThreadCounts(counts, decoded, copied.length);
      }
      yield* progress({ phase: "threads", done: threads.length, total: threads.length });
    });

    // A failure ends the run; what committed before it stays, and the summary records why.
    const error = yield* work.pipe(
      Effect.as(null),
      Effect.catch((cause) =>
        Effect.succeed(
          isT3ImportError(cause)
            ? cause.detail
            : `The import stopped: ${cause instanceof Error ? cause.message : String(cause)}`,
        ),
      ),
    );
    return yield* finish(error);
  },
  Effect.scoped,
  Effect.mapError((cause) =>
    isT3ImportError(cause)
      ? cause
      : new T3ImportError({
          detail: `Could not record the import: ${cause instanceof Error ? cause.message : String(cause)}`,
        }),
  ),
);

function addThreadCounts(
  counts: { -readonly [K in keyof T3ImportCounts]: T3ImportCounts[K] },
  imported: ImportedThread,
  attachments: number,
) {
  counts.threads += 1;
  counts.messages += imported.messages.length;
  counts.turnItems += imported.turnItems.length;
  counts.runs += imported.runs.length;
  counts.checkpoints += imported.checkpoints.length;
  counts.attachments += attachments;
}

const hasIdConflict = Effect.fn("T3Importer.hasIdConflict")(function* (
  sql: SqlClient.SqlClient,
  imported: ImportedThread,
) {
  for (const claim of idClaims(imported)) {
    for (let index = 0; index < claim.ids.length; index += 500) {
      const ids = claim.ids.slice(index, index + 500);
      const rows = yield* sql<{ readonly found: number }>`
          SELECT 1 AS found FROM ${sql(claim.table)}
          WHERE ${sql(claim.column)} IN ${sql.in(ids)}
          LIMIT 1
        `.pipe(NodeSqliteClient.readOnly);
      if (rows.length > 0) return true;
    }
  }
  return false;
});

function copyAttachments(
  source: StockSource,
  names: ReadonlyArray<string>,
  attachmentsDir: string,
): Array<string> {
  if (names.length === 0) return [];
  NodeFS.mkdirSync(attachmentsDir, { recursive: true });
  const copied: Array<string> = [];
  try {
    for (const name of names) {
      const target = NodePath.join(attachmentsDir, name);
      if (NodeFS.existsSync(target)) continue;
      NodeFS.copyFileSync(
        NodePath.join(source.paths.attachmentsDir, name),
        target,
        NodeFS.constants.COPYFILE_EXCL,
      );
      copied.push(target);
    }
  } catch (cause) {
    removeFiles(copied);
    throw cause;
  }
  return copied;
}

function removeFiles(paths: ReadonlyArray<string>) {
  for (const path of paths) NodeFS.rmSync(path, { force: true });
}

const commitProject = Effect.fn("T3Importer.commitProject")(function* (
  eventSink: EventSink.EventSinkV2Shape,
  project: StockProjectRow,
  projectId: ProjectId,
) {
  const acceptedAt = yield* DateTime.now;
  const commandId = CommandId.make(`${IMPORT_PREFIX}:project:${project.project_id}`);
  const base = {
    aggregateKind: "project" as const,
    aggregateId: projectId,
    commandId,
    causationEventId: null,
    correlationId: commandId,
    metadata: {},
  };
  const defaultThreadEnvMode = project.default_thread_env_mode;
  yield* eventSink.commitProjectCommand({
    commandId,
    projectId,
    commandType: "project.create",
    acceptedAt,
    event: {
      ...base,
      eventId: eventId("project", project.project_id, "created"),
      occurredAt: project.created_at,
      type: "project.created",
      payload: {
        projectId,
        title:
          project.title.trim() === "" ? NodePath.basename(project.workspace_root) : project.title,
        workspaceRoot: project.workspace_root,
        defaultModelSelection: decodeModelSelection(project.default_model_selection_json) ?? null,
        defaultThreadEnvMode:
          defaultThreadEnvMode !== null && isThreadEnvMode(defaultThreadEnvMode)
            ? defaultThreadEnvMode
            : null,
        faviconPath: project.favicon_path,
        projectIcon: decodeProjectIcon(project.project_icon_json) ?? null,
        scripts: decodeScripts(project.scripts_json) ?? [],
        trackedFolders: decodeTrackedFolders(project.tracked_folders_json) ?? [],
        createdAt: project.created_at,
        updatedAt: project.created_at,
      },
    },
  });
  // Pins, archives, auto-pull and a custom title are later edits in stock T3 Code too.
  const customTitle = project.has_custom_title === 1 && project.title.trim() !== "";
  if (
    project.pinned_at === null &&
    project.archived_at === null &&
    project.auto_pull !== 1 &&
    !customTitle
  ) {
    return;
  }
  const metaCommandId = CommandId.make(`${IMPORT_PREFIX}:project:${project.project_id}:meta`);
  yield* eventSink.commitProjectCommand({
    commandId: metaCommandId,
    projectId,
    commandType: "project.meta.update",
    acceptedAt,
    event: {
      ...base,
      commandId: metaCommandId,
      correlationId: metaCommandId,
      eventId: eventId("project", project.project_id, "meta"),
      occurredAt: project.updated_at,
      type: "project.meta-updated",
      payload: {
        projectId,
        ...(customTitle ? { title: project.title } : {}),
        ...(project.auto_pull === 1 ? { autoPull: true } : {}),
        ...(project.pinned_at === null ? {} : { pinnedAt: project.pinned_at }),
        ...(project.archived_at === null ? {} : { archivedAt: project.archived_at }),
        updatedAt: project.updated_at,
      },
    },
  });
});

export class T3Importer extends Context.Service<
  T3Importer,
  {
    readonly status: Stream.Stream<T3ImportStatus>;
    readonly run: (input: {
      readonly dryRun?: boolean | undefined;
      readonly projects?: ReadonlyArray<string> | undefined;
    }) => Effect.Effect<T3ImportSummary, T3ImportError>;
  }
>()("t3/import/t3/T3Importer") {}

export interface T3ImporterLayerOptions {
  /** Finds the stock home on this host; the default probes the login shell and `~/.t3`. */
  readonly findHome?: (ownBaseDir: string) => string | undefined;
}

const readLastRun = Effect.fn("T3Importer.readLastRun")(function* (sql: SqlClient.SqlClient) {
  if (!(yield* stateTablesExist(sql))) return { imported: false, lastRun: null };
  const runs = yield* sql<{ readonly summary_json: string }>`
      SELECT summary_json FROM zerobit_t3_import_runs ORDER BY finished_at DESC LIMIT 1
    `.pipe(NodeSqliteClient.readOnly);
  const items = yield* sql<{ readonly count: number }>`
      SELECT COUNT(*) AS count FROM zerobit_t3_import_items
    `.pipe(NodeSqliteClient.readOnly);
  const lastRun =
    runs[0] === undefined ? null : Option.getOrNull(decodeSummary(runs[0].summary_json));
  return { imported: (items[0]?.count ?? 0) > 0, lastRun };
});

const probeSource = (home: string): string | null => {
  try {
    openStockSource(home).close();
    return null;
  } catch (cause) {
    return cause instanceof Error ? cause.message : String(cause);
  }
};

export const makeLayer = (options: T3ImporterLayerOptions = {}) =>
  Layer.effect(
    T3Importer,
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const eventSink = yield* EventSink.EventSinkV2;
      const config = yield* ServerConfig.ServerConfig;
      const platform = yield* HostProcess.Platform;
      const homeDirectory = yield* HostProcess.HomeDirectory;
      const shell = (yield* HostProcess.Environment).SHELL;
      const findHome =
        options.findHome ??
        ((ownBaseDir: string) => findStockHome({ ownBaseDir, platform, homeDirectory, shell }));
      const runLock = yield* Semaphore.make(1);
      const state = yield* SubscriptionRef.make<T3ImportStatus>({
        source: null,
        imported: false,
        lastRun: null,
        running: null,
      });
      // Probing the login shell can take seconds, so it runs once, off the startup path.
      let home: string | null | undefined;
      const resolveHome = Effect.sync(() => {
        if (home === undefined) home = findHome(config.baseDir) ?? null;
        return home;
      });
      const refresh = Effect.gen(function* () {
        const found = yield* resolveHome;
        const stored = yield* readLastRun(sql);
        const current = yield* SubscriptionRef.get(state);
        yield* SubscriptionRef.set(state, {
          ...current,
          ...stored,
          source: found === null ? null : { home: found, problem: probeSource(found) },
        });
      }).pipe(
        Effect.catchCause((cause) =>
          Effect.logWarning("Could not read T3 Code import status.", { cause }),
        ),
      );

      const setRunning = (running: T3ImportProgress | null) =>
        SubscriptionRef.update(state, (current) => ({ ...current, running }));

      const run = Effect.fn("T3Importer.runFromServer")(function* (input: {
        readonly dryRun?: boolean | undefined;
        readonly projects?: ReadonlyArray<string> | undefined;
      }) {
        const found = yield* resolveHome;
        if (found === null) {
          return yield* new T3ImportError({ detail: "This host has no T3 Code home to import." });
        }
        const outcome = yield* runT3Import({
          home: found,
          dryRun: input.dryRun ?? false,
          projects: input.projects,
          attachmentsDir: config.attachmentsDir,
          eventSink,
          onProgress: (progress) => setRunning(progress),
        }).pipe(
          Effect.tap((summary) => (summary.dryRun ? Effect.void : refresh)),
          Effect.ensuring(setRunning(null)),
          runLock.withPermitsIfAvailable(1),
          Effect.provideService(SqlClient.SqlClient, sql),
        );
        if (Option.isNone(outcome)) {
          return yield* new T3ImportError({ detail: "An import is already running." });
        }
        return outcome.value;
      });

      return T3Importer.of({
        status: Stream.unwrap(refresh.pipe(Effect.as(SubscriptionRef.changes(state)))),
        run,
      });
    }),
  );

export const layer = makeLayer();
