// @effect-diagnostics nodeBuiltinImport:off - builds a stock T3 Code home on disk and inspects its files.
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeSqlite from "node:sqlite";

import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import { assert, it } from "@effect/vitest";
import {
  EventId,
  MessageId,
  type ModelSelection,
  type OrchestrationV2DomainEvent,
  ProjectId,
  ProviderInstanceId,
  RunId,
  ThreadId,
  TurnItemId,
} from "@t3tools/contracts";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";

import { toSafeThreadAttachmentSegment } from "../../attachmentStore.ts";
import * as EventSink from "../../orchestration-v2/EventSink.ts";
import * as EventStore from "../../orchestration-v2/EventStore.ts";
import * as ProjectionStore from "../../orchestration-v2/ProjectionStore.ts";
import { runMigrations } from "../../persistence/Migrations.ts";
import * as SqlitePersistence from "../../persistence/Sqlite.ts";
import { findStockHome } from "./stockHome.ts";
import { checkStockSchema, MIN_SUPPORTED_STOCK_MIGRATION, openStockSource } from "./stockSource.ts";
import { runT3Import } from "./T3Importer.ts";
import { T3ImportError } from "@t3tools/contracts";

const SECRET = "stock-secret-token-do-not-copy";
const modelSelection = {
  instanceId: ProviderInstanceId.make("codex"),
  model: "gpt-5.4",
} satisfies ModelSelection;
const providerInstanceId = modelSelection.instanceId;
const encodeJson = Schema.encodeSync(Schema.fromJsonString(Schema.Unknown));

const layerZerobit = (() => {
  const database = SqlitePersistence.layerMemory;
  const stores = Layer.mergeAll(
    database,
    EventStore.layer.pipe(Layer.provideMerge(database)),
    ProjectionStore.layer.pipe(Layer.provide(NodeCrypto.layerDigest), Layer.provideMerge(database)),
  );
  return Layer.mergeAll(stores, EventSink.layer.pipe(Layer.provide(stores)));
})();

const tempDir = (prefix: string) =>
  NodeFS.realpathSync(NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), prefix)));

interface StockThreadSpec {
  readonly id: string;
  readonly projectId: string;
  readonly title: string;
  readonly createdAt: string;
  readonly deleted?: boolean;
  readonly runStatus?: "completed" | "running";
  readonly attachment?: boolean;
}

