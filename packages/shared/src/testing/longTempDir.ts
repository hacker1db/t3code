// @effect-diagnostics nodeBuiltinImport:off - runs once at test setup, outside any Effect runtime.
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as HostProcess from "../HostProcess.ts";

// Windows runner temp paths use 8.3 names; canonicalize to long names before equality checks.
if (HostProcess.Platform.defaultValue() === "win32") {
  try {
    const longForm = NodeFS.realpathSync.native(NodeOS.tmpdir());
    process.env.TEMP = longForm;
    process.env.TMP = longForm;
  } catch {}
}

// macOS hands out temp paths under /var, a symlink to /private/var, while realpath and Git
// answer the /private form; canonicalize so equality checks compare one spelling.
if (HostProcess.Platform.defaultValue() === "darwin") {
  try {
    process.env.TMPDIR = NodeFS.realpathSync.native(NodeOS.tmpdir());
  } catch {}
}
