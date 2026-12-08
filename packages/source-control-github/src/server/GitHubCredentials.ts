import { normalizeHost } from "@t3tools/source-control-core/server/pullRequestUtils";
import * as Cache from "effect/Cache";
import * as Context from "effect/Context";
import * as Digest from "effect/crypto/Digest";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Hex from "effect/encoding/Hex";
import * as Exit from "effect/Exit";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as PlatformError from "effect/PlatformError";
import * as Redacted from "effect/Redacted";
import * as Schema from "effect/Schema";

import * as HostProcess from "@t3tools/shared/HostProcess";

import * as SourceControlHost from "@t3tools/source-control-core/server/SourceControlHost";
import {
  accountRoutingPreferences,
  pickRoutedAccount,
  readSourceControlHostSettings,
  type AccountRoutingTarget,
} from "@t3tools/source-control-core/shared/definition";
import {
  requireSettingsSecretLiteral,
  type ServerSettings,
  type SettingsSecretUnresolvedError,
} from "@t3tools/contracts";

import * as GitHubClient from "../shared/definition.ts";
import { parseGitHubAuthStatus } from "./gitHubAuthStatus.ts";
import { makeGhProcess } from "./gitHubCliProcess.ts";

/**
 * Every gh run on the server shares this. A burst of them (a status poll across many checkouts)
 * otherwise starts enough at once to trip GitHub's secondary rate limit.
 */
export const GH_PROCESS_CONCURRENCY = { key: "gh", limit: 4 } as const;

const TOKEN_TTL = Duration.minutes(5);
const MISSING_TTL = Duration.seconds(10);

/**
 * The gh login work on one repository resolved to, so its requests use that account's token.
 * Absent, requests read as the host's active account. Only logins travel here, never tokens.
 */
export const GitHubAccountScope = Context.Reference<{
  readonly host: string;
  readonly account: string | undefined;
} | null>("@t3tools/source-control-github/server/GitHubCredentials/GitHubAccountScope", {
  defaultValue: () => null,
});

export const GitHubCredentialSource = Schema.Literals(["settings", "app", "env", "gh"]);
export type GitHubCredentialSource = typeof GitHubCredentialSource.Type;

export interface GitHubCredential {
  readonly host: string;
  readonly token: Redacted.Redacted<string>;
  readonly source: GitHubCredentialSource;
  readonly fingerprint: string;
}

export class GitHubCliMissingError extends Schema.TaggedError<GitHubCliMissingError>()(
  "GitHubCliMissingError",
  { host: Schema.String },
) {
  override get message(): string {
    return `No GitHub credential for ${this.host}: set GH_TOKEN, or install the GitHub CLI and run \`gh auth login\`.`;
  }
}

export class GitHubNotSignedInError extends Schema.TaggedError<GitHubNotSignedInError>()(
  "GitHubNotSignedInError",
  { host: Schema.String, account: Schema.optional(Schema.String) },
) {
  override get message(): string {
    return this.account === undefined
      ? `No GitHub credential for ${this.host}: run \`gh auth login --hostname ${this.host}\`.`
      : `No GitHub credential for ${this.account} on ${this.host}: run \`gh auth login --hostname ${this.host}\` for that account or pick another in Settings → Source control & issues.`;
  }
}

export class GitHubHostDisabledError extends Schema.TaggedError<GitHubHostDisabledError>()(
  "GitHubHostDisabledError",
  { host: Schema.String },
) {
  override get message(): string {
    return `GitHub host ${this.host} is turned off in Settings → Source control & issues.`;
  }
}

export class GitHubCliFailedError extends Schema.TaggedError<GitHubCliFailedError>()(
  "GitHubCliFailedError",
  { host: Schema.String, cause: Schema.Defect() },
) {
  override get message(): string {
    return `The GitHub CLI could not hand over a credential for ${this.host}. Check \`gh auth status\` on the server.`;
  }
}

