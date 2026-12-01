/**
 * Vim keys for read-only viewers. Installed at startup so this window capture listener runs before
 * the app's (thread j/k, type-to-focus); it acts only on the viewer last clicked or focused, and
 * never while focus is in an editable element.
 */
import { msg } from "gt-react";
import { getClientSettings } from "~/hooks/useSettings";
import { m } from "~/i18n/messages";
import { TYPE_TO_FOCUS_FLOATING_LAYER_SELECTOR } from "~/components/chat/composerFocusRedirect";
import {
  type VimViewerCommand,
  findChangeBlock,
  findPathToken,
  parseVimViewerKeys,
} from "./vimViewerKeys";

export interface VimViewerScopeHandlers {
  /** Closes the viewer (q, or Esc with nothing to cancel); absent when it cannot close. */
  readonly onClose?: (() => void) | undefined;
  /** Opens a path (relative to the workspace, optionally `:line`) with the open-in-editor action. */
  readonly onOpenPath?: ((path: string) => void) | undefined;
  /** The file this viewer shows, for gf on a line with no path of its own. */
  readonly currentPath?: string | null | undefined;
}

const VIEWER_ATTRIBUTE = "data-vim-viewer";
const HIGHLIGHT = "vim-viewer-search";
const HIGHLIGHT_CURRENT = "vim-viewer-search-current";
const HIGHLIGHT_STYLE = `::highlight(${HIGHLIGHT}){background-color:color-mix(in srgb,#facc15 45%,transparent)}::highlight(${HIGHLIGHT_CURRENT}){background-color:#f97316;color:#fff}`;
const MARKDOWN_LINE_SELECTOR =
  "p,li,h1,h2,h3,h4,h5,h6,blockquote,dt,dd,tr,pre .line,pre:not(:has(.line)),figcaption";

const WIDGET_ROLE_SELECTOR =
  '[role="tree"],[role="treeitem"],[role="listbox"],[role="option"],[role="menu"],[role="menuitem"],[role="grid"],[role="combobox"]';

const scopes = new Map<Element, VimViewerScopeHandlers>();

interface Active {
  readonly scope: Element;
  scroller: HTMLElement | null;
  /** Cursor line top in scroller content coordinates. */
  cursorTop: number | null;
  visual: { readonly linewise: boolean; anchorTop: number } | null;
  pending: string[];
  search: { query: string; backward: boolean } | null;
}

let active: Active | null = null;
let overlay: HTMLElement | null = null;
let label: HTMLElement | null = null;
let searchBox: HTMLInputElement | null = null;

export function registerVimViewerScope(
  element: Element,
  handlers: VimViewerScopeHandlers,
): () => void {
  element.setAttribute(VIEWER_ATTRIBUTE, "");
  scopes.set(element, handlers);
  return () => {
    scopes.delete(element);
    if (active?.scope === element) deactivate();
  };
}

export function updateVimViewerScope(element: Element, handlers: VimViewerScopeHandlers): void {
  if (scopes.has(element)) scopes.set(element, handlers);
}

function composedParent(node: Node): Node | null {
  if (node.parentNode instanceof ShadowRoot) return node.parentNode.host;
  return node.parentNode;
}

function findScope(node: Node | null): Element | null {
  for (let current = node; current; current = composedParent(current)) {
    if (current instanceof Element && scopes.has(current)) return current;
  }
  return null;
}

function isScrollable(element: HTMLElement): boolean {
  if (element.scrollHeight <= element.clientHeight + 1) return false;
  const overflow = getComputedStyle(element).overflowY;
  return overflow === "auto" || overflow === "scroll" || overflow === "overlay";
}

/** Every element below `root`, entering open shadow roots. */
function* deepElements(root: Element | ShadowRoot): Generator<HTMLElement> {
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_ELEMENT);
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    if (node instanceof HTMLElement) {
      yield node;
      if (node.shadowRoot) yield* deepElements(node.shadowRoot);
    }
  }
}

