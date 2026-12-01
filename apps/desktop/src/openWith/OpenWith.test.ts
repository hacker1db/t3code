import type { OpenWithApplication } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import {
  describeApplication,
  isOpenTargetAllowed,
  isTrustedDiscoveredApplication,
  macOpenArgs,
  makeApplicationLister,
  openPathWithApplication,
  parseMacApplications,
  validateApplication,
  validateTargetPath,
  type OpenWithAllowlist,
  type OpenWithHost,
} from "./OpenWith.ts";

type Entry = { readonly kind: "file" | "directory" | "other"; readonly mode: number };

function makeHost(
  platform: NodeJS.Platform,
  entries: Record<string, Entry>,
  outputs: Record<string, string> = {},
  links: Record<string, string> = {},
) {
  const calls: Array<{ readonly kind: string; readonly command: string; readonly args: string[] }> =
    [];
  let now = 0;
  const host: OpenWithHost = {
    platform,
    home: "/Users/me",
    stat: async (path) => entries[links[path] ?? path] ?? null,
    realpath: async (path) => {
      const resolved = links[path] ?? path;
      return entries[resolved] === undefined ? null : resolved;
    },
    execFile: async (command, args) => {
      calls.push({ kind: "exec", command, args: [...args] });
      return outputs[command] ?? "";
    },
    spawnDetached: async (command, args) => {
      calls.push({ kind: "spawn", command, args: [...args] });
      return true;
    },
    openPath: async (path) => {
      calls.push({ kind: "openPath", command: path, args: [] });
      return true;
    },
    fileIcon: async (path) => `data:image/png;base64,${path.length}`,
    now: () => now,
  };
  return { host, calls, advance: (ms: number) => (now += ms) };
}

const file: Entry = { kind: "file", mode: 0o644 };
const directory: Entry = { kind: "directory", mode: 0o755 };
const executable: Entry = { kind: "file", mode: 0o755 };

const discovered = (name: string, path: string, bundleId: string | null, isDefault = false) => ({
  name,
  path,
  bundleId,
  isDefault,
  iconDataUrl: null,
});
const textEdit = discovered(
  "TextEdit",
  "/System/Applications/TextEdit.app",
  "com.apple.TextEdit",
  true,
);
const terminal = discovered(
  "Terminal",
  "/System/Applications/Utilities/Terminal.app",
  "com.apple.Terminal",
);

function allowlist(
  apps: ReadonlyArray<ReturnType<typeof discovered>> = [],
  picked: ReadonlyArray<OpenWithApplication> = [],
): OpenWithAllowlist {
  return { listApplications: async () => apps, readPicked: async () => picked };
}

describe("validateTargetPath", () => {
  const { host } = makeHost("darwin", { "/work/a.md": file, "/work": directory });

  it("accepts existing absolute paths and normalizes them", async () => {
    expect(await validateTargetPath(host, "/work/a.md")).toBe("/work/a.md");
    expect(await validateTargetPath(host, "/work/../work/a.md")).toBe("/work/a.md");
    expect(await validateTargetPath(host, "/work")).toBe("/work");
  });

  it("rejects relative, missing, flag-like and NUL paths, and everything on Windows", async () => {
    for (const path of ["work/a.md", "-a", "--", "/work/missing.md", "/work/a.md\0", ""]) {
      expect(await validateTargetPath(host, path)).toBeNull();
    }
    const windows = makeHost("win32", { "/work/a.md": file }).host;
    expect(await validateTargetPath(windows, "/work/a.md")).toBeNull();
  });
});

describe("validateApplication", () => {
  it("accepts only an .app bundle directory on macOS and an executable on Linux", async () => {
    const mac = makeHost("darwin", {
      "/Applications/TextEdit.app": directory,
      "/Applications/Fake.app": file,
      "/usr/bin/vim": executable,
    }).host;
    expect(await validateApplication(mac, "/Applications/TextEdit.app")).toEqual({
      kind: "bundle-path",
      path: "/Applications/TextEdit.app",
    });
    for (const path of ["/Applications/Fake.app", "/usr/bin/vim", "Applications/TextEdit.app"]) {
      expect(await validateApplication(mac, path)).toBeNull();
    }
    expect(await validateApplication(mac, undefined)).toBeNull();

    const linux = makeHost("linux", { "/usr/bin/gedit": executable, "/home/me/x.txt": file }).host;
    expect(await validateApplication(linux, "/usr/bin/gedit")).toEqual({
      kind: "executable",
      path: "/usr/bin/gedit",
    });
    expect(await validateApplication(linux, "/home/me/x.txt")).toBeNull();
  });
});

