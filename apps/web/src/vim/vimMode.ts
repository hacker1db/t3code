import type { KeybindingCommand } from "@t3tools/contracts";
import { create } from "zustand";

import { TYPE_TO_FOCUS_FLOATING_LAYER_SELECTOR } from "../components/chat/composerFocusRedirect";
import { getClientSettings, subscribeClientSettings } from "../hooks/useSettings";
import { resolveShortcutCommand } from "../keybindings";
import { isEditableFocused } from "../lib/editableFocus";
import { appAtomRegistry } from "../rpc/atomRegistry";
import { dispatchMenuAction } from "../shortcuts/dispatcher";
import { primaryServerKeybindingsAtom } from "../state/server";
import {
  dispatchVirtualCommand,
  isVimModeEnabled,
  isVimNormalEvent,
  setVimModeEnabled,
  virtualCommandForEvent,
  wasComposerEscapeHandled,
} from "./vimModeState";
import { isPreviewFocused } from "../lib/previewFocus";
import { isTerminalFocused } from "../lib/terminalFocus";

/** A key pressed after the leader. Runs a keybinding command, or one of vim mode's own actions. */
type VimLeaderEntry =
  | { readonly key: string; readonly label: string; readonly command: KeybindingCommand }
  | { readonly key: string; readonly label: string; readonly action: "settings" | "help" };

/**
 * The leader map: `;` then one of these keys. Keys are matched as typed, so `n` and `N`
 * differ. Add a row to reach another command.
 */
export const VIM_LEADER_ENTRIES: ReadonlyArray<VimLeaderEntry> = [
  { key: "n", label: "New thread in this project", command: "chat.newLocal" },
  { key: "N", label: "New thread without a project", command: "chat.newWithoutProject" },
  { key: "s", label: "Toggle sidebar", command: "sidebar.toggle" },
  { key: "d", label: "Toggle diff", command: "diff.toggle" },
  { key: "r", label: "Toggle right panel", command: "rightPanel.toggle" },
  { key: "t", label: "Toggle terminal", command: "terminal.toggle" },
  { key: "b", label: "Toggle browser preview", command: "preview.toggle" },
  { key: "p", label: "Toggle Plans view", command: "plans.toggle" },
  { key: "P", label: "Open Plans page", command: "plans.open" },
  { key: "o", label: "Open file", command: "filePicker.toggle" },
  { key: "g", label: "Search project files", command: "projectSearch.toggle" },
  { key: "f", label: "Find in thread", command: "chat.find" },
  { key: "m", label: "Choose model", command: "modelPicker.toggle" },
  { key: "c", label: "Copy thread reference", command: "thread.copyReference" },
  { key: "u", label: "Usage", command: "usage.open" },
  { key: ",", label: "Settings", action: "settings" },
  { key: "?", label: "Show vim keys", action: "help" },
];

/** Multi-key NORMAL-mode sequences, typed as written. Single keys live in keybindings. */
export const VIM_SEQUENCES: ReadonlyArray<{
  readonly keys: string;
  readonly label: string;
  readonly command: KeybindingCommand;
}> = [{ keys: "gg", label: "Top of thread", command: "thread.scrollToTop" }];

const SEQUENCE_TIMEOUT_MS = 1000;
const LEADER_TIMEOUT_MS = 2500;

type VimPending =
  | { readonly kind: "sequence"; readonly typed: string }
  | { readonly kind: "leader" }
  | { readonly kind: "help" };

interface VimModeState {
  readonly enabled: boolean;
  /** NORMAL unless a text field or editor has the keyboard. */
  readonly mode: "normal" | "insert";
  readonly pending: VimPending | null;
}

export const useVimModeStore = create<VimModeState>(() => ({
  enabled: false,
  mode: "normal",
  pending: null,
}));

let pendingTimer: ReturnType<typeof setTimeout> | null = null;

function setPending(pending: VimPending | null, timeoutMs?: number): void {
  if (pendingTimer !== null) clearTimeout(pendingTimer);
  pendingTimer =
    pending !== null && timeoutMs !== undefined
      ? setTimeout(() => setPending(null), timeoutMs)
      : null;
  useVimModeStore.setState({ pending });
}

function consume(event: KeyboardEvent): void {
  event.preventDefault();
  event.stopImmediatePropagation();
}

const MODIFIER_KEYS = new Set(["Shift", "Control", "Alt", "Meta", "CapsLock", "AltGraph"]);

function runLeaderEntry(entry: VimLeaderEntry): void {
  if ("command" in entry) {
    setPending(null);
    dispatchVirtualCommand(entry.command);
    return;
  }
  if (entry.action === "help") {
    setPending({ kind: "help" });
    return;
  }
  setPending(null);
  dispatchMenuAction("open-settings");
}

