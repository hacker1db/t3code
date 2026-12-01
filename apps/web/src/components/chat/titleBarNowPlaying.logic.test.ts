import type { NowPlayingReadResult, NowPlayingTrack } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import {
  NOW_PLAYING_CONTROL_SETTLE_MS,
  NOW_PLAYING_POLL_INTERVAL_MS,
  applyNowPlayingResult,
  createNowPlayingStore,
  formatNowPlayingLabel,
  nowPlayingSubscription,
  type NowPlayingBridge,
} from "./titleBarNowPlaying.logic";

const track = (overrides: Partial<NowPlayingTrack> = {}): NowPlayingTrack => ({
  app: "com.spotify.client",
  appName: "Spotify",
  title: "Song",
  artist: "Band",
  playing: true,
  artworkKey: "k1",
  artworkDataUrl: "data:image/jpeg;base64,AAA",
  ...overrides,
});
const result = (value: NowPlayingTrack | null): NowPlayingReadResult => ({
  supported: true,
  skipped: false,
  track: value,
});

describe("formatNowPlayingLabel", () => {
  it("joins title and artist like the SketchyBar chip", () => {
    expect(formatNowPlayingLabel({ title: "Song", artist: "Band" })).toBe("Song - Band");
    expect(formatNowPlayingLabel({ title: "Video", artist: "" })).toBe("Video");
  });
});

describe("applyNowPlayingResult", () => {
  it("hides the chip when nothing is loaded or the platform is unsupported", () => {
    expect(applyNowPlayingResult(null, result(null))).toBeNull();
    expect(
      applyNowPlayingResult(applyNowPlayingResult(null, result(track())), {
        supported: false,
        skipped: false,
        track: null,
      }),
    ).toBeNull();
  });

  it("keeps the last view when the desktop skipped the read", () => {
    const view = applyNowPlayingResult(null, result(track()));
    expect(applyNowPlayingResult(view, { supported: true, skipped: true, track: null })).toBe(view);
  });

  it("reuses artwork the desktop did not resend", () => {
    const view = applyNowPlayingResult(null, result(track()));
    const next = applyNowPlayingResult(
      view,
      result(track({ artworkDataUrl: null, playing: false })),
    );
    expect(next).toMatchObject({ playing: false, artworkUrl: "data:image/jpeg;base64,AAA" });
  });

  it("drops artwork it cannot resolve and returns the same view when unchanged", () => {
    expect(
      applyNowPlayingResult(null, result(track({ artworkKey: "k2", artworkDataUrl: null }))),
    ).toMatchObject({ artworkKey: null, artworkUrl: null });
    const view = applyNowPlayingResult(null, result(track()));
    expect(applyNowPlayingResult(view, result(track({ artworkDataUrl: null })))).toBe(view);
  });
});

function makeHarness(responses: unknown[]) {
  const reads: Array<string | null> = [];
  const controls: string[] = [];
  let visible = true;
  let visibilityListener: (() => void) | null = null;
  const intervals = new Map<number, () => void>();
  const timeouts: Array<{ callback: () => void; ms: number }> = [];
  let nextHandle = 1;
  const bridge: NowPlayingBridge = {
    read: async (knownArtworkKey) => {
      reads.push(knownArtworkKey);
      return (responses.shift() ?? result(null)) as NowPlayingReadResult;
    },
    togglePlayPause: async () => {
      controls.push("toggle");
      return true;
    },
    next: async () => {
      controls.push("next");
      return true;
    },
  };
  const store = createNowPlayingStore(bridge, {
    isVisible: () => visible,
    onVisibilityChange: (listener) => {
      visibilityListener = listener;
      return () => {
        visibilityListener = null;
      };
    },
    setInterval: (callback, ms) => {
      expect(ms).toBe(NOW_PLAYING_POLL_INTERVAL_MS);
      const handle = nextHandle++;
      intervals.set(handle, callback);
      return handle;
    },
    clearInterval: (handle) => intervals.delete(handle as number),
    setTimeout: (callback, ms) => {
      timeouts.push({ callback, ms });
      return 0;
    },
  });
  return {
    store,
    reads,
    controls,
    intervals,
    timeouts,
    tick: () => {
      for (const callback of intervals.values()) callback();
    },
    setVisible: (value: boolean) => {
      visible = value;
      visibilityListener?.();
    },
    hasVisibilityListener: () => visibilityListener !== null,
  };
}