function findScroller(scope: Element, from: Node | null): HTMLElement | null {
  for (let current = from; current && current !== scope; current = composedParent(current)) {
    if (current instanceof HTMLElement && isScrollable(current)) return current;
  }
  let best: HTMLElement | null = null;
  for (const element of deepElements(scope)) {
    if (isScrollable(element) && (!best || element.clientHeight > best.clientHeight))
      best = element;
  }
  return best;
}

function activate(scope: Element, from: Node | null): void {
  if (active?.scope !== scope) {
    deactivate();
    active = { scope, scroller: null, cursorTop: null, visual: null, pending: [], search: null };
  }
  active.scroller = findScroller(scope, from);
  const line = from ? lineContaining(from) : null;
  if (line && active.scroller) active.cursorTop = contentTop(active.scroller, line);
  render();
}

function deactivate(): void {
  if (active?.scroller) active.scroller.removeEventListener("scroll", render);
  active = null;
  CSS.highlights?.delete(HIGHLIGHT);
  CSS.highlights?.delete(HIGHLIGHT_CURRENT);
  overlay?.remove();
  label?.remove();
  searchBox?.remove();
  overlay = null;
  label = null;
  searchBox = null;
}

function viewerLines(scope: Element): HTMLElement[] {
  const rows: HTMLElement[] = [];
  const blocks: HTMLElement[] = [];
  for (const element of deepElements(scope)) {
    if (element.hasAttribute("data-line") && element.getAttribute("data-line") !== "") {
      rows.push(element);
    } else if (rows.length === 0 && element.matches(MARKDOWN_LINE_SELECTOR)) {
      blocks.push(element);
    }
  }
  const lines =
    rows.length > 0
      ? rows
      : blocks.filter(
          (block) =>
            !blocks.some(
              (other) => other !== block && block.contains(other) && !other.matches("pre .line"),
            ),
        );
  return lines
    .filter((line) => line.getClientRects().length > 0)
    .toSorted((a, b) => a.getBoundingClientRect().top - b.getBoundingClientRect().top);
}

function contentTop(scroller: HTMLElement, element: Element): number {
  return (
    element.getBoundingClientRect().top - scroller.getBoundingClientRect().top + scroller.scrollTop
  );
}

function lineContaining(node: Node): HTMLElement | null {
  for (let current: Node | null = node; current; current = composedParent(current)) {
    if (current instanceof HTMLElement) {
      if (current.hasAttribute("data-line")) return current;
      if (current.matches(MARKDOWN_LINE_SELECTOR)) return current;
    }
  }
  return null;
}

/** The line nearest the cursor, starting from the first visible line. */
function cursorIndex(state: Active, lines: HTMLElement[]): number {
  const scroller = state.scroller;
  if (lines.length === 0 || !scroller) return -1;
  const target = state.cursorTop ?? scroller.scrollTop;
  let best = 0;
  let bestDistance = Infinity;
  lines.forEach((line, index) => {
    const distance = Math.abs(contentTop(scroller, line) - target);
    if (distance < bestDistance) {
      best = index;
      bestDistance = distance;
    }
  });
  if (state.cursorTop === null) {
    // First line at or below the top of the view.
    const firstVisible = lines.findIndex(
      (line) => contentTop(scroller, line) >= scroller.scrollTop - 1,
    );
    return firstVisible === -1 ? best : firstVisible;
  }
  return best;
}

function lineText(line: HTMLElement): string {
  return (line.textContent ?? "").replace(/\n$/, "");
}

function ensureChrome(): void {
  if (!overlay) {
    overlay = document.createElement("div");
    overlay.setAttribute("aria-hidden", "true");
    overlay.className =
      "pointer-events-none fixed z-40 rounded-sm bg-primary/10 ring-1 ring-primary/25 transition-none";
    document.body.append(overlay);
  }
  if (!label) {
    label = document.createElement("div");
    label.setAttribute("aria-hidden", "true");
    label.className =
      "pointer-events-none fixed z-40 rounded-sm bg-accent px-1 font-mono text-3xs leading-4 font-medium tracking-wide text-accent-foreground";
    document.body.append(label);
  }
}

