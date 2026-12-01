import { describe, expect, it } from "vite-plus/test";

import {
  controlNowPlaying,
  nowPlayingAppName,
  parseNowPlayingCliJson,
  parsePlayerAppsJson,
  parsePlayerctlLine,
  readNowPlaying,
  type NowPlayingHost,
} from "./NowPlaying.ts";
import { makeNowPlayingReader } from "./NowPlayingReader.ts";

const CLI = "/opt/homebrew/bin/nowplaying-cli";

function makeHost(input: {
  readonly platform?: NodeJS.Platform;
  readonly executables?: Record<string, string>;
  readonly cli?: string | Error;
  readonly osascript?: string | Error;
  readonly playerctl?: string | Error;
}) {
  const calls: Array<{ readonly command: string; readonly args: readonly string[] }> = [];
  const host: NowPlayingHost = {
    platform: input.platform ?? "darwin",
    findExecutable: async (name) => input.executables?.[name] ?? null,
    execFile: async (command, args) => {
      calls.push({ command, args });
      const output =
        command === "osascript"
          ? input.osascript
          : command.endsWith("playerctl")
            ? input.playerctl
            : input.cli;
      if (output === undefined) return "";
      if (output instanceof Error) throw output;
      return output;
    },
  };
  return { host, calls };
}

const cliJson = (fields: Record<string, unknown>) => JSON.stringify(fields, null, 2);

describe("parseNowPlayingCliJson", () => {
  it("reads a playing track with artwork", () => {
    expect(
      parseNowPlayingCliJson(
        cliJson({
          title: "Song",
          artist: "Band",
          playbackRate: 1,
          clientBundleIdentifier: "com.spotify.client",
          artworkData: "AAAA",
        }),
        CLI,
      ),
    ).toEqual({
      app: "com.spotify.client",
      title: "Song",
      artist: "Band",
      playing: true,
      artworkBase64: "AAAA",
      source: { kind: "system", cli: CLI },
    });
  });

  it("treats rate 0 as paused and a missing rate as playing", () => {
    expect(parseNowPlayingCliJson(cliJson({ title: "A", playbackRate: 0 }), CLI)?.playing).toBe(
      false,
    );
    expect(parseNowPlayingCliJson(cliJson({ title: "A" }), CLI)?.playing).toBe(true);
  });

  it("returns null when nothing is loaded or the output is not JSON", () => {
    expect(parseNowPlayingCliJson(cliJson({ title: null, artworkData: null }), CLI)).toBeNull();
    expect(parseNowPlayingCliJson(cliJson({ title: "  " }), CLI)).toBeNull();
    expect(parseNowPlayingCliJson("null", CLI)).toBeNull();
    expect(parseNowPlayingCliJson("", CLI)).toBeNull();
  });

  it("drops null artwork", () => {
    expect(
      parseNowPlayingCliJson(cliJson({ title: "Video", artworkData: null, artist: "" }), CLI)
        ?.artworkBase64,
    ).toBeNull();
  });
});

describe("parsePlayerAppsJson", () => {
  it("prefers a playing player over a paused one", () => {
    const snapshot = parsePlayerAppsJson(
      JSON.stringify([
        { app: "com.spotify.client", title: "Paused", artist: "X", state: "paused" },
        { app: "com.apple.Music", title: "Live", artist: "Y", state: "playing" },
      ]),
    );
    expect(snapshot).toMatchObject({ app: "com.apple.Music", title: "Live", playing: true });
    expect(snapshot?.source).toEqual({ kind: "app", app: "com.apple.Music" });
  });

  it("keeps a paused player when nothing plays, and null when silent", () => {
    expect(
      parsePlayerAppsJson(
        JSON.stringify([{ app: "com.spotify.client", title: "T", artist: "", state: "paused" }]),
      )?.playing,
    ).toBe(false);
    expect(parsePlayerAppsJson("[]")).toBeNull();
    expect(parsePlayerAppsJson("")).toBeNull();
    expect(parsePlayerAppsJson("oops")).toBeNull();
  });
});

