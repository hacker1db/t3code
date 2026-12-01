// @effect-diagnostics nodeBuiltinImport:off - reads stock T3 Code's database synchronously and read-only.
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeSqlite from "node:sqlite";
import * as NodeURL from "node:url";

import * as Schema from "effect/Schema";

import { parseThreadSegmentFromAttachmentId } from "../../attachmentStore.ts";
import { migrationManifest } from "../../persistence/Migrations.ts";

/**
 * The oldest stock schema this importer reads: the version on the owner's Mac when it was written.
 * Older stock homes lack columns it selects, so they are refused rather than guessed at.
 */
export const MIN_SUPPORTED_STOCK_MIGRATION = 119;

export class StockSourceError extends Schema.TaggedError<StockSourceError>()("StockSourceError", {
  detail: Schema.String,
}) {
  override get message(): string {
    return this.detail;
  }
}

const isStockSourceError = Schema.is(StockSourceError);
const describeCause = (cause: unknown) => (cause instanceof Error ? cause.message : String(cause));

export interface StockPaths {
  readonly home: string;
  readonly userdataDir: string;
  readonly dbPath: string;
  readonly attachmentsDir: string;
}

function stockPaths(home: string): StockPaths {
  const userdataDir = NodePath.join(home, "userdata");
  return {
    home,
    userdataDir,
    dbPath: NodePath.join(userdataDir, "statev2.sqlite"),
    attachmentsDir: NodePath.join(userdataDir, "attachments"),
  };
}

export type StockSchemaCheck =
  | { readonly ok: true; readonly head: number }
  | { readonly ok: false; readonly problem: string };

/**
 * Stock T3 Code shares this build's migration history up to the fork point. A recorded history is
 * supported when every row matches this build's manifest and its head is at least the minimum.
 */
export function checkStockSchema(
  recorded: ReadonlyArray<{ readonly id: number; readonly name: string }>,
): StockSchemaCheck {
  if (recorded.length === 0) {
    return { ok: false, problem: "The T3 Code database records no schema migrations." };
  }
  const known = new Map<number, string>(migrationManifest.map(([id, name]) => [id, name]));
  const buildHead = Math.max(...known.keys());
  const head = Math.max(...recorded.map((row) => row.id));
  const describe = `schema version ${head}`;
  for (const row of recorded) {
    const name = known.get(row.id);
    if (name !== row.name) {
      return {
        ok: false,
        problem: `T3 Code's database has ${describe}, which this build does not know (migration ${row.id} is "${row.name}"${name === undefined ? "" : `, expected "${name}"`}). Update to a newer build to import it.`,
      };
    }
  }
  if (head < MIN_SUPPORTED_STOCK_MIGRATION) {
    return {
      ok: false,
      problem: `T3 Code's database has ${describe}; importing needs ${MIN_SUPPORTED_STOCK_MIGRATION} through ${buildHead}. Update T3 Code, open it once, then import.`,
    };
  }
  return { ok: true, head };
}

export interface StockProjectRow {
  readonly project_id: string;
  readonly title: string;
  readonly workspace_root: string;
  readonly scripts_json: string;
  readonly created_at: string;
  readonly updated_at: string;
  readonly default_model_selection_json: string | null;
  readonly default_thread_env_mode: string | null;
  readonly favicon_path: string | null;
  readonly auto_pull: number;
  readonly project_icon_json: string | null;
  readonly pinned_at: string | null;
  readonly archived_at: string | null;
  readonly has_custom_title: number;
  readonly tracked_folders_json: string | null;
}

export interface StockThreadRow {
  readonly thread_id: string;
  readonly project_id: string;
  readonly created_at: string;
  readonly payload_json: string;
}

export interface StockPayloadRow {
  readonly payload_json: string;
}

export interface StockPositionRow {
  readonly turn_item_id: string;
  readonly ordinal: number;
}

export interface StockThreadRows {
  readonly runs: ReadonlyArray<StockPayloadRow>;
  readonly attempts: ReadonlyArray<StockPayloadRow>;
  readonly nodes: ReadonlyArray<StockPayloadRow>;
  readonly subagents: ReadonlyArray<StockPayloadRow>;
  readonly messages: ReadonlyArray<StockPayloadRow>;
  readonly turnItems: ReadonlyArray<StockPayloadRow>;
  readonly plans: ReadonlyArray<StockPayloadRow>;
  readonly checkpointScopes: ReadonlyArray<StockPayloadRow>;
  readonly checkpoints: ReadonlyArray<StockPayloadRow>;
  readonly positions: ReadonlyArray<StockPositionRow>;
}

