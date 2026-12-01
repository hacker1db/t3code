import { ProjectId, type ChangeRequest } from "@t3tools/contracts";
import type { NativeStackApi } from "@t3tools/source-control-core/server/NativeStacks";
import { NativeStackCliError } from "@t3tools/source-control-core/server/NativeStacks";
import type * as SourceControlProvider from "@t3tools/source-control-core/server/SourceControlProvider";
import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";

import * as ProjectStore from "../orchestration-v2/ProjectStore.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as SourceControlDrivers from "../sourceControl/builtInDrivers.ts";
import * as SourceControlProviderRegistry from "../sourceControl/SourceControlProviderRegistry.ts";
import * as PullRequestStackBackend from "./PullRequestStackBackend.ts";

const { selectStackBackend } = PullRequestStackBackend;
const installed = { installed: true, version: "0.3.0" };

describe("selectStackBackend", () => {
  it("auto uses gh stack only where it is installed and the repository has stacks", () => {
    expect(
      selectStackBackend({ setting: "auto", cli: installed, repository: "supported" }).backend,
    ).toBe("gh-stack");
    expect(
      selectStackBackend({
        setting: "auto",
        cli: { installed: false, version: null },
        repository: "unknown",
      }),
    ).toMatchObject({
      backend: "builtin",
      reason: expect.stringContaining("gh extension install"),
    });
    expect(
      selectStackBackend({ setting: "auto", cli: installed, repository: "unsupported" }).backend,
    ).toBe("builtin");
    expect(
      selectStackBackend({ setting: "auto", cli: installed, repository: "unknown" }).backend,
    ).toBe("builtin");
    expect(
      selectStackBackend({ setting: "auto", cli: null, repository: "not-applicable" }).backend,
    ).toBe("builtin");
  });

  it("gh-stack tries the CLI when GitHub would not say, and still falls back when it cannot work", () => {
    expect(
      selectStackBackend({ setting: "gh-stack", cli: installed, repository: "unknown" }).backend,
    ).toBe("gh-stack");
    expect(
      selectStackBackend({ setting: "gh-stack", cli: installed, repository: "unsupported" })
        .backend,
    ).toBe("builtin");
  });

  it("builtin never touches gh stack", () => {
    expect(
      selectStackBackend({ setting: "builtin", cli: installed, repository: "supported" }),
    ).toEqual({ backend: "builtin", reason: null });
  });
});

const projectId = ProjectId.make("project-1");
const cwd = "/work/web";

const changeRequest = (number: number, head: string, base: string): ChangeRequest => ({
  provider: "github" as ChangeRequest["provider"],
  number,
  title: `PR ${number}`,
  url: `https://github.com/acme/web/pull/${number}`,
  baseRefName: base,
  headRefName: head,
  state: "open",
  updatedAt: Option.none(),
});

function harness(input: {
  readonly setting?: "auto" | "gh-stack" | "builtin";
  readonly installed?: boolean;
  readonly support?: "supported" | "unsupported" | "unknown";
  readonly linkFails?: boolean;
}) {
  const calls = {
    link: [] as Array<Parameters<NativeStackApi["link"]>[0]>,
    unstack: [] as Array<number>,
    retarget: [] as Array<{ number: number; base: string }>,
    bodies: new Map<number, string>(),
    detect: 0,
  };
  const api: NativeStackApi = {
    tool: "gh stack",
    detect: Effect.sync(() => {
      calls.detect++;
      return input.installed === false
        ? { installed: false, version: null }
        : { installed: true, version: "0.3.0" };
    }),
    repositorySupport: () => Effect.succeed(input.support ?? "supported"),
    link: (args) =>
      Effect.suspend(() => {
        calls.link.push(args);
        return input.linkFails
          ? Effect.fail(
              new NativeStackCliError({
                operation: "link",
                reason: "unavailable",
                exitCode: 9,
                detail: "Stacked pull requests are not enabled for this repository.",
              }),
            )
          : Effect.succeed({ stackNumber: 7 });
      }),
    unstack: (args) => Effect.sync(() => void calls.unstack.push(args.stackNumber)),
  };
  const prs = new Map([
    [41, changeRequest(41, "feat/a", "main")],
    [42, changeRequest(42, "feat/b", "main")],
  ]);
  const provider = {
    kind: "github",
    getChangeRequest: ({ reference }: { reference: string }) =>
      Effect.succeed(prs.get(Number(reference))!),
    updateChangeRequest: (update: { number: number; baseRefName?: string; body?: string }) =>
      Effect.sync(() => {
        if (update.baseRefName !== undefined)
          calls.retarget.push({ number: update.number, base: update.baseRefName });
        if (update.body !== undefined) calls.bodies.set(update.number, update.body);
      }),
    getChangeRequestBody: () => Effect.succeed(null),
  } as unknown as SourceControlProvider.SourceControlProvider["Service"];
  const layer = PullRequestStackBackend.layer.pipe(
    Layer.provide(
      Layer.mergeAll(
        ServerSettings.layerTest({ pullRequestStackBackend: input.setting ?? "auto" }),
        Layer.mock(SourceControlProviderRegistry.SourceControlProviderRegistry)({
          resolveLink: () => undefined,
          resolveHandle: () =>
            Effect.succeed({
              provider,
              context: {
                provider: { kind: "github", name: "GitHub", baseUrl: "https://github.com" },
                remoteName: "origin",
                remoteUrl: "git@github.com:acme/web.git",
              },
            } as unknown as SourceControlProviderRegistry.SourceControlProviderHandle),
          resolve: () => Effect.succeed(provider),
        }),
        Layer.succeed(SourceControlDrivers.SourceControlDrivers, [
          {
            driver: { kind: "github" } as SourceControlDrivers.SourceControlDriverEntry["driver"],
            instance: {
              nativeStacks: api,
            } as SourceControlDrivers.SourceControlDriverEntry["instance"],
          },
        ]),
        Layer.mock(ProjectStore.ProjectStoreV2)({
          getShell: () => Effect.succeedSome({ workspaceRoot: cwd } as never),
          findActiveByWorkspaceRoot: () => Effect.succeedSome({ projectId } as never),
        }),
      ),
    ),
  );
  return { calls, layer };
}