/** One stock thread written through the stock projection code, as T3 Code itself writes it. */
const threadEvents = (spec: StockThreadSpec): Array<OrchestrationV2DomainEvent> => {
  const threadId = ThreadId.make(spec.id);
  const at = DateTime.makeUnsafe(spec.createdAt);
  const later = DateTime.add(at, { minutes: 5 });
  const runId = RunId.make(`run:${spec.id}:1`);
  const userMessageId = MessageId.make(`message:${spec.id}:user`);
  const assistantMessageId = MessageId.make(`message:${spec.id}:assistant`);
  const segment = toSafeThreadAttachmentSegment(spec.id)!;
  const attachments = spec.attachment
    ? [
        {
          type: "image" as const,
          id: `${segment}-0f0e0d0c-0b0a-4908-8706-050403020100`,
          name: "screen.png",
          mimeType: "image/png",
          sizeBytes: 4,
        },
      ]
    : [];
  const itemBase = {
    threadId,
    runId,
    nodeId: null,
    providerThreadId: null,
    providerTurnId: null,
    nativeItemRef: null,
    parentItemId: null,
    title: null,
    startedAt: at,
    completedAt: later,
    updatedAt: later,
  };
  const status = spec.runStatus ?? "completed";
  const events: Array<OrchestrationV2DomainEvent> = [
    {
      id: EventId.make(`event:${spec.id}:created`),
      type: "thread.created",
      threadId,
      occurredAt: at,
      payload: {
        createdBy: "user",
        creationSource: "web",
        id: threadId,
        projectId: ProjectId.make(spec.projectId),
        title: spec.title,
        providerInstanceId,
        modelSelection,
        runtimeMode: "full-access",
        interactionMode: "default",
        branch: "feature/imported",
        worktreePath: `/tmp/stock-worktrees/${spec.id}`,
        activeProviderThreadId: null,
        lineage: { parentThreadId: null, relationshipToParent: null, rootThreadId: threadId },
        forkedFrom: null,
        createdAt: at,
        updatedAt: later,
        archivedAt: null,
        settledOverride: null,
        settledAt: null,
        pinnedAt: at,
        lastVisitedAt: null,
        deletedAt: spec.deleted ? later : null,
      },
    },
    {
      id: EventId.make(`event:${spec.id}:run`),
      type: "run.created",
      threadId,
      runId,
      occurredAt: at,
      payload: {
        id: runId,
        threadId,
        ordinal: 1,
        providerInstanceId,
        modelSelection,
        providerThreadId: null,
        userMessageId,
        rootNodeId: `node:${spec.id}:root` as never,
        activeAttemptId: null,
        status,
        requestedAt: at,
        startedAt: at,
        completedAt: status === "completed" ? later : null,
        checkpointId: null,
        contextHandoffId: null,
      },
    },
  ];
  for (const [messageId, role, text, ordinal] of [
    [userMessageId, "user", `Question for ${spec.title}`, 1],
    [assistantMessageId, "assistant", `Answer for ${spec.title}`, 2],
  ] as const) {
    events.push(
      {
        id: EventId.make(`event:${messageId}`),
        type: "message.updated",
        threadId,
        occurredAt: later,
        payload: {
          createdBy: role === "user" ? "user" : "agent",
          creationSource: "server",
          id: messageId,
          threadId,
          runId,
          nodeId: null,
          role,
          text,
          attachments: role === "user" ? attachments : [],
          streaming: role === "assistant" && status === "running",
          createdAt: ordinal === 1 ? at : later,
          updatedAt: later,
        },
      },
      {
        id: EventId.make(`event:${messageId}:item`),
        type: "turn-item.updated",
        threadId,
        occurredAt: later,
        payload:
          role === "user"
            ? {
                ...itemBase,
                id: TurnItemId.make(`item:${messageId}`),
                ordinal: 1_000_000 + ordinal,
                status: "completed",
                createdBy: "user",
                creationSource: "server",
                type: "user_message",
                messageId,
                inputIntent: "turn_start",
                text,
                attachments,
              }
            : {
                ...itemBase,
                id: TurnItemId.make(`item:${messageId}`),
                ordinal: 1_000_000 + ordinal,
                status: status === "running" ? "running" : "completed",
                type: "assistant_message",
                messageId,
                text,
                streaming: status === "running",
              },
      },
    );
  }
  return events;
};

const writeStockThread = Effect.fn("test.writeStockThread")(function* (spec: StockThreadSpec) {
  const sql = yield* SqlClient.SqlClient;
  const store = yield* ProjectionStore.ProjectionStoreV2;
  for (const event of threadEvents(spec)) {
    yield* store.apply(event);
    if (event.type === "turn-item.updated") {
      yield* sql`
        INSERT INTO orchestration_v2_turn_item_positions (thread_id, turn_item_id, ordinal)
        VALUES (${event.threadId}, ${event.payload.id}, ${event.payload.ordinal})
      `;
    }
  }
});

// Fresh: the memoized projection store would otherwise write into the Zerobit database.
const stockLayer = (dbPath: string) =>
  Layer.fresh(ProjectionStore.layer).pipe(
    Layer.provide(NodeCrypto.layerDigest),
    Layer.provideMerge(NodeSqliteClient.layer({ filename: dbPath })),
  );

/**
 * A stock T3 Code home built by this build's migrations up to the stock version, holding two
 * live projects (one pinned), one deleted project, three threads (one deleted, one mid-run with an
 * attachment) and credentials and settings that must never be copied.
 */