describe("parsePlayerctlLine", () => {
  it("reads playing and paused players and ignores stopped ones", () => {
    expect(parsePlayerctlLine("spotify\tPlaying\tSong\tBand\n", "/usr/bin/playerctl")).toEqual({
      app: "spotify",
      title: "Song",
      artist: "Band",
      playing: true,
      artworkBase64: null,
      source: { kind: "playerctl", cli: "/usr/bin/playerctl", player: "spotify" },
    });
    expect(parsePlayerctlLine("vlc\tPaused\tClip\t", "p")?.playing).toBe(false);
    expect(parsePlayerctlLine("vlc\tStopped\tClip\t", "p")).toBeNull();
    expect(parsePlayerctlLine("", "p")).toBeNull();
  });
});

describe("readNowPlaying", () => {
  it("uses the system session while it plays, without asking Spotify", async () => {
    const { host, calls } = makeHost({
      executables: { "nowplaying-cli": CLI },
      cli: cliJson({ title: "Song", playbackRate: 1, clientBundleIdentifier: "com.apple.Music" }),
    });
    expect(await readNowPlaying(host)).toMatchObject({ title: "Song", playing: true });
    expect(calls.map((call) => call.command)).toEqual([CLI]);
    expect(calls[0]?.args).toEqual([
      "get",
      "--json",
      "title",
      "artist",
      "playbackRate",
      "clientBundleIdentifier",
      "artworkData",
    ]);
  });

  it("asks Spotify when a paused browser video masks it", async () => {
    const { host, calls } = makeHost({
      executables: { "nowplaying-cli": CLI },
      cli: cliJson({
        title: "Video",
        playbackRate: 0,
        clientBundleIdentifier: "com.google.Chrome",
      }),
      osascript: JSON.stringify([
        { app: "com.spotify.client", title: "Song", artist: "Band", state: "playing" },
      ]),
    });
    expect(await readNowPlaying(host)).toMatchObject({
      app: "com.spotify.client",
      title: "Song",
      playing: true,
      source: { kind: "app", app: "com.spotify.client" },
    });
    expect(calls[1]?.args.slice(0, 2)).toEqual(["-l", "JavaScript"]);
    expect(calls[1]?.args.at(-1)).toBe("com.spotify.client");
  });

  it("keeps the paused system track when Spotify is not playing", async () => {
    const { host } = makeHost({
      executables: { "nowplaying-cli": CLI },
      cli: cliJson({ title: "Video", playbackRate: 0 }),
      osascript: JSON.stringify([
        { app: "com.spotify.client", title: "Other", artist: "", state: "paused" },
      ]),
    });
    expect(await readNowPlaying(host)).toMatchObject({ title: "Video", playing: false });
  });

  it("is silent when nothing is loaded and Spotify is closed", async () => {
    const { host } = makeHost({
      executables: { "nowplaying-cli": CLI },
      cli: cliJson({ title: null }),
      osascript: "[]",
    });
    expect(await readNowPlaying(host)).toBeNull();
  });

  it("falls back to Spotify and Music without nowplaying-cli", async () => {
    const { host, calls } = makeHost({
      osascript: JSON.stringify([
        { app: "com.apple.Music", title: "Track", artist: "Artist", state: "paused" },
      ]),
    });
    expect(await readNowPlaying(host)).toMatchObject({ app: "com.apple.Music", playing: false });
    expect(calls).toHaveLength(1);
    expect(calls[0]?.args.slice(-2)).toEqual(["com.spotify.client", "com.apple.Music"]);
  });

  it("survives failing commands", async () => {
    const { host } = makeHost({
      executables: { "nowplaying-cli": CLI },
      cli: new Error("timeout"),
      osascript: new Error("not authorized"),
    });
    expect(await readNowPlaying(host)).toBeNull();
  });

  it("uses playerctl on Linux and nothing on Windows", async () => {
    const linux = makeHost({
      platform: "linux",
      executables: { playerctl: "/usr/bin/playerctl" },
      playerctl: "spotify\tPlaying\tSong\tBand",
    });
    expect(await readNowPlaying(linux.host)).toMatchObject({ app: "spotify", playing: true });
    expect(await readNowPlaying(makeHost({ platform: "linux" }).host)).toBeNull();
    const windows = makeHost({ platform: "win32" });
    expect(await readNowPlaying(windows.host)).toBeNull();
    expect(windows.calls).toHaveLength(0);
  });
});

