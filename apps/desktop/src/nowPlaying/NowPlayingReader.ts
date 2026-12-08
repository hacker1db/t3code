import type {
  NowPlayingControlAction,
  NowPlayingReadResult,
  NowPlayingTrack,
} from "@t3tools/contracts";

import {
  controlNowPlaying,
  nowPlayingAppName,
  nowPlayingSupported,
  readNowPlaying,
  type NowPlayingHost,
  type NowPlayingSnapshot,
  type NowPlayingSource,
} from "./NowPlaying.ts";

export interface NowPlayingReaderDeps {
  readonly host: NowPlayingHost;
  /** False while the window is hidden or minimized, or the system sleeps or is locked. */
  readonly canRead: () => boolean;
  /** Stable short key for artwork bytes. */
  readonly artworkKey: (base64: string) => string;
  /** Downscaled image data URL, or null when the bytes are not an image. */
  readonly renderArtwork: (base64: string) => string | null;
}

/**
 * Reads on request only, so nothing runs while no chip asks (setting off, window hidden). Keeps
 * the last artwork in memory so an unchanged cover is neither decoded nor sent again.
 */
export function makeNowPlayingReader(deps: NowPlayingReaderDeps) {
  let supported: Promise<boolean> | null = null;
  let inFlight: Promise<NowPlayingSnapshot | null> | null = null;
  let lastSource: NowPlayingSource | null = null;
  let artwork: { readonly key: string; readonly dataUrl: string | null } | null = null;

  const toTrack = (
    snapshot: NowPlayingSnapshot,
    knownArtworkKey: string | null,
  ): NowPlayingTrack => {
    let key: string | null = null;
    let dataUrl: string | null = null;
    if (snapshot.artworkBase64 !== null) {
      key = deps.artworkKey(snapshot.artworkBase64);
      if (artwork?.key !== key) {
        artwork = { key, dataUrl: deps.renderArtwork(snapshot.artworkBase64) };
      }
      if (artwork.dataUrl === null) key = null;
      else if (key !== knownArtworkKey) dataUrl = artwork.dataUrl;
    }
    return {
      app: snapshot.app,
      appName: nowPlayingAppName(snapshot.app),
      title: snapshot.title,
      artist: snapshot.artist,
      playing: snapshot.playing,
      artworkKey: key,
      artworkDataUrl: dataUrl,
    };
  };

  const read = async (knownArtworkKey: string | null): Promise<NowPlayingReadResult> => {
    supported ??= nowPlayingSupported(deps.host);
    if (!(await supported)) return { supported: false, skipped: false, track: null };
    if (!deps.canRead()) return { supported: true, skipped: true, track: null };
    // Overlapping callers share one read; each still gets art relative to its own key.
    inFlight ??= readNowPlaying(deps.host).finally(() => {
      inFlight = null;
    });
    const snapshot = await inFlight;
    lastSource = snapshot?.source ?? null;
    return {
      supported: true,
      skipped: false,
      track: snapshot === null ? null : toTrack(snapshot, knownArtworkKey),
    };
  };

  const control = (action: NowPlayingControlAction): Promise<boolean> =>
    controlNowPlaying(deps.host, action, lastSource);

  return { read, control };
}

export type NowPlayingReader = ReturnType<typeof makeNowPlayingReader>;