function render(): void {
  const state = active;
  if (!state) return;
  if (!state.scope.isConnected) {
    deactivate();
    return;
  }
  ensureChrome();
  const scroller = state.scroller;
  const box = (scroller ?? firstBox(state.scope))?.getBoundingClientRect();
  if (!box || !overlay || !label) return;
  scroller?.removeEventListener("scroll", render);
  scroller?.addEventListener("scroll", render, { passive: true });
  label.textContent = state.visual ? (state.visual.linewise ? "V-LINE" : "VISUAL") : "VIEW";
  label.style.left = `${box.right - label.offsetWidth - 6}px`;
  label.style.top = `${box.bottom - label.offsetHeight - 6}px`;
  const lines = viewerLines(state.scope);
  const index = cursorIndex(state, lines);
  const line = lines[index];
  if (!line || !scroller) {
    overlay.style.display = "none";
    return;
  }
  let first = line;
  let last = line;
  if (state.visual) {
    const anchor = cursorIndex({ ...state, cursorTop: state.visual.anchorTop }, lines);
    first = lines[Math.min(anchor, index)] ?? line;
    last = lines[Math.max(anchor, index)] ?? line;
  }
  const top = Math.max(box.top, first.getBoundingClientRect().top);
  const bottom = Math.min(box.bottom, last.getBoundingClientRect().bottom);
  if (bottom <= top) {
    overlay.style.display = "none";
    return;
  }
  overlay.style.display = "block";
  overlay.style.left = `${box.left + 2}px`;
  overlay.style.width = `${box.width - 4}px`;
  overlay.style.top = `${top}px`;
  overlay.style.height = `${bottom - top}px`;
}

function firstBox(scope: Element): Element | null {
  for (const element of deepElements(scope)) {
    if (element.getClientRects().length > 0) return element;
  }
  return null;
}

function moveCursorTo(
  state: Active,
  line: HTMLElement | undefined,
  keepScreenPosition: boolean,
): void {
  const scroller = state.scroller;
  if (!line || !scroller) return;
  const previousTop = state.cursorTop;
  const nextTop = contentTop(scroller, line);
  state.cursorTop = nextTop;
  if (keepScreenPosition && previousTop !== null) scroller.scrollTop += nextTop - previousTop;
  revealLine(scroller, line);
}

function revealLine(scroller: HTMLElement, line: HTMLElement, center = false): void {
  const box = scroller.getBoundingClientRect();
  const rect = line.getBoundingClientRect();
  if (center) scroller.scrollTop += rect.top - box.top - (box.height - rect.height) / 2;
  else if (rect.top < box.top) scroller.scrollTop -= box.top - rect.top;
  else if (rect.bottom > box.bottom) scroller.scrollTop += rect.bottom - box.bottom;
}

function copy(text: string): void {
  void navigator.clipboard?.writeText(text).catch(() => undefined);
}

function textNodes(root: Element | ShadowRoot, out: Text[], shadowRoots: ShadowRoot[]): void {
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT);
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    if (node instanceof Text) out.push(node);
    else if (node instanceof HTMLElement && node.shadowRoot) {
      shadowRoots.push(node.shadowRoot);
      textNodes(node.shadowRoot, out, shadowRoots);
    }
  }
}

function ensureHighlightStyle(root: Document | ShadowRoot): void {
  const host = root instanceof Document ? root.head : root;
  if (host.querySelector("style[data-vim-viewer-highlight]")) return;
  const style = document.createElement("style");
  style.setAttribute("data-vim-viewer-highlight", "");
  style.textContent = HIGHLIGHT_STYLE;
  host.append(style);
}

function searchRanges(scope: Element, query: string): Range[] {
  const nodes: Text[] = [];
  const shadowRoots: ShadowRoot[] = [];
  textNodes(scope, nodes, shadowRoots);
  ensureHighlightStyle(document);
  for (const root of shadowRoots) ensureHighlightStyle(root);
  // Smart case: an uppercase letter makes the search case sensitive.
  const caseSensitive = query !== query.toLowerCase();
  const needle = caseSensitive ? query : query.toLowerCase();
  const ranges: Range[] = [];
  for (const node of nodes) {
    const haystack = caseSensitive ? node.data : node.data.toLowerCase();
    for (
      let index = haystack.indexOf(needle);
      index !== -1;
      index = haystack.indexOf(needle, index + needle.length)
    ) {
      const range = document.createRange();
      range.setStart(node, index);
      range.setEnd(node, index + needle.length);
      if (range.getClientRects().length > 0) ranges.push(range);
    }
  }
  return ranges.toSorted((a, b) => {
    const ra = a.getBoundingClientRect();
    const rb = b.getBoundingClientRect();
    return ra.top - rb.top || ra.left - rb.left;
  });
}

