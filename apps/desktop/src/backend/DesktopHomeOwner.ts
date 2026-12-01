// @effect-diagnostics nodeBuiltinImport:off - Probes the server's native SQLite ownership lock.
import * as NodeSqlite from "node:sqlite";

import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import { ChildProcess, ChildProcessSpawner } from "effect/process";
import { msg } from "gt-i18n";

import * as DesktopEnvironment from "../app/DesktopEnvironment.ts";
import { m } from "../i18n/messages.ts";
import { BACKEND_QUIT_STOP_TIMEOUT } from "./DesktopBackendManager.ts";
import { CLI_NAME, PRODUCT_SHORT_NAME, PRODUCT_NAME } from "@t3tools/brand";

// The fields of the server's `server-runtime.json` that identify the owner of a T3 home.
const HomeOwnerRuntimeState = Schema.Struct({
  pid: Schema.Int,
  port: Schema.Int,
  serviceManaged: Schema.optional(Schema.Boolean),
  serverVersion: Schema.optional(Schema.String),
});
export type HomeOwner = typeof HomeOwnerRuntimeState.Type;

const decodeHomeOwner = Schema.decodeUnknownOption(Schema.fromJsonString(HomeOwnerRuntimeState));

/** Signal 0 only probes existence; EPERM still means alive. */
const isProcessAlive = (pid: number): boolean => {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error instanceof Error && "code" in error && error.code === "EPERM";
  }
};

/**
 * Whether a server holds the T3 home's ownership lock (an exclusive transaction on
 * `server-owner.sqlite`). A read-only read is refused with SQLITE_BUSY only while it is held.
 */
const isHomeOwnershipLocked = Effect.fn("DesktopHomeOwner.isHomeOwnershipLocked")(function* () {
  const path = yield* Path.Path;
  const { stateDir } = yield* DesktopEnvironment.DesktopEnvironment;
  const lockPath = path.join(stateDir, "server-owner.sqlite");
  return yield* Effect.sync(() => {
    try {
      const db = new NodeSqlite.DatabaseSync(lockPath, { readOnly: true });
      try {
        db.exec("PRAGMA busy_timeout = 0");
        db.prepare("SELECT count(*) FROM sqlite_master").get();
        return false;
      } finally {
        db.close();
      }
    } catch (cause) {
      // Anything but SQLITE_BUSY (a missing file included) leaves the decision to the backend.
      return cause instanceof Error && "errcode" in cause && cause.errcode === 5;
    }
  });
});

// A quitting app's backend holds the lock until it exits, which can outlast the relaunch of an update.
const HOME_OWNERSHIP_RELEASE_GRACE = Duration.sum(BACKEND_QUIT_STOP_TIMEOUT, Duration.seconds(3));
const HOME_OWNERSHIP_RELEASE_POLL_INTERVAL = Duration.millis(250);

/** Whether the ownership lock is free, or frees within the grace a shutting-down server needs. */
export const awaitHomeOwnershipRelease = Effect.fn("DesktopHomeOwner.awaitHomeOwnershipRelease")(
  function* () {
    while (yield* isHomeOwnershipLocked()) {
      yield* Effect.sleep(HOME_OWNERSHIP_RELEASE_POLL_INTERVAL);
    }
    return true;
  },
  Effect.timeoutOrElse({
    duration: HOME_OWNERSHIP_RELEASE_GRACE,
    orElse: () => Effect.succeed(false),
  }),
);

/** The live server recorded as owning the desktop's T3 home. Only call once the ownership lock is known held: a live PID alone may be reused. */
export const readLiveHomeOwner = Effect.fn("DesktopHomeOwner.readLiveHomeOwner")(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const { stateDir } = yield* DesktopEnvironment.DesktopEnvironment;
  const raw = yield* fs
    .readFileString(path.join(stateDir, "server-runtime.json"))
    .pipe(Effect.option);
  return Option.flatMap(raw, decodeHomeOwner).pipe(
    Option.filter((owner) => isProcessAlive(owner.pid)),
  );
});

