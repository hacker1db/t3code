import * as Effect from "effect/Effect";
import * as Stream from "effect/Stream";
import { parseGitRemoteRepository } from "@t3tools/shared/git";
import {
  accountRoutingTarget,
  type AccountRoutingTarget,
} from "@t3tools/source-control-core/shared/definition";

import * as GitHubCredentials from "./GitHubCredentials.ts";
import { parseGitHubRepositorySelector } from "./gitHubRepositoryResolution.ts";

export interface RoutedRepository {
  readonly host: string;
  readonly target: AccountRoutingTarget;
}

type RepositoryOf = (args: ReadonlyArray<unknown>) => RoutedRepository | null;

const field = (value: unknown, key: string): unknown =>
  typeof value === "object" && value !== null ? (value as Record<string, unknown>)[key] : undefined;
const text = (value: unknown): string | undefined =>
  typeof value === "string" && value.trim() !== "" ? value.trim() : undefined;

const routed = (host: string | undefined, repository: string | undefined) => {
  if (host === undefined || repository === undefined) return null;
  const target = accountRoutingTarget(repository);
  return target === null ? null : { host: host.toLowerCase(), target };
};

/** Pull request and issue calls name their host and `owner/name` (`scope` for issues). */
const repositoryOfTarget: RepositoryOf = ([input]) =>
  routed(
    text(field(input, "host")),
    text(field(input, "repository")) ?? text(field(input, "scope")),
  );

/** Source control calls name a repository, or carry the remote the checkout's work goes to. */
const repositoryOfCheckout: RepositoryOf = ([input]) => {
  const named = text(field(input, "repository"));
  const host = text(field(input, "host"));
  if (named !== undefined) {
    const locator = parseGitHubRepositorySelector(named, host ?? "github.com");
    if (locator !== null) return routed(locator.host, `${locator.owner}/${locator.name}`);
  }
  const remoteUrl = text(field(field(input, "context"), "remoteUrl"));
  const remote = remoteUrl === undefined ? null : parseGitRemoteRepository(remoteUrl);
  return remote === null ? null : routed(host ?? remote.host, remote.path);
};

/** Board reads name the board's owner. */
const repositoryOfBoard: RepositoryOf = ([input]) => {
  const ref = field(input, "ref");
  return routed(text(field(ref, "host")), text(field(ref, "owner")));
};

/** Starring takes `(host, owner/name)`. */
const repositoryOfArguments: RepositoryOf = ([host, repository]) =>
  routed(text(host), text(repository));

/** Media is served from github.com, for the repository it was shown in. */
const repositoryOfMedia: RepositoryOf = ([input]) =>
  routed("github.com", text(field(input, "repository")));

export const routes = {
  target: repositoryOfTarget,
  checkout: repositoryOfCheckout,
  board: repositoryOfBoard,
  arguments: repositoryOfArguments,
  media: repositoryOfMedia,
};

/**
 * Runs each method of a driver service as the gh login its repository routes to, so a project's
 * work and personal repositories each use their own account. Methods without a repository keep
 * the active account.
 */
export const makeScopeByRepository = Effect.gen(function* () {
  const credentials = yield* GitHubCredentials.GitHubCredentials;
  const scope = (repository: RoutedRepository) =>
    credentials
      .resolveAccount(repository.host, repository.target)
      .pipe(Effect.map((account) => ({ host: repository.host, account })));

  return <S extends object>(service: S, repositoryOf: RepositoryOf): S =>
    Object.fromEntries(
      Object.entries(service).map(([key, value]) => {
        if (typeof value !== "function") return [key, value];
        const method = value as (...args: ReadonlyArray<unknown>) => unknown;
        return [
          key,
          (...args: ReadonlyArray<unknown>) => {
            const result = method(...args);
            const repository = repositoryOf(args);
            if (repository === null) return result;
            if (Effect.isEffect(result)) {
              return Effect.flatMap(scope(repository), (resolved) =>
                // @effect-diagnostics-next-line anyUnknownInErrorContext:off - the method's own type is restored by the cast below.
                Effect.provideService(result, GitHubCredentials.GitHubAccountScope, resolved),
              );
            }
            if (Stream.isStream(result)) {
              return Stream.unwrap(
                Effect.map(scope(repository), (resolved) =>
                  Stream.provideService(result, GitHubCredentials.GitHubAccountScope, resolved),
                ),
              );
            }
            return result;
          },
        ];
      }),
    ) as S;
});
