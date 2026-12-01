/**
 * System Now Playing, like the owner's SketchyBar `current-song`: macOS reads `nowplaying-cli` and,
 * when that snapshot is not playing, asks Spotify (a paused browser video can mask it). No network,
 * no logging of track data, nothing persisted.
 */
import type { NowPlayingControlAction } from "@t3tools/contracts";

export const NOW_PLAYING_EXEC_TIMEOUT_MS = 3_000;
const MAX_TEXT_LENGTH = 512;

export interface NowPlayingHost {
  readonly platform: NodeJS.Platform;
  /** Absolute path of an executable, or null when missing. */
  readonly findExecutable: (name: string) => Promise<string | null>;
  /** Runs a command with an argv array (never a shell) and resolves stdout; rejects on failure. */
  readonly execFile: (command: string, args: readonly string[]) => Promise<string>;
}

/** Where a snapshot came from, so controls drive the same player the chip shows. */
export type NowPlayingSource =
  | { readonly kind: "system"; readonly cli: string }
  | { readonly kind: "app"; readonly app: string }
  /** An empty player lets playerctl pick its default. */
  | { readonly kind: "playerctl"; readonly cli: string; readonly player: string };

export interface NowPlayingSnapshot {
  readonly app: string;
  readonly title: string;
  readonly artist: string;
  readonly playing: boolean;
  /** Base64 image bytes as the media session reports them. */
  readonly artworkBase64: string | null;
  readonly source: NowPlayingSource;
}

const SPOTIFY_BUNDLE_ID = "com.spotify.client";
const MUSIC_BUNDLE_ID = "com.apple.Music";

const APP_NAMES: Readonly<Record<string, string>> = {
  [SPOTIFY_BUNDLE_ID]: "Spotify",
  [MUSIC_BUNDLE_ID]: "Music",
  "com.apple.Safari": "Safari",
  "com.apple.TV": "TV",
  "com.apple.podcasts": "Podcasts",
  "com.google.Chrome": "Chrome",
  "org.mozilla.firefox": "Firefox",
  "app.zen-browser.zen": "Zen",
  "company.thebrowser.Browser": "Arc",
  "com.brave.Browser": "Brave",
  "com.microsoft.edgemac": "Edge",
  "com.vivaldi.Vivaldi": "Vivaldi",
  "org.videolan.vlc": "VLC",
};

/** A readable player name for the tooltip; unknown ids fall back to their last segment. */
export function nowPlayingAppName(app: string): string {
  const known = APP_NAMES[app];
  if (known) return known;
  const last =
    app
      .split(".")
      .filter((part) => part.length > 0)
      .at(-1) ?? "";
  return last.length > 0 ? last.charAt(0).toUpperCase() + last.slice(1) : "Media";
}

const text = (value: unknown): string =>
  typeof value === "string" ? value.trim().slice(0, MAX_TEXT_LENGTH) : "";

/** `nowplaying-cli get --json title artist playbackRate clientBundleIdentifier artworkData`. */
export function parseNowPlayingCliJson(raw: string, cli: string): NowPlayingSnapshot | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  if (typeof parsed !== "object" || parsed === null) return null;
  const record = parsed as Record<string, unknown>;
  const title = text(record.title);
  if (title === "") return null;
  const rate = record.playbackRate;
  const artwork = typeof record.artworkData === "string" ? record.artworkData.trim() : "";
  return {
    app: text(record.clientBundleIdentifier),
    title,
    artist: text(record.artist),
    // Same rule as current-song: a missing rate counts as playing, zero as paused.
    playing: typeof rate !== "number" || rate > 0,
    artworkBase64: artwork === "" ? null : artwork,
    source: { kind: "system", cli },
  };
}

/**
 * JXA, not AppleScript: `Application(id)` throws for an app that is not installed instead of
 * showing a "Where is Spotify?" chooser, and `running()` never launches the app.
 */
const PLAYER_APPS_SCRIPT = `function run(argv) {
  const found = [];
  for (const id of argv) {
    try {
      const app = Application(id);
      if (!app.running()) continue;
      const state = String(app.playerState());
      if (state !== "playing" && state !== "paused") continue;
      const track = app.currentTrack;
      found.push({ app: id, title: String(track.name()), artist: String(track.artist()), state });
    } catch (error) {}
  }
  return JSON.stringify(found);
}`;

/** Output of `PLAYER_APPS_SCRIPT`; prefers a playing player over a paused one. */
export function parsePlayerAppsJson(raw: string): NowPlayingSnapshot | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw.trim() || "[]");
  } catch {
    return null;
  }
  if (!Array.isArray(parsed)) return null;
  const snapshots = parsed.flatMap((entry): NowPlayingSnapshot[] => {
    if (typeof entry !== "object" || entry === null) return [];
    const record = entry as Record<string, unknown>;
    const app = text(record.app);
    const title = text(record.title);
    if (app === "" || title === "") return [];
    return [
      {
        app,
        title,
        artist: text(record.artist),
        playing: record.state === "playing",
        artworkBase64: null,
        source: { kind: "app", app },
      },
    ];
  });
  return snapshots.find((snapshot) => snapshot.playing) ?? snapshots[0] ?? null;
}

