import type * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

/** A repository on a host, and a checkout of it the host's CLI can run in. */
export interface NativeStackTarget {
  readonly cwd: string;
  readonly host: string;
  /** `owner/name`. */
  readonly repository: string;
}

export interface NativeStackCliInfo {
  readonly installed: boolean;
  readonly version: string | null;
}

export type NativeStackRepositorySupport = "supported" | "unsupported" | "unknown";

/**
 * `missing`: the CLI or extension is not installed. `unavailable`: the repository has no native
 * stacks. `conflict`: the stack changed or a layer conflicts. `failed`: anything else.
 */
export const NativeStackCliFailure = Schema.Literals([
  "missing",
  "unavailable",
  "conflict",
  "timeout",
  "failed",
]);
export type NativeStackCliFailure = typeof NativeStackCliFailure.Type;

export class NativeStackCliError extends Schema.TaggedError<NativeStackCliError>()(
  "NativeStackCliError",
  {
    operation: Schema.String,
    reason: NativeStackCliFailure,
    exitCode: Schema.optional(Schema.Int),
    detail: Schema.String,
  },
) {
  override get message(): string {
    return this.detail;
  }
}

/** A host's own stacked pull requests, driven through its CLI (`gh stack` on GitHub). */
export interface NativeStackApi {
  /** The command users would type, for messages and docs. */
  readonly tool: string;
  readonly detect: Effect.Effect<NativeStackCliInfo>;
  readonly repositorySupport: (
    target: NativeStackTarget,
  ) => Effect.Effect<NativeStackRepositorySupport>;
  /** Links open pull requests, bottom to top, into one stack; never pushes branches. */
  readonly link: (
    input: NativeStackTarget & {
      readonly pullRequests: ReadonlyArray<{ readonly number: number; readonly url: string }>;
      readonly base?: string;
    },
  ) => Effect.Effect<{ readonly stackNumber: number | null }, NativeStackCliError>;
  /** Dissolves the stack on the host; its pull requests stay open. */
  readonly unstack: (
    input: NativeStackTarget & { readonly stackNumber: number },
  ) => Effect.Effect<void, NativeStackCliError>;
}
