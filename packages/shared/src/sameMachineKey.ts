// @effect-diagnostics nodeBuiltinImport:off - Reads one per-user key file without a platform layer, so the server and the desktop main process share one implementation.
import { STATE_DIRECTORY_NAME } from "@t3tools/brand";
import * as NodeCrypto from "node:crypto";
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";

import * as Effect from "effect/Effect";

import * as HostProcess from "./HostProcess.ts";

/**
 * Same machine and OS user means holding this user's random key, kept outside any T3 home so the
 * desktop and every server of the user read one copy. Only single-use HMAC answers bound to the
 * server's environment ID leave the process; the key and any stable identifier never do.
 */
const SAME_MACHINE_KEY_FILE = "same-machine.key";
const SAME_MACHINE_KEY_BYTES = 32;
const SAME_MACHINE_PROOF_CONTEXT = "t3code/same-machine/v1";

/**
 * `%LOCALAPPDATA%\zerobit-code` on Windows (never the roaming profile, which other machines
 * share), `$XDG_STATE_HOME/zerobit-code` on Linux, else `~/.local/state/zerobit-code`: a state
 * directory, not a config one dotfiles sync. Never stock T3 Code's `t3code` directory.
 */
function sameMachineKeyDirectory(input: {
  readonly platform: NodeJS.Platform;
  readonly env: NodeJS.ProcessEnv;
  readonly homeDirectory: string;
}): string {
  if (input.platform === "win32") {
    const path = NodePath.win32;
    const localAppData = input.env.LOCALAPPDATA?.trim();
    return path.join(
      localAppData && path.isAbsolute(localAppData)
        ? localAppData
        : path.join(input.homeDirectory, "AppData", "Local"),
      STATE_DIRECTORY_NAME,
    );
  }
  const path = NodePath.posix;
  const xdgStateHome = input.platform === "linux" ? input.env.XDG_STATE_HOME?.trim() : undefined;
  return path.join(
    xdgStateHome && path.isAbsolute(xdgStateHome)
      ? xdgStateHome
      : path.join(input.homeDirectory, ".local", "state"),
    STATE_DIRECTORY_NAME,
  );
}

type KeyRead =
  | { readonly _tag: "key"; readonly key: Buffer }
  | { readonly _tag: "unavailable"; readonly reason: string };

function isErrnoException(error: unknown, code: string): boolean {
  return typeof error === "object" && error !== null && "code" in error && error.code === code;
}

/** Reads the key, refusing one other users could read or replace. */
async function readExistingKey(
  keyPath: string,
  platform: NodeJS.Platform,
  userId: number | undefined,
): Promise<KeyRead | null> {
  const stat = await NodeFSP.lstat(keyPath).catch((error: unknown) => {
    if (isErrnoException(error, "ENOENT")) return null;
    throw error;
  });
  if (stat === null) return null;
  if (!stat.isFile()) return { _tag: "unavailable", reason: `${keyPath} is not a regular file` };
  if (platform !== "win32") {
    if ((stat.mode & 0o077) !== 0) {
      return {
        _tag: "unavailable",
        reason: `${keyPath} is readable or writable by other users (mode ${(stat.mode & 0o777).toString(8)}); run chmod 600 on it`,
      };
    }
    if (userId !== undefined && stat.uid !== userId) {
      return { _tag: "unavailable", reason: `${keyPath} belongs to another user` };
    }
  }
  const key = await NodeFSP.readFile(keyPath);
  if (key.length !== SAME_MACHINE_KEY_BYTES) {
    return {
      _tag: "unavailable",
      reason: `${keyPath} does not hold a ${SAME_MACHINE_KEY_BYTES}-byte key`,
    };
  }
  return { _tag: "key", key };
}

