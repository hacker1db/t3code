import {
  PullRequestOperationError,
  type ChangeRequest,
  type ProjectId,
  type PullRequestNativeStackSupport,
  type PullRequestStackBackendKind,
  type PullRequestStackBackendSetting,
  type PullRequestStackBackendStatus,
  type PullRequestStackLinkInput,
  type PullRequestStackLinkResult,
} from "@t3tools/contracts";
import { parseGitRemoteRepository } from "@t3tools/shared/git";
import { resolveProjectSettings } from "@t3tools/shared/projectSettings";
import type {
  NativeStackApi,
  NativeStackCliInfo,
  NativeStackTarget,
} from "@t3tools/source-control-core/server/NativeStacks";
import * as Cache from "effect/Cache";
import * as Context from "effect/Context";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";

import { hasStackSection, renderStackSection, withStackSection } from "../git/pullRequestStack.ts";
import type { PullRequestStackLayer } from "../git/pullRequestStack.ts";
import * as ProjectStore from "../orchestration-v2/ProjectStore.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as SourceControlDrivers from "../sourceControl/builtInDrivers.ts";
import * as SourceControlProviderRegistry from "../sourceControl/SourceControlProviderRegistry.ts";

const CLI_TTL = Duration.minutes(5);
const SUPPORT_TTL = Duration.minutes(1);
const UNKNOWN_SUPPORT_TTL = Duration.seconds(10);

const INSTALL_HINT = "Install it with `gh extension install github/gh-stack`.";

/** What `selectStackBackend` decides from; `cli` is null on a host without native stacks. */
export interface StackBackendFacts {
  readonly setting: PullRequestStackBackendSetting;
  readonly cli: NativeStackCliInfo | null;
  readonly repository: PullRequestNativeStackSupport;
}

export function selectStackBackend(facts: StackBackendFacts): {
  readonly backend: PullRequestStackBackendKind;
  readonly reason: string | null;
} {
  if (facts.setting === "builtin") return { backend: "builtin", reason: null };
  if (facts.cli === null || facts.repository === "not-applicable") {
    return { backend: "builtin", reason: "This project's host has no native stacks." };
  }
  if (!facts.cli.installed) {
    return {
      backend: "builtin",
      reason: `The gh stack extension is not installed. ${INSTALL_HINT}`,
    };
  }
  if (facts.repository === "unsupported") {
    return {
      backend: "builtin",
      reason: "Stacked pull requests are not enabled for this repository on GitHub.",
    };
  }
  // A forced choice tries the CLI when GitHub would not say; auto stays on what is known to work.
  if (facts.repository === "unknown" && facts.setting === "auto") {
    return { backend: "builtin", reason: "Could not confirm that this repository has stacks." };
  }
  return { backend: "gh-stack", reason: null };
}

export interface NativeStackLinkOutcome {
  readonly backend: PullRequestStackBackendKind;
  readonly stackNumber: number | null;
  readonly reason: string | null;
}

interface Resolved {
  readonly target: NativeStackTarget | null;
  readonly api: NativeStackApi | null;
}

/**
 * Picks between GitHub-native stacks (`gh stack`) and the builtin chained-base stacks, and runs
 * the native side. Builtin stacking itself stays in GitManager.
 */
export class PullRequestStackBackend extends Context.Service<
  PullRequestStackBackend,
  {
    readonly status: (input: {
      readonly cwd: string;
      readonly projectId?: ProjectId;
    }) => Effect.Effect<PullRequestStackBackendStatus>;
    readonly statusForProject: (
      projectId: ProjectId,
    ) => Effect.Effect<PullRequestStackBackendStatus, PullRequestOperationError>;
    /** Links a builtin stack's open layers natively when that backend is selected. Never fails. */
    readonly linkLayers: (input: {
      readonly cwd: string;
      readonly projectId?: ProjectId;
      readonly layers: ReadonlyArray<PullRequestStackLayer>;
    }) => Effect.Effect<NativeStackLinkOutcome | null>;
    /** Stacks existing pull requests, bottom to top, with whichever backend is selected. */
    readonly link: (
      input: PullRequestStackLinkInput,
    ) => Effect.Effect<PullRequestStackLinkResult, PullRequestOperationError>;
    readonly unstack: (input: {
      readonly projectId: ProjectId;
      readonly stackNumber: number;
    }) => Effect.Effect<void, PullRequestOperationError>;
  }
