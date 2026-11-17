import type { ThreadId } from "@t3tools/contracts";
import { isMacPlatform } from "@t3tools/shared/keybindings";
import type { ComposerHandleRef } from "../../composerHandleContext";
import {
  pickSubagentLink,
  type TranscriptScrollDirection,
  type TranscriptScrollUnit,
} from "./threadKeyboardNavigation";
import type { ChatShortcutCommands } from "./useChatShortcuts";

/**
 * macOS text fields read plain Ctrl+H, Ctrl+K and Ctrl+D as delete backward, kill to
 * end of line, and delete forward. In the composer those keys keep that meaning unless
 * it would do nothing: Ctrl+H at the very start, Ctrl+K and Ctrl+D at the very end
 * (an empty composer is both). Other chords, and other platforms, are never editing keys.
 */
export function composerKeepsEditingKey(
  event: KeyboardEvent,
  composerRef: ComposerHandleRef,
): boolean {
  if (!isMacPlatform(navigator.platform)) return false;
  if (!event.ctrlKey || event.metaKey || event.altKey || event.shiftKey) return false;
  const composer = composerRef.current;
  if (composer === null || !(event.target instanceof Element)) return false;
  if (event.target.closest('[data-testid="composer-editor"]') === null) return false;
  const key = event.code.startsWith("Key") ? event.code.slice(3).toLowerCase() : event.key;
  if (key === "h") return !composer.isCaretAtStart();
  if (key === "k" || key === "d") return !composer.isCaretAtEnd();
  return false;
}

interface ThreadNavigationShortcutsInput {
  /** Whether the composer keeps this key for editing; see `composerKeepsEditingKey`. */
  readonly keepsEditingKey: (event: KeyboardEvent) => boolean;
  readonly getScrollNode: () => HTMLElement | null;
  readonly obstructedBottomPx: number;
  readonly scroll: (
    direction: TranscriptScrollDirection,
    unit: TranscriptScrollUnit,
    repeat: boolean,
  ) => boolean;
  /** The newest delegated child this client can open, for when no card is rendered. */
  readonly latestSubagentThreadId: ThreadId | null;
  readonly openThread: (threadId: ThreadId) => void;
  /** Opens the thread that delegated or forked this one; null at a top-level thread. */
  readonly openParent: (() => void) | null;
}

/** The vim-style transcript commands: scroll, open a subagent, and return to the parent. */
export function threadNavigationShortcuts(
  input: ThreadNavigationShortcutsInput,
): ChatShortcutCommands {
  const scroll =
    (direction: TranscriptScrollDirection, unit: TranscriptScrollUnit) =>
    ({ event }: { readonly event: KeyboardEvent }) => {
      if (input.keepsEditingKey(event)) return false;
      return input.scroll(direction, unit, event.repeat);
    };
  return {
    "thread.scrollUp": scroll(-1, "block"),
    "thread.scrollDown": scroll(1, "block"),
    "thread.scrollHalfPageUp": scroll(-1, "halfPage"),
    "thread.scrollHalfPageDown": scroll(1, "halfPage"),
    "thread.openSubagent": ({ event }) => {
      if (event.repeat) return;
      const scrollNode = input.getScrollNode();
      const pick = (fallback: boolean) =>
        scrollNode ? pickSubagentLink(scrollNode, input.obstructedBottomPx, fallback) : null;
      const link = pick(false);
      if (link !== null) {
        link.click();
        return;
      }
      // Off screen, the thread's newest child; a card covers children in linked environments.
      if (input.latestSubagentThreadId !== null) {
        input.openThread(input.latestSubagentThreadId);
        return;
      }
      const rendered = pick(true);
      if (rendered === null) return false;
      rendered.click();
    },
    "thread.openParent": ({ event }) => {
      if (input.openParent === null) return false;
      if (input.keepsEditingKey(event)) return false;
      if (!event.repeat) input.openParent();
    },
  };
}