function jumpToMatch(state: Active, reverse: boolean): void {
  const search = state.search;
  const scroller = state.scroller;
  if (!search || search.query === "" || !scroller) return;
  const ranges = searchRanges(state.scope, search.query);
  if (typeof Highlight !== "undefined" && CSS.highlights) {
    CSS.highlights.set(HIGHLIGHT, new Highlight(...ranges));
  }
  if (ranges.length === 0) return;
  const backward = search.backward !== reverse;
  const cursor = state.cursorTop ?? scroller.scrollTop;
  const tops = ranges.map(
    (range) =>
      range.getBoundingClientRect().top - scroller.getBoundingClientRect().top + scroller.scrollTop,
  );
  let index = backward
    ? tops.findLastIndex((top) => top < cursor - 1)
    : tops.findIndex((top) => top > cursor + 1);
  if (index === -1) index = backward ? ranges.length - 1 : 0;
  const match = ranges[index]!;
  if (typeof Highlight !== "undefined" && CSS.highlights) {
    CSS.highlights.set(HIGHLIGHT_CURRENT, new Highlight(match));
  }
  const line = lineContaining(match.startContainer);
  if (line) {
    state.cursorTop = contentTop(scroller, line);
    revealLine(scroller, line, true);
  } else {
    state.cursorTop = tops[index]!;
  }
}

function openSearch(state: Active, backward: boolean): void {
  const scroller = state.scroller;
  const box = (scroller ?? firstBox(state.scope))?.getBoundingClientRect();
  if (!box) return;
  searchBox?.remove();
  const input = document.createElement("input");
  input.type = "text";
  input.setAttribute("aria-label", backward ? m(msg("Search backward")) : m(msg("Search")));
  input.placeholder = backward ? "?" : "/";
  input.className =
    "fixed z-50 h-7 rounded-md border border-border bg-popover px-2 font-mono text-xs text-popover-foreground shadow-md outline-none";
  input.style.left = `${box.left + 8}px`;
  input.style.width = `${Math.max(160, Math.min(360, box.width - 16))}px`;
  input.style.top = `${box.bottom - 36}px`;
  const finish = (accept: boolean) => {
    input.remove();
    if (searchBox === input) searchBox = null;
    if (accept && active === state) {
      state.search = { query: input.value, backward };
      jumpToMatch(state, false);
      render();
    }
    // Focus goes back to the viewer so n/N keep working.
    const focusTarget = state.scroller ?? (state.scope instanceof HTMLElement ? state.scope : null);
    if (focusTarget && !focusTarget.hasAttribute("tabindex"))
      focusTarget.setAttribute("tabindex", "-1");
    focusTarget?.focus({ preventScroll: true });
  };
  input.addEventListener("keydown", (event) => {
    event.stopPropagation();
    if (event.isComposing) return;
    if (event.key === "Enter") {
      event.preventDefault();
      finish(true);
    } else if (event.key === "Escape") {
      event.preventDefault();
      finish(false);
    }
  });
  input.addEventListener("blur", () => {
    if (input.isConnected) finish(false);
  });
  searchBox = input;
  document.body.append(input);
  input.focus();
}

