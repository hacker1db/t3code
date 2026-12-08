/**
 * Geometry-based directional pane resolver for Vim-style Ctrl-h/j/k/l navigation.
 * Pure: takes pane bounding boxes and picks the best neighbor in the requested direction.
 */

export type PaneDirection = "left" | "down" | "up" | "right";

export interface PaneRect {
  readonly left: number;
  readonly top: number;
  readonly right: number;
  readonly bottom: number;
  readonly width: number;
  readonly height: number;
}

export interface PaneCandidate<T = string> {
  readonly id: T;
  readonly rect: PaneRect;
}

const EPS = 1;

function intervalOverlap(aStart: number, aEnd: number, bStart: number, bEnd: number): number {
  return Math.max(0, Math.min(aEnd, bEnd) - Math.max(aStart, bStart));
}

function intervalGap(aStart: number, aEnd: number, bStart: number, bEnd: number): number {
  return Math.max(0, aStart - bEnd, bStart - aEnd);
}

interface ScoredCandidate<T> {
  readonly id: T;
  readonly hasCrossOverlap: boolean;
  readonly crossOverlap: number;
  readonly primaryGap: number;
  readonly crossGap: number;
  readonly centerCrossDist: number;
  readonly centerPrimaryDist: number;
}

function scoreCandidate<T>(
  current: PaneRect,
  candidate: PaneCandidate<T>,
  direction: PaneDirection,
): ScoredCandidate<T> | null {
  const rect = candidate.rect;
  if (rect.width <= 0 || rect.height <= 0) return null;

  const currCx = (current.left + current.right) / 2;
  const currCy = (current.top + current.bottom) / 2;
  const candCx = (rect.left + rect.right) / 2;
  const candCy = (rect.top + rect.bottom) / 2;

  if (direction === "left" || direction === "right") {
    const crossOverlap = intervalOverlap(current.top, current.bottom, rect.top, rect.bottom);
    const crossGap = intervalGap(current.top, current.bottom, rect.top, rect.bottom);
    const disjoint =
      direction === "right" ? rect.left >= current.right - EPS : rect.right <= current.left + EPS;
    const partial =
      crossOverlap > 0 &&
      (direction === "right"
        ? candCx > currCx + EPS &&
          rect.right > current.right + EPS &&
          rect.left >= current.left - EPS
        : candCx < currCx - EPS &&
          rect.left < current.left - EPS &&
          rect.right <= current.right + EPS);
    if (!disjoint && !partial) return null;
    const primaryGap =
      direction === "right"
        ? Math.max(0, rect.left - current.right)
        : Math.max(0, current.left - rect.right);
    if (crossOverlap <= 0 && crossGap > primaryGap + EPS) return null;
    return {
      id: candidate.id,
      hasCrossOverlap: crossOverlap > 0,
      crossOverlap,
      primaryGap,
      crossGap,
      centerCrossDist: Math.abs(candCy - currCy),
      centerPrimaryDist: Math.abs(candCx - currCx),
    };
  }

  const crossOverlap = intervalOverlap(current.left, current.right, rect.left, rect.right);
  const crossGap = intervalGap(current.left, current.right, rect.left, rect.right);
  const disjoint =
    direction === "down" ? rect.top >= current.bottom - EPS : rect.bottom <= current.top + EPS;
  const partial =
    crossOverlap > 0 &&
    (direction === "down"
      ? candCy > currCy + EPS && rect.bottom >= current.bottom - EPS && rect.top > current.top + EPS
      : candCy < currCy - EPS &&
        rect.top < current.top - EPS &&
        rect.bottom <= current.bottom + EPS);
  if (!disjoint && !partial) return null;
  const primaryGap =
    direction === "down"
      ? Math.max(0, rect.top - current.bottom)
      : Math.max(0, current.top - rect.bottom);
  if (crossOverlap <= 0 && crossGap > primaryGap + EPS) return null;
  return {
    id: candidate.id,
    hasCrossOverlap: crossOverlap > 0,
    crossOverlap,
    primaryGap,
    crossGap,
    centerCrossDist: Math.abs(candCx - currCx),
    centerPrimaryDist: Math.abs(candCy - currCy),
  };
}

function compareScored<T>(a: ScoredCandidate<T>, b: ScoredCandidate<T>): number {
  if (a.hasCrossOverlap !== b.hasCrossOverlap) return a.hasCrossOverlap ? -1 : 1;
  if (Math.abs(a.primaryGap - b.primaryGap) > EPS) return a.primaryGap - b.primaryGap;
  // The pane sharing the longest edge wins, so a tall viewer returns to the chat, not the composer.
  if (Math.abs(a.crossOverlap - b.crossOverlap) > EPS) return b.crossOverlap - a.crossOverlap;
  if (Math.abs(a.crossGap - b.crossGap) > EPS) return a.crossGap - b.crossGap;
  if (Math.abs(a.centerCrossDist - b.centerCrossDist) > EPS)
    return a.centerCrossDist - b.centerCrossDist;
  return a.centerPrimaryDist - b.centerPrimaryDist;
}

/**
 * Picks the adjacent pane in `direction` from `currentId` using on-screen geometry.
 * Returns null if no visible pane lies in that direction.
 */
export function resolveDirectionalPaneTarget<T>(
  panes: ReadonlyArray<PaneCandidate<T>>,
  currentId: T | null,
  direction: PaneDirection,
): T | null {
  if (panes.length === 0) return null;
  if (currentId === null) return panes[0]?.id ?? null;
  const current = panes.find((pane) => pane.id === currentId);
  if (!current) return panes[0]?.id ?? null;

  let best: ScoredCandidate<T> | null = null;
  for (const candidate of panes) {
    if (candidate.id === currentId) continue;
    const scored = scoreCandidate(current.rect, candidate, direction);
    if (scored && (!best || compareScored(scored, best) < 0)) {
      best = scored;
    }
  }
  return best ? best.id : null;
}