/** Creates the key with owner-only access; a key another process created first wins. */
async function createKey(directory: string, keyPath: string): Promise<void> {
  await NodeFSP.mkdir(directory, { recursive: true, mode: 0o700 });
  const temporaryPath = NodePath.join(
    directory,
    `.${SAME_MACHINE_KEY_FILE}.${NodeCrypto.randomBytes(8).toString("hex")}.tmp`,
  );
  try {
    await NodeFSP.writeFile(temporaryPath, NodeCrypto.randomBytes(SAME_MACHINE_KEY_BYTES), {
      mode: 0o600,
      flag: "wx",
    });
    // Linking never replaces an existing key, so racing creators all end up with the first one.
    await NodeFSP.link(temporaryPath, keyPath).catch((error: unknown) => {
      if (!isErrnoException(error, "EEXIST")) throw error;
    });
  } finally {
    await NodeFSP.rm(temporaryPath, { force: true }).catch(() => undefined);
  }
}

async function readOrCreateKey(input: {
  readonly platform: NodeJS.Platform;
  readonly env: NodeJS.ProcessEnv;
  readonly homeDirectory: string;
  readonly userId: number | undefined;
}): Promise<KeyRead> {
  const directory = sameMachineKeyDirectory(input);
  const keyPath = NodePath.join(directory, SAME_MACHINE_KEY_FILE);
  try {
    const existing = await readExistingKey(keyPath, input.platform, input.userId);
    if (existing !== null) return existing;
    await createKey(directory, keyPath);
    return (
      (await readExistingKey(keyPath, input.platform, input.userId)) ?? {
        _tag: "unavailable",
        reason: `${keyPath} could not be created`,
      }
    );
  } catch (error) {
    return {
      _tag: "unavailable",
      reason: `${keyPath} could not be read: ${error instanceof Error ? error.message : String(error)}`,
    };
  }
}

let cachedKey: Buffer | undefined;
let pendingRead: Promise<KeyRead> | undefined;
let loggedUnavailableReason: string | undefined;

/**
 * This OS user's same-machine key, created on first use; null when it cannot be read safely,
 * which makes this process unable to prove or check a same-machine connection. A usable key is
 * read once per process; a refused one is read again next time, so fixing it needs no restart.
 */
export const readSameMachineKey: Effect.Effect<Uint8Array | null> = Effect.gen(function* () {
  if (cachedKey !== undefined) return cachedKey;
  const platform = yield* HostProcess.Platform;
  const env = yield* HostProcess.Environment;
  const homeDirectory = yield* HostProcess.HomeDirectory;
  const userId = yield* HostProcess.UserId;
  const result = yield* Effect.promise(() => {
    pendingRead ??= readOrCreateKey({ platform, env, homeDirectory, userId }).finally(() => {
      pendingRead = undefined;
    });
    return pendingRead;
  });
  if (result._tag === "key") {
    cachedKey = result.key;
    return cachedKey;
  }
  if (loggedUnavailableReason !== result.reason) {
    loggedUnavailableReason = result.reason;
    yield* Effect.logWarning(
      "Same-machine key unavailable; servers on this machine are treated as remote.",
      {
        reason: result.reason,
      },
    );
  }
  return null;
});

/** A fresh 32-byte nonce in base64url. */
export function createSameMachineNonce(): string {
  return NodeCrypto.randomBytes(32).toString("base64url");
}

/** HMAC-SHA256(key, context ‖ nonce ‖ environment ID), base64url; binds the proof to one server. */
export function sameMachineProof(key: Uint8Array, nonce: string, environmentId: string): string {
  return NodeCrypto.createHmac("sha256", key)
    .update(`${SAME_MACHINE_PROOF_CONTEXT}\0${nonce}\0${environmentId}`)
    .digest("base64url");
}

/** Constant-time check of a server's proof against this process's own key. */
export function isValidSameMachineProof(
  key: Uint8Array,
  nonce: string,
  environmentId: string,
  proof: string,
): boolean {
  const expected = Buffer.from(sameMachineProof(key, nonce, environmentId));
  const actual = Buffer.from(proof);
  return actual.length === expected.length && NodeCrypto.timingSafeEqual(actual, expected);
}
