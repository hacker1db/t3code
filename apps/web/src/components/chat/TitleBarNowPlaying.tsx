import { useGT } from "gt-react";
import { Music2Icon } from "lucide-react";
import { useRef, useSyncExternalStore, type MouseEvent as ReactMouseEvent } from "react";

import { useClientSettings } from "~/hooks/useSettings";
import { cn } from "~/lib/utils";

import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import {
  createNowPlayingStore,
  formatNowPlayingLabel,
  nowPlayingSubscription,
  type NowPlayingStore,
  type NowPlayingView,
} from "./titleBarNowPlaying.logic";

const MARQUEE_PX_PER_SECOND = 30;

// Only the desktop app has the bridge; hosted and remote browser sessions never show the chip.
const nowPlayingBridge =
  typeof window === "undefined" ? undefined : window.desktopBridge?.nowPlaying;
const store: NowPlayingStore | null = nowPlayingBridge
  ? createNowPlayingStore(nowPlayingBridge, {
      isVisible: () => document.visibilityState === "visible",
      onVisibilityChange: (listener) => {
        document.addEventListener("visibilitychange", listener);
        return () => document.removeEventListener("visibilitychange", listener);
      },
      setInterval: (callback, ms) => window.setInterval(callback, ms),
      clearInterval: (handle) => window.clearInterval(handle as number),
      setTimeout: (callback, ms) => window.setTimeout(callback, ms),
    })
  : null;

/** The desktop title bar's "Now playing" chip, like the owner's SketchyBar music widget. */
export function TitleBarNowPlaying() {
  const enabled = useClientSettings((settings) => settings.titleBarNowPlaying);
  const source = nowPlayingSubscription(enabled, store);
  const view = useSyncExternalStore(source.subscribe, source.getSnapshot);
  if (store === null || !enabled || view === null) return null;
  return <NowPlayingChip store={store} view={view} />;
}

function NowPlayingChip({ store, view }: { store: NowPlayingStore; view: NowPlayingView }) {
  const gt = useGT();
  const viewportRef = useRef<HTMLSpanElement | null>(null);
  const textRef = useRef<HTMLSpanElement | null>(null);
  const marqueeRef = useRef<Animation | null>(null);
  const label = formatNowPlayingLabel(view);

  const stopMarquee = () => {
    marqueeRef.current?.cancel();
    marqueeRef.current = null;
    if (viewportRef.current) viewportRef.current.style.textOverflow = "";
    if (textRef.current) textRef.current.style.display = "";
  };
  // Scrolls a clipped label while hovered; reduced motion keeps the ellipsis.
  const startMarquee = () => {
    const viewport = viewportRef.current;
    const text = textRef.current;
    if (!viewport || !text || marqueeRef.current) return;
    const overflow = viewport.scrollWidth - viewport.clientWidth;
    if (overflow <= 1 || window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    viewport.style.textOverflow = "clip";
    text.style.display = "inline-block";
    marqueeRef.current = text.animate(
      [{ transform: "translateX(0)" }, { transform: `translateX(-${overflow}px)` }],
      {
        duration: Math.max(2_000, (overflow / MARQUEE_PX_PER_SECOND) * 1_000),
        delay: 500,
        endDelay: 500,
        direction: "alternate",
        easing: "ease-in-out",
        iterations: Number.POSITIVE_INFINITY,
      },
    );
  };

  const handleContextMenu = (event: ReactMouseEvent<HTMLButtonElement>) => {
    // Right click skips the track instead of opening the header's thread menu.
    event.preventDefault();
    event.stopPropagation();
    void store.next();
  };

  return (
    <SharedTooltipTrigger
      render={
        <button
          type="button"
          aria-label={
            view.playing
              ? gt("Pause {track} in {app}", { track: label, app: view.appName })
              : gt("Play {track} in {app}", { track: label, app: view.appName })
          }
          onClick={() => void store.togglePlayPause()}
          onContextMenu={handleContextMenu}
          onMouseEnter={startMarquee}
          onMouseLeave={stopMarquee}
          onFocus={startMarquee}
          onBlur={stopMarquee}
          data-now-playing
          data-playing={view.playing ? "true" : "false"}
          className={cn(
            "hidden h-7 min-w-0 max-w-[min(18rem,30vw)] shrink cursor-pointer items-center gap-1.5 rounded-md px-1.5 text-xs text-foreground transition-[opacity,background-color] hover:bg-accent focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring sm:flex [-webkit-app-region:no-drag]",
            !view.playing && "opacity-55 hover:opacity-100",
          )}
        />
      }
      label={gt("{app}: click to play or pause, right-click for the next track", {
        app: view.appName,
      })}
      side="bottom"
    >
      {view.artworkUrl ? (
        <img
          src={view.artworkUrl}
          alt=""
          aria-hidden
          draggable={false}
          className="size-5 shrink-0 rounded-sm object-cover"
        />
      ) : (
        <Music2Icon aria-hidden className="size-3.5 shrink-0 text-primary" />
      )}
      <span ref={viewportRef} className="min-w-0 truncate" dir="auto">
        <span ref={textRef}>{label}</span>
      </span>
    </SharedTooltipTrigger>
  );
}
