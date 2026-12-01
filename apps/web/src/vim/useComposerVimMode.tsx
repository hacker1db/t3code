import type { Editor } from "@tiptap/core";
import { useEffect, useState, useSyncExternalStore } from "react";
import { useClientSettings } from "~/hooks/useSettings";
import { cn } from "~/lib/utils";
import { createComposerVimController } from "./composerVim";
import type { VimMode } from "./vimEngine";

/**
 * Installs vim keys on the composer editor while the Vim mode setting is on, and returns the
 * current mode for the label (null when off). The plugin goes first so its keys run before the
 * editor's keymaps.
 */
export function useComposerVimMode(editor: Editor | null): VimMode | null {
  const enabled = useClientSettings((settings) => settings.composerVimMode);
  const [controller] = useState(createComposerVimController);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- registers a ProseMirror plugin on the live editor and removes it when vim mode turns off or the editor changes
  useEffect(() => {
    if (!enabled || !editor || editor.isDestroyed) return;
    controller.reset();
    editor.registerPlugin(controller.plugin, (plugin, plugins) => [plugin, ...plugins]);
    return () => {
      if (!editor.isDestroyed) editor.unregisterPlugin(controller.plugin.spec.key!);
    };
  }, [controller, editor, enabled]);
  const mode = useSyncExternalStore(controller.subscribe, controller.getMode);
  return enabled ? mode : null;
}

const MODE_LABELS: Readonly<Record<VimMode, string>> = {
  insert: "INSERT",
  normal: "NORMAL",
  visual: "VISUAL",
  "visual-line": "V-LINE",
};

export function ComposerVimModeLabel(props: { mode: VimMode | null; className?: string }) {
  if (props.mode === null) return null;
  return (
    <span
      aria-live="polite"
      data-testid="composer-vim-mode"
      className={cn(
        "pointer-events-none absolute right-0 -bottom-0.5 z-10 rounded-sm px-1 font-mono text-3xs leading-4 tracking-wide select-none",
        props.mode === "insert"
          ? "text-muted-foreground/70"
          : "bg-accent font-medium text-accent-foreground",
        props.className,
      )}
    >
      {MODE_LABELS[props.mode]}
    </span>
  );
}