describe("isOpenTargetAllowed", () => {
  it("allows plain folders, known documents and extensionless text", async () => {
    const entries: Record<string, Entry> = {
      "/work": directory,
      "/work/a.md": file,
      "/work/b.ts": file,
      "/work/c.PNG": file,
      "/work/d.pdf": file,
      "/work/README": file,
      "/work/.gitignore": file,
    };
    const { host } = makeHost("darwin", entries);
    for (const path of Object.keys(entries))
      expect(await isOpenTargetAllowed(host, path)).toBe(true);
  });

  it("refuses scripts, launchers, installers, unknown types and executables", async () => {
    const entries: Record<string, Entry> = {
      "/work/run.command": file,
      "/work/x.terminal": file,
      "/work/s.scpt": file,
      "/work/s.applescript": file,
      "/work/build.sh": file,
      "/work/tool.py": file,
      "/work/tool.rb": file,
      "/work/link.webloc": file,
      "/work/link.fileloc": file,
      "/work/link.inetloc": file,
      "/work/profile.mobileconfig": file,
      "/work/app.jnlp": file,
      "/work/image.dmg": file,
      "/work/setup.pkg": file,
      "/work/app.desktop": file,
      "/work/setup.exe": file,
      "/work/notes.md": executable,
      "/work/tool": executable,
      "/dev/fifo": { kind: "other", mode: 0o644 },
    };
    const { host } = makeHost("darwin", entries);
    for (const path of Object.keys(entries)) {
      expect(await isOpenTargetAllowed(host, path)).toBe(false);
    }
  });

  it("refuses package directories by extension or by Contents/Info.plist", async () => {
    const entries: Record<string, Entry> = {
      "/work/Thing.app": directory,
      "/work/Thing.APP": directory,
      "/work/x.bundle": directory,
      "/work/x.plugin": directory,
      "/work/x.prefPane": directory,
      "/work/x.saver": directory,
      "/work/Flow.workflow": directory,
      "/work/x.kext": directory,
      "/work/Disguised": directory,
      "/work/Disguised/Contents/Info.plist": file,
    };
    const { host } = makeHost("darwin", entries);
    for (const path of Object.keys(entries).filter((path) => !path.endsWith("Info.plist"))) {
      expect(await isOpenTargetAllowed(host, path)).toBe(false);
    }
  });

  it("refuses a symlink whose name or target is denied", async () => {
    const { host } = makeHost(
      "darwin",
      { "/work/run.command": file, "/work/real.md": file },
      {},
      { "/work/notes.md": "/work/run.command", "/work/evil.command": "/work/real.md" },
    );
    expect(await isOpenTargetAllowed(host, "/work/notes.md")).toBe(false);
    expect(await isOpenTargetAllowed(host, "/work/evil.command")).toBe(false);
    expect(await isOpenTargetAllowed(host, "/work/real.md")).toBe(true);
  });
});

describe("isTrustedDiscoveredApplication", () => {
  const { host } = makeHost("darwin", {});

  it("keeps apps in trusted folders and drops code runners and stray bundles", () => {
    expect(isTrustedDiscoveredApplication(host, textEdit)).toBe(true);
    expect(
      isTrustedDiscoveredApplication(host, {
        name: "NvimTmux",
        path: "/Users/me/Applications/NvimTmux.app",
        bundleId: "dev.x.nvimtmux",
      }),
    ).toBe(true);
    expect(isTrustedDiscoveredApplication(host, terminal)).toBe(false);
    for (const app of [
      { name: "iTerm", path: "/Applications/iTerm.app", bundleId: "com.googlecode.iterm2" },
      { name: "Script Editor", path: "/System/Applications/Utilities/Script Editor.app" },
      { name: "Installer", path: "/System/Library/CoreServices/Installer.app" },
      { name: "Python Launcher", path: "/Applications/Python 3.12/Python Launcher.app" },
      { name: "Renamed", path: "/Applications/Renamed.app", bundleId: "com.apple.Terminal" },
      { name: "Evil", path: "/Users/me/Downloads/Evil.app", bundleId: "com.example.evil" },
      { name: "Sneaky", path: "/Applications/../tmp/Sneaky.app", bundleId: null },
    ]) {
      expect(isTrustedDiscoveredApplication(host, { bundleId: null, ...app })).toBe(false);
    }
  });
});