// Drains the store's promise chain (bridge read, decode, publish); no timers involved.
const settle = async () => {
  for (let index = 0; index < 10; index += 1) await Promise.resolve();
};

describe("createNowPlayingStore", () => {
  it("does not poll until a chip subscribes, and stops when the last one leaves", async () => {
    const harness = makeHarness([result(track())]);
    await settle();
    expect(harness.reads).toEqual([]);

    let notified = 0;
    const unsubscribe = harness.store.subscribe(() => {
      notified += 1;
    });
    await settle();
    expect(harness.reads).toEqual([null]);
    expect(harness.store.getSnapshot()).toMatchObject({ title: "Song", artworkKey: "k1" });
    expect(notified).toBe(1);

    harness.tick();
    await settle();
    // The next read names the art it already holds so the desktop can skip resending it.
    expect(harness.reads).toEqual([null, "k1"]);

    unsubscribe();
    expect(harness.intervals.size).toBe(0);
    expect(harness.hasVisibilityListener()).toBe(false);
  });

  it("pauses while the document is hidden and reads again when it returns", async () => {
    const harness = makeHarness([result(track()), result(track())]);
    harness.store.subscribe(() => {});
    await settle();
    harness.setVisible(false);
    expect(harness.intervals.size).toBe(0);
    harness.setVisible(true);
    await settle();
    expect(harness.intervals.size).toBe(1);
    expect(harness.reads).toHaveLength(2);
  });

  it("never polls while hidden from the start", async () => {
    const harness = makeHarness([]);
    harness.setVisible(false);
    harness.store.subscribe(() => {});
    await settle();
    expect(harness.reads).toEqual([]);
    expect(harness.intervals.size).toBe(0);
  });

  it("stops for good on an unsupported platform", async () => {
    const harness = makeHarness([{ supported: false, skipped: false, track: null }]);
    harness.store.subscribe(() => {});
    await settle();
    expect(harness.intervals.size).toBe(0);
    expect(harness.store.getSnapshot()).toBeNull();
  });

  it("ignores malformed results", async () => {
    const harness = makeHarness([{ supported: "yes" }]);
    harness.store.subscribe(() => {});
    await settle();
    expect(harness.store.getSnapshot()).toBeNull();
    expect(harness.intervals.size).toBe(1);
  });

  it("refreshes shortly after a control", async () => {
    const harness = makeHarness([result(track()), result(track({ playing: false }))]);
    harness.store.subscribe(() => {});
    await settle();
    await harness.store.togglePlayPause();
    await harness.store.next();
    expect(harness.controls).toEqual(["toggle", "next"]);
    expect(harness.timeouts[0]?.ms).toBe(NOW_PLAYING_CONTROL_SETTLE_MS);
    harness.timeouts[0]?.callback();
    await settle();
    expect(harness.store.getSnapshot()?.playing).toBe(false);
  });
});

describe("nowPlayingSubscription", () => {
  it("never reads with the setting off or without the desktop bridge", async () => {
    const harness = makeHarness([result(track())]);
    const off = nowPlayingSubscription(false, harness.store);
    off.subscribe(() => {})();
    nowPlayingSubscription(true, null).subscribe(() => {});
    await settle();
    expect(harness.reads).toEqual([]);
    expect(harness.intervals.size).toBe(0);
    expect(off.getSnapshot()).toBeNull();

    nowPlayingSubscription(true, harness.store).subscribe(() => {});
    await settle();
    expect(harness.reads).toEqual([null]);
  });
});