export interface StockSource {
  readonly paths: StockPaths;
  readonly schemaVersion: number;
  readonly listProjects: () => ReadonlyArray<StockProjectRow>;
  readonly listThreads: () => ReadonlyArray<StockThreadRow>;
  /** Threads stock T3 Code migrated from its v1 tables without their full transcript yet. */
  readonly pendingLegacyThreadIds: () => ReadonlySet<string>;
  readonly threadRows: (threadId: string) => StockThreadRows;
  /** File names in the stock attachments folder that belong to the thread. */
  readonly attachmentFiles: (threadId: string, threadSegment: string) => ReadonlyArray<string>;
  readonly close: () => void;
}

function rows<A>(db: NodeSqlite.DatabaseSync, sql: string, ...params: Array<string>): Array<A> {
  return db.prepare(sql).all(...params) as unknown as Array<A>;
}

function tableExists(db: NodeSqlite.DatabaseSync, name: string): boolean {
  return (
    db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(name) !==
    undefined
  );
}

// A clone is instant on APFS and Btrfs; elsewhere it falls back to a plain copy.
function copyQuiescentDatabase(dbPath: string): { readonly dir: string; readonly copy: string } {
  const dir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "zerobit-t3-import-"));
  const copy = NodePath.join(dir, "statev2.sqlite");
  try {
    const before = NodeFS.statSync(dbPath);
    NodeFS.copyFileSync(dbPath, copy, NodeFS.constants.COPYFILE_FICLONE);
    const after = NodeFS.statSync(dbPath);
    if (
      NodeFS.existsSync(`${dbPath}-wal`) ||
      before.mtimeMs !== after.mtimeMs ||
      before.size !== after.size
    ) {
      throw new StockSourceError({
        detail: "T3 Code started writing its database during the import. Try again.",
      });
    }
    return { dir, copy };
  } catch (cause) {
    NodeFS.rmSync(dir, { recursive: true, force: true });
    throw cause;
  }
}

// Nothing writes the private copy, so SQLite may skip locking and never creates WAL files for it.
function immutableUrl(path: string): URL {
  const url = NodeURL.pathToFileURL(path);
  url.search = "?immutable=1";
  return url;
}

/**
 * Opens stock T3 Code's database without writing to its home. While T3 Code runs (its WAL exists)
 * the database is opened read-only and one read transaction pins a consistent snapshot; WAL
 * readers never block its writers. With no WAL, a read-only open would create `-wal` and `-shm`
 * files beside it, so the importer reads a temporary copy instead, removed on close.
 */