const buildStockHome = Effect.fn("test.buildStockHome")(function* () {
  const home = tempDir("stock-t3-home-");
  const userdata = NodePath.join(home, "userdata");
  NodeFS.mkdirSync(NodePath.join(userdata, "attachments"), { recursive: true });
  NodeFS.mkdirSync(NodePath.join(userdata, "secrets"), { recursive: true });
  NodeFS.writeFileSync(NodePath.join(userdata, "secrets", "codex.key"), SECRET);
  NodeFS.writeFileSync(NodePath.join(userdata, "settings.json"), encodeJson({ token: SECRET }));
  const attachmentThread = "11111111-1111-4111-8111-111111111111";
  const segment = toSafeThreadAttachmentSegment(attachmentThread)!;
  NodeFS.writeFileSync(
    NodePath.join(userdata, "attachments", `${segment}-0f0e0d0c-0b0a-4908-8706-050403020100.png`),
    "png!",
  );
  const dbPath = NodePath.join(userdata, "statev2.sqlite");
  yield* Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* sql`PRAGMA journal_mode = WAL`;
    yield* runMigrations({ toMigrationInclusive: MIN_SUPPORTED_STOCK_MIGRATION });
    yield* sql`
      INSERT INTO projection_projects (
        project_id, title, workspace_root, scripts_json, created_at, updated_at, deleted_at,
        pinned_at, auto_pull, has_custom_title
      ) VALUES
        ('project-a', 'Repo A', '/tmp/stock-repos/a', '[]', '2026-01-01T00:00:00.000Z',
          '2026-01-02T00:00:00.000Z', NULL, '2026-01-02T00:00:00.000Z', 1, 1),
        ('project-b', 'Repo B', '/tmp/stock-repos/b', '[]', '2026-01-03T00:00:00.000Z',
          '2026-01-03T00:00:00.000Z', NULL, NULL, 0, 0),
        ('project-gone', 'Gone', '/tmp/stock-repos/gone', '[]', '2026-01-01T00:00:00.000Z',
          '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z', NULL, 0, 0)
    `;
    yield* sql`
      INSERT INTO auth_sessions (session_id, subject, scopes, method, issued_at, expires_at)
      VALUES (${SECRET}, 'owner', '[]', 'pairing', '2026-01-01T00:00:00.000Z', '2027-01-01T00:00:00.000Z')
    `;
    yield* writeStockThread({
      id: attachmentThread,
      projectId: "project-a",
      title: "Running thread",
      createdAt: "2026-02-02T10:00:00.000Z",
      runStatus: "running",
      attachment: true,
    });
    yield* writeStockThread({
      id: "22222222-2222-4222-8222-222222222222",
      projectId: "project-b",
      title: "Done thread",
      createdAt: "2026-02-01T10:00:00.000Z",
    });
    yield* writeStockThread({
      id: "33333333-3333-4333-8333-333333333333",
      projectId: "project-b",
      title: "Deleted thread",
      createdAt: "2026-02-03T10:00:00.000Z",
      deleted: true,
    });
  }).pipe(Effect.provide(stockLayer(dbPath)));
  return { home, dbPath, attachmentThread };
});

/** Adds a thread the way stock T3 Code does while the importer may be reading. */
const addStockThread = (dbPath: string, spec: StockThreadSpec) =>
  writeStockThread(spec).pipe(Effect.provide(stockLayer(dbPath)));

const countRows = Effect.fn("test.countRows")(function* (table: string, where = "1 = 1") {
  const sql = yield* SqlClient.SqlClient;
  const rows = yield* sql<{ readonly count: number }>`
    SELECT COUNT(*) AS count FROM ${sql(table)} WHERE ${sql.unsafe(where)}
  `;
  return rows[0]?.count ?? 0;
});

const importOnce = Effect.fn("test.importOnce")(function* (
  home: string,
  attachmentsDir: string,
  options: Partial<Parameters<typeof runT3Import>[0]> = {},
) {
  const eventSink = yield* EventSink.EventSinkV2;
  return yield* runT3Import({
    home,
    dryRun: false,
    attachmentsDir,
    eventSink,
    ...options,
  });
});

