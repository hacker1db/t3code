// @effect-diagnostics nodeBuiltinImport:off -- The Open with host stats paths and starts GUI apps from plain promises the pure module awaits.
// @effect-diagnostics globalDate:off -- Only ages the per-file-type Launch Services cache.
import * as NodeChildProcess from "node:child_process";
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";

import {
  ChooseOpenWithApplicationInput,
  ListOpenWithApplicationsInput,
  ListOpenWithApplicationsResult,
  OpenPathWithApplicationInput,
  OpenWithApplication,
  rememberOpenWithApplication,
} from "@t3tools/contracts";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Electron from "electron";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import * as ElectronDialog from "../../electron/ElectronDialog.ts";
import * as ElectronWindow from "../../electron/ElectronWindow.ts";
import * as OpenWith from "../../openWith/OpenWith.ts";
import * as IpcChannels from "../channels.ts";
import * as DesktopIpc from "../DesktopIpc.ts";

const EXEC_TIMEOUT_MS = 5_000;

const makeElectronOpenWithHost = (platform: NodeJS.Platform): OpenWith.OpenWithHost => ({
  platform,
  home: Electron.app.getPath("home"),
  realpath: (path) => NodeFSP.realpath(path).catch(() => null),
  stat: (path) =>
    NodeFSP.stat(path).then(
      (stats) => ({
        kind: stats.isDirectory() ? "directory" : stats.isFile() ? "file" : "other",
        mode: stats.mode,
      }),
      () => null,
    ),
  execFile: (command, args) =>
    new Promise((resolve, reject) => {
      NodeChildProcess.execFile(
        command,
        [...args],
        { timeout: EXEC_TIMEOUT_MS, maxBuffer: 1024 * 1024, shell: false },
        (error, stdout) => (error ? reject(error) : resolve(stdout)),
      );
    }),
  spawnDetached: (command, args) =>
    new Promise((resolve) => {
      try {
        const child = NodeChildProcess.spawn(command, [...args], {
          detached: true,
          stdio: "ignore",
          shell: false,
        });
        child.once("error", () => resolve(false));
        child.once("spawn", () => {
          child.unref();
          resolve(true);
        });
      } catch {
        resolve(false);
      }
    }),
  // openPath resolves an error message, empty on success.
  openPath: (path) =>
    Electron.shell.openPath(path).then(
      (error) => error === "",
      () => false,
    ),
  fileIcon: (path) =>
    Electron.app.getFileIcon(path, { size: "small" }).then(
      (image) => (image.isEmpty() ? null : image.toDataURL()),
      () => null,
    ),
  now: () => Date.now(),
});

const electronOpenWithHost = Effect.map(HostProcess.Platform, makeElectronOpenWithHost);

// Apps picked in the native dialog live here, in main, so the renderer cannot add to the allowlist
// (its openWithApplications setting only orders the menu).
const PICKED_APPLICATIONS_FILE = "open-with-applications.json";
const decodePickedApplications = Schema.decodeUnknownOption(
  Schema.fromJsonString(Schema.Array(OpenWithApplication)),
);
const pickedApplicationsPath = () =>
  NodePath.join(Electron.app.getPath("userData"), PICKED_APPLICATIONS_FILE);

const readPickedApplications = (): Promise<ReadonlyArray<OpenWithApplication>> =>
  NodeFSP.readFile(pickedApplicationsPath(), "utf8").then(
    (text) => Option.getOrElse(decodePickedApplications(text), () => []),
    () => [],
  );

const recordPickedApplication = async (application: OpenWithApplication) => {
  const next = rememberOpenWithApplication(await readPickedApplications(), application);
  await NodeFSP.writeFile(pickedApplicationsPath(), JSON.stringify(next), { mode: 0o600 });
};

// One lister per process keeps its per-file-type cache across menu opens.
let listApplications: ReturnType<typeof OpenWith.makeApplicationLister> | undefined;

const electronOpenWith = Effect.map(electronOpenWithHost, (host) => {
  const list = (listApplications ??= OpenWith.makeApplicationLister(host));
  const allowlist: OpenWith.OpenWithAllowlist = {
    listApplications: list,
    readPicked: readPickedApplications,
  };
  return { host, list, allowlist };
});

export const listOpenWithApplications = DesktopIpc.makeIpcMethod({
  channel: IpcChannels.LIST_OPEN_WITH_APPLICATIONS_CHANNEL,
  payload: ListOpenWithApplicationsInput,
  result: ListOpenWithApplicationsResult,
  handler: Effect.fn("desktop.ipc.openWith.list")(function* ({ path }) {
    const { list } = yield* electronOpenWith;
    return yield* Effect.promise(() => list(path));
  }),
});

export const openPathWithApplication = DesktopIpc.makeIpcMethod({
  channel: IpcChannels.OPEN_PATH_WITH_APPLICATION_CHANNEL,
  payload: OpenPathWithApplicationInput,
  result: Schema.Boolean,
  handler: Effect.fn("desktop.ipc.openWith.open")(function* (input) {
    const { host, allowlist } = yield* electronOpenWith;
    return yield* Effect.promise(() => OpenWith.openPathWithApplication(host, input, allowlist));
  }),
});

export const chooseOpenWithApplication = DesktopIpc.makeIpcMethod({
  channel: IpcChannels.CHOOSE_OPEN_WITH_APPLICATION_CHANNEL,
  payload: ChooseOpenWithApplicationInput,
  result: Schema.NullOr(OpenWithApplication),
  handler: Effect.fn("desktop.ipc.openWith.choose")(
    function* ({ path }) {
      const { host, allowlist } = yield* electronOpenWith;
      if ((yield* Effect.promise(() => OpenWith.validateTargetPath(host, path))) === null) {
        return null;
      }
      const dialog = yield* ElectronDialog.ElectronDialog;
      const electronWindow = yield* ElectronWindow.ElectronWindow;
      const isMac = host.platform === "darwin";
      const picked = yield* dialog.pickFiles({
        owner: yield* electronWindow.focusedMainOrFirst,
        defaultPath: Option.some(isMac ? "/Applications" : "/usr/bin"),
        multiple: false,
        // macOS shows no filter name with a single filter.
        filters: isMac ? [{ name: "*.app", extensions: ["app"] }] : [],
      });
      const pickedPath = picked[0];
      if (pickedPath === undefined) return null;
      const application = yield* Effect.promise(() =>
        OpenWith.describeApplication(host, pickedPath),
      );
      if (application === null) return null;
      yield* Effect.promise(() => recordPickedApplication(application).catch(() => undefined));
      const opened = yield* Effect.promise(() =>
        OpenWith.openPathWithApplication(host, { path, application }, allowlist),
      );
      return opened ? application : null;
    },
    Effect.orElseSucceed(() => null),
  ),
});