function openPath(state: Active, line: HTMLElement | undefined): void {
  const handlers = scopes.get(state.scope);
  if (!handlers?.onOpenPath || !line) return;
  const link = Array.from(deepElements(line)).find(
    (element): element is HTMLAnchorElement =>
      element instanceof HTMLAnchorElement && element.href !== "",
  );
  const href = link?.getAttribute("href") ?? null;
  if (href && !/^[a-z][\w+.-]*:/i.test(href) && !href.startsWith("#")) {
    handlers.onOpenPath(
      decodeURIComponent(href.replace(/^\.\//, "").replace(/#L?(\d+).*$/, ":$1")),
    );
    return;
  }
  const token = findPathToken(lineText(line));
  if (token) {
    handlers.onOpenPath(token.replace(/^\.\//, ""));
    return;
  }
  if (handlers.currentPath) {
    const number = line.getAttribute("data-line");
    handlers.onOpenPath(number ? `${handlers.currentPath}:${number}` : handlers.currentPath);
  }
}

function run(state: Active, command: VimViewerCommand, count: number): boolean {
  const scroller = state.scroller;
  const lines = viewerLines(state.scope);
  const index = cursorIndex(state, lines);
  switch (command.type) {
    case "line": {
      if (index === -1) {
        scroller?.scrollBy({ top: command.delta * 20 });
        return true;
      }
      const target = Math.max(0, Math.min(lines.length - 1, index + command.delta));
      moveCursorTo(state, lines[target], true);
      return true;
    }
    case "half-page":
    case "page": {
      if (!scroller) return true;
      const amount =
        (command.type === "page" ? scroller.clientHeight : scroller.clientHeight / 2) *
        command.direction;
      scroller.scrollTop += amount;
      state.cursorTop = Math.max(0, (state.cursorTop ?? scroller.scrollTop) + amount);
      return true;
    }
    case "top":
    case "bottom": {
      if (!scroller) return true;
      scroller.scrollTop = command.type === "top" ? 0 : scroller.scrollHeight;
      // Virtualized views render the edge rows after the scroll.
      requestAnimationFrame(() => {
        if (active !== state) return;
        const edgeLines = viewerLines(state.scope);
        const edge = command.type === "top" ? edgeLines[0] : edgeLines.at(-1);
        if (edge) state.cursorTop = contentTop(scroller, edge);
        render();
      });
      return true;
    }
    case "center": {
      const line = lines[index];
      if (line && scroller) revealLine(scroller, line, true);
      return true;
    }
    case "search":
      openSearch(state, command.backward);
      return true;
    case "next-match":
      jumpToMatch(state, command.reverse);
      return true;
    case "change": {
      const changed = lines.map((line) =>
        (line.getAttribute("data-line-type") ?? "").startsWith("change"),
      );
      const target = findChangeBlock(changed, index, command.direction);
      if (target !== null) {
        const line = lines[target]!;
        if (scroller) {
          state.cursorTop = contentTop(scroller, line);
          revealLine(scroller, line, true);
        }
      } else if (scroller) {
        // The next change may not be rendered yet in a virtualized diff.
        scroller.scrollTop += scroller.clientHeight * 0.8 * command.direction;
      }
      return true;
    }
    case "visual": {
      if (state.visual && state.visual.linewise === command.linewise) state.visual = null;
      else if (scroller && lines[index]) {
        state.visual = {
          linewise: command.linewise,
          anchorTop: state.visual?.anchorTop ?? contentTop(scroller, lines[index]),
        };
        state.cursorTop = contentTop(scroller, lines[index]);
      }
      return true;
    }
    case "yank": {
      if (!state.visual || index === -1) return true;
      const anchor = cursorIndex({ ...state, cursorTop: state.visual.anchorTop }, lines);
      copy(
        lines
          .slice(Math.min(anchor, index), Math.max(anchor, index) + 1)
          .map(lineText)
          .join("\n"),
      );
      state.visual = null;
      return true;
    }
    case "yank-line": {
      if (index === -1) return true;
      copy(
        lines
          .slice(index, index + Math.max(1, count))
          .map(lineText)
          .join("\n"),
      );
      return true;
    }
    case "open-file":
      openPath(state, lines[index]);
      return true;
    case "close":
    case "escape": {
      if (command.type === "escape") {
        if (state.visual) {
          state.visual = null;
          return true;
        }
        if (state.search) {
          state.search = null;
          CSS.highlights?.delete(HIGHLIGHT);
          CSS.highlights?.delete(HIGHLIGHT_CURRENT);
          return true;
        }
      }
      const onClose = scopes.get(state.scope)?.onClose;
      if (!onClose) return false;
      deactivate();
      onClose();
      return true;
    }
  }
}

function keyName(event: KeyboardEvent): string | null {
  if (event.metaKey || event.altKey) return null;
  if (event.ctrlKey) {
    return /^[a-z]$/.test(event.key) ? `<C-${event.key}>` : null;
  }
  if (event.key === "Escape") return "<Esc>";
  return event.key.length === 1 ? event.key : null;
}

function isEditable(element: Element | null): boolean {
  if (!element) return false;
  return (
    element instanceof HTMLInputElement ||
    element instanceof HTMLTextAreaElement ||
    element instanceof HTMLSelectElement ||
    (element instanceof HTMLElement && element.isContentEditable)
  );
}

function deepActiveElement(): Element | null {
  let element = document.activeElement;
  while (element?.shadowRoot?.activeElement) element = element.shadowRoot.activeElement;
  return element;
}

function onKeyDown(event: KeyboardEvent): void {
  const state = active;
  if (!state || event.defaultPrevented || event.isComposing || event.keyCode === 229) return;
  if (!state.scope.isConnected) {
    deactivate();
    return;
  }
  if (!getClientSettings().composerVimMode) {
    deactivate();
    return;
  }
  const focused = deepActiveElement();
  if (isEditable(focused) || isEditable(event.composedPath()[0] as Element | null)) return;
  // Trees, lists and menus inside a viewer keep their own letter navigation.
  if (focused?.closest(WIDGET_ROLE_SELECTOR)) return;
  // Focus elsewhere (another panel, the thread) means the viewer no longer has it.
  if (
    focused &&
    focused !== document.body &&
    !state.scope.contains(focused) &&
    !focused.contains(state.scope) &&
    findScope(focused) !== state.scope
  ) {
    return;
  }
  // An open menu or dialog keeps its keys, unless the viewer is inside it.
  const layer = document.querySelector(TYPE_TO_FOCUS_FLOATING_LAYER_SELECTOR);
  if (layer && !layer.contains(state.scope)) return;
  const key = keyName(event);
  if (key === null) return;
  const keys = [...state.pending, key];
  const parsed = parseVimViewerKeys(keys, state.visual !== null);
  if (parsed.status === "invalid") {
    // An unknown first key belongs to the app; a broken sequence is swallowed.
    state.pending = [];
    if (keys.length === 1) return;
  } else if (parsed.status === "incomplete") {
    state.pending = keys;
  } else {
    state.pending = [];
    const countMatch = /^\d+/.exec(keys.join(""));
    if (!run(state, parsed.command, countMatch ? Number(countMatch[0]) : 1)) return;
    render();
  }
  event.preventDefault();
  event.stopImmediatePropagation();
}

function onPointerDown(event: PointerEvent): void {
  if (!getClientSettings().composerVimMode) {
    if (active) deactivate();
    return;
  }
  const target = event.composedPath()[0];
  const scope = target instanceof Node ? findScope(target) : null;
  if (scope) activate(scope, target as Node);
  else if (active && !(target instanceof Node && overlay?.contains(target))) deactivate();
}

function onFocusIn(event: FocusEvent): void {
  if (event.target === searchBox || !getClientSettings().composerVimMode) return;
  const target = event.composedPath()[0];
  const scope = target instanceof Node ? findScope(target) : null;
  if (scope) {
    if (active?.scope !== scope) activate(scope, target as Node);
  } else if (active && target instanceof Element && target !== document.body) {
    deactivate();
  }
}

/** Installs the window listeners once at startup; returns a cleanup for hot reload. */
export function installVimViewerKeys(): () => void {
  window.addEventListener("keydown", onKeyDown, true);
  document.addEventListener("pointerdown", onPointerDown, true);
  document.addEventListener("focusin", onFocusIn, true);
  window.addEventListener("resize", render);
  return () => {
    window.removeEventListener("keydown", onKeyDown, true);
    document.removeEventListener("pointerdown", onPointerDown, true);
    document.removeEventListener("focusin", onFocusIn, true);
    window.removeEventListener("resize", render);
    deactivate();
  };
}