it.effect("imports projects, threads, turns and attachments as native rows", () =>
  Effect.gen(function* () {
    const stock = yield* buildStockHome();
    const attachmentsDir = NodePath.join(tempDir("zerobit-attachments-"), "attachments");
    const summary = yield* importOnce(stock.home, attachmentsDir);

    assert.isNull(summary.error);
    assert.equal(summary.sourceSchemaVersion, MIN_SUPPORTED_STOCK_MIGRATION);
    assert.deepInclude(summary.counts, {
      projects: 2,
      projectsMatched: 0,
      threads: 2,
      messages: 4,
      turnItems: 4,
      runs: 2,
      attachments: 1,
      skippedAlreadyImported: 0,
      skippedConflicts: 0,
      skippedUnreadable: 0,
    });

    const sql = yield* SqlClient.SqlClient;
    const projects = yield* sql<{
      readonly project_id: string;
      readonly pinned_at: string | null;
      readonly auto_pull: number;
      readonly created_at: string;
    }>`SELECT project_id, pinned_at, auto_pull, created_at FROM projection_projects ORDER BY project_id`;
    assert.deepEqual(
      projects.map((row) => [row.project_id, row.pinned_at, row.auto_pull, row.created_at]),
      [
        ["project-a", "2026-01-02T00:00:00.000Z", 1, "2026-01-01T00:00:00.000Z"],
        ["project-b", null, 0, "2026-01-03T00:00:00.000Z"],
      ],
    );

    // The sidebar reads the shell snapshot: imported threads appear there like native ones.
    const projection = yield* ProjectionStore.ProjectionStoreV2;
    const shell = yield* projection.getShellSnapshot();
    assert.deepEqual(shell.threads.map((thread) => thread.id).toSorted(), [
      stock.attachmentThread,
      "22222222-2222-4222-8222-222222222222",
    ]);
    const running = shell.threads.find((thread) => thread.id === stock.attachmentThread)!;
    assert.equal(running.title, "Running thread");
    assert.equal(DateTime.formatIso(running.createdAt), "2026-02-02T10:00:00.000Z");
    assert.isNotNull(running.pinnedAt);

    // Work that was live in stock T3 Code is settled here, never resumed.
    const runs = yield* sql<{ readonly status: string }>`
      SELECT status FROM orchestration_v2_projection_runs WHERE thread_id = ${stock.attachmentThread}
    `;
    assert.deepEqual(
      runs.map((row) => row.status),
      ["interrupted"],
    );
    assert.equal(yield* countRows("orchestration_v2_projection_messages", "streaming = 1"), 0);
    assert.equal(
      yield* countRows("orchestration_v2_projection_turn_items", "status = 'running'"),
      0,
    );
    assert.equal(yield* countRows("orchestration_v2_turn_item_positions"), 4);
    // Written through the event sink, so the event log holds them too.
    assert.isAbove(yield* countRows("orchestration_events", "event_id LIKE 't3-import:%'"), 0);

    assert.deepEqual(NodeFS.readdirSync(attachmentsDir), [
      `${toSafeThreadAttachmentSegment(stock.attachmentThread)}-0f0e0d0c-0b0a-4908-8706-050403020100.png`,
    ]);
  }).pipe(Effect.provide(layerZerobit)),
);

it.effect("re-running skips imported threads and adds only new ones", () =>
  Effect.gen(function* () {
    const stock = yield* buildStockHome();
    const attachmentsDir = NodePath.join(tempDir("zerobit-attachments-"), "attachments");
    yield* importOnce(stock.home, attachmentsDir);
    yield* addStockThread(stock.dbPath, {
      id: "44444444-4444-4444-8444-444444444444",
      projectId: "project-a",
      title: "New in stock",
      createdAt: "2026-03-01T10:00:00.000Z",
    });

    const second = yield* importOnce(stock.home, attachmentsDir);
    assert.isNull(second.error);
    assert.deepInclude(second.counts, {
      projects: 0,
      threads: 1,
      messages: 2,
      skippedAlreadyImported: 2,
      attachments: 0,
    });
    assert.equal(yield* countRows("orchestration_v2_projection_threads"), 3);
    assert.equal(yield* countRows("projection_projects"), 2);

    const third = yield* importOnce(stock.home, attachmentsDir);
    assert.deepInclude(third.counts, { threads: 0, skippedAlreadyImported: 3 });
  }).pipe(Effect.provide(layerZerobit)),
);

it.effect("a dry run counts what it would import and writes nothing", () =>
  Effect.gen(function* () {
    const stock = yield* buildStockHome();
    const attachmentsDir = NodePath.join(tempDir("zerobit-attachments-"), "attachments");
    const summary = yield* importOnce(stock.home, attachmentsDir, {
      dryRun: true,
      eventSink: undefined,
    });
    assert.isTrue(summary.dryRun);
    assert.deepInclude(summary.counts, { projects: 2, threads: 2, messages: 4, attachments: 1 });
    assert.equal(yield* countRows("orchestration_v2_projection_threads"), 0);
    assert.equal(yield* countRows("projection_projects"), 0);
    assert.equal(yield* countRows("sqlite_master", "name LIKE 'zerobit_t3_import_%'"), 0);
    assert.isFalse(NodeFS.existsSync(attachmentsDir));
  }).pipe(Effect.provide(layerZerobit)),
);