export class GitHubCliTimeoutError extends Schema.TaggedError<GitHubCliTimeoutError>()(
  "GitHubCliTimeoutError",
  { host: Schema.String, timeoutMs: Schema.Number, cause: Schema.Defect() },
) {
  override get message(): string {
    return `The GitHub CLI did not hand over a credential for ${this.host} within ${this.timeoutMs / 1000} seconds. The server may be overloaded; try again.`;
  }
}

export type GitHubCredentialUnavailableError =
  | GitHubCliMissingError
  | GitHubNotSignedInError
  | GitHubHostDisabledError
  | GitHubCliFailedError
  | GitHubCliTimeoutError
  | SettingsSecretUnresolvedError;

export class GitHubCredentials extends Context.Service<
  GitHubCredentials,
  {
    readonly get: (
      host: string,
    ) => Effect.Effect<GitHubCredential, GitHubCredentialUnavailableError>;
    /** The token saved in Settings for `host`, which outranks every other source. */
    readonly saved: (
      host: string,
    ) => Effect.Effect<
      Option.Option<GitHubCredential>,
      GitHubHostDisabledError | GitHubNotSignedInError | SettingsSecretUnresolvedError
    >;
    readonly fingerprint: (host: string, token: string) => Effect.Effect<string>;
    readonly invalidate: (host: string) => Effect.Effect<void>;
    /**
     * The gh login requests about `target` use, or about pages spanning projects when null.
     * Undefined leaves the choice to gh's active login.
     */
    readonly resolveAccount: (
      host: string,
      target: AccountRoutingTarget | null,
    ) => Effect.Effect<string | undefined>;
  }
>()("@t3tools/source-control-github/server/GitHubCredentials") {}

const HOSTNAME =
  /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)*(?::\d{1,5})?$/;

/** API URLs are built from the host text, so anything but a bare hostname could redirect a token. */
export function isGitHubHost(host: string): boolean {
  return HOSTNAME.test(host);
}

function isGitHubDotCom(host: string): boolean {
  return host === "github.com" || host.endsWith(".ghe.com");
}

/** Restrict GH_ENTERPRISE_TOKEN to GH_HOST to prevent remote URLs from leaking it. */
export function environmentToken(
  host: string,
  env: Readonly<Record<string, string | undefined>>,
): string | null {
  if (!isGitHubHost(host)) return null;
  const names = isGitHubDotCom(host)
    ? ["GH_TOKEN", "GITHUB_TOKEN"]
    : env.GH_HOST?.trim().toLowerCase() === host
      ? ["GH_ENTERPRISE_TOKEN", "GITHUB_ENTERPRISE_TOKEN"]
      : [];
  for (const name of names) {
    const value = env[name]?.trim();
    if (value) return value;
  }
  return null;
}