export const homeOwnedMessage = (owner: Option.Option<HomeOwner>): string =>
  Option.match(owner, {
    onNone: () =>
      m(
        msg(
          "Another {productName} server, such as the background service, is using this data directory, or an older background service is set up for it. Stop that server or try `{cliName} update`. If the older launcher cannot update, run `{cliName} service uninstall` and optionally reinstall with `{cliName} service install` from a current CLI. Pass `--base-dir` with the service's {productShortName} home to each command. Then reopen {productName}. You can also set a separate T3CODE_HOME and pair with the running server.",
          { productShortName: PRODUCT_SHORT_NAME, cliName: CLI_NAME, productName: PRODUCT_NAME },
        ),
      ),
    onSome: (owner) => {
      const variables = {
        pid: String(owner.pid),
        port: String(owner.port),
        version: owner.serverVersion ?? "",
      };
      if (owner.serviceManaged) {
        return owner.serverVersion
          ? m(
              msg(
                "The {productName} background service is using this {productShortName} home (PID {pid}, port {port}, version {version}). Stop it with `{cliName} service uninstall`, passing `--base-dir` with this {productShortName} home, and reopen {productName}. You can also set a separate T3CODE_HOME and pair with the running server.",
              ),
              {
                productShortName: PRODUCT_SHORT_NAME,
                cliName: CLI_NAME,
                ...variables,
                productName: PRODUCT_NAME,
              },
            )
          : m(
              msg(
                "The {productName} background service is using this {productShortName} home (PID {pid}, port {port}). Stop it with `{cliName} service uninstall`, passing `--base-dir` with this {productShortName} home, and reopen {productName}. You can also set a separate T3CODE_HOME and pair with the running server.",
              ),
              {
                productShortName: PRODUCT_SHORT_NAME,
                cliName: CLI_NAME,
                ...variables,
                productName: PRODUCT_NAME,
              },
            );
      }
      return owner.serverVersion
        ? m(
            msg(
              "Another {productName} server (for example `{cliName} serve`, or one started over SSH) is using this {productShortName} home (PID {pid}, port {port}, version {version}). If a {productName} app on another machine started it over SSH, that app restarts it: remove or disconnect that SSH environment there, or quit that app. Then stop the server, and reopen {productName}. You can also set a separate T3CODE_HOME and pair with the running server.",
            ),
            {
              productShortName: PRODUCT_SHORT_NAME,
              cliName: CLI_NAME,
              ...variables,
              productName: PRODUCT_NAME,
            },
          )
        : m(
            msg(
              "Another {productName} server (for example `{cliName} serve`, or one started over SSH) is using this {productShortName} home (PID {pid}, port {port}). If a {productName} app on another machine started it over SSH, that app restarts it: remove or disconnect that SSH environment there, or quit that app. Then stop the server, and reopen {productName}. You can also set a separate T3CODE_HOME and pair with the running server.",
            ),
            {
              productShortName: PRODUCT_SHORT_NAME,
              cliName: CLI_NAME,
              ...variables,
              productName: PRODUCT_NAME,
            },
          );
    },
  });

const decodePairOutput = Schema.decodeUnknownOption(
  Schema.fromJsonString(Schema.Struct({ appLink: Schema.String })),
);

/** The app link from `t3 pair --json`; it prints one JSON line last. */
export const parsePairAppLink = (stdout: string): Option.Option<string> =>
  Option.fromUndefinedOr(stdout.trim().split("\n").at(-1)).pipe(
    Option.flatMap(decodePairOutput),
    Option.map((output) => output.appLink),
  );

const HOME_OWNER_PAIRING_TIMEOUT = Duration.seconds(30);

/** Mints a one-time pairing link for the live server that owns this T3 home, through the bundled CLI. */
export const mintHomeOwnerPairingLink = Effect.fn("DesktopHomeOwner.mintHomeOwnerPairingLink")(
  function* () {
    const environment = yield* DesktopEnvironment.DesktopEnvironment;
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
    const handle = yield* spawner.spawn(
      ChildProcess.make(
        yield* HostProcess.ExecutablePath,
        [
          ...(environment.isPackaged ? ["--require", environment.compileCachePath] : []),
          environment.backendEntryPath,
          "pair",
          "--json",
          "--label",
          `${PRODUCT_NAME} Desktop`,
          "--base-dir",
          environment.baseDir,
        ],
        {
          cwd: environment.backendCwd,
          env: { ELECTRON_RUN_AS_NODE: "1" },
          extendEnv: true,
          stdin: "ignore",
          stderr: "ignore",
        },
      ),
    );
    const [stdout, exitCode] = yield* Effect.all(
      [handle.stdout.pipe(Stream.decodeText(), Stream.mkString), handle.exitCode],
      { concurrency: "unbounded" },
    );
    return exitCode === 0 ? parsePairAppLink(stdout) : Option.none<string>();
  },
  Effect.scoped,
  Effect.timeoutOrElse({
    duration: HOME_OWNER_PAIRING_TIMEOUT,
    orElse: () => Effect.succeed(Option.none<string>()),
  }),
  Effect.orElseSucceed(() => Option.none<string>()),
);