/** Keys after the leader, after a sequence prefix, or while help is open. True when consumed. */
function handlePendingKey(event: KeyboardEvent, pending: VimPending): boolean {
  if (MODIFIER_KEYS.has(event.key)) return false;
  consume(event);
  if (event.key === "Escape" || event.isComposing || event.keyCode === 229) {
    setPending(null);
    return true;
  }
  const plain = !event.metaKey && !event.ctrlKey && !event.altKey;
  if (pending.kind === "leader") {
    const entry = plain ? VIM_LEADER_ENTRIES.find((row) => row.key === event.key) : undefined;
    if (entry) runLeaderEntry(entry);
    else setPending(null);
    return true;
  }
  if (pending.kind === "sequence") {
    const typed = pending.typed + event.key;
    const done = plain ? VIM_SEQUENCES.find((sequence) => sequence.keys === typed) : undefined;
    const prefix = plain && VIM_SEQUENCES.some((sequence) => sequence.keys.startsWith(typed));
    if (done) {
      setPending(null);
      dispatchVirtualCommand(done.command);
    } else if (prefix) {
      setPending({ kind: "sequence", typed }, SEQUENCE_TIMEOUT_MS);
    } else {
      setPending(null);
    }
    return true;
  }
  // Help closes on any key.
  setPending(null);
  return true;
}

function handleKeyDownCapture(event: KeyboardEvent): void {
  if (virtualCommandForEvent(event) !== undefined || !isVimModeEnabled()) return;
  const { pending } = useVimModeStore.getState();
  if (pending !== null && handlePendingKey(event, pending)) return;
  if (event.repeat || event.metaKey || event.ctrlKey || event.altKey) return;
  if (!isVimNormalEvent(event)) return;
  const keybindings = appAtomRegistry.get(primaryServerKeybindingsAtom);
  if (resolveShortcutCommand(event, keybindings) === "vim.leader") {
    consume(event);
    setPending({ kind: "leader" }, LEADER_TIMEOUT_MS);
    return;
  }
  if (
    VIM_SEQUENCES.some((sequence) => sequence.keys.length > 1 && sequence.keys[0] === event.key)
  ) {
    consume(event);
    setPending({ kind: "sequence", typed: event.key }, SEQUENCE_TIMEOUT_MS);
  }
}

const COMPOSER_EDITOR_SELECTOR = '[data-testid="composer-editor"]';

/**
 * Escape in the composer enters NORMAL mode by blurring it, unless the key closed something
 * first: an open popover, menu or dialog (checked before handlers run), or the composer's own
 * mention/slash menu or prompt suggestion (marked by the composer). `defaultPrevented` is not
 * usable for the composer: its Escape arrives prevented even when nothing used it.
 */
function handleEscapeCapture(event: KeyboardEvent): void {
  if (!isVimModeEnabled() || event.key !== "Escape") return;
  if (event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) return;
  if (event.isComposing || event.keyCode === 229) return;
  if (isTerminalFocused() || isPreviewFocused()) return;
  const field = event.target instanceof HTMLElement ? event.target : null;
  if (field === null || !isEditableFocused(field)) return;
  // Menus may close during the key, so check them before anyone handles it.
  if (document.querySelector(TYPE_TO_FOCUS_FLOATING_LAYER_SELECTOR) !== null) return;
  const composer = field.closest(COMPOSER_EDITOR_SELECTOR);
  setTimeout(() => {
    if (document.activeElement !== field && !(composer?.contains(document.activeElement) ?? false))
      return;
    // The composer marks its own uses of Escape; other fields consume it with preventDefault.
    if (composer instanceof HTMLElement ? wasComposerEscapeHandled(event) : event.defaultPrevented)
      return;
    (document.activeElement as HTMLElement | null)?.blur();
  }, 0);
}

function syncMode(): void {
  const mode = isEditableFocused(document.activeElement) ? "insert" : "normal";
  if (useVimModeStore.getState().mode !== mode) useVimModeStore.setState({ mode });
}

function syncEnabled(): void {
  const enabled = getClientSettings().vimModeEnabled;
  setVimModeEnabled(enabled);
  if (useVimModeStore.getState().enabled !== enabled) {
    useVimModeStore.setState({ enabled });
    if (!enabled) setPending(null);
  }
}

/**
 * Installs vim mode's window listeners. Call before other keydown listeners register, so the
 * leader and sequence keys are claimed first. Listeners stay idle while the setting is off.
 */
export function startVimMode(): () => void {
  if (typeof window === "undefined") return () => {};
  syncEnabled();
  syncMode();
  const unsubscribe = subscribeClientSettings(syncEnabled);
  // Focus moves after focusout, so read it once the move settles.
  const onFocusChange = () => setTimeout(syncMode, 0);
  window.addEventListener("keydown", handleKeyDownCapture, true);
  window.addEventListener("keydown", handleEscapeCapture, true);
  document.addEventListener("focusin", onFocusChange);
  document.addEventListener("focusout", onFocusChange);
  return () => {
    unsubscribe();
    window.removeEventListener("keydown", handleKeyDownCapture, true);
    window.removeEventListener("keydown", handleEscapeCapture, true);
    document.removeEventListener("focusin", onFocusChange);
    document.removeEventListener("focusout", onFocusChange);
  };
}