const PLAYERCTL_FORMAT = "{{playerName}}\t{{status}}\t{{title}}\t{{artist}}";

/** `playerctl metadata --format PLAYERCTL_FORMAT`. */
export function parsePlayerctlLine(raw: string, cli: string): NowPlayingSnapshot | null {
  const line = raw.split("\n").find((candidate) => candidate.trim() !== "");
  if (line === undefined) return null;
  const [player = "", status = "", title = "", artist = ""] = line.split("\t");
  if (title.trim() === "" || (status !== "Playing" && status !== "Paused")) return null;
  return {
    app: text(player),
    title: text(title),
    artist: text(artist),
    playing: status === "Playing",
    artworkBase64: null,
    source: { kind: "playerctl", cli, player: text(player) },
  };
}

async function runOr(
  host: NowPlayingHost,
  command: string,
  args: readonly string[],
): Promise<string | null> {
  try {
    return await host.execFile(command, args);
  } catch {
    return null;
  }
}

const askPlayerApps = async (host: NowPlayingHost, apps: readonly string[]) => {
  const output = await runOr(host, "osascript", [
    "-l",
    "JavaScript",
    "-e",
    PLAYER_APPS_SCRIPT,
    ...apps,
  ]);
  return output === null ? null : parsePlayerAppsJson(output);
};

/** The current track, or null when nothing is loaded or the platform has no media source. */
export async function readNowPlaying(host: NowPlayingHost): Promise<NowPlayingSnapshot | null> {
  if (host.platform === "darwin") {
    const cli = await host.findExecutable("nowplaying-cli");
    if (cli === null) return askPlayerApps(host, [SPOTIFY_BUNDLE_ID, MUSIC_BUNDLE_ID]);
    const output = await runOr(host, cli, [
      "get",
      "--json",
      "title",
      "artist",
      "playbackRate",
      "clientBundleIdentifier",
      "artworkData",
    ]);
    const system = output === null ? null : parseNowPlayingCliJson(output, cli);
    if (system?.playing) return system;
    // A paused browser video can own the system session while Spotify plays.
    const spotify = await askPlayerApps(host, [SPOTIFY_BUNDLE_ID]);
    return spotify?.playing ? spotify : system;
  }
  if (host.platform === "linux") {
    const cli = await host.findExecutable("playerctl");
    if (cli === null) return null;
    const output = await runOr(host, cli, ["metadata", "--format", PLAYERCTL_FORMAT]);
    return output === null ? null : parsePlayerctlLine(output, cli);
  }
  return null;
}

/** Whether this machine has any media source the chip can read. */
export async function nowPlayingSupported(host: NowPlayingHost): Promise<boolean> {
  if (host.platform === "darwin") return true;
  if (host.platform === "linux") return (await host.findExecutable("playerctl")) !== null;
  return false;
}

/** The command that drives `source`; argv only. */
function nowPlayingControlCommand(
  source: NowPlayingSource,
  action: NowPlayingControlAction,
): { readonly command: string; readonly args: readonly string[] } {
  switch (source.kind) {
    case "system":
      return { command: source.cli, args: [action === "next" ? "next" : "togglePlayPause"] };
    case "playerctl":
      return {
        command: source.cli,
        args: [
          ...(source.player === "" ? [] : ["--player", source.player]),
          action === "next" ? "next" : "play-pause",
        ],
      };
    case "app":
      return {
        command: "osascript",
        args: [
          "-l",
          "JavaScript",
          "-e",
          `function run(argv) { const app = Application(argv[0]); if (app.running()) app.${
            action === "next" ? "nextTrack" : "playpause"
          }(); }`,
          source.app,
        ],
      };
  }
}

/**
 * Drives the player the chip last showed; without one, the system session (macOS with
 * nowplaying-cli) or playerctl's default player.
 */
export async function controlNowPlaying(
  host: NowPlayingHost,
  action: NowPlayingControlAction,
  lastSource: NowPlayingSource | null,
): Promise<boolean> {
  let source = lastSource;
  if (source === null) {
    if (host.platform !== "darwin" && host.platform !== "linux") return false;
    const cli = await host.findExecutable(
      host.platform === "darwin" ? "nowplaying-cli" : "playerctl",
    );
    if (cli === null) return false;
    source =
      host.platform === "darwin" ? { kind: "system", cli } : { kind: "playerctl", cli, player: "" };
  }
  const { command, args } = nowPlayingControlCommand(source, action);
  return (await runOr(host, command, args)) !== null;
}
