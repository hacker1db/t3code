import type { KeybindingCommand } from "@t3tools/contracts";

import { TYPE_TO_FOCUS_FLOATING_LAYER_SELECTOR } from "../components/chat/composerFocusRedirect";
import { isEditableFocused } from "../lib/editableFocus";
import { isModelPickerOpen } from "../modelPickerVisibility";

// Leaf module: `keybindings.ts` reads it on every key, so it holds no React or store imports.
// `startVimMode` mirrors the client setting into `enabled`.
let enabled = false;

export function setVimModeEnabled(next: boolean): void {
  enabled = next;
}

export function isVimModeEnabled(): boolean {
  return enabled;
}

/**
 * Focus targets that keep every key: terminals, browser pages, and the shortcut recorder.
 * Only the browser page itself counts: the right panel's whole shell carries
 * `data-preview-panel-mode`, and matching that kept the diff and every other panel in INSERT.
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

/**
 * NORMAL mode: vim mode is on and the keyboard is not in a text field, editor, terminal,
 * browser preview, dialog, or open menu. INSERT is everything else with vim mode on.
 */
function isVimNormalContext(target: EventTarget | null = document.activeElement): boolean {
  if (!enabled || typeof document === "undefined") return false;
  if (isEditableFocused(target) || isEditableFocused(document.activeElement)) return false;
  if (isModelPickerOpen()) return false;
  const focused = document.activeElement;
  if (focused instanceof Element && focused.closest(KEEPS_KEYS_SELECTOR) !== null) return false;
  if (target instanceof Element && target.closest(KEEPS_KEYS_SELECTOR) !== null) return false;
  if (document.querySelector("[data-command-palette]") !== null) return false;
  return document.querySelector(TYPE_TO_FOCUS_FLOATING_LAYER_SELECTOR) === null;
}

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

/** Whether a keydown happens in NORMAL mode; IME composition is always INSERT. */
export function isVimNormalEvent(event: {
  readonly key?: string;
  readonly target?: EventTarget | null;
  readonly isComposing?: boolean;
  readonly keyCode?: number;
}): boolean {
  if (event.isComposing === true || event.keyCode === 229) return false;
  if (isKeyClaimedByFocus(event.key, event.target ?? null)) return false;
  return isVimNormalContext(event.target ?? null);
}

const virtualCommands = new WeakMap<object, KeybindingCommand>();
const composerHandledEscapes = new WeakSet<object>();

/**
 * Marks an Escape the composer used itself (closing its mention or slash menu, or a prompt
 * suggestion). Vim mode reads this instead of `defaultPrevented`, because Escape in the
 * composer arrives already prevented even when nothing used it, which kept vim mode from
 * ever entering NORMAL.
 */
export function markComposerEscapeHandled(event: object): void {
  composerHandledEscapes.add(event);
}

export function wasComposerEscapeHandled(event: object): boolean {
  return composerHandledEscapes.has(event);
}

/** The command a `dispatchVirtualCommand` keydown stands for, which every resolver returns. */
export function virtualCommandForEvent(event: object): KeybindingCommand | undefined {
  return virtualCommands.get(event);
}

/**
 * Runs a keybinding command through the app's existing keydown handlers, as if its
 * shortcut had been pressed. Each handler resolves the event to `command`, so the leader
 * key reaches commands without knowing which component owns them. True when one ran.
 */
export function dispatchVirtualCommand(command: KeybindingCommand): boolean {
  const event = new KeyboardEvent("keydown", {
    key: "Unidentified",
    bubbles: true,
    cancelable: true,
    composed: true,
  });
  virtualCommands.set(event, command);
  (document.activeElement ?? document.body).dispatchEvent(event);
  return event.defaultPrevented;
}

const INTERACTIVE_SELECTOR = [
  "button",
  "a[href]",
  "summary",
  '[role="button"]',
  '[role="link"]',
  '[role="checkbox"]',
  '[role="switch"]',
  '[role="radio"]',
  '[role="tab"]',
  '[role="treeitem"]',
].join(",");

/** Focused controls where Enter already means "activate". */
export function isInteractiveElement(target: EventTarget | null): boolean {
  return target instanceof Element && target.closest(INTERACTIVE_SELECTOR) !== null;
}
