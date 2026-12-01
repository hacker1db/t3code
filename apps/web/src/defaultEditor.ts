import { EDITORS, type EditorId } from "@t3tools/contracts";

/**
 * Zerobit Code's fallback editors, first installed wins, until the user picks one. Neovim (tmux)
 * is reported only when NvimTmux.app is installed; stock T3 Code uses the EDITORS order.
 */
const DEFAULT_EDITOR_PREFERENCE: ReadonlyArray<EditorId> = ["nvimtmux", "vscode"];

/** The editor used before the user picks one: the fork's preference, then the upstream order. */
export function resolveDefaultEditor(
  availableEditors: ReadonlyArray<EditorId>,
  preference: ReadonlyArray<string> = DEFAULT_EDITOR_PREFERENCE,
): EditorId | null {
  const available = new Set<string>(availableEditors);
  const preferred = preference.find((id) => available.has(id));
  return (
    EDITORS.find((editor) => editor.id === preferred)?.id ??
    EDITORS.find((editor) => available.has(editor.id))?.id ??
    null
  );
}

/** A stored choice wins while that editor is still available. */
export function resolvePreferredEditor(
  stored: EditorId | null,
  availableEditors: ReadonlyArray<EditorId>,
): EditorId | null {
  return stored !== null && availableEditors.includes(stored)
    ? stored
    : resolveDefaultEditor(availableEditors);
}
