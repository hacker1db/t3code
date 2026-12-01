// @effect-diagnostics nodeBuiltinImport:off - snapshots the database with node:sqlite's online backup before the Effect SQL client opens it.
import * as NodeFS from "node:fs";
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";
import * as NodeSqlite from "node:sqlite";

import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

import { BUILD_MIGRATION_HEAD, recordedMigrations } from "./databaseMigrationHead.ts";
import { PRODUCT_NAME } from "@t3tools/brand";

/**
 * Before migrating an existing database forward, copy it and its settings to
 * `<T3 home>/backups/pre-migration-<time>-m<from>-to-m<to>/`. Going back to the build that wrote it
 * cannot undo a migration; this copy can.
 */
const PRE_MIGRATION_BACKUPS_DIRECTORY = "backups";
const BACKUP_PREFIX = "pre-migration-";
/** Each backup is a full database copy; keep a few so a bad release can still be rolled back. */
const BACKUPS_KEPT = 3;

/** Files in the state directory that a rollback needs beside the database. Symlinks are copied as their contents. */
const SETTINGS_FILES = [
  "settings.json",
  "desktop-settings.json",
  "client-settings.json",
  "keybindings.json",
  "saved-environments.json",
  "connection-catalog.json",
] as const;

interface PreMigrationBackup {
  readonly directory: string;
  readonly fromMigration: number;
  readonly toMigration: number;
}

const timestamp = (now: Date) => now.toISOString().replace(/[:.]/g, "-");

/** The highest migration an existing database records, when this build would add newer ones. */
function pendingForwardMigration(dbPath: string): number | undefined {
  if (!NodeFS.existsSync(dbPath)) return undefined;
  const recorded = recordedMigrations(dbPath);
  // Unreadable history: the migrator reports that itself. No history: a new, empty database.
  if (recorded === null || recorded.length === 0) return undefined;
  const from = Math.max(...recorded.map(({ id }) => id));
  return from < BUILD_MIGRATION_HEAD ? from : undefined;
}

async function snapshotDatabase(dbPath: string, destination: string): Promise<void> {
  // The online backup reads one consistent snapshot even if another process is writing.
  let source: NodeSqlite.DatabaseSync | undefined;
  try {
    source = new NodeSqlite.DatabaseSync(dbPath, { readOnly: true });
    await NodeSqlite.backup(source, destination);
    return;
  } catch {
    await NodeFSP.rm(destination, { force: true });
  } finally {
    try {
      source?.close();
    } catch {
      // A read-only handle has nothing to flush.
    }
  }
  // Fallback: the main file and its WAL, which SQLite replays when the copy is opened.
  for (const suffix of ["", "-wal"]) {
    const file = `${dbPath}${suffix}`;
    if (!NodeFS.existsSync(file)) continue;
    await NodeFSP.copyFile(file, `${destination}${suffix}`, NodeFS.constants.COPYFILE_FICLONE);
  }
}

async function pruneOldBackups(root: string): Promise<void> {
  const entries = await NodeFSP.readdir(root).catch(() => [] as string[]);
  const backups = entries
    .filter((entry) => entry.startsWith(BACKUP_PREFIX) && !entry.endsWith(".partial"))
    .toSorted()
    .toReversed();
  for (const stale of backups.slice(BACKUPS_KEPT)) {
    await NodeFSP.rm(NodePath.join(root, stale), { recursive: true, force: true });
  }
}

async function backupDatabaseBeforeMigration(input: {
  readonly baseDir: string;
  readonly stateDir: string;
  readonly dbPath: string;
  readonly settingsPath: string;
  readonly keybindingsConfigPath: string;
  readonly now: Date;
}): Promise<PreMigrationBackup | undefined> {
  const fromMigration = pendingForwardMigration(input.dbPath);
  if (fromMigration === undefined) return undefined;
  const toMigration = BUILD_MIGRATION_HEAD;
  const root = NodePath.join(input.baseDir, PRE_MIGRATION_BACKUPS_DIRECTORY);
  const name = `${BACKUP_PREFIX}${timestamp(input.now)}-m${fromMigration}-to-m${toMigration}`;
  const directory = NodePath.join(root, name);
  const staging = `${directory}.partial`;
  await NodeFSP.mkdir(staging, { recursive: true, mode: 0o700 });
  try {
    await snapshotDatabase(input.dbPath, NodePath.join(staging, NodePath.basename(input.dbPath)));
    const settingsFiles = new Set([
      ...SETTINGS_FILES.map((file) => NodePath.join(input.stateDir, file)),
      input.settingsPath,
      input.keybindingsConfigPath,
    ]);
    const copied: string[] = [];
    for (const file of settingsFiles) {
      if (!NodeFS.existsSync(file)) continue;
      await NodeFSP.copyFile(file, NodePath.join(staging, NodePath.basename(file)));
      copied.push(NodePath.basename(file));
    }
    await NodeFSP.writeFile(
      NodePath.join(staging, "README.txt"),
      [
        `Backup taken before migrating ${input.dbPath}`,
        `from schema migration ${fromMigration} to ${toMigration}.`,
        "",
        `To roll back: quit every ${PRODUCT_NAME} app and server using this home, then`,
        `  mv ${input.dbPath} ${input.dbPath}.migrated (and its -wal and -shm files)`,
        `  cp ${NodePath.join(directory, NodePath.basename(input.dbPath))} ${input.dbPath}`,
        `and copy back any of: ${copied.join(", ") || "(no settings files were present)"}.`,
        "",
      ].join("\n"),
    );
    await NodeFSP.rename(staging, directory);
  } catch (cause) {
    await NodeFSP.rm(staging, { recursive: true, force: true }).catch(() => undefined);
    throw cause;
  }
  await pruneOldBackups(root).catch(() => undefined);
  return { directory, fromMigration, toMigration };
}

class PreMigrationBackupError extends Schema.TaggedError<PreMigrationBackupError>()(
  "PreMigrationBackupError",
  { dbPath: Schema.String, backupRoot: Schema.String, cause: Schema.Defect() },
) {
  override get message(): string {
    return `Could not back up ${this.dbPath} before migrating it, so it was left unchanged. Free up disk space or fix permissions under ${this.backupRoot}, then retry.`;
  }
}

/** Takes the backup and logs where it went. A failed backup stops startup before anything migrates. */
export const backupBeforeMigration = Effect.fn("persistence.backupBeforeMigration")(function* (
  input: Omit<Parameters<typeof backupDatabaseBeforeMigration>[0], "now">,
) {
  const now = DateTime.toDateUtc(yield* DateTime.now);
  const backup = yield* Effect.tryPromise({
    try: () => backupDatabaseBeforeMigration({ ...input, now }),
    catch: (cause) =>
      new PreMigrationBackupError({
        dbPath: input.dbPath,
        backupRoot: NodePath.join(input.baseDir, PRE_MIGRATION_BACKUPS_DIRECTORY),
        cause,
      }),
  }).pipe(Effect.orDie);
  if (backup === undefined) return;
  yield* Effect.logInfo(
    `Backed up the database before migrating it from ${backup.fromMigration} to ${backup.toMigration}: ${backup.directory}`,
  );
});
