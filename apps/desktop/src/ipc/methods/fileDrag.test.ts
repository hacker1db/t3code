import { assert, it } from "@effect/vitest";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { STATE_DIRECTORY_NAME } from "@t3tools/brand";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { sameMachineProof } from "@t3tools/shared/sameMachineKey";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as TestClock from "effect/testing/TestClock";
import { vi } from "vite-plus/test";

type SameMachineChallenge = { readonly challengeId: string; readonly nonce: string } | null;

const { startDrag, getFileIcon } = vi.hoisted(() => ({
  startDrag: vi.fn(),
  getFileIcon: vi.fn(async () => "file-icon"),
}));
vi.mock("electron", () => ({ app: { getFileIcon } }));

import * as DesktopEnvironment from "../../app/DesktopEnvironment.ts";
import * as ElectronWindow from "../../electron/ElectronWindow.ts";
import * as DesktopAppSettings from "../../settings/DesktopAppSettings.ts";
import { startFileDrag } from "./fileDrag.ts";
import {
  createSameMachineChallenge,
  revokeSameMachineEnvironment,
  SAME_MACHINE_VERIFICATION_TTL_MS,
  verifySameMachineProof,
} from "./localEnvironment.ts";

it.effect(
  "only drags existing absolute paths from this machine's environments and the app window",
  () =>
    Effect.gen(function* () {
      startDrag.mockClear();
      getFileIcon.mockClear();
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const stateDir = yield* fs.makeTempDirectoryScoped();
      const filePath = path.join(stateDir, "file with spaces.txt");
      yield* fs.writeFileString(filePath, "file");
      yield* fs.writeFileString(path.join(stateDir, "environment-id"), "host\n");
      const run = (
        environmentId: string,
        target: string,
        platform = "darwin",
        sender = 1,
        localEnvironmentEnabled = true,
      ) =>
        startFileDrag.handler({ environmentId, path: target }, { sender: { id: sender } }).pipe(
          Effect.provideService(DesktopEnvironment.DesktopEnvironment, {
            path,
            stateDir,
            platform,
          } as DesktopEnvironment.DesktopEnvironment["Service"]),
          Effect.provideService(ElectronWindow.ElectronWindow, {
            main: Effect.succeedSome({ webContents: { id: 1, startDrag } }),
          } as unknown as ElectronWindow.ElectronWindow["Service"]),
          Effect.provide(
            DesktopAppSettings.layerTest({
              ...DesktopAppSettings.DEFAULT_DESKTOP_SETTINGS,
              localEnvironmentEnabled,
            }),
          ),
        );
      assert.isFalse(yield* run("remote", filePath));
      assert.isFalse(yield* run("host", "relative.txt"));
      assert.isFalse(yield* run("host", `${filePath}:12`));
      assert.isFalse(yield* run("host", filePath, "linux"));
      assert.isFalse(yield* run("host", filePath, "darwin", 2));
      assert.strictEqual(startDrag.mock.calls.length, 0);
      assert.isTrue(yield* run("host", filePath));
      assert.isTrue(yield* run("host", filePath, "win32"));
      assert.deepEqual(startDrag.mock.calls, [
        [{ file: filePath, icon: "file-icon" }],
        [{ file: filePath, icon: "file-icon" }],
      ]);
      // With the Local environment off, the ID in the T3 home could be any server's: it must prove it.
      assert.isFalse(yield* run("host", filePath, "darwin", 1, false));
      yield* fs.remove(path.join(stateDir, "environment-id"));
      assert.isFalse(yield* run("host", filePath));
      assert.strictEqual(startDrag.mock.calls.length, 2);

      const home = yield* fs.makeTempDirectoryScoped();
      const prove = (environmentId: string, answeredAs: string, sessionId = "session-1") =>
        Effect.gen(function* () {
          const challenge = (yield* createSameMachineChallenge.handler(
            undefined,
          )) as SameMachineChallenge;
          if (challenge === null) return yield* Effect.die(new Error("no same-machine challenge"));
          const key = yield* fs.readFile(
            path.join(home, ".local", "state", STATE_DIRECTORY_NAME, "same-machine.key"),
          );
          return yield* verifySameMachineProof.handler({
            challengeId: challenge.challengeId,
            environmentId,
            sessionId,
            proof: sameMachineProof(key, challenge.nonce, answeredAs),
          });
        }).pipe(
          Effect.provideService(HostProcess.HomeDirectory, home),
          Effect.provideService(HostProcess.Platform, "darwin"),
          Effect.provideService(HostProcess.Environment, {}),
        );
      assert.isFalse(yield* prove("service", "other"));
      assert.isFalse(yield* run("service", filePath, "darwin", 1, false));
      assert.isTrue(yield* prove("service", "service"));
      assert.isTrue(yield* run("service", filePath, "darwin", 1, false));
      // A later failed proof withdraws it.
      assert.isFalse(yield* prove("service", "other"));
      assert.isFalse(yield* run("service", filePath, "darwin", 1, false));
      // The renderer's session ending, or the connection going away, withdraws it.
      assert.isTrue(yield* prove("service", "service", "session-2"));
      yield* revokeSameMachineEnvironment.handler({
        environmentId: "service",
        sessionId: "session-2",
      });
      assert.isFalse(yield* run("service", filePath, "darwin", 1, false));
      assert.isTrue(yield* prove("service", "service", "session-3"));
      yield* revokeSameMachineEnvironment.handler({ environmentId: "service" });
      assert.isFalse(yield* run("service", filePath, "darwin", 1, false));
      // So does time: a proof not renewed within its TTL stops counting.
      assert.isTrue(yield* prove("service", "service", "session-4"));
      assert.isTrue(yield* run("service", filePath, "darwin", 1, false));
      yield* TestClock.adjust(SAME_MACHINE_VERIFICATION_TTL_MS);
      assert.isFalse(yield* run("service", filePath, "darwin", 1, false));
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);