it.effect("a failing thread rolls back whole and a re-run finishes the import", () =>
  Effect.gen(function* () {
    const stock = yield* buildStockHome();
    const attachmentsDir = NodePath.join(tempDir("zerobit-attachments-"), "attachments");
    const failing = stock.attachmentThread;
    const first = yield* importOnce(stock.home, attachmentsDir, {
      beforeThreadCommit: (threadId) =>
        threadId === failing
          ? Effect.fail(new T3ImportError({ detail: "disk full" }))
          : Effect.void,
    });
    assert.include(first.error ?? "", "rolled back");
    assert.deepInclude(first.counts, { threads: 1, messages: 2, attachments: 0 });
    // The thread before it committed whole; the failing one left nothing behind.
    const done = "22222222-2222-4222-8222-222222222222";
    const scoped = (table: string) => countRows(table, `thread_id = '${failing}'`);
    assert.equal(yield* countRows("orchestration_v2_projection_threads"), 1);
    assert.equal(
      yield* countRows("orchestration_v2_projection_messages", `thread_id = '${done}'`),
      2,
    );
    assert.equal(
      yield* countRows("orchestration_v2_projection_turn_items", `thread_id = '${done}'`),
      2,
    );
    assert.equal(yield* scoped("orchestration_v2_projection_threads"), 0);
    assert.equal(yield* scoped("orchestration_v2_projection_messages"), 0);
    assert.equal(yield* scoped("orchestration_v2_projection_turn_items"), 0);
    assert.equal(yield* scoped("orchestration_v2_projection_runs"), 0);
    assert.equal(yield* scoped("orchestration_v2_turn_item_positions"), 0);
    assert.equal(yield* countRows("zerobit_t3_import_items", `source_id = '${failing}'`), 0);
    assert.deepEqual(
      NodeFS.existsSync(attachmentsDir) ? NodeFS.readdirSync(attachmentsDir) : [],
      [],
    );
    // Projects committed before the failure stay, whole.
    assert.equal(yield* countRows("projection_projects"), 2);

    const second = yield* importOnce(stock.home, attachmentsDir);
    assert.isNull(second.error);
    assert.deepInclude(second.counts, {
      projects: 0,
      threads: 1,
      messages: 2,
      attachments: 1,
      skippedAlreadyImported: 1,
    });
  }).pipe(Effect.provide(layerZerobit)),
);

it.effect("never copies sessions, credentials or settings", () =>
  Effect.gen(function* () {
    const stock = yield* buildStockHome();
    const zerobitHome = tempDir("zerobit-home-");
    const attachmentsDir = NodePath.join(zerobitHome, "attachments");
    yield* importOnce(stock.home, attachmentsDir);

    assert.equal(yield* countRows("auth_sessions"), 0);
    assert.deepEqual(NodeFS.readdirSync(zerobitHome), ["attachments"]);
    const sql = yield* SqlClient.SqlClient;
    const tables = yield* sql<{ readonly name: string }>`
      SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'
    `;
    for (const { name } of tables) {
      const columns = yield* sql<{ readonly name: string; readonly type: string }>`
        SELECT name, type FROM pragma_table_info(${name})
      `;
      for (const column of columns.filter((entry) => /TEXT|^$/i.test(entry.type))) {
        const leaked = yield* sql<{ readonly count: number }>`
          SELECT COUNT(*) AS count FROM ${sql(name)}
          WHERE CAST(${sql(column.name)} AS TEXT) LIKE ${`%${SECRET}%`}
        `;
        assert.equal(leaked[0]?.count, 0, `${name}.${column.name} holds a stock secret`);
      }
    }
  }).pipe(Effect.provide(layerZerobit)),
);

