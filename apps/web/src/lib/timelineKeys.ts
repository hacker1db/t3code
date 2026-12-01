import { TYPE_TO_FOCUS_FLOATING_LAYER_SELECTOR } from "../components/chat/composerFocusRedirect";
import { isModelPickerOpen } from "../modelPickerVisibility";
import { isEditableFocused } from "./editableFocus";

// Leaf module: `keybindings.ts` reads it on every key, so it holds no React or store imports.

/**
 * Focus targets that keep every plain key: terminals, browser pages, the shortcut recorder,
 * and open menus and dialogs. Only the browser page itself counts, not the right panel's shell.
 */
const KEEPS_KEYS_SELECTOR = [
  "[data-terminal-owner]",
  "[data-preview-viewport]",
  "[data-browser-surface-slot]",
  "webview",
  "iframe",
  "[data-keybinding-capture]",
  '[role="menu"]',
  '[role="listbox"]',
  '[role="dialog"]',
  '[role="alertdialog"]',
].join(",");

/** A focused widget that lists the key in `aria-keyshortcuts` (the PR guide's J/K) keeps it. */
function isKeyClaimedByFocus(key: string | undefined, target: EventTarget | null): boolean {
  if (key === undefined || key.length !== 1) return false;
  const claimed = key.toUpperCase();
  let element = target instanceof Element ? target : null;
  while (element !== null) {
    if (element.getAttribute("aria-keyshortcuts")?.split(/\s+/).includes(claimed)) return true;
    element = element.parentElement;
  }
  return false;
}

/**
 * The `timelineKeys` context: plain keys may scroll the thread because the keyboard is not in
 * a text field, editor, terminal, browser preview, open menu or dialog. IME composition never is.
 */
export function isTimelineKeysEvent(event: {
  readonly key?: string;
  readonly target?: EventTarget | null;
  readonly isComposing?: boolean;
  readonly keyCode?: number;
}): boolean {
  if (typeof document === "undefined" || typeof Element === "undefined") return false;
  if (event.isComposing === true || event.keyCode === 229) return false;
  const target = event.target ?? document.activeElement;
  if (isKeyClaimedByFocus(event.key, target)) return false;
  if (isEditableFocused(target) || isEditableFocused(document.activeElement)) return false;
  if (isModelPickerOpen()) return false;
  const focused = document.activeElement;
  if (focused instanceof Element && focused.closest(KEEPS_KEYS_SELECTOR) !== null) return false;
  if (target instanceof Element && target.closest(KEEPS_KEYS_SELECTOR) !== null) return false;
  if (document.querySelector("[data-command-palette]") !== null) return false;
  return document.querySelector(TYPE_TO_FOCUS_FLOATING_LAYER_SELECTOR) === null;
}
