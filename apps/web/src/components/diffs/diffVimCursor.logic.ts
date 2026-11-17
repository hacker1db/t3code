import type { FileDiffMetadata, SelectedLineRange } from "@pierre/diffs";

/**
 * Vim mode's line cursor in the diff viewer. It walks the lines the diff shows, file by file,
 * in unified order: context lines, then each change's deletions and additions. A collapsed
 * file is a single stop on its header. Hidden unchanged lines between hunks are skipped.
 */
export interface DiffCursorFile {
  readonly fileKey: string;
  readonly filePath: string;
  readonly fileDiff: FileDiffMetadata;
  readonly collapsed: boolean;
}

export interface DiffCursorLine {
  readonly lineNumber: number;
  readonly side: "additions" | "deletions";
  readonly hunkIndex: number;
  /** The line in the new file to open: its own line, or where a deleted line used to be. */
  readonly openLine: number;
}

/** A stop: a line in an open file, or the header of a collapsed one (`line` null). */
export interface DiffCursorStop {
  readonly fileIndex: number;
  readonly line: DiffCursorLine | null;
}

/** Each line of a file's diff, in the order the unified view shows them. */
function diffCursorLines(fileDiff: FileDiffMetadata): ReadonlyArray<DiffCursorLine> {
  const lines: DiffCursorLine[] = [];
  fileDiff.hunks.forEach((hunk, hunkIndex) => {
    let addition = hunk.additionStart;
    let deletion = hunk.deletionStart;
    for (const content of hunk.hunkContent) {
      if (content.type === "context") {
        for (let offset = 0; offset < content.lines; offset += 1) {
          lines.push({ lineNumber: addition, side: "additions", hunkIndex, openLine: addition });
          addition += 1;
          deletion += 1;
        }
        continue;
      }
      for (let offset = 0; offset < content.deletions; offset += 1) {
        lines.push({
          lineNumber: deletion,
          side: "deletions",
          hunkIndex,
          openLine: Math.max(1, addition),
        });
        deletion += 1;
      }
      for (let offset = 0; offset < content.additions; offset += 1) {
        lines.push({ lineNumber: addition, side: "additions", hunkIndex, openLine: addition });
        addition += 1;
      }
    }
  });
  return lines;
}

/** Every stop across the files, in order. An open file with no lines keeps its header stop. */
export function diffCursorStops(files: ReadonlyArray<DiffCursorFile>): DiffCursorStop[] {
  const stops: DiffCursorStop[] = [];
  files.forEach((file, fileIndex) => {
    const lines = file.collapsed ? [] : diffCursorLines(file.fileDiff);
    if (lines.length === 0) stops.push({ fileIndex, line: null });
    for (const line of lines) stops.push({ fileIndex, line });
  });
  return stops;
}

/** Identifies a stop across re-renders, where indexes shift as files load or fold. */
export interface DiffCursorKey {
  readonly fileKey: string;
  readonly lineNumber: number | null;
  readonly side: "additions" | "deletions" | null;
}

export function diffCursorKey(
  files: ReadonlyArray<DiffCursorFile>,
  stop: DiffCursorStop,
): DiffCursorKey {
  return {
    fileKey: files[stop.fileIndex]?.fileKey ?? "",
    lineNumber: stop.line?.lineNumber ?? null,
    side: stop.line?.side ?? null,
  };
}

/**
 * Where a remembered cursor is now: the same line, else the same file's first stop, else
 * the first stop. -1 when there are no stops.
 */
export function findDiffCursorIndex(
  files: ReadonlyArray<DiffCursorFile>,
  stops: ReadonlyArray<DiffCursorStop>,
  key: DiffCursorKey | null,
): number {
  if (stops.length === 0) return -1;
  if (key === null) return 0;
  const fileIndex = files.findIndex((file) => file.fileKey === key.fileKey);
  if (fileIndex < 0) return 0;
  const exact = stops.findIndex(
    (stop) =>
      stop.fileIndex === fileIndex &&
      (stop.line?.lineNumber ?? null) === key.lineNumber &&
      (stop.line?.side ?? null) === key.side,
  );
  if (exact >= 0) return exact;
  const inFile = stops.findIndex((stop) => stop.fileIndex === fileIndex);
  return inFile >= 0 ? inFile : 0;
}

const hunkOf = (stop: DiffCursorStop | undefined) =>
  stop === undefined ? null : `${stop.fileIndex}:${stop.line?.hunkIndex ?? "header"}`;

/** The first stop of the next (`1`) or previous (`-1`) hunk; a collapsed file counts as one. */
export function adjacentHunkIndex(
  stops: ReadonlyArray<DiffCursorStop>,
  index: number,
  direction: 1 | -1,
): number {
  const current = hunkOf(stops[index]);
  if (direction === 1) {
    for (let next = index + 1; next < stops.length; next += 1)
      if (hunkOf(stops[next]) !== current) return next;
    return index;
  }
  let start = index;
  while (start > 0 && hunkOf(stops[start - 1]) === current) start -= 1;
  // From inside a hunk, [c goes to its start first, as vim does.
  if (start < index) return start;
  if (start === 0) return index;
  const previous = hunkOf(stops[start - 1]);
  let target = start - 1;
  while (target > 0 && hunkOf(stops[target - 1]) === previous) target -= 1;
  return target;
}

/** The first stop of the next or previous file. */
export function adjacentFileIndex(
  stops: ReadonlyArray<DiffCursorStop>,
  index: number,
  direction: 1 | -1,
): number {
  const fileIndex = stops[index]?.fileIndex;
  if (fileIndex === undefined) return index;
  const target = fileIndex + direction;
  const found = stops.findIndex((stop) => stop.fileIndex === target);
  return found >= 0 ? found : index;
}

/**
 * The selected range between two stops in the same file, earliest first, as the diff's
 * selection API takes it. Null when either is a header or they are in different files.
 */
export function diffCursorRange(
  stops: ReadonlyArray<DiffCursorStop>,
  anchorIndex: number,
  headIndex: number,
): SelectedLineRange | null {
  const first = stops[Math.min(anchorIndex, headIndex)];
  const last = stops[Math.max(anchorIndex, headIndex)];
  if (!first?.line || !last?.line || first.fileIndex !== last.fileIndex) return null;
  return {
    start: first.line.lineNumber,
    side: first.line.side,
    end: last.line.lineNumber,
    endSide: last.line.side,
  };
}
