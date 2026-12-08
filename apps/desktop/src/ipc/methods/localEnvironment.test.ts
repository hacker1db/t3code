import { assert, describe, it } from "@effect/vitest";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { STATE_DIRECTORY_NAME } from "@t3tools/brand";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { sameMachineProof } from "@t3tools/shared/sameMachineKey";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as TestClock from "effect/testing/TestClock";

import * as DesktopEnvironment from "../../app/DesktopEnvironment.ts";
import * as DesktopLifecycle from "../../app/DesktopLifecycle.ts";
import * as DesktopShutdown from "../../app/DesktopShutdown.ts";
import * as DesktopState from "../../app/DesktopState.ts";
import * as ElectronApp from "../../electron/ElectronApp.ts";
import * as ElectronTheme from "../../electron/ElectronTheme.ts";
import * as DesktopAppSettings from "../../settings/DesktopAppSettings.ts";
import * as DesktopWindow from "../../window/DesktopWindow.ts";
import {
  createSameMachineChallenge,
  getHostEnvironmentId,
  getLocalEnvironmentEnabled,
  hasSameMachineEnvironment,
  revokeSameMachineEnvironment,
  SAME_MACHINE_VERIFICATION_TTL_MS,
  setLocalEnvironmentEnabled,
  verifySameMachineProof,
} from "./localEnvironment.ts";

type SameMachineChallenge = { readonly challengeId: string; readonly nonce: string } | null;

const layerUnusedLifecycleRuntime = Layer.mergeAll(
  DesktopShutdown.layer,
  DesktopState.layer,
  Layer.succeed(
    DesktopEnvironment.DesktopEnvironment,
    DesktopEnvironment.DesktopEnvironment.of(
      {} as DesktopEnvironment.DesktopEnvironment["Service"],
    ),
  ),
  Layer.mock(DesktopWindow.DesktopWindow, {}),
  Layer.mock(ElectronApp.ElectronApp, {}),
  Layer.mock(ElectronTheme.ElectronTheme, {}),
);

