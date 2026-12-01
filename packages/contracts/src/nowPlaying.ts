import * as Schema from "effect/Schema";

/** Content hash of the artwork bytes; lets the renderer keep art it already has. */
const ArtworkKey = Schema.String.check(Schema.isMaxLength(64));

/** What the system media session (or a player app) reports, for the title bar chip. */
export const NowPlayingTrack = Schema.Struct({
  /** Bundle identifier on macOS, MPRIS player name on Linux. */
  app: Schema.String.check(Schema.isMaxLength(256)),
  /** Readable player name for the tooltip, such as Spotify or Music. */
  appName: Schema.String.check(Schema.isMaxLength(128)),
  title: Schema.String.check(Schema.isMaxLength(512)),
  artist: Schema.String.check(Schema.isMaxLength(512)),
  playing: Schema.Boolean,
  /** Null when the player shares no artwork. */
  artworkKey: Schema.NullOr(ArtworkKey),
  /** Small image data URL; null when there is no art or the caller already holds `artworkKey`. */
  artworkDataUrl: Schema.NullOr(Schema.String.check(Schema.isMaxLength(256 * 1024))),
});
export type NowPlayingTrack = typeof NowPlayingTrack.Type;

export const NowPlayingReadInput = Schema.Struct({
  knownArtworkKey: Schema.NullOr(ArtworkKey),
});
export type NowPlayingReadInput = typeof NowPlayingReadInput.Type;

export const NowPlayingReadResult = Schema.Struct({
  /** False where the desktop has no media source (Windows, or Linux without playerctl). */
  supported: Schema.Boolean,
  /** True when the desktop declined to read (window hidden, system asleep); keep the last state. */
  skipped: Schema.Boolean,
  /** Null when nothing is loaded. */
  track: Schema.NullOr(NowPlayingTrack),
});
export type NowPlayingReadResult = typeof NowPlayingReadResult.Type;

export const NowPlayingControlAction = Schema.Literals(["toggle-play-pause", "next"]);
export type NowPlayingControlAction = typeof NowPlayingControlAction.Type;

export const NowPlayingControlInput = Schema.Struct({ action: NowPlayingControlAction });
export type NowPlayingControlInput = typeof NowPlayingControlInput.Type;
