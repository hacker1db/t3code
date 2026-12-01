import { NowPlayingReadResult, type DesktopBridge } from "@t3tools/contracts";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

export const NOW_PLAYING_POLL_INTERVAL_MS = 5_000;
/** Players take a moment to report a new state after a control. */
export const NOW_PLAYING_CONTROL_SETTLE_MS = 300;

export type NowPlayingBridge = NonNullable<DesktopBridge["nowPlaying"]>;

export interface NowPlayingView {
  readonly app: string;
  readonly appName: string;
  readonly title: string;
  readonly artist: string;
  readonly playing: boolean;
  readonly artworkKey: string | null;
  readonly artworkUrl: string | null;
}

/** "Title - Artist", like the SketchyBar chip; just the title when there is no artist. */
export function formatNowPlayingLabel(view: Pick<NowPlayingView, "title" | "artist">): string {
  return view.artist === "" ? view.title : `${view.title} - ${view.artist}`;
}

const decodeReadResult = Schema.decodeUnknownOption(NowPlayingReadResult);

/**
 * The view after one read. Skipped reads keep the previous view; artwork the desktop left out
 * because this view already holds its key is carried over.
 */
export function applyNowPlayingResult(
  previous: NowPlayingView | null,
  result: NowPlayingReadResult,
): NowPlayingView | null {
  if (!result.supported) return null;
  if (result.skipped) return previous;
  const track = result.track;
  if (track === null) return null;
  const artworkUrl =
    track.artworkKey === null
      ? null
      : (track.artworkDataUrl ??
        (previous?.artworkKey === track.artworkKey ? previous.artworkUrl : null));
  const next: NowPlayingView = {
    app: track.app,
    appName: track.appName,
    title: track.title,
    artist: track.artist,
    playing: track.playing,
    artworkKey: artworkUrl === null ? null : track.artworkKey,
    artworkUrl,
  };
  return previous !== null && sameView(previous, next) ? previous : next;
}

function sameView(left: NowPlayingView, right: NowPlayingView): boolean {
  return (
    left.app === right.app &&
    left.appName === right.appName &&
    left.title === right.title &&
    left.artist === right.artist &&
    left.playing === right.playing &&
    left.artworkKey === right.artworkKey &&
    left.artworkUrl === right.artworkUrl
  );
}

interface NowPlayingStoreEnvironment {
  readonly isVisible: () => boolean;
  readonly onVisibilityChange: (listener: () => void) => () => void;
  readonly setInterval: (callback: () => void, ms: number) => unknown;
  readonly clearInterval: (handle: unknown) => void;
  readonly setTimeout: (callback: () => void, ms: number) => unknown;
}

/**
 * Polls the desktop every 5 s only while a chip is subscribed and the document is visible, so a
 * disabled setting or a hidden window runs no media command at all.
 */
export function createNowPlayingStore(bridge: NowPlayingBridge, env: NowPlayingStoreEnvironment) {
  let view: NowPlayingView | null = null;
  let supported = true;
  let reading = false;
  let timer: unknown = null;
  let stopVisibility: (() => void) | null = null;
  const listeners = new Set<() => void>();

  const publish = (next: NowPlayingView | null) => {
    if (next === view) return;
    view = next;
    for (const listener of listeners) listener();
  };

  const read = async () => {
    if (reading || listeners.size === 0 || !supported) return;
    reading = true;
    let raw: unknown;
    try {
      raw = await bridge.read(view?.artworkKey ?? null);
    } catch {
      return;
    } finally {
      reading = false;
    }
    const result = decodeReadResult(raw);
    if (Option.isNone(result) || listeners.size === 0) return;
    if (!result.value.supported) {
      supported = false;
      stopTimer();
    }
    publish(applyNowPlayingResult(view, result.value));
  };

  const stopTimer = () => {
    if (timer === null) return;
    env.clearInterval(timer);
    timer = null;
  };

  const sync = () => {
    if (listeners.size > 0 && supported && env.isVisible()) {
      if (timer !== null) return;
      timer = env.setInterval(() => void read(), NOW_PLAYING_POLL_INTERVAL_MS);
      void read();
    } else {
      stopTimer();
    }
  };

  const control = async (action: "togglePlayPause" | "next") => {
    try {
      await bridge[action]();
    } catch {
      return;
    }
    env.setTimeout(() => void read(), NOW_PLAYING_CONTROL_SETTLE_MS);
  };

  return {
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      stopVisibility ??= env.onVisibilityChange(sync);
      sync();
      return () => {
        listeners.delete(listener);
        if (listeners.size > 0) return;
        stopVisibility?.();
        stopVisibility = null;
        sync();
      };
    },
    getSnapshot: (): NowPlayingView | null => view,
    togglePlayPause: () => control("togglePlayPause"),
    next: () => control("next"),
  };
}

export type NowPlayingStore = ReturnType<typeof createNowPlayingStore>;

const subscribeNever = () => () => {};
const snapshotNone = (): NowPlayingView | null => null;

/**
 * What the chip subscribes to. With the setting off, or without the desktop bridge (hosted or
 * remote browser sessions), it never subscribes, so the desktop never runs a media command.
 */
export function nowPlayingSubscription(
  enabled: boolean,
  store: NowPlayingStore | null,
): Pick<NowPlayingStore, "subscribe" | "getSnapshot"> {
  return enabled && store !== null
    ? store
    : { subscribe: subscribeNever, getSnapshot: snapshotNone };
}