it.effect("refuses a stock schema it does not know and changes nothing", () =>
  Effect.gen(function* () {
    const stock = yield* buildStockHome();
    const writer = new NodeSqlite.DatabaseSync(stock.dbPath);
    writer.exec(
      "INSERT INTO effect_sql_migrations (migration_id, name) VALUES (9999, 'FromTheFuture')",
    );
    writer.close();
    const attachmentsDir = NodePath.join(tempDir("zerobit-attachments-"), "attachments");
    const failure = yield* importOnce(stock.home, attachmentsDir).pipe(Effect.flip);
    assert.include(failure.detail, "schema version 9999");
    assert.equal(yield* countRows("orchestration_v2_projection_threads"), 0);
    assert.equal(yield* countRows("projection_projects"), 0);

    const older = checkStockSchema([{ id: 1, name: "OrchestrationEvents" }]);
    assert.isFalse(older.ok);
    const renamed = checkStockSchema([{ id: 1, name: "SomethingElse" }]);
    assert.isFalse(renamed.ok);
  }).pipe(Effect.provide(layerZerobit)),
);

it.effect("reads one WAL snapshot while T3 Code keeps writing, and never writes its home", () =>
  Effect.gen(function* () {
    const stock = yield* buildStockHome();
    const userdata = NodePath.dirname(stock.dbPath);

    // Quiescent: no WAL, so the importer reads a private copy and creates nothing beside it.
    const before = NodeFS.readdirSync(userdata).toSorted();
    const quiet = openStockSource(stock.home);
    assert.equal(quiet.listThreads().length, 2);
    quiet.close();
    assert.deepEqual(NodeFS.readdirSync(userdata).toSorted(), before);

    // Running: T3 Code holds the database open in WAL mode and keeps committing.
    const t3 = new NodeSqlite.DatabaseSync(stock.dbPath);
    t3.exec("PRAGMA journal_mode = WAL");
    t3.exec("BEGIN IMMEDIATE; COMMIT;");
    const source = openStockSource(stock.home);
    try {
      assert.equal(source.listThreads().length, 2);
      // A writer commits while the snapshot is open: never blocked, never seen.
      t3.exec("PRAGMA busy_timeout = 0");
      const thread = t3
        .prepare("SELECT payload_json FROM orchestration_v2_projection_threads WHERE thread_id = ?")
        .get("22222222-2222-4222-8222-222222222222") as { payload_json: string };
      t3.prepare(
        `INSERT INTO orchestration_v2_projection_threads (
          thread_id, project_id, title, default_provider, runtime_mode, interaction_mode,
          created_at, updated_at, payload_json
        ) VALUES (?, 'project-b', 'Written mid-import', 'codex', 'full-access', 'default', ?, ?, ?)`,
      ).run(
        "55555555-5555-4555-8555-555555555555",
        "2026-04-01T00:00:00.000Z",
        "2026-04-01T00:00:00.000Z",
        thread.payload_json.replaceAll(
          "22222222-2222-4222-8222-222222222222",
          "55555555-5555-4555-8555-555555555555",
        ),
      );
      assert.equal(source.listThreads().length, 2);
    } finally {
      source.close();
    }
    const after = openStockSource(stock.home);
    assert.equal(after.listThreads().length, 3);
    after.close();
    t3.close();
  }),
);

it("finds stock T3 Code's home from the login shell, never its own", () => {
  const home = tempDir("home-");
  const custom = NodePath.join(home, "custom-t3");
  NodeFS.mkdirSync(NodePath.join(custom, "userdata"), { recursive: true });
  NodeFS.writeFileSync(NodePath.join(custom, "userdata", "statev2.sqlite"), "");
  const fromShell = () => ({ T3CODE_HOME: custom });
  assert.equal(
    findStockHome({
      ownBaseDir: NodePath.join(home, "zerobit"),
      homeDirectory: home,
      platform: "darwin",
      readShellEnvironment: fromShell,
    }),
    custom,
  );
  assert.isUndefined(
    findStockHome({
      ownBaseDir: custom,
      homeDirectory: home,
      platform: "darwin",
      readShellEnvironment: fromShell,
    }),
  );
  // Without the variable it looks in the default home, which this one lacks.
  assert.isUndefined(
    findStockHome({
      ownBaseDir: NodePath.join(home, "zerobit"),
      homeDirectory: home,
      platform: "darwin",
      readShellEnvironment: () => ({}),
    }),
  );
});