const run = <A, E>(
  setup: ReturnType<typeof harness>,
  body: (
    backend: PullRequestStackBackend.PullRequestStackBackend["Service"],
  ) => Effect.Effect<A, E>,
) =>
  Effect.gen(function* () {
    return yield* body(yield* PullRequestStackBackend.PullRequestStackBackend);
  }).pipe(Effect.provide(setup.layer));

describe("PullRequestStackBackend", () => {
  it.effect("reports gh stack for a supported repository and caches detection", () =>
    Effect.gen(function* () {
      const setup = harness({});
      const [first, second] = yield* run(setup, (backend) =>
        Effect.all([backend.status({ cwd }), backend.status({ cwd })]),
      );
      expect(first).toEqual({
        setting: "auto",
        backend: "gh-stack",
        cli: { installed: true, version: "0.3.0" },
        repository: "supported",
        reason: null,
      });
      expect(second).toEqual(first);
      expect(setup.calls.detect).toBe(1);
    }),
  );

  it.effect("links a builtin stack's open layers natively, bottom to top, from their base", () =>
    Effect.gen(function* () {
      const setup = harness({});
      const outcome = yield* run(setup, (backend) =>
        backend.linkLayers({
          cwd,
          layers: [
            { ...changeRequest(40, "feat/z", "main"), state: "merged" },
            changeRequest(41, "feat/a", "main"),
            changeRequest(42, "feat/b", "feat/a"),
          ],
        }),
      );
      expect(outcome).toEqual({ backend: "gh-stack", stackNumber: 7, reason: null });
      expect(setup.calls.link[0]).toMatchObject({
        host: "github.com",
        repository: "acme/web",
        base: "main",
        pullRequests: [
          { number: 41, url: "https://github.com/acme/web/pull/41" },
          { number: 42, url: "https://github.com/acme/web/pull/42" },
        ],
      });
    }),
  );

  it.effect("leaves a stack builtin, without failing, when gh stack link fails", () =>
    Effect.gen(function* () {
      const setup = harness({ linkFails: true });
      const outcome = yield* run(setup, (backend) =>
        backend.linkLayers({
          cwd,
          layers: [changeRequest(41, "feat/a", "main"), changeRequest(42, "feat/b", "feat/a")],
        }),
      );
      expect(outcome).toMatchObject({ backend: "builtin", stackNumber: null });
    }),
  );

  it.effect("never runs gh stack when the project picks builtin", () =>
    Effect.gen(function* () {
      const setup = harness({ setting: "builtin" });
      const result = yield* run(setup, (backend) => backend.link({ projectId, numbers: [41, 42] }));
      expect(result).toMatchObject({ backend: "builtin", retargeted: [42], fallbackReason: null });
      expect(setup.calls.link).toHaveLength(0);
      expect(setup.calls.detect).toBe(0);
      expect(setup.calls.retarget).toEqual([{ number: 42, base: "feat/a" }]);
      expect(setup.calls.bodies.get(41)).toContain("#42");
    }),
  );

  it.effect("links existing pull requests through gh stack, which retargets them itself", () =>
    Effect.gen(function* () {
      const setup = harness({});
      const result = yield* run(setup, (backend) =>
        backend.link({ projectId, repository: "acme/web", numbers: [41, 42] }),
      );
      expect(result).toEqual({
        backend: "gh-stack",
        numbers: [41, 42],
        stackNumber: 7,
        retargeted: [42],
        fallbackReason: null,
      });
      expect(setup.calls.retarget).toEqual([]);
      expect(setup.calls.bodies.get(42)).toContain("#41");
    }),
  );

  it.effect("falls back to builtin with a reason when gh stack is missing", () =>
    Effect.gen(function* () {
      const setup = harness({ installed: false });
      const result = yield* run(setup, (backend) => backend.link({ projectId, numbers: [41, 42] }));
      expect(result.backend).toBe("builtin");
      expect(result.fallbackReason).toContain("gh extension install");
      expect(setup.calls.retarget).toEqual([{ number: 42, base: "feat/a" }]);
    }),
  );

  it.effect("refuses another repository's pull requests", () =>
    Effect.gen(function* () {
      const setup = harness({});
      const error = yield* Effect.flip(
        run(setup, (backend) =>
          backend.link({ projectId, repository: "someone/fork", numbers: [41, 42] }),
        ),
      );
      expect(error.message).toContain("cross-fork");
    }),
  );

  it.effect("unstacks by stack number", () =>
    Effect.gen(function* () {
      const setup = harness({});
      yield* run(setup, (backend) => backend.unstack({ projectId, stackNumber: 7 }));
      expect(setup.calls.unstack).toEqual([7]);
    }),
  );
});