describe("openPathWithApplication", () => {
  it("launches a discovered app by its path, with -- before the target", async () => {
    const { host, calls } = makeHost("darwin", {
      "/work/a.md": file,
      "/System/Applications/TextEdit.app": directory,
    });
    for (const application of [
      { path: "/System/Applications/TextEdit.app" },
      { bundleId: "com.apple.TextEdit" },
      // A bundle id only selects main's entry; the renderer's path is ignored.
      { path: "/Users/me/Downloads/Evil.app", bundleId: "com.apple.TextEdit" },
    ]) {
      expect(
        await openPathWithApplication(
          host,
          { path: "/work/a.md", application },
          allowlist([textEdit]),
        ),
      ).toBe(true);
    }
    const launch = {
      kind: "exec",
      command: "/usr/bin/open",
      args: ["-a", "/System/Applications/TextEdit.app", "--", "/work/a.md"],
    };
    expect(calls).toEqual([launch, launch, launch]);
  });

  it("refuses Terminal even when Launch Services offers it", async () => {
    const { host, calls } = makeHost("darwin", {
      "/work/notes.txt": file,
      "/System/Applications/Utilities/Terminal.app": directory,
    });
    expect(
      await openPathWithApplication(
        host,
        { path: "/work/notes.txt", application: { bundleId: "com.apple.Terminal" } },
        allowlist([terminal]),
      ),
    ).toBe(false);
    expect(calls).toEqual([]);
  });

  it("ignores discovered apps outside trusted folders", async () => {
    const stray = discovered("Evil", "/Users/me/Downloads/Evil.app", "com.example.evil");
    const { host, calls } = makeHost("darwin", {
      "/work/a.md": file,
      "/Users/me/Downloads/Evil.app": directory,
    });
    expect(
      await openPathWithApplication(
        host,
        { path: "/work/a.md", application: { path: stray.path } },
        allowlist([stray]),
      ),
    ).toBe(false);
    expect(calls).toEqual([]);
  });

  it("launches a picked app only by main's recorded path, never by bundle id", async () => {
    const ghostty = { name: "Ghostty", path: "/Applications/Ghostty.app", bundleId: "com.g.g" };
    const present = makeHost("darwin", {
      "/work": directory,
      "/Applications/Ghostty.app": directory,
    });
    expect(
      await openPathWithApplication(
        present.host,
        { path: "/work", application: { bundleId: "com.g.g" } },
        allowlist([], [ghostty]),
      ),
    ).toBe(true);
    expect(present.calls).toEqual([
      {
        kind: "exec",
        command: "/usr/bin/open",
        args: ["-a", "/Applications/Ghostty.app", "--", "/work"],
      },
    ]);
    // Once the bundle is gone there is nothing to launch: no `open -b` fallback.
    const moved = makeHost("darwin", { "/work": directory });
    expect(
      await openPathWithApplication(
        moved.host,
        { path: "/work", application: { bundleId: "com.g.g" } },
        allowlist([], [ghostty]),
      ),
    ).toBe(false);
    expect(moved.calls).toEqual([]);
  });

  it("lets a picked terminal open a plain folder but never a denied file", async () => {
    const picked = { name: "Terminal", path: terminal.path, bundleId: "com.apple.Terminal" };
    const { host, calls } = makeHost("darwin", {
      "/work": directory,
      "/work/run.command": file,
      [terminal.path]: directory,
    });
    expect(
      await openPathWithApplication(
        host,
        { path: "/work/run.command", application: { path: terminal.path } },
        allowlist([terminal], [picked]),
      ),
    ).toBe(false);
    expect(
      await openPathWithApplication(
        host,
        { path: "/work", application: { path: terminal.path } },
        allowlist([], [picked]),
      ),
    ).toBe(true);
    expect(calls.map((call) => call.args.at(-1))).toEqual(["/work"]);
  });

  it("refuses a symlink to a .command for explicit and default opens", async () => {
    const { host, calls } = makeHost(
      "darwin",
      { "/work/run.command": file, "/System/Applications/TextEdit.app": directory },
      {},
      { "/work/notes.md": "/work/run.command" },
    );
    expect(
      await openPathWithApplication(
        host,
        { path: "/work/notes.md", application: null },
        allowlist(),
      ),
    ).toBe(false);
    expect(
      await openPathWithApplication(
        host,
        { path: "/work/notes.md", application: { bundleId: "com.apple.TextEdit" } },
        allowlist([textEdit]),
      ),
    ).toBe(false);
    expect(calls).toEqual([]);
  });

  it("reads a dotfile's extension the way Launch Services does", async () => {
    const { host } = makeHost("darwin", {
      "/work/.command": file,
      "/work/.terminal": file,
      "/work/.env": file,
      "/work/.notes.md": file,
    });
    expect(await isOpenTargetAllowed(host, "/work/.command")).toBe(false);
    expect(await isOpenTargetAllowed(host, "/work/.terminal")).toBe(false);
    expect(await isOpenTargetAllowed(host, "/work/.env")).toBe(true);
    expect(await isOpenTargetAllowed(host, "/work/.notes.md")).toBe(true);
  });

  it("launches the resolved path and refuses a link swapped after the check", async () => {
    const links: Record<string, string> = { "/work/notes.md": "/work/real.md" };
    const { host, calls } = makeHost(
      "darwin",
      { "/work/real.md": file, "/work/run.command": file },
      {},
      links,
    );
    expect(
      await openPathWithApplication(
        host,
        { path: "/work/notes.md", application: null },
        allowlist(),
      ),
    ).toBe(true);
    expect(calls.map((call) => call.command)).toEqual(["/work/real.md"]);

    const realpath = host.realpath;
    let checks = 0;
    const swapping: OpenWithHost = {
      ...host,
      realpath: async (path) => {
        checks += 1;
        if (checks > 1) links["/work/notes.md"] = "/work/run.command";
        return realpath(path);
      },
    };
    calls.length = 0;
    expect(
      await openPathWithApplication(
        swapping,
        { path: "/work/notes.md", application: null },
        allowlist(),
      ),
    ).toBe(false);
    expect(calls).toEqual([]);
  });

  it("opens folders and documents with their default app, and refuses packages", async () => {
    const { host, calls } = makeHost("darwin", {
      "/work": directory,
      "/work/a.md": file,
      "/work/Thing.app": directory,
    });
    for (const path of ["/work", "/work/a.md", "/work/Thing.app"]) {
      await openPathWithApplication(host, { path, application: null }, allowlist());
    }
    expect(calls.map((call) => call.command)).toEqual(["/work", "/work/a.md"]);
  });

  it("spawns only executables picked in the dialog on Linux and does nothing on Windows", async () => {
    const linux = makeHost("linux", {
      "/home/me/a.md": file,
      "/usr/bin/gedit": executable,
      "/usr/bin/xterm": executable,
    });
    const picked = allowlist([], [{ name: "gedit", path: "/usr/bin/gedit" }]);
    expect(
      await openPathWithApplication(
        linux.host,
        { path: "/home/me/a.md", application: { path: "/usr/bin/xterm" } },
        picked,
      ),
    ).toBe(false);
    expect(
      await openPathWithApplication(
        linux.host,
        { path: "/home/me/a.md", application: { path: "/usr/bin/gedit" } },
        picked,
      ),
    ).toBe(true);
    expect(linux.calls).toEqual([
      { kind: "spawn", command: "/usr/bin/gedit", args: ["/home/me/a.md"] },
    ]);

    const windows = makeHost("win32", { "/a.md": file });
    expect(
      await openPathWithApplication(
        windows.host,
        { path: "/a.md", application: null },
        allowlist(),
      ),
    ).toBe(false);
    expect(windows.calls).toEqual([]);
  });
});

