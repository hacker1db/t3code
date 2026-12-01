import { CHAT_TIMELINE_ANCHOR_OFFSET } from "./timelineScrollAnchoring";

export type TranscriptScrollDirection = -1 | 1;
/** `block` stops at the next row start, within limits; `halfPage` moves half the visible area. */
export type TranscriptScrollUnit = "block" | "halfPage";

/** A press moves at least this share of the visible area, so short tool rows do not stall it. */
const BLOCK_MIN_SHARE = 0.25;
/** A press never moves more than this share, so some context stays on screen. */
const BLOCK_MAX_SHARE = 0.8;
/** A held key repeats about 30 times a second; each repeat moves this share. */
const REPEAT_SHARE = 0.12;
/** A press within this window continues from the previous press's target. */
const RETARGET_WINDOW_MS = 500;

interface TranscriptScrollInput {
  readonly scrollTop: number;
  readonly scrollHeight: number;
  readonly clientHeight: number;
  /** Height of the transcript not covered by the composer overlay. */
  readonly visibleHeight: number;
  /** Row starts in scroll-content coordinates, in any order. */
  readonly rowTops: ReadonlyArray<number>;
  readonly direction: TranscriptScrollDirection;
  readonly unit: TranscriptScrollUnit;
  readonly repeat: boolean;
}

function resolveTranscriptScrollTarget(input: TranscriptScrollInput): number {
  const maxTop = Math.max(0, input.scrollHeight - input.clientHeight);
  const visible = Math.max(1, input.visibleHeight);
  const base = Math.min(maxTop, Math.max(0, input.scrollTop));
  const clamp = (top: number) => Math.min(maxTop, Math.max(0, top));
  if (input.repeat) return clamp(base + input.direction * visible * REPEAT_SHARE);
  if (input.unit === "halfPage") return clamp(base + (input.direction * visible) / 2);
  const minStep = visible * BLOCK_MIN_SHARE;
  const maxStep = visible * BLOCK_MAX_SHARE;
  let best: number | null = null;
  for (const rowTop of input.rowTops) {
    const stop = rowTop - CHAT_TIMELINE_ANCHOR_OFFSET;
    const distance = (stop - base) * input.direction;
    if (distance < minStep || distance > maxStep) continue;
    if (best === null || distance < (best - base) * input.direction) best = stop;
  }
  return clamp(best ?? base + input.direction * maxStep);
}

/**
 * Smoothly scrolls the transcript for keyboard commands. A press during a running
 * scroll continues from that scroll's target, so held or quick presses add up.
 */
export function createTranscriptKeyboardScroller(input: {
  readonly getScrollNode: () => HTMLElement | null;
  readonly getObstructedBottomPx: () => number;
  readonly onScrollStart: (direction: TranscriptScrollDirection) => void;
}) {
  let pending: { readonly top: number; readonly at: number } | null = null;
  return (direction: TranscriptScrollDirection, unit: TranscriptScrollUnit, repeat: boolean) => {
    const node = input.getScrollNode();
    if (node === null) return false;
    const now = performance.now();
    const continuing =
      pending !== null &&
      now - pending.at < RETARGET_WINDOW_MS &&
      Math.abs(node.scrollTop - pending.top) > 1;
    const scrollTop = continuing && pending !== null ? pending.top : node.scrollTop;
    const viewport = node.getBoundingClientRect();
    const rowTops = Array.from(
      node.querySelectorAll<HTMLElement>("[data-timeline-row-id]"),
      (row) => row.getBoundingClientRect().top - viewport.top + node.scrollTop,
    );
    const top = resolveTranscriptScrollTarget({
      scrollTop,
      scrollHeight: node.scrollHeight,
      clientHeight: node.clientHeight,
      visibleHeight: node.clientHeight - input.getObstructedBottomPx(),
      rowTops,
      direction,
      unit,
      repeat,
    });
    if (Math.abs(top - node.scrollTop) < 1) {
      pending = null;
      return true;
    }
    input.onScrollStart(direction);
    pending = { top, at: now };
    const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    node.scrollTo({ top, behavior: reducedMotion ? "auto" : "smooth" });
    return true;
  };
}

const SUBAGENT_LINK_SELECTOR = 'button[data-v2-item-type="subagent"]:not(:disabled)';

/**
 * The subagent card `thread.openSubagent` opens: a focused card, else the visible card
 * lowest on screen (nearest the composer and the latest work). `fallback` also accepts the
 * latest card rendered off screen.
 */
export function pickSubagentLink(
  scrollNode: HTMLElement,
  obstructedBottomPx: number,
  fallback: boolean,
): HTMLElement | null {
  const active = scrollNode.ownerDocument.activeElement;
  if (active instanceof HTMLElement && active.matches(SUBAGENT_LINK_SELECTOR)) {
    if (scrollNode.contains(active)) return active;
  }
  const links = Array.from(scrollNode.querySelectorAll<HTMLElement>(SUBAGENT_LINK_SELECTOR)).filter(
    (link) => link.closest("[inert]") === null,
  );
  const viewport = scrollNode.getBoundingClientRect();
  const visibleBottom = viewport.bottom - obstructedBottomPx;
  const visible = links.filter((link) => {
    const bounds = link.getBoundingClientRect();
    return bounds.height > 0 && bounds.bottom > viewport.top && bounds.top < visibleBottom;
  });
  return visible.at(-1) ?? (fallback ? (links.at(-1) ?? null) : null);
}
