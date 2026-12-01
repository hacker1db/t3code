// @effect-diagnostics nodeBuiltinImport:off -- The Now Playing host runs media CLIs and hashes artwork from plain promises the pure module awaits.
import * as NodeChildProcess from "node:child_process";
import * as NodeCrypto from "node:crypto";
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";

import {
  NowPlayingControlInput,
  NowPlayingReadInput,
  NowPlayingReadResult,
} from "@t3tools/contracts";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Electron from "electron";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import * as ElectronWindow from "../../electron/ElectronWindow.ts";
import { NOW_PLAYING_EXEC_TIMEOUT_MS, type NowPlayingHost } from "../../nowPlaying/NowPlaying.ts";
import { makeNowPlayingReader, type NowPlayingReader } from "../../nowPlaying/NowPlayingReader.ts";
import * as IpcChannels from "../channels.ts";
import * as DesktopIpc from "../DesktopIpc.ts";

const ARTWORK_SIZE_PX = 48;
// A GUI launch has a minimal PATH, so check Homebrew's prefixes first.
const EXECUTABLE_DIRECTORIES = ["/opt/homebrew/bin", "/usr/local/bin", "/usr/bin"];

const makeExecutableFinder =
  (pathVariable: string | undefined) =>
  async (name: string): Promise<string | null> => {
    const pathDirectories = (pathVariable ?? "").split(NodePath.delimiter);
    for (const directory of new Set([...EXECUTABLE_DIRECTORIES, ...pathDirectories])) {
      if (!NodePath.isAbsolute(directory)) continue;
      const candidate = NodePath.join(directory, name);
      try {
        await NodeFSP.access(candidate, NodeFSP.constants.X_OK);
        return candidate;
      } catch {}
    }
    return null;
  };

const makeElectronNowPlayingHost = (
  platform: NodeJS.Platform,
  pathVariable: string | undefined,
): NowPlayingHost => ({
  platform,
  findExecutable: makeExecutableFinder(pathVariable),
  execFile: (command, args) =>
    new Promise((resolve, reject) => {
      NodeChildProcess.execFile(
        command,
        [...args],
        {
          timeout: NOW_PLAYING_EXEC_TIMEOUT_MS,
          // Base64 cover art from nowplaying-cli can reach a few megabytes.
          maxBuffer: 16 * 1024 * 1024,
          shell: false,
          windowsHide: true,
        },
        (error, stdout) => (error ? reject(error) : resolve(stdout)),
      );
    }),
});

let systemAsleep = false;
let reader: NowPlayingReader | null = null;

const getReader = (
  host: NowPlayingHost,
  mainWindow: () => Option.Option<Electron.BrowserWindow>,
): NowPlayingReader => {
  if (reader !== null) return reader;
  const sleep = () => {
    systemAsleep = true;
  };
  const wake = () => {
    systemAsleep = false;
  };
  Electron.powerMonitor.on("suspend", sleep);
  Electron.powerMonitor.on("lock-screen", sleep);
  Electron.powerMonitor.on("resume", wake);
  Electron.powerMonitor.on("unlock-screen", wake);
  reader = makeNowPlayingReader({
    host,
    canRead: () => {
      if (systemAsleep) return false;
      const main = mainWindow();
      return (
        Option.isSome(main) &&
        !main.value.isDestroyed() &&
        main.value.isVisible() &&
        !main.value.isMinimized()
      );
    },
    artworkKey: (base64) =>
      NodeCrypto.createHash("sha256").update(base64).digest("hex").slice(0, 32),
    renderArtwork: (base64) => {
      const image = Electron.nativeImage.createFromBuffer(Buffer.from(base64, "base64"));
      if (image.isEmpty()) return null;
      const small = image.resize({
        width: ARTWORK_SIZE_PX,
        height: ARTWORK_SIZE_PX,
        quality: "good",
      });
      return `data:image/jpeg;base64,${small.toJPEG(85).toString("base64")}`;
    },
  });
  return reader;
};

const useReader = Effect.gen(function* () {
  const electronWindow = yield* ElectronWindow.ElectronWindow;
  const runSync = Effect.runSyncWith(yield* Effect.context<never>());
  const host = makeElectronNowPlayingHost(
    yield* HostProcess.Platform,
    (yield* HostProcess.Environment).PATH,
  );
  return getReader(host, () => runSync(electronWindow.main));
});

export const readNowPlaying = DesktopIpc.makeIpcMethod({
  channel: IpcChannels.NOW_PLAYING_READ_CHANNEL,
  payload: NowPlayingReadInput,
  result: NowPlayingReadResult,
  handler: Effect.fn("desktop.ipc.nowPlaying.read")(function* ({ knownArtworkKey }) {
    const nowPlaying = yield* useReader;
    return yield* Effect.promise(() => nowPlaying.read(knownArtworkKey));
  }),
});

export const controlNowPlaying = DesktopIpc.makeIpcMethod({
  channel: IpcChannels.NOW_PLAYING_CONTROL_CHANNEL,
  payload: NowPlayingControlInput,
  result: Schema.Boolean,
  handler: Effect.fn("desktop.ipc.nowPlaying.control")(function* ({ action }) {
    const nowPlaying = yield* useReader;
    return yield* Effect.promise(() => nowPlaying.control(action));
  }),
});
