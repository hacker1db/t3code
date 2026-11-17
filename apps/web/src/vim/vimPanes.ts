import type { KeybindingCommand } from "@t3tools/contracts";

import { focusSidebarRow, sidebarTreeTarget, visibleSidebarRows } from "../lib/sidebarTree";
import { focusWorkspaceArea, requestWorkspaceFocus } from "../lib/workspaceFocus";

/**
 * Vim mode's panes, like vim windows or tmux panes: the sidebar, the thread (its composer is
 * the thread's INSERT target), the right panel, and the terminal under the thread. NORMAL-mode
 * motions act on the pane that has focus; `pane.focus*` moves between them.
 */
export type VimPane = "sidebar" | "thread" | "panel" | "terminal";

/** What a motion key means, whatever pane it lands in. */
export type VimMotion =
  | "down"
  | "up"
  | "halfDown"
  | "halfUp"
  | "top"
  | "bottom"
  | "left"
  | "right"
  | "open"
  | "find";

/** A pane's own key or key sequence, typed as written (`o`, `]c`, `zo`). True when it ran. */
export interface VimPaneKey {
  readonly keys: string;
  readonly label: string;
  readonly run: () => boolean;
}

/** A pane's handler for motions and its own keys. */
export interface VimPaneController {
  /** True when the pane used the motion; false passes the key on. */
  readonly motion: (motion: VimMotion) => boolean;
  readonly keys: ReadonlyArray<VimPaneKey>;
  /** Escape in NORMAL mode, such as clearing a selection. True when it used the key. */
  readonly escape?: () => boolean;
  /** Takes focus when a pane move lands here. True when it did. */
  readonly focus?: () => boolean;
}

const MOTION_BY_COMMAND: Partial<Record<KeybindingCommand, VimMotion>> = {
  "thread.scrollDown": "down",
  "thread.scrollUp": "up",
  "thread.scrollHalfPageDown": "halfDown",
  "thread.scrollHalfPageUp": "halfUp",
  "thread.scrollToTop": "top",
  "thread.scrollToBottom": "bottom",
  "thread.openParent": "left",
  "thread.openSubagent": "right",
  "chat.find": "find",
};

const area = (name: string) => `[data-workspace-area="${name}"]`;

function isShown(element: HTMLElement): boolean {
  return (
    element.isConnected &&
    element.closest('[hidden], [inert], [data-state="collapsed"]') === null &&
    element.getClientRects().length > 0
  );
}

/** The pane an element belongs to; the body (after Escape leaves the composer) is the thread. */
function vimPaneOf(element: Element | null): VimPane {
  if (element === null || element === document.body) return "thread";
  if (element.closest(area("sidebar")) !== null) return "sidebar";
  // A side chat nests conversation areas inside the panel; it is still the panel.
  if (element.closest(area("panel")) !== null) return "panel";
  if (element.closest(area("terminal")) !== null) return "terminal";
  return "thread";
}

export function activeVimPane(): VimPane {
  return vimPaneOf(document.activeElement);
}

// Pane controllers registered by components that own their keys, such as the diff viewer,
// each with its root element, read when used because the component may remount it.
const controllers = new Map<VimPaneController, () => HTMLElement | null>();

/** Lets an element inside a pane own that pane's motions while focus is in or around it. */
export function registerVimPaneController(
  getRoot: () => HTMLElement | null,
  controller: VimPaneController,
): () => void {
  controllers.set(controller, getRoot);
  return () => {
    controllers.delete(controller);
  };
}

function registeredRoots(): Array<[HTMLElement, VimPaneController]> {
  const roots: Array<[HTMLElement, VimPaneController]> = [];
  for (const [controller, getRoot] of controllers) {
    const root = getRoot();
    if (root !== null && isShown(root)) roots.push([root, controller]);
  }
  return roots;
}

/** A registered root in the right panel, when it is the panel's visible content. */
function registeredPanelRoot(): [HTMLElement, VimPaneController] | null {
  const focused = document.activeElement;
  let fallback: [HTMLElement, VimPaneController] | null = null;
  for (const entry of registeredRoots()) {
    const [root] = entry;
    // Focus inside the root, or on the panel or a wrapper around it.
    if (focused instanceof HTMLElement && (root.contains(focused) || focused.contains(root)))
      return entry;
    fallback ??= root.closest(area("panel")) !== null ? entry : null;
  }
  return fallback;
}

