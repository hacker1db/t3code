import type { EditorId, EnvironmentId } from "@t3tools/contracts";
import { type ReactNode, useEffect, useRef } from "react";
import { useOpenInPreferredEditor } from "~/editorPreferences";
import type { VimViewerMode } from "./vimViewerKeys";
import { registerVimViewerScope, updateVimViewerScope } from "./viewerVim";

/**
 * Marks a read-only viewer or output pane for vim keys (see `viewerVim.ts`). It adds no box of
 * its own (`display: contents`), so layout is unchanged.
 */
export function VimViewerScope(props: {
  readonly children: ReactNode;
  readonly mode?: VimViewerMode | undefined;
  readonly onClose?: (() => void) | undefined;
  /** Enables gf through the open-in-editor action. */
  readonly editor?:
    | {
        readonly environmentId: EnvironmentId | null;
        readonly availableEditors: ReadonlyArray<EditorId>;
        readonly workspaceRoot: string | undefined;
      }
    | undefined;
  readonly currentPath?: string | null | undefined;
  readonly onScrollStart?: ((direction: 1 | -1) => void) | undefined;
  readonly onScrollToTop?: (() => void) | undefined;
  readonly onScrollToBottom?: (() => void) | undefined;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const openInPreferredEditor = useOpenInPreferredEditor(
    props.editor?.environmentId ?? null,
    props.editor?.availableEditors ?? [],
    props.editor?.workspaceRoot,
  );
  const root = props.editor?.workspaceRoot;
  const handlers = {
    mode: props.mode,
    onClose: props.onClose,
    currentPath: props.currentPath,
    onScrollStart: props.onScrollStart,
    onScrollToTop: props.onScrollToTop,
    onScrollToBottom: props.onScrollToBottom,
    onOpenPath: props.editor
      ? (path: string) => {
          const absolute =
            path.startsWith("/") || !root ? path : `${root.replace(/\/$/, "")}/${path}`;
          void openInPreferredEditor(absolute);
        }
      : undefined,
  };
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- registers this DOM subtree with the global viewer key router for as long as it is mounted
  useEffect(() => {
    const element = ref.current;
    if (!element) return;
    return registerVimViewerScope(element, { mode: props.mode });
  }, [props.mode]);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- keeps the router's close and open callbacks current without re-registering the scope
  useEffect(() => {
    if (ref.current) updateVimViewerScope(ref.current, handlers);
  });
  return (
    <div ref={ref} className="contents">
      {props.children}
    </div>
  );
}