/** @public */
export const make = Effect.gen(function* () {
  const sourceControlHost = yield* SourceControlHost.SourceControlHost;
  const process = yield* makeGhProcess;
  const crypto = yield* Digest.Digest;
  const environment = yield* HostProcess.Environment;
  const workingDirectory = yield* HostProcess.WorkingDirectory;

  const fingerprintOf = (host: string, token: string) =>
    crypto.digest(Digest.sha256, new TextEncoder().encode(token)).pipe(
      Effect.map((digest) => `${host}:${Hex.encode(digest)}`),
      Effect.orDie,
    );

  const fromGh = (host: string, account: string | undefined) =>
    process
      .run({
        operation: "GitHubCredentials.get",
        command: "gh",
        args: [
          "auth",
          "token",
          "--hostname",
          host,
          ...(account === undefined ? [] : ["--user", account]),
        ],
        cwd: workingDirectory,
        // Never let gh print the token into a debug log. gh answers any host but github.com with
        // the enterprise variables, which would undo the GH_HOST restriction above.
        env: {
          GH_DEBUG: "",
          GH_PROMPT_DISABLED: "1",
          GH_ENTERPRISE_TOKEN: "",
          GITHUB_ENTERPRISE_TOKEN: "",
        },
        timeoutMs: 10_000,
        concurrency: GH_PROCESS_CONCURRENCY,
      })
      .pipe(
        Effect.mapError((error) =>
          error._tag === "VcsProcessSpawnError" &&
          error.cause instanceof PlatformError.PlatformError &&
          error.cause.reason._tag === "NotFound"
            ? new GitHubCliMissingError({ host })
            : // gh exits non-zero with "no oauth token" when it has no login for the host.
              error._tag === "VcsProcessExitError"
              ? new GitHubNotSignedInError({ host, ...(account === undefined ? {} : { account }) })
              : error._tag === "VcsProcessTimeoutError"
                ? new GitHubCliTimeoutError({ host, timeoutMs: error.timeoutMs, cause: error })
                : new GitHubCliFailedError({ host, cause: error }),
        ),
        Effect.map((output) => output.stdout.trim()),
        Effect.filterOrFail(
          (token) => token !== "",
          () => new GitHubNotSignedInError({ host, ...(account === undefined ? {} : { account }) }),
        ),
      );

  const readSettings = (settings: ServerSettings) =>
    readSourceControlHostSettings(
      GitHubClient.settings,
      settings.sourceControlHosts[GitHubClient.definition.kind],
    );

  const currentSettings = sourceControlHost.settings.get.pipe(
    Effect.map(readSettings),
    Effect.orElseSucceed(() => readSourceControlHostSettings(GitHubClient.settings, undefined)),
  );

  const hostChoice = (host: string) =>
    currentSettings.pipe(Effect.map((settings) => settings.hosts[host]));

  // `gh auth status` names every login gh holds for the host, in the casing `--user` needs.
  const loginsLookup = Effect.fn("GitHubCredentials.logins")(function* (host: string) {
    const output = yield* process.run({
      operation: "GitHubCredentials.logins",
      command: "gh",
      args: ["auth", "status", "--json", "hosts"],
      cwd: workingDirectory,
      env: { GH_DEBUG: "", GH_PROMPT_DISABLED: "1" },
      allowNonZeroExit: true,
      timeoutMs: 10_000,
      concurrency: GH_PROCESS_CONCURRENCY,
    });
    return parseGitHubAuthStatus(output.stdout)
      .accounts.filter(
        (account) =>
          account.host === host && account.authenticated && account.environmentVariable === null,
      )
      .map((account) => account.account);
  });
  const logins = yield* Cache.makeWith(loginsLookup, {
    capacity: 16,
    // A gh too old for `--json` answers the same way every time, so it is not asked again soon.
    timeToLive: (exit) => (Exit.isSuccess(exit) ? TOKEN_TTL : MISSING_TTL),
  });

  const resolveAccount: GitHubCredentials["Service"]["resolveAccount"] = Effect.fn(
    "GitHubCredentials.resolveAccount",
  )(function* (rawHost, target) {
    const host = normalizeHost(rawHost);
    const settings = yield* currentSettings;
    const fallback = settings.hosts[host]?.account;
    const preferences = accountRoutingPreferences(settings, host, target);
    // One login per host, or nothing routed: exactly the account choice gh had before routing.
    if (preferences.length === 0 || (preferences.length === 1 && preferences[0] === fallback)) {
      return fallback;
    }
    if (environmentToken(host, environment) !== null) return fallback;
    const known = yield* Cache.get(logins, host).pipe(Effect.orElseSucceed(() => []));
    // A gh too old to list its logins keeps today's behavior.
    if (known.length === 0) return fallback;
    // hacker1db fork: a repository or owner mapped to a login gh does not hold must fail as that
    // login, not quietly run as the next preference or gh's active login. Returning it unresolved
    // makes `get` report it as not signed in.
    const owner = target?.owner.toLowerCase();
    const mapped =
      owner === undefined
        ? undefined
        : ((target?.name === undefined
            ? undefined
            : settings.repositoryAccounts[host]?.[`${owner}/${target.name.toLowerCase()}`]) ??
          settings.ownerAccounts[host]?.[owner]);
    if (
      mapped !== undefined &&
      !known.some((login) => login.toLowerCase() === mapped.toLowerCase())
    ) {
      return mapped;
    }
    return pickRoutedAccount(preferences, known);
  });

  const savedToken = (host: string) =>
    sourceControlHost.settings.getWithSecrets(GitHubClient.definition.kind).pipe(
      Effect.map((settings) => ({
        token: readSettings(settings).tokens[host],
        secretProviders: settings.secretProviders,
      })),
      Effect.orElseSucceed(() => ({ token: undefined, secretProviders: {} })),
      Effect.flatMap(({ token, secretProviders }) =>
        requireSettingsSecretLiteral(token, secretProviders),
      ),
      Effect.map((token) => token.trim() || null),
    );

  // A routed account (not the host's configured one) is marked so its lookup never falls back.
  const cacheKey = (host: string, account: string | undefined, routed = false) =>
    account === undefined ? host : `${host}\u0000${account}${routed ? "\u0000routed" : ""}`;

  const lookup = Effect.fn("GitHubCredentials.lookup")(function* (key: string) {
    const [host = key, choice, routed] = key.split("\u0000");
    const fromEnv = environmentToken(host, environment);
    const token =
      fromEnv ??
      (yield* fromGh(host, choice).pipe(
        Effect.catchTags({
          // Only the host's configured account falls back to gh's active login; a login that
          // repository or owner routing picked fails instead, so work never runs as another
          // account and that account's token is never cached under the routed key.
          GitHubNotSignedInError: (error) =>
            choice === undefined || routed !== undefined
              ? Effect.fail(error)
              : fromGh(host, undefined),
        }),
      ));
    return {
      host,
      token: Redacted.make(token),
      source: fromEnv !== null ? "env" : "gh",
      fingerprint: yield* fingerprintOf(host, token),
    } satisfies GitHubCredential;
  });

  const cache = yield* Cache.makeWith(lookup, {
    capacity: 32,
    timeToLive: (exit) =>
      Exit.isSuccess(exit)
        ? TOKEN_TTL
        : Exit.findErrorOption(exit).pipe(
              Option.exists(
                (error) =>
                  error._tag === "GitHubCliFailedError" || error._tag === "GitHubCliTimeoutError",
              ),
            )
          ? Duration.zero
          : MISSING_TTL,
  });

  const saved = Effect.fn("GitHubCredentials.saved")(function* (rawHost: string) {
    const host = normalizeHost(rawHost);
    if (!isGitHubHost(host)) return yield* new GitHubNotSignedInError({ host });
    if ((yield* hostChoice(host))?.enabled === false) {
      return yield* new GitHubHostDisabledError({ host });
    }
    const token = yield* savedToken(host);
    if (token === null) return Option.none<GitHubCredential>();
    return Option.some<GitHubCredential>({
      host,
      token: Redacted.make(token),
      source: "settings",
      fingerprint: yield* fingerprintOf(host, token),
    });
  });

  return GitHubCredentials.of({
    get: Effect.fn("GitHubCredentials.get")(function* (rawHost) {
      const host = normalizeHost(rawHost);
      const fromSettings = yield* saved(host);
      if (Option.isSome(fromSettings)) return fromSettings.value;
      const scope = yield* GitHubAccountScope;
      const account =
        scope !== null && normalizeHost(scope.host) === host
          ? scope.account
          : yield* resolveAccount(host, null);
      const configured = (yield* hostChoice(host))?.account;
      return yield* Cache.get(
        cache,
        cacheKey(
          host,
          account,
          account !== undefined && account.toLowerCase() !== configured?.toLowerCase(),
        ),
      );
    }),
    saved,
    fingerprint: fingerprintOf,
    invalidate: Effect.fn("GitHubCredentials.invalidate")(function* (rawHost) {
      const host = normalizeHost(rawHost);
      yield* Cache.invalidate(logins, host);
      for (const key of yield* Cache.keys(cache)) {
        if (key === host || key.startsWith(`${host}\u0000`)) yield* Cache.invalidate(cache, key);
      }
    }),
    resolveAccount,
  });
});

export const layer = Layer.effect(GitHubCredentials, make);