function isScrollable(element: HTMLElement): boolean {
  const { overflowY } = getComputedStyle(element);
  return (
    (overflowY === "auto" || overflowY === "scroll") &&
    element.scrollHeight > element.clientHeight + 1
  );
}

/** The panel's scroller: around focus first, else the tallest one in the panel. */
function panelScroller(panel: HTMLElement): HTMLElement | null {
  for (
    let element = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    element !== null && panel.contains(element);
    element = element.parentElement
  ) {
    if (isScrollable(element)) return element;
  }
  let best: HTMLElement | null = null;
  for (const element of panel.querySelectorAll<HTMLElement>("*")) {
    if (!isScrollable(element) || !isShown(element)) continue;
    if (best === null || element.clientHeight > best.clientHeight) best = element;
  }
  return best;
}

/** j/k, d/u and gg/G scroll the panel's content; h/l do nothing there. */
function panelController(panel: HTMLElement): VimPaneController {
  return {
    keys: [],
    motion: (motion) => {
      if (motion === "open" || motion === "find") return false;
      if (motion === "left" || motion === "right") return true;
      const scroller = panelScroller(panel);
      if (scroller === null) return true;
      const line = Math.max(40, scroller.clientHeight * 0.1);
      const half = scroller.clientHeight / 2;
      const top = {
        down: scroller.scrollTop + line,
        up: scroller.scrollTop - line,
        halfDown: scroller.scrollTop + half,
        halfUp: scroller.scrollTop - half,
        top: 0,
        bottom: scroller.scrollHeight,
      }[motion];
      scroller.scrollTo({ top });
      return true;
    },
  };
}

const THREAD_ROW_SELECTOR = "[data-thread-item]";

function openSidebarRow(row: HTMLElement): void {
  const isThread = row.closest(THREAD_ROW_SELECTOR) !== null;
  row.click();
  // Opening a thread moves to the thread pane, in NORMAL mode.
  if (isThread) requestWorkspaceFocus({ area: "conversation" });
}

/** The sidebar cursor: the focused row, moved like the arrow keys. */
function sidebarController(sidebar: HTMLElement): VimPaneController {
  const rows = () => visibleSidebarRows(sidebar);
  const currentRow = () => {
    const focused = document.activeElement;
    const row =
      focused instanceof HTMLElement ? focused.closest<HTMLElement>("[data-sidebar-row]") : null;
    return row !== null && sidebar.contains(row) ? row : null;
  };
  const startRow = () =>
    sidebar.querySelector<HTMLElement>('[data-sidebar-row][aria-current="page"]') ?? rows()[0];
  const step = (count: number) => {
    const list = rows();
    const row = currentRow();
    const index = row === null ? -1 : list.indexOf(row);
    const target = list[Math.min(Math.max(index + count, 0), list.length - 1)];
    if (target) focusSidebarRow(target);
  };
  const halfPage = () => {
    const row = currentRow() ?? rows()[0];
    const viewport = row?.closest<HTMLElement>("[data-slot=scroll-area-viewport]");
    if (!row || !viewport || row.offsetHeight === 0) return 8;
    return Math.max(1, Math.floor(viewport.clientHeight / row.offsetHeight / 2));
  };
  const toggleFolder = () => {
    const row = currentRow();
    if (row === null || !row.hasAttribute("aria-expanded")) return false;
    row.click();
    return true;
  };
  return {
    keys: [{ keys: "o", label: "Open or close folder", run: toggleFolder }],
    motion: (motion) => {
      if (motion === "find") {
        const search = sidebar.querySelector<HTMLElement>('input[aria-label="Search threads"]');
        if (search === null) return false;
        search.focus();
        return true;
      }
      const row = currentRow();
      // From a header control, any motion lands on the cursor's start first.
      if (row === null) {
        const start = startRow();
        if (start) focusSidebarRow(start);
        return true;
      }
      switch (motion) {
        case "down":
          step(1);
          return true;
        case "up":
          step(-1);
          return true;
        case "halfDown":
          step(halfPage());
          return true;
        case "halfUp":
          step(-halfPage());
          return true;
        case "open":
          openSidebarRow(row);
          return true;
        case "right":
          if (row.closest(THREAD_ROW_SELECTOR) !== null) {
            openSidebarRow(row);
            return true;
          }
          break;
        default:
          break;
      }
      const move = (
        { top: "Home", bottom: "End", left: "ArrowLeft", right: "ArrowRight" } as const
      )[motion];
      const target = sidebarTreeTarget(rows(), row, move);
      if (target) focusSidebarRow(target);
      return true;
    },
  };
}