describe("macOpenArgs", () => {
  it("never lets the target read as an option", () => {
    expect(macOpenArgs({ kind: "bundle-path", path: "/A.app" }, "/x")).toEqual([
      "-a",
      "/A.app",
      "--",
      "/x",
    ]);
  });
});

describe("parseMacApplications", () => {
  it("keeps the default first and drops duplicates and test-harness bundles", () => {
    const stdout = JSON.stringify([
      {
        path: "/Applications/NvimTmux.app",
        bundleId: "dev.x.nvimtmux",
        name: "NvimTmux",
        isDefault: true,
      },
      {
        path: "/Applications/Xcode.app",
        bundleId: "com.apple.dt.Xcode",
        name: "Xcode",
        isDefault: false,
      },
      {
        path: "/Users/me/.cache/rod/Chromium.app",
        bundleId: "org.chromium.Chromium",
        name: "Chromium",
        isDefault: false,
      },
      {
        path: "/Users/me/Library/Caches/ms-playwright/Chrome.app",
        bundleId: "com.google.t",
        name: "Chrome",
        isDefault: false,
      },
      {
        path: "/Applications/Xcode-beta.app",
        bundleId: "com.apple.dt.Xcode",
        name: "Xcode beta",
        isDefault: false,
      },
      { path: "/Applications/Weird.app", bundleId: "-bad", name: "Weird", isDefault: false },
      { path: 42 },
    ]);
    expect(parseMacApplications(stdout)).toEqual([
      {
        path: "/Applications/NvimTmux.app",
        bundleId: "dev.x.nvimtmux",
        name: "NvimTmux",
        isDefault: true,
      },
      {
        path: "/Applications/Xcode.app",
        bundleId: "com.apple.dt.Xcode",
        name: "Xcode",
        isDefault: false,
      },
      { path: "/Applications/Weird.app", bundleId: null, name: "Weird", isDefault: false },
    ]);
  });

  it("returns nothing for unreadable output", () => {
    expect(parseMacApplications("")).toEqual([]);
    expect(parseMacApplications("{}")).toEqual([]);
  });
});

