// @effect-diagnostics nodeBuiltinImport:off - Reads the OS machine ID once without a platform layer, so the server and the desktop main process share one derivation.
import * as NodeChildProcess from "node:child_process";
import * as NodeCrypto from "node:crypto";
import * as NodeFSP from "node:fs/promises";

import * as Effect from "effect/Effect";

import * as HostProcess from "./HostProcess.ts";
import { windowsSystem32Path } from "./windowsSystem.ts";

/**
 * A server and a desktop app on the same machine derive the same fingerprint, so the desktop can
 * treat that server's environment as this machine. The raw OS ID never leaves the process: only
 * this salted SHA-256 does, and servers send it only to authenticated clients.
 */
const MACHINE_FINGERPRINT_SALT = "t3code/same-machine-fingerprint/v1";

const PROBE_TIMEOUT_MS = 5_000;

/** The salted hash of a raw machine ID; case and surrounding whitespace do not change it. */
function hashMachineId(rawMachineId: string): string {
  return NodeCrypto.createHash("sha256")
    .update(`${MACHINE_FINGERPRINT_SALT}\0${rawMachineId.trim().toLowerCase()}`)
    .digest("hex");
}

function normalize(value: string | null | undefined): string | null {
  const trimmed = value?.trim();
  return trimmed && trimmed.length > 0 ? trimmed : null;
}

/** `"IOPlatformUUID" = "…"` from `ioreg -rd1 -c IOPlatformExpertDevice`. */
function parseIoregPlatformUuid(output: string): string | null {
  return normalize(output.match(/"IOPlatformUUID"\s*=\s*"([^"]+)"/)?.[1]);
}

/** `MachineGuid    REG_SZ    …` from `reg query HKLM\SOFTWARE\Microsoft\Cryptography /v MachineGuid`. */
function parseRegMachineGuid(output: string): string | null {
  return normalize(output.match(/MachineGuid\s+REG_SZ\s+(\S+)/i)?.[1]);
}

function runProbe(command: string, args: ReadonlyArray<string>): Promise<string | null> {
  return new Promise((resolve) => {
    NodeChildProcess.execFile(
      command,
      [...args],
      { timeout: PROBE_TIMEOUT_MS, windowsHide: true, encoding: "utf8" },
      (error, stdout) => resolve(error ? null : stdout),
    );
  });
}

async function readFirstFile(paths: ReadonlyArray<string>): Promise<string | null> {
  for (const path of paths) {
    const contents = await NodeFSP.readFile(path, "utf8").catch(() => null);
    const value = normalize(contents);
    if (value !== null) return value;
  }
  return null;
}

async function readRawMachineId(
  platform: NodeJS.Platform,
  env: NodeJS.ProcessEnv,
): Promise<string | null> {
  switch (platform) {
    case "darwin": {
      const output = await runProbe("/usr/sbin/ioreg", ["-rd1", "-c", "IOPlatformExpertDevice"]);
      return output === null ? null : parseIoregPlatformUuid(output);
    }
    case "linux":
      return readFirstFile(["/etc/machine-id", "/var/lib/dbus/machine-id"]);
    case "win32": {
      const output = await runProbe(windowsSystem32Path(env, "reg.exe"), [
        "query",
        String.raw`HKLM\SOFTWARE\Microsoft\Cryptography`,
        "/v",
        "MachineGuid",
      ]);
      return output === null ? null : parseRegMachineGuid(output);
    }
    default:
      return null;
  }
}

let cachedFingerprint: Promise<string | null> | undefined;

/** This machine's fingerprint, or null when the OS does not expose a machine ID. Read once per process. */
export const readMachineFingerprint: Effect.Effect<string | null> = Effect.gen(function* () {
  const platform = yield* HostProcess.Platform;
  const env = yield* HostProcess.Environment;
  return yield* Effect.promise(() => {
    cachedFingerprint ??= readRawMachineId(platform, env)
      .then((raw) => (raw === null ? null : hashMachineId(raw)))
      .catch(() => null);
    return cachedFingerprint;
  });
});