export function openStockSource(home: string): StockSource {
  const paths = stockPaths(home);
  if (!NodeFS.existsSync(paths.dbPath)) {
    throw new StockSourceError({ detail: `No T3 Code database at ${paths.dbPath}.` });
  }
  const live = NodeFS.existsSync(`${paths.dbPath}-wal`) && NodeFS.existsSync(`${paths.dbPath}-shm`);
  const temp = live ? undefined : copyQuiescentDatabase(paths.dbPath);
  let db: NodeSqlite.DatabaseSync;
  try {
    db =
      temp === undefined
        ? new NodeSqlite.DatabaseSync(paths.dbPath, { readOnly: true })
        : new NodeSqlite.DatabaseSync(immutableUrl(temp.copy), { readOnly: true });
  } catch (cause) {
    if (temp !== undefined) NodeFS.rmSync(temp.dir, { recursive: true, force: true });
    throw new StockSourceError({
      detail: `Could not open ${paths.dbPath} read-only: ${describeCause(cause)}`,
    });
  }
  let closed = false;
  const close = () => {
    if (closed) return;
    closed = true;
    try {
      if (db.isTransaction) db.exec("ROLLBACK");
    } catch {
      // A read-only snapshot has nothing to undo.
    }
    try {
      db.close();
    } finally {
      if (temp !== undefined) NodeFS.rmSync(temp.dir, { recursive: true, force: true });
    }
  };
  try {
    db.exec("PRAGMA query_only = ON");
    // One snapshot for the whole run: rows read later never see writes T3 Code commits meanwhile.
    db.exec("BEGIN");
    if (!tableExists(db, "effect_sql_migrations")) {
      throw new StockSourceError({ detail: "The T3 Code database records no schema migrations." });
    }
    const recorded = rows<{ migration_id: number; name: string }>(
      db,
      "SELECT migration_id, name FROM effect_sql_migrations ORDER BY migration_id",
    ).map((row) => ({ id: Number(row.migration_id), name: String(row.name) }));
    const schema = checkStockSchema(recorded);
    if (!schema.ok) throw new StockSourceError({ detail: schema.problem });

    let attachmentNames: ReadonlyArray<string> | undefined;
    const listAttachments = () => {
      attachmentNames ??= NodeFS.existsSync(paths.attachmentsDir)
        ? NodeFS.readdirSync(paths.attachmentsDir, { withFileTypes: true })
            .filter((entry) => entry.isFile())
            .map((entry) => entry.name)
        : [];
      return attachmentNames;
    };

    return {
      paths,
      schemaVersion: schema.head,
      listProjects: () =>
        rows<StockProjectRow>(
          db,
          `SELECT project_id, title, workspace_root, scripts_json, created_at, updated_at,
             default_model_selection_json, default_thread_env_mode, favicon_path, auto_pull,
             project_icon_json, pinned_at, archived_at, has_custom_title, tracked_folders_json
           FROM projection_projects
           WHERE deleted_at IS NULL
           ORDER BY created_at ASC, project_id ASC`,
        ),
      listThreads: () =>
        rows<StockThreadRow>(
          db,
          `SELECT thread_id, project_id, created_at, payload_json
           FROM orchestration_v2_projection_threads
           WHERE deleted_at IS NULL
           ORDER BY created_at ASC, thread_id ASC`,
        ),
      pendingLegacyThreadIds: () =>
        new Set(
          tableExists(db, "orchestration_v2_legacy_imports")
            ? rows<{ thread_id: string }>(
                db,
                "SELECT thread_id FROM orchestration_v2_legacy_imports WHERE transcript_imported_at IS NULL",
              ).map((row) => row.thread_id)
            : [],
        ),
      threadRows: (threadId) => ({
        runs: rows(
          db,
          "SELECT payload_json FROM orchestration_v2_projection_runs WHERE thread_id = ? ORDER BY ordinal, run_id",
          threadId,
        ),
        attempts: rows(
          db,
          "SELECT payload_json FROM orchestration_v2_projection_run_attempts WHERE thread_id = ? ORDER BY run_id, attempt_ordinal",
          threadId,
        ),
        nodes: rows(
          db,
          "SELECT payload_json FROM orchestration_v2_projection_nodes WHERE thread_id = ? ORDER BY started_at, node_id",
          threadId,
        ),
        subagents: rows(
          db,
          "SELECT payload_json FROM orchestration_v2_projection_subagents WHERE thread_id = ? ORDER BY started_at, subagent_id",
          threadId,
        ),
        messages: rows(
          db,
          "SELECT payload_json FROM orchestration_v2_projection_messages WHERE thread_id = ? ORDER BY created_at, message_id",
          threadId,
        ),
        turnItems: rows(
          db,
          "SELECT payload_json FROM orchestration_v2_projection_turn_items WHERE thread_id = ? ORDER BY ordinal, turn_item_id",
          threadId,
        ),
        plans: rows(
          db,
          "SELECT payload_json FROM orchestration_v2_projection_plans WHERE thread_id = ? ORDER BY plan_id",
          threadId,
        ),
        checkpointScopes: rows(
          db,
          "SELECT payload_json FROM orchestration_v2_projection_checkpoint_scopes WHERE thread_id = ? ORDER BY created_at, scope_id",
          threadId,
        ),
        checkpoints: rows(
          db,
          "SELECT payload_json FROM orchestration_v2_projection_checkpoints WHERE thread_id = ? ORDER BY captured_at, checkpoint_id",
          threadId,
        ),
        positions: rows<StockPositionRow>(
          db,
          "SELECT turn_item_id, ordinal FROM orchestration_v2_turn_item_positions WHERE thread_id = ? ORDER BY ordinal",
          threadId,
        ).map((row) => ({ turn_item_id: row.turn_item_id, ordinal: Number(row.ordinal) })),
      }),
      attachmentFiles: (_threadId, threadSegment) =>
        listAttachments().filter((name) => {
          const dot = name.indexOf(".");
          const id = dot === -1 ? name : name.slice(0, dot);
          return parseThreadSegmentFromAttachmentId(id) === threadSegment;
        }),
      close,
    };
  } catch (cause) {
    close();
    throw isStockSourceError(cause)
      ? cause
      : new StockSourceError({ detail: `Could not read ${paths.dbPath}: ${describeCause(cause)}` });
  }
}