/** The controller for the focused pane; the thread's own handlers run in ChatView. */
export function activeVimPaneController(): VimPaneController | null {
  const pane = activeVimPane();
  if (pane === "sidebar") {
    const sidebar = document.querySelector<HTMLElement>(area("sidebar"));
    return sidebar ? sidebarController(sidebar) : null;
  }
  if (pane === "panel") {
    const registered = registeredPanelRoot();
    if (registered !== null) return registered[1];
    const focused = document.activeElement;
    const panel = focused instanceof Element ? focused.closest<HTMLElement>(area("panel")) : null;
    return panel ? panelController(panel) : null;
  }
  return null;
}

/**
 * Runs a motion command in the focused pane, when that pane owns it. Enter arrives as
 * `composer.focus`, which a pane reads as "open"; `i` and `a` still focus the composer.
 */
export function runVimPaneMotion(command: KeybindingCommand, event: KeyboardEvent): boolean {
  const motion =
    command === "composer.focus" && event.key === "Enter" ? "open" : MOTION_BY_COMMAND[command];
  if (motion === undefined) return false;
  return activeVimPaneController()?.motion(motion) ?? false;
}

function focusThreadPane(): boolean {
  return (
    focusWorkspaceArea("conversation") ||
    focusWorkspaceArea("pull-requests") ||
    focusWorkspaceArea("home")
  );
}

function focusPanelPane(): boolean {
  const panel = document.querySelector<HTMLElement>(area("panel"));
  if (panel === null || !isShown(panel)) return false;
  for (const [root, controller] of registeredRoots()) {
    if (panel.contains(root) && controller.focus?.() === true) return true;
  }
  return focusWorkspaceArea("panel");
}

const FOCUS_PANE: Record<VimPane, () => boolean> = {
  sidebar: () => focusWorkspaceArea("sidebar"),
  thread: focusThreadPane,
  panel: focusPanelPane,
  terminal: () => focusWorkspaceArea("terminal"),
};

const HORIZONTAL: ReadonlyArray<VimPane> = ["sidebar", "thread", "panel"];

export type VimPaneDirection = "left" | "right" | "up" | "down";

export const PANE_DIRECTION_BY_COMMAND: Partial<Record<KeybindingCommand, VimPaneDirection>> = {
  "pane.focusLeft": "left",
  "pane.focusRight": "right",
  "pane.focusUp": "up",
  "pane.focusDown": "down",
};

/**
 * Moves focus to the neighbouring pane, skipping panes that are closed. Left and right walk
 * sidebar, thread, right panel; down goes from the thread to its terminal and up comes back.
 * Returns the pane that took focus, or null when there was nowhere to go.
 */
export function moveVimPaneFocus(direction: VimPaneDirection): VimPane | null {
  const from = activeVimPane();
  const candidates: VimPane[] = [];
  if (direction === "up" || direction === "down") {
    if (direction === "down" && from === "thread") candidates.push("terminal");
    if (direction === "up" && from === "terminal") candidates.push("thread");
  } else {
    const index = HORIZONTAL.indexOf(from === "terminal" ? "thread" : from);
    const step = direction === "left" ? -1 : 1;
    for (let next = index + step; next >= 0 && next < HORIZONTAL.length; next += step)
      candidates.push(HORIZONTAL[next]!);
  }
  for (const pane of candidates) {
    if (FOCUS_PANE[pane]()) {
      syncVimPaneIndicator();
      return pane;
    }
  }
  return null;
}

/** The focused pane's own keys and sequences. */
export function activeVimPaneKeys(): ReadonlyArray<VimPaneKey> {
  return activeVimPaneController()?.keys ?? [];
}

let indicatorEnabled = false;

/**
 * Marks the active pane on the root element, so CSS rings it while vim mode is on. The
 * thread is ringed only while something in it has focus, not when focus fell to the body.
 */
export function syncVimPaneIndicator(enabled = indicatorEnabled): VimPane | null {
  indicatorEnabled = enabled;
  const root = document.documentElement;
  if (!enabled) {
    delete root.dataset.vimPane;
    return null;
  }
  const pane = activeVimPane();
  if (root.dataset.vimPane !== pane) root.dataset.vimPane = pane;
  return pane;
}
