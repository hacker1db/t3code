import type { SelectedLineRange } from "@pierre/diffs";
import type { CodeViewHandle } from "@pierre/diffs/react";
import { useEffect, useRef } from "react";

import { useStableCallback } from "../../hooks/useStableCallback";
import { registerVimPaneController, type VimMotion } from "../../vim/vimPanes";
import {
  adjacentFileIndex,
  adjacentHunkIndex,
  diffCursorKey,
  diffCursorRange,
  diffCursorStops,
  findDiffCursorIndex,
  type DiffCursorFile,
  type DiffCursorKey,
} from "./diffVimCursor.logic";

export interface DiffVimActions {
  /** Opens a file of the diff at a line of its new version. */
  readonly openFileAtLine: (filePath: string, line: number) => void;
  /** Folds or unfolds a file; it also loads a file that has not loaded yet. */
  readonly toggleFileCollapsed: (fileKey: string) => void;
}

interface DiffVimNavigationInput<LAnnotation> {
  readonly handleRef: { readonly current: CodeViewHandle<LAnnotation, undefined> | null };
  readonly files: ReadonlyArray<DiffCursorFile>;
  readonly setSelectedLines: (selection: { id: string; range: SelectedLineRange } | null) => void;
  /** Opens a review comment draft on a range, as the gutter button does. */
  readonly beginComment: (fileKey: string, range: SelectedLineRange) => void;
  readonly actions: DiffVimActions | undefined;
}

/** Roughly one rendered diff line, for half-page moves. */
const LINE_HEIGHT_PX = 20;

/**
 * Vim keys in the diff viewer, through vim mode's pane model: a line cursor shown as the
 * diff's line selection, hunk and file jumps, folds, a visual selection that becomes a review
 * comment, and opening the file at the cursor.
 */