describe("local environment IPC", () => {
  it.effect("reads the shared home identity without creating one", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const stateDir = yield* fs.makeTempDirectoryScoped();
      const environment = DesktopEnvironment.DesktopEnvironment.of({
        path,
        stateDir,
      } as DesktopEnvironment.DesktopEnvironment["Service"]);
      const read = getHostEnvironmentId
        .handler(undefined)
        .pipe(Effect.provideService(DesktopEnvironment.DesktopEnvironment, environment));
      assert.strictEqual(yield* read, null);
      assert.isFalse(yield* fs.exists(path.join(stateDir, "environment-id")));
      yield* fs.writeFileString(path.join(stateDir, "environment-id"), "  service-id\n");
      assert.strictEqual(yield* read, "service-id");
      yield* fs.writeFileString(path.join(stateDir, "environment-id"), "\n");
      assert.strictEqual(yield* read, null);
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );
  it.effect("accepts a same-machine proof once, only from an owner-only key", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const home = yield* fs.makeTempDirectoryScoped();
      const keyDirectory = path.join(home, ".local", "state", STATE_DIRECTORY_NAME);
      const keyPath = path.join(keyDirectory, "same-machine.key");
      const inHome = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
        effect.pipe(
          Effect.provideService(HostProcess.HomeDirectory, home),
          Effect.provideService(HostProcess.Platform, "darwin"),
          Effect.provideService(HostProcess.Environment, {}),
        );

      // A key other users can read is refused, so nothing counts as this machine.
      yield* fs.makeDirectory(keyDirectory, { recursive: true });
      yield* fs.writeFile(keyPath, new Uint8Array(32).fill(7));
      yield* fs.chmod(keyPath, 0o644);
      assert.isNull(yield* inHome(createSameMachineChallenge.handler(undefined)));
      yield* fs.chmod(keyPath, 0o600);

      const challenge = (yield* inHome(
        createSameMachineChallenge.handler(undefined),
      )) as SameMachineChallenge;
      if (challenge === null) return yield* Effect.die(new Error("no same-machine challenge"));
      const key = yield* fs.readFile(keyPath);
      const answer = {
        challengeId: challenge.challengeId,
        environmentId: "service",
        sessionId: "session-1",
        proof: sameMachineProof(key, challenge.nonce, "service"),
      };
      assert.isFalse(yield* hasSameMachineEnvironment());
      assert.isTrue(yield* inHome(verifySameMachineProof.handler(answer)));
      assert.isTrue(yield* hasSameMachineEnvironment());
      // Single use: replaying the same answer fails and withdraws the proof.
      assert.isFalse(yield* inHome(verifySameMachineProof.handler(answer)));
      assert.isFalse(yield* hasSameMachineEnvironment());
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );
  it.effect("ties a same-machine proof to its session and lets it expire", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const home = yield* fs.makeTempDirectoryScoped();
      const inHome = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
        effect.pipe(
          Effect.provideService(HostProcess.HomeDirectory, home),
          Effect.provideService(HostProcess.Platform, "darwin"),
          Effect.provideService(HostProcess.Environment, {}),
        );
      // The same key as the test above, since a process reads its key once.
      const keyDirectory = path.join(home, ".local", "state", STATE_DIRECTORY_NAME);
      const key = new Uint8Array(32).fill(7);
      yield* fs.makeDirectory(keyDirectory, { recursive: true });
      yield* fs.writeFile(path.join(keyDirectory, "same-machine.key"), key);
      yield* fs.chmod(path.join(keyDirectory, "same-machine.key"), 0o600);
      const prove = (sessionId: string) =>
        Effect.gen(function* () {
          const challenge = (yield* inHome(
            createSameMachineChallenge.handler(undefined),
          )) as SameMachineChallenge;
          if (challenge === null) return yield* Effect.die(new Error("no same-machine challenge"));
          return yield* inHome(
            verifySameMachineProof.handler({
              challengeId: challenge.challengeId,
              environmentId: "service",
              sessionId,
              proof: sameMachineProof(key, challenge.nonce, "service"),
            }),
          );
        });
      // A proof without the renderer's transport session is refused.
      assert.isFalse(yield* prove(""));
      assert.isTrue(yield* prove("session-1"));
      assert.isTrue(yield* hasSameMachineEnvironment());
      // A closing older session cannot drop a newer one's proof, but its own goes.
      assert.isTrue(yield* prove("session-2"));
      yield* revokeSameMachineEnvironment.handler({
        environmentId: "service",
        sessionId: "session-1",
      });
      assert.isTrue(yield* hasSameMachineEnvironment());
      yield* revokeSameMachineEnvironment.handler({
        environmentId: "service",
        sessionId: "session-2",
      });
      assert.isFalse(yield* hasSameMachineEnvironment());
      // Without a session, as once the environment has no connection, any proof goes.
      assert.isTrue(yield* prove("session-3"));
      yield* revokeSameMachineEnvironment.handler({ environmentId: "service" });
      assert.isFalse(yield* hasSameMachineEnvironment());
      // A proof lapses after its TTL unless proven again.
      assert.isTrue(yield* prove("session-4"));
      yield* TestClock.adjust(SAME_MACHINE_VERIFICATION_TTL_MS - 1);
      assert.isTrue(yield* hasSameMachineEnvironment());
      yield* TestClock.adjust(1);
      assert.isFalse(yield* hasSameMachineEnvironment());
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );
  it.effect("relaunches only when the setting changes and keeps other settings", () => {
    const relaunchReasons: Array<string> = [];
    const layer = Layer.mergeAll(
      DesktopAppSettings.layerTest({
        ...DesktopAppSettings.DEFAULT_DESKTOP_SETTINGS,
        wslBackendEnabled: true,
      }),
      Layer.mock(DesktopLifecycle.DesktopLifecycle, {
        relaunch: (reason) =>
          Effect.sync(() => {
            relaunchReasons.push(reason);
          }),
      }),
      layerUnusedLifecycleRuntime,
    );
    return Effect.gen(function* () {
      yield* setLocalEnvironmentEnabled.handler(false);
      assert.isFalse(yield* getLocalEnvironmentEnabled.handler());
      yield* setLocalEnvironmentEnabled.handler(false);
      assert.deepEqual(relaunchReasons, ["localEnvironmentEnabled=false"]);

      yield* setLocalEnvironmentEnabled.handler(true);
      assert.isTrue(yield* getLocalEnvironmentEnabled.handler());
      const appSettings = yield* DesktopAppSettings.DesktopAppSettings;
      assert.isTrue((yield* appSettings.get).wslBackendEnabled);
      assert.deepEqual(relaunchReasons, [
        "localEnvironmentEnabled=false",
        "localEnvironmentEnabled=true",
      ]);
    }).pipe(Effect.provide(layer));
  });
});
