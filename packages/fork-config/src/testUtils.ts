// @effect-diagnostics nodeBuiltinImport:off -- Test fixtures write real files for the Lua runtime to read.
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import type { LuaConfigLocation } from "./config.ts";
import type { ZerobitHostInfo } from "./hostApi.ts";

export function makeTempConfig(files: Readonly<Record<string, string>> = {}) {
  const root = NodeFS.realpathSync(NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "zb-lua-")));
  const configDir = NodePath.join(root, "config");
  const userdataDir = NodePath.join(root, "data", "userdata");
  NodeFS.mkdirSync(configDir, { recursive: true });
  NodeFS.mkdirSync(userdataDir, { recursive: true });
  const write = (relative: string, contents: string) => {
    const target = NodePath.join(configDir, relative);
    NodeFS.mkdirSync(NodePath.dirname(target), { recursive: true });
    NodeFS.writeFileSync(target, contents);
    return target;
  };
  for (const [relative, contents] of Object.entries(files)) write(relative, contents);
  const location: LuaConfigLocation = {
    entryFile: NodePath.join(configDir, "init.lua"),
    configDir,
    explicit: true,
  };
  const host: ZerobitHostInfo = {
    host: "test-host",
    hostname: "test-host.local",
    os: "linux",
    arch: "x64",
    channel: "stable",
    home: root,
    configDir,
    dataDir: NodePath.dirname(userdataDir),
  };
  return {
    root,
    configDir,
    userdataDir,
    location,
    host,
    write,
    cleanup: () => NodeFS.rmSync(root, { recursive: true, force: true }),
  };
}