export function useDiffVimNavigation<LAnnotation>(
  input: DiffVimNavigationInput<LAnnotation>,
): void {
  const cursorRef = useRef<DiffCursorKey | null>(null);
  const anchorRef = useRef<DiffCursorKey | null>(null);
  const enabled = input.actions !== undefined;

  const state = useStableCallback(() => {
    const { files } = input;
    const stops = diffCursorStops(files);
    const index = findDiffCursorIndex(files, stops, cursorRef.current);
    const anchor =
      anchorRef.current === null ? null : findDiffCursorIndex(files, stops, anchorRef.current);
    return { files, stops, index, anchor };
  });

  /** Moves the cursor to a stop, shows it, and scrolls it into view. */
  const show = useStableCallback((target: number) => {
    const { files, stops, anchor } = state();
    const stop = stops[target];
    const handle = input.handleRef.current;
    if (stop === undefined || handle === null) return;
    const file = files[stop.fileIndex]!;
    cursorRef.current = diffCursorKey(files, stop);
    // Visual mode stays inside one file, as a review comment does.
    if (anchor !== null && stops[anchor]?.fileIndex !== stop.fileIndex) anchorRef.current = null;
    const range =
      anchorRef.current !== null && anchor !== null
        ? diffCursorRange(stops, anchor, target)
        : diffCursorRange(stops, target, target);
    input.setSelectedLines(range === null ? null : { id: file.fileKey, range });
    const root = handle.getInstance()?.getContainerElement();
    if (stop.line === null) {
      handle.scrollTo({ type: "item", id: file.fileKey, align: "nearest" });
      // A folded file has no lines to select, so its header's fold button shows the cursor.
      requestAnimationFrame(() => {
        root
          ?.querySelector<HTMLElement>(`[data-diff-file-key="${CSS.escape(file.fileKey)}"]`)
          ?.focus({ preventScroll: true });
      });
      return;
    }
    if (
      root instanceof HTMLElement &&
      root !== document.activeElement &&
      root.contains(document.activeElement)
    )
      root.focus({ preventScroll: true });
    handle.scrollTo({
      type: "line",
      id: file.fileKey,
      lineNumber: stop.line.lineNumber,
      side: stop.line.side,
      align: "nearest",
    });
  });

  const step = (count: number) => {
    const { stops, index } = state();
    if (index < 0) return;
    // The first key shows the cursor, on the first file on screen, before moving it.
    if (cursorRef.current === null) {
      const { files } = state();
      const firstOnScreen = input.handleRef.current?.getInstance()?.getRenderedItems()[0]?.id;
      const fileIndex = files.findIndex((file) => file.fileKey === firstOnScreen);
      const start = stops.findIndex((stop) => stop.fileIndex === fileIndex);
      show(start >= 0 ? start : index);
    } else show(Math.min(Math.max(index + count, 0), stops.length - 1));
  };

  const toggleFold = (want: "open" | "close" | "toggle") => {
    const { files, stops, index } = state();
    const stop = stops[index];
    const file = stop ? files[stop.fileIndex] : undefined;
    if (!file || !input.actions) return false;
    if (want === "open" && !file.collapsed) return true;
    if (want === "close" && file.collapsed) return true;
    // The cursor waits on the file's header while it folds or loads.
    cursorRef.current = { fileKey: file.fileKey, lineNumber: null, side: null };
    anchorRef.current = null;
    input.setSelectedLines(null);
    input.actions.toggleFileCollapsed(file.fileKey);
    return true;
  };

  const open = () => {
    const { files, stops, index } = state();
    const stop = stops[index];
    const file = stop ? files[stop.fileIndex] : undefined;
    if (!stop || !file || !input.actions) return false;
    if (stop.line === null) return toggleFold("toggle");
    input.actions.openFileAtLine(file.filePath, stop.line.openLine);
    return true;
  };

  const motion = useStableCallback((move: VimMotion): boolean => {
    const { stops } = state();
    const halfPage = Math.max(
      1,
      Math.floor(
        (input.handleRef.current?.getInstance()?.getContainerElement()?.clientHeight ?? 600) /
          LINE_HEIGHT_PX /
          2,
      ),
    );
    switch (move) {
      case "down":
        step(1);
        return true;
      case "up":
        step(-1);
        return true;
      case "halfDown":
        step(halfPage);
        return true;
      case "halfUp":
        step(-halfPage);
        return true;
      case "top":
        show(0);
        return true;
      case "bottom":
        show(stops.length - 1);
        return true;
      // h folds the file under the cursor; l unfolds it, as zc and zo do.
      case "left":
        return toggleFold("close");
      case "right":
        return toggleFold("open");
      case "open":
        return open();
      case "find":
        input.handleRef.current?.openSearch({ mode: "find" });
        return true;
    }
  });

  const jump =
    (find: (stops: ReturnType<typeof state>["stops"], index: number) => number) => () => {
      const { stops, index } = state();
      if (index < 0) return true;
      show(find(stops, index));
      return true;
    };

  const visual = () => {
    const { files, stops, index } = state();
    const stop = stops[index];
    if (!stop?.line) return true;
    anchorRef.current = anchorRef.current === null ? diffCursorKey(files, stop) : null;
    show(index);
    return true;
  };

  const comment = () => {
    const { files, stops, index, anchor } = state();
    const stop = stops[index];
    if (!stop?.line) return false;
    const range = diffCursorRange(stops, anchor ?? index, index);
    if (range === null) return false;
    anchorRef.current = null;
    input.beginComment(files[stop.fileIndex]!.fileKey, range);
    return true;
  };

  const escape = useStableCallback(() => {
    if (anchorRef.current === null) return false;
    anchorRef.current = null;
    const { index } = state();
    show(index);
    return true;
  });

  const keys = [
    {
      keys: "]c",
      label: "Next hunk",
      run: jump((stops, index) => adjacentHunkIndex(stops, index, 1)),
    },
    {
      keys: "[c",
      label: "Previous hunk",
      run: jump((stops, index) => adjacentHunkIndex(stops, index, -1)),
    },
    {
      keys: "]f",
      label: "Next file",
      run: jump((stops, index) => adjacentFileIndex(stops, index, 1)),
    },
    {
      keys: "[f",
      label: "Previous file",
      run: jump((stops, index) => adjacentFileIndex(stops, index, -1)),
    },
    { keys: "zo", label: "Open file fold", run: () => toggleFold("open") },
    { keys: "zc", label: "Close file fold", run: () => toggleFold("close") },
    { keys: "za", label: "Toggle file fold", run: () => toggleFold("toggle") },
    { keys: "o", label: "Open file at line", run: open },
    { keys: "v", label: "Select lines", run: visual },
    { keys: "V", label: "Select lines", run: visual },
    { keys: "c", label: "Comment on lines", run: comment },
  ];
  const keysRef = useStableCallback(() => keys);

  const getRoot = useStableCallback(() => {
    const root = input.handleRef.current?.getInstance()?.getContainerElement();
    return root instanceof HTMLElement ? root : null;
  });

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- registers the diff viewer with vim mode's pane model while vim keys are on
  useEffect(() => {
    if (!enabled) return;
    return registerVimPaneController(getRoot, {
      motion,
      escape,
      get keys() {
        return keysRef();
      },
      focus: () => {
        const root = getRoot();
        root?.focus({ preventScroll: true });
        return root !== null && root.contains(document.activeElement);
      },
    });
  }, [enabled, getRoot, motion, escape]);
}