describe("controlNowPlaying", () => {
  it("drives the system session through nowplaying-cli", async () => {
    const { host, calls } = makeHost({ executables: { "nowplaying-cli": CLI } });
    expect(await controlNowPlaying(host, "toggle-play-pause", null)).toBe(true);
    expect(await controlNowPlaying(host, "next", { kind: "system", cli: CLI })).toBe(true);
    expect(calls).toEqual([
      { command: CLI, args: ["togglePlayPause"] },
      { command: CLI, args: ["next"] },
    ]);
  });

  it("drives the app the chip showed when it came from the Spotify fallback", async () => {
    const { host, calls } = makeHost({ executables: { "nowplaying-cli": CLI } });
    await controlNowPlaying(host, "next", { kind: "app", app: "com.spotify.client" });
    expect(calls[0]?.command).toBe("osascript");
    expect(calls[0]?.args.at(-2)).toContain("nextTrack");
    expect(calls[0]?.args.at(-1)).toBe("com.spotify.client");
  });

  it("uses playerctl on Linux and refuses on Windows", async () => {
    const linux = makeHost({ platform: "linux", executables: { playerctl: "/usr/bin/playerctl" } });
    await controlNowPlaying(linux.host, "toggle-play-pause", null);
    await controlNowPlaying(linux.host, "next", {
      kind: "playerctl",
      cli: "/usr/bin/playerctl",
      player: "spotify",
    });
    expect(linux.calls.map((call) => call.args)).toEqual([
      ["play-pause"],
      ["--player", "spotify", "next"],
    ]);
    expect(await controlNowPlaying(makeHost({ platform: "win32" }).host, "next", null)).toBe(false);
  });

  it("reports failure when the command fails", async () => {
    const { host } = makeHost({ executables: { "nowplaying-cli": CLI }, cli: new Error("x") });
    expect(await controlNowPlaying(host, "next", null)).toBe(false);
  });
});

describe("nowPlayingAppName", () => {
  it("names known players and falls back to the id's last segment", () => {
    expect(nowPlayingAppName("com.spotify.client")).toBe("Spotify");
    expect(nowPlayingAppName("app.zen-browser.zen")).toBe("Zen");
    expect(nowPlayingAppName("org.example.player")).toBe("Player");
    expect(nowPlayingAppName("")).toBe("Media");
  });
});

describe("makeNowPlayingReader", () => {
  const playing = cliJson({
    title: "Song",
    artist: "Band",
    playbackRate: 1,
    clientBundleIdentifier: "com.spotify.client",
    artworkData: "QUJD",
  });

  function makeReader(input: { canRead?: () => boolean; platform?: NodeJS.Platform } = {}) {
    const { host, calls } = makeHost({
      platform: input.platform ?? "darwin",
      executables: { "nowplaying-cli": CLI },
      cli: playing,
    });
    let renders = 0;
    const reader = makeNowPlayingReader({
      host,
      canRead: input.canRead ?? (() => true),
      artworkKey: (base64) => `key-${base64}`,
      renderArtwork: (base64) => {
        renders += 1;
        return `data:image/jpeg;base64,small-${base64}`;
      },
    });
    return { reader, calls, renders: () => renders };
  }

  it("sends artwork once, then only its key", async () => {
    const { reader, renders } = makeReader();
    const first = await reader.read(null);
    expect(first).toEqual({
      supported: true,
      skipped: false,
      track: {
        app: "com.spotify.client",
        appName: "Spotify",
        title: "Song",
        artist: "Band",
        playing: true,
        artworkKey: "key-QUJD",
        artworkDataUrl: "data:image/jpeg;base64,small-QUJD",
      },
    });
    const second = await reader.read("key-QUJD");
    expect(second.track?.artworkKey).toBe("key-QUJD");
    expect(second.track?.artworkDataUrl).toBeNull();
    expect(renders()).toBe(1);
  });

  it("does not run any command while the window cannot be seen", async () => {
    const { reader, calls } = makeReader({ canRead: () => false });
    expect(await reader.read(null)).toEqual({ supported: true, skipped: true, track: null });
    expect(calls).toHaveLength(0);
  });

  it("reports unsupported platforms without polling", async () => {
    const { reader, calls } = makeReader({ platform: "win32" });
    expect(await reader.read(null)).toEqual({ supported: false, skipped: false, track: null });
    expect(calls).toHaveLength(0);
  });

  it("controls the player it last read", async () => {
    const { reader, calls } = makeReader();
    await reader.read(null);
    expect(await reader.control("next")).toBe(true);
    expect(calls.at(-1)).toEqual({ command: CLI, args: ["next"] });
  });
});