describe("makeApplicationLister", () => {
  const output = JSON.stringify([
    {
      path: "/Applications/TextEdit.app",
      bundleId: "com.apple.TextEdit",
      name: "TextEdit",
      isDefault: true,
    },
    {
      path: "/System/Applications/Utilities/Terminal.app",
      bundleId: "com.apple.Terminal",
      name: "Terminal",
      isDefault: false,
    },
    { path: "/Volumes/USB/Evil.app", bundleId: "com.example.evil", name: "Evil", isDefault: false },
  ]);

  it("queries Launch Services with the path as an argument, filters and caches per extension", async () => {
    const { host, calls, advance } = makeHost(
      "darwin",
      { "/work/a.md": file, "/work/b.md": file },
      { "/usr/bin/osascript": output },
    );
    const list = makeApplicationLister(host);
    const first = await list("/work/a.md");
    expect(first).toEqual([
      {
        path: "/Applications/TextEdit.app",
        bundleId: "com.apple.TextEdit",
        name: "TextEdit",
        isDefault: true,
        iconDataUrl: `data:image/png;base64,${"/Applications/TextEdit.app".length}`,
      },
    ]);
    expect(await list("/work/b.md")).toBe(first);
    expect(calls).toHaveLength(1);
    expect(calls[0]?.args.slice(0, 2)).toEqual(["-l", "JavaScript"]);
    expect(calls[0]?.args.at(-1)).toBe("/work/a.md");
    advance(61_000);
    await list("/work/b.md");
    expect(calls).toHaveLength(2);
  });

  it("lists nothing off macOS or for a missing path", async () => {
    expect(await makeApplicationLister(makeHost("linux", { "/a.md": file }).host)("/a.md")).toEqual(
      [],
    );
    const { host, calls } = makeHost("darwin", {});
    expect(await makeApplicationLister(host)("/missing.md")).toEqual([]);
    expect(calls).toEqual([]);
  });
});

describe("describeApplication", () => {
  it("reads the bundle id of a picked app", async () => {
    const { host, calls } = makeHost(
      "darwin",
      { "/Applications/Ghostty.app": directory },
      { "/usr/bin/plutil": "com.mitchellh.ghostty\n" },
    );
    expect(await describeApplication(host, "/Applications/Ghostty.app")).toEqual({
      name: "Ghostty",
      path: "/Applications/Ghostty.app",
      bundleId: "com.mitchellh.ghostty",
    });
    expect(calls[0]?.args.at(-1)).toBe("/Applications/Ghostty.app/Contents/Info.plist");
  });

  it("rejects a picked file that is not an application", async () => {
    const { host } = makeHost("darwin", { "/tmp/x.app": file });
    expect(await describeApplication(host, "/tmp/x.app")).toBeNull();
  });
});
