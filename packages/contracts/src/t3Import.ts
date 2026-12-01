import * as Schema from "effect/Schema";

import { IsoDateTime, NonNegativeInt, TrimmedNonEmptyString } from "./baseSchemas.ts";

/**
 * Importing projects and threads from a stock T3 Code home on the same host. The server reads the
 * stock database read-only and writes through its own event sink, so imported threads look native.
 */

export const T3ImportCounts = Schema.Struct({
  /** Projects created in this environment. */
  projects: NonNegativeInt,
  /** Stock projects matched to a project that already had the same folder here. */
  projectsMatched: NonNegativeInt,
  threads: NonNegativeInt,
  messages: NonNegativeInt,
  turnItems: NonNegativeInt,
  runs: NonNegativeInt,
  checkpoints: NonNegativeInt,
  attachments: NonNegativeInt,
  /** Threads imported by an earlier run. */
  skippedAlreadyImported: NonNegativeInt,
  /** Threads whose ids are already in use here, or that could not be read. */
  skippedConflicts: NonNegativeInt,
  skippedUnreadable: NonNegativeInt,
});
export type T3ImportCounts = typeof T3ImportCounts.Type;

export const emptyT3ImportCounts: T3ImportCounts = {
  projects: 0,
  projectsMatched: 0,
  threads: 0,
  messages: 0,
  turnItems: 0,
  runs: 0,
  checkpoints: 0,
  attachments: 0,
  skippedAlreadyImported: 0,
  skippedConflicts: 0,
  skippedUnreadable: 0,
};

export const T3ImportSummary = Schema.Struct({
  dryRun: Schema.Boolean,
  sourceHome: TrimmedNonEmptyString,
  /** The stock database's newest recorded migration. */
  sourceSchemaVersion: NonNegativeInt,
  startedAt: IsoDateTime,
  finishedAt: IsoDateTime,
  counts: T3ImportCounts,
  /** Set when the run stopped early; threads committed before the failure stay imported. */
  error: Schema.NullOr(Schema.String),
});
export type T3ImportSummary = typeof T3ImportSummary.Type;

export const T3ImportProgress = Schema.Struct({
  phase: Schema.Literals(["reading", "projects", "threads"]),
  done: NonNegativeInt,
  total: NonNegativeInt,
});
export type T3ImportProgress = typeof T3ImportProgress.Type;

export const T3ImportStatus = Schema.Struct({
  /** The stock home on this server's host, or null when it has none. */
  source: Schema.NullOr(
    Schema.Struct({
      home: TrimmedNonEmptyString,
      /** Why the home cannot be imported (unsupported schema, unreadable), or null. */
      problem: Schema.NullOr(Schema.String),
    }),
  ),
  /** Whether any project or thread was ever imported into this environment. */
  imported: Schema.Boolean,
  lastRun: Schema.NullOr(T3ImportSummary),
  running: Schema.NullOr(T3ImportProgress),
});
export type T3ImportStatus = typeof T3ImportStatus.Type;

export const T3ImportRunInput = Schema.Struct({
  dryRun: Schema.optional(Schema.Boolean),
  /** Stock project ids or folders to import; all when absent. */
  projects: Schema.optional(Schema.Array(TrimmedNonEmptyString)),
});
export type T3ImportRunInput = typeof T3ImportRunInput.Type;

export class T3ImportError extends Schema.TaggedError<T3ImportError>()("T3ImportError", {
  detail: Schema.String,
}) {
  override get message(): string {
    return this.detail;
  }
}