>()("t3/pullRequest/PullRequestStackBackend") {}

const failure = (operation: string, detail: string, cause?: unknown) =>
  new PullRequestOperationError({
    operation,
    detail,
    ...(cause === undefined ? {} : { cause }),
  });

/** @public */
export const make = Effect.gen(function* () {
  const settingsService = yield* ServerSettings.ServerSettingsService;
  const registry = yield* SourceControlProviderRegistry.SourceControlProviderRegistry;
  const drivers = yield* SourceControlDrivers.SourceControlDrivers;
  const projects = yield* Effect.serviceOption(ProjectStore.ProjectStoreV2);

  const apiFor = (kind: string) =>
    drivers.find((entry) => entry.driver.kind === kind)?.instance.nativeStacks ?? null;

  const cli = yield* Cache.makeWith(
    (kind: string) => apiFor(kind)?.detect ?? Effect.succeed(null),
    {
      capacity: 8,
      timeToLive: () => CLI_TTL,
    },
  );

  const support = yield* Cache.makeWith(
    (key: string) => {
      const [kind = "", host = "", repository = ""] = key.split("\u0000");
      const api = apiFor(kind);
      return api === null
        ? Effect.succeed<PullRequestNativeStackSupport>("not-applicable")
        : api.repositorySupport({ cwd: ".", host, repository });
    },
    {
      capacity: 256,
      timeToLive: (exit) =>
        exit._tag === "Success" && exit.value === "unknown" ? UNKNOWN_SUPPORT_TTL : SUPPORT_TTL,
    },
  );

  const resolve = Effect.fn("PullRequestStackBackend.resolve")(function* (cwd: string) {
    const handle = yield* registry.resolveHandle({ cwd }).pipe(Effect.option);
    if (Option.isNone(handle)) return { target: null, api: null, kind: null } as const;
    const kind = handle.value.provider.kind;
    const api = apiFor(kind);
    const remote =
      handle.value.context === null
        ? null
        : parseGitRemoteRepository(handle.value.context.remoteUrl);
    const target =
      remote === null ? null : { cwd, host: remote.host.toLowerCase(), repository: remote.path };
    return { target, api, kind } as const;
  });

  const settingFor = (projectId: ProjectId | null) =>
    settingsService.getSettings.pipe(
      Effect.map(
        (settings) => resolveProjectSettings(settings, projectId).settings.pullRequestStackBackend,
      ),
      Effect.orElseSucceed((): PullRequestStackBackendSetting => "auto"),
    );

  const projectIdFor = Effect.fnUntraced(function* (cwd: string, projectId?: ProjectId) {
    if (projectId !== undefined) return projectId;
    if (Option.isNone(projects)) return null;
    const row = yield* projects.value
      .findActiveByWorkspaceRoot(cwd)
      .pipe(Effect.orElseSucceed(() => Option.none()));
    return Option.isSome(row) ? row.value.projectId : null;
  });

  const decide = Effect.fn("PullRequestStackBackend.decide")(function* (
    cwd: string,
    projectId?: ProjectId,
  ) {
    const setting = yield* settingFor(yield* projectIdFor(cwd, projectId));
    const { target, api, kind } = yield* resolve(cwd);
    const info = setting === "builtin" || kind === null ? null : yield* Cache.get(cli, kind);
    const repository: PullRequestNativeStackSupport =
      api === null || target === null || kind === null
        ? "not-applicable"
        : setting === "builtin" || info?.installed !== true
          ? "unknown"
          : yield* Cache.get(support, [kind, target.host, target.repository].join("\u0000"));
    const choice = selectStackBackend({ setting, cli: info, repository });
    const status: PullRequestStackBackendStatus = {
      setting,
      backend: choice.backend,
      cli: info ?? { installed: false, version: null },
      repository,
      reason: choice.reason,
    };
    const resolved: Resolved = { target, api };
    return { status, resolved };
  });

  const status: PullRequestStackBackend["Service"]["status"] = (input) =>
    decide(input.cwd, input.projectId).pipe(Effect.map(({ status }) => status));

  const cwdOf = Effect.fn("PullRequestStackBackend.cwdOf")(function* (
    operation: string,
    projectId: ProjectId,
  ) {
    const shell = Option.isNone(projects)
      ? Option.none()
      : yield* projects.value
          .getShell(projectId)
          .pipe(
            Effect.mapError((cause) => failure(operation, "Could not read the project.", cause)),
          );
    const cwd = Option.getOrNull(shell)?.workspaceRoot ?? null;
    if (cwd === null) {
      return yield* failure(operation, "This project has no checkout to run stack commands in.");
    }
    return cwd;
  });

  const nativeLink = Effect.fn("PullRequestStackBackend.nativeLink")(function* (
    resolved: Resolved,
    layers: ReadonlyArray<Pick<ChangeRequest, "number" | "url" | "baseRefName">>,
  ) {
    if (resolved.api === null || resolved.target === null) {
      return { stackNumber: null };
    }
    return yield* resolved.api.link({
      ...resolved.target,
      pullRequests: layers.map((layer) => ({ number: layer.number, url: layer.url })),
      ...(layers[0] === undefined ? {} : { base: layers[0].baseRefName }),
    });
  });

  const linkLayers: PullRequestStackBackend["Service"]["linkLayers"] = Effect.fn(
    "PullRequestStackBackend.linkLayers",
  )(function* (input) {
    const open = input.layers.filter((layer) => layer.state === "open");
    if (open.length < 2) return null;
    const { status, resolved } = yield* decide(input.cwd, input.projectId);
    if (status.backend !== "gh-stack") {
      return { backend: "builtin" as const, stackNumber: null, reason: status.reason };
    }
    return yield* nativeLink(
      resolved,
      open.map((layer) => ({ ...layer, baseRefName: layer.baseRefName })),
    ).pipe(
      Effect.map(({ stackNumber }) => ({
        backend: "gh-stack" as const,
        stackNumber,
        reason: null,
      })),
      Effect.catch((error) =>
        Effect.logWarning("gh stack link failed; the stack stays builtin", {
          reason: error.reason,
          detail: error.detail,
        }).pipe(
          Effect.as({ backend: "builtin" as const, stackNumber: null, reason: error.detail }),
        ),
      ),
    );
  });

  const link: PullRequestStackBackend["Service"]["link"] = Effect.fn(
    "PullRequestStackBackend.link",
  )(function* (input) {
    const operation = "linkStack";
    if (new Set(input.numbers).size !== input.numbers.length) {
      return yield* failure(operation, "List each pull request once.");
    }
    const cwd = yield* cwdOf(operation, input.projectId);
    const { status, resolved } = yield* decide(cwd, input.projectId);
    if (
      resolved.target !== null &&
      ((input.repository !== undefined &&
        resolved.target.repository.toLowerCase() !== input.repository.toLowerCase()) ||
        (input.host !== undefined && resolved.target.host !== input.host.toLowerCase()))
    ) {
      return yield* failure(
        operation,
        "Only pull requests in this project's own repository can be stacked; cross-fork stacks are not supported.",
      );
    }
    const provider = yield* registry
      .resolve({ cwd })
      .pipe(Effect.mapError((cause) => failure(operation, "Could not reach the host.", cause)));
    const update = provider.updateChangeRequest;
    if (update === undefined) {
      return yield* failure(operation, "This host cannot retarget pull requests.");
    }
    const layers = yield* Effect.forEach(input.numbers, (number) =>
      provider
        .getChangeRequest({ cwd, reference: String(number) })
        .pipe(Effect.mapError((cause) => failure(operation, `Could not read #${number}.`, cause))),
    );
    const notOpen = layers.find((layer) => layer.state !== "open");
    if (notOpen !== undefined) {
      return yield* failure(operation, `#${notOpen.number} is not open, so it cannot be stacked.`);
    }
    const fork = layers.find((layer) => layer.isCrossRepository === true);
    if (fork !== undefined) {
      return yield* failure(
        operation,
        `#${fork.number} comes from a fork; cross-fork stacks are not supported.`,
      );
    }
    const retargeted = layers.flatMap((layer, index) => {
      const below = layers[index - 1];
      return below !== undefined && layer.baseRefName !== below.headRefName ? [layer.number] : [];
    });

    let backend = status.backend;
    let stackNumber: number | null = null;
    let fallbackReason = status.setting === "builtin" ? null : status.reason;
    if (backend === "gh-stack") {
      const native = yield* nativeLink(resolved, layers).pipe(Effect.result);
      if (native._tag === "Success") {
        stackNumber = native.success.stackNumber;
      } else {
        backend = "builtin";
        fallbackReason = native.failure.detail;
      }
    }
    if (backend === "builtin") {
      for (const number of retargeted) {
        const index = layers.findIndex((layer) => layer.number === number);
        yield* update({ cwd, number, baseRefName: layers[index - 1]!.headRefName }).pipe(
          Effect.mapError((cause) => failure(operation, `Could not retarget #${number}.`, cause)),
        );
      }
    }
    const getBody = provider.getChangeRequestBody;
    if (getBody !== undefined) {
      for (const layer of layers) {
        const body = yield* getBody({ cwd, number: layer.number }).pipe(
          Effect.orElseSucceed(() => null),
        );
        const next = withStackSection(body, renderStackSection(layers, layer.number));
        if (next === (body ?? "").trimEnd() && hasStackSection(body)) continue;
        yield* update({ cwd, number: layer.number, body: next }).pipe(
          Effect.catch((error) =>
            Effect.logWarning("stack description update failed", {
              number: layer.number,
              error: error.message,
            }),
          ),
        );
      }
    }
    return {
      backend,
      numbers: [...input.numbers],
      stackNumber,
      retargeted,
      fallbackReason,
    } satisfies PullRequestStackLinkResult;
  });

  const unstack: PullRequestStackBackend["Service"]["unstack"] = Effect.fn(
    "PullRequestStackBackend.unstack",
  )(function* (input) {
    const operation = "unstack";
    const cwd = yield* cwdOf(operation, input.projectId);
    const { resolved } = yield* resolve(cwd).pipe(Effect.map((value) => ({ resolved: value })));
    if (resolved.api === null || resolved.target === null) {
      return yield* failure(operation, "This project's host has no native stacks.");
    }
    const info = yield* Cache.get(cli, resolved.kind ?? "");
    if (info?.installed !== true) {
      return yield* failure(operation, `The gh stack extension is not installed. ${INSTALL_HINT}`);
    }
    yield* resolved.api
      .unstack({ ...resolved.target, stackNumber: input.stackNumber })
      .pipe(Effect.mapError((error) => failure(operation, error.detail, error)));
  });

  return PullRequestStackBackend.of({
    status,
    statusForProject: Effect.fn("PullRequestStackBackend.statusForProject")(function* (projectId) {
      const cwd = yield* cwdOf("stackBackend", projectId);
      return yield* status({ cwd, projectId });
    }),
    linkLayers,
    link,
    unstack,
  });
});

export const layer = Layer.effect(PullRequestStackBackend, make);
