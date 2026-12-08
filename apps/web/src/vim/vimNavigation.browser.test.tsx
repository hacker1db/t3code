import { expect, it, vi } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";

import "~/index.css";
import { render } from "../../test/render";

import { RightPanelSheet } from "~/components/RightPanelSheet";
import { updateClientSettings } from "~/hooks/useSettings";
import { createWorkspaceFocusController, workspaceAreaProps } from "~/lib/workspaceFocus";
import { VimViewerScope } from "./VimViewerScope";
import { installVimViewerKeys } from "./viewerVim";

function installViewerKeysDisposable() {
  const dispose = installVimViewerKeys();
  return { [Symbol.dispose]: dispose };
}

function restoreVimModeDisposable(enabled: boolean) {
  updateClientSettings({ composerVimMode: enabled });
  return {
    [Symbol.dispose]: () => {
      updateClientSettings({ composerVimMode: true });
    },
  };
}

it("keeps Esc inert in plain VIEW mode, clears visual/pending/search first, and closes only on q", async () => {
  using _vimMode = restoreVimModeDisposable(true);
  using _keys = installViewerKeysDisposable();
  const onCloseViewer = vi.fn();
  const onCloseSheet = vi.fn();

  await using screen = await render(
    <RightPanelSheet open animationDurationMs={0} onClose={onCloseSheet}>
      <VimViewerScope onClose={onCloseViewer}>
        <div data-testid="viewer-scroller" style={{ height: 120, overflowY: "auto" }} tabIndex={-1}>
          <div data-line="1">alpha line one</div>
          <div data-line="2">beta line two</div>
          <div data-line="3">gamma line three</div>
        </div>
      </VimViewerScope>
    </RightPanelSheet>,
  );

  const line1 = screen.getByText("alpha line one").element();
  await userEvent.click(line1);
  await vi.waitFor(() =>
    expect(document.querySelector('[data-testid="vim-viewer-mode"]')?.textContent).toBe("VIEW"),
  );

  // Plain VIEW mode: Esc is inert and never closes the viewer or the hosting sheet.
  await userEvent.keyboard("{Escape}");
  expect(onCloseViewer).not.toHaveBeenCalled();
  expect(onCloseSheet).not.toHaveBeenCalled();

  // Visual mode: Esc clears VISUAL back to VIEW without closing.
  await userEvent.keyboard("v");
  await vi.waitFor(() =>
    expect(document.querySelector('[data-testid="vim-viewer-mode"]')?.textContent).toBe("VISUAL"),
  );
  await userEvent.keyboard("{Escape}");
  await vi.waitFor(() =>
    expect(document.querySelector('[data-testid="vim-viewer-mode"]')?.textContent).toBe("VIEW"),
  );
  expect(onCloseViewer).not.toHaveBeenCalled();
  expect(onCloseSheet).not.toHaveBeenCalled();

  // Pending command (`g`): Esc cancels pending without closing.
  await userEvent.keyboard("g{Escape}");
  expect(onCloseViewer).not.toHaveBeenCalled();
  expect(onCloseSheet).not.toHaveBeenCalled();

  // Search: Esc clears search highlight without closing.
  await userEvent.keyboard("/beta{Enter}");
  await userEvent.keyboard("{Escape}");
  expect(onCloseViewer).not.toHaveBeenCalled();
  expect(onCloseSheet).not.toHaveBeenCalled();

  // Explicit `q` in VIEW mode closes the viewer.
  await userEvent.keyboard("q");
  expect(onCloseViewer).toHaveBeenCalledTimes(1);
});

it("keeps stock Esc-to-close behavior when Vim mode is off", async () => {
  using _vimMode = restoreVimModeDisposable(false);
  using _keys = installViewerKeysDisposable();
  const onCloseSheet = vi.fn();

  await using screen = await render(
    <RightPanelSheet open animationDurationMs={0} onClose={onCloseSheet}>
      <VimViewerScope onClose={onCloseSheet}>
        <div style={{ height: 120, overflowY: "auto" }} tabIndex={-1}>
          <div data-line="1">hello</div>
        </div>
      </VimViewerScope>
    </RightPanelSheet>,
  );

  await userEvent.click(screen.getByText("hello").element());
  expect(document.querySelector('[data-testid="vim-viewer-mode"]')).toBeNull();

  await userEvent.keyboard("{Escape}");
  await vi.waitFor(() => expect(onCloseSheet).toHaveBeenCalledTimes(1));
});

it("scrolls the focused output pane with j/k, Ctrl-d/u, Ctrl-f/b, gg/G, and h/l and skips inputs", async () => {
  using _vimMode = restoreVimModeDisposable(true);
  using _keys = installViewerKeysDisposable();
  const onScrollStart = vi.fn();
  const lines = Array.from({ length: 60 }, (_, index) => `Output line ${index + 1}`);

  await using screen = await render(
    <div>
      <input data-testid="other-input" aria-label="Other input" />
      <div {...workspaceAreaProps("conversation", 1, "Conversation")}>
        <VimViewerScope mode="output" onScrollStart={onScrollStart}>
          <div
            data-testid="output-scroller"
            tabIndex={-1}
            style={{ height: 200, width: 320, overflowY: "auto", overflowX: "hidden" }}
          >
            <pre
              data-testid="wide-code"
              style={{ width: 260, overflowX: "auto", whiteSpace: "pre" }}
            >
              {"const longLine = " + "x".repeat(200) + ";"}
            </pre>
            {lines.map((text) => (
              <div key={text} style={{ height: 24 }}>
                {text}
              </div>
            ))}
          </div>
        </VimViewerScope>
      </div>
    </div>,
  );

  const scroller = screen.getByTestId("output-scroller").element() as HTMLElement;
  const codeBlock = screen.getByTestId("wide-code").element() as HTMLElement;
  const input = screen.getByTestId("other-input").element() as HTMLInputElement;

  await userEvent.click(scroller);
  await vi.waitFor(() =>
    expect(document.querySelector('[data-testid="vim-viewer-mode"]')?.textContent).toBe("VIEW"),
  );

  await userEvent.keyboard("j");
  expect(scroller.scrollTop).toBeGreaterThan(0);
  const afterJ = scroller.scrollTop;

  await userEvent.keyboard("k");
  expect(scroller.scrollTop).toBeLessThan(afterJ);

  await userEvent.keyboard("{Control>}d{/Control}");
  const afterHalfPage = scroller.scrollTop;
  expect(afterHalfPage).toBeGreaterThanOrEqual(80);

  await userEvent.keyboard("{Control>}f{/Control}");
  expect(scroller.scrollTop).toBeGreaterThan(afterHalfPage);

  await userEvent.keyboard("{Control>}u{/Control}");
  await userEvent.keyboard("{Control>}b{/Control}");
  expect(onScrollStart).toHaveBeenCalledWith(-1);

  await userEvent.keyboard("G");
  expect(scroller.scrollTop).toBeGreaterThan(500);

  // Single g waits for the second g before jumping to top.
  await userEvent.keyboard("g");
  expect(scroller.scrollTop).toBeGreaterThan(500);
  await userEvent.keyboard("g");
  expect(scroller.scrollTop).toBe(0);

  // Horizontal scroll on overflowing code block.
  await userEvent.keyboard("l");
  expect(codeBlock.scrollLeft).toBeGreaterThan(0);
  const afterL = codeBlock.scrollLeft;
  await userEvent.keyboard("h");
  expect(codeBlock.scrollLeft).toBeLessThan(afterL);

  // Typing in an input does not scroll the output pane.
  await userEvent.click(input);
  await userEvent.keyboard("jjj");
  expect(input.value).toBe("jjj");
  expect(scroller.scrollTop).toBe(0);
});

it("enters output VIEW when a pane jump focuses the conversation area, and leaves Esc to the app", async () => {
  using _vimMode = restoreVimModeDisposable(true);
  using _keys = installViewerKeysDisposable();
  const onWindowEscape = vi.fn();

  await using screen = await render(
    <div {...workspaceAreaProps("conversation", 1, "Conversation")} data-testid="conversation">
      <VimViewerScope mode="output">
        <div data-testid="output-scroller" style={{ height: 120, overflowY: "auto" }}>
          {Array.from({ length: 30 }, (_, index) => (
            <div key={index} style={{ height: 24 }}>
              Row {index + 1}
            </div>
          ))}
        </div>
      </VimViewerScope>
    </div>,
  );
  const handleEscape = (event: KeyboardEvent) => {
    if (event.key === "Escape") onWindowEscape();
  };
  window.addEventListener("keydown", handleEscape);
  using _escape = {
    [Symbol.dispose]: () => window.removeEventListener("keydown", handleEscape),
  };

  const scroller = screen.getByTestId("output-scroller").element() as HTMLElement;
  (screen.getByTestId("conversation").element() as HTMLElement).focus();
  await vi.waitFor(() =>
    expect(document.querySelector('[data-testid="vim-viewer-mode"]')?.textContent).toBe("VIEW"),
  );

  await userEvent.keyboard("j");
  expect(scroller.scrollTop).toBeGreaterThan(0);

  await userEvent.keyboard("{Escape}");
  expect(onWindowEscape).toHaveBeenCalledTimes(1);
});

it("moves focus directionally between panes by geometry and shows a visible focus ring", async () => {
  await using screen = await render(
    <div style={{ display: "flex", width: 1000, height: 600 }}>
      <aside
        {...workspaceAreaProps("sidebar", 0, "Sidebar")}
        data-testid="pane-sidebar"
        style={{ width: 200, height: 600 }}
      >
        <button type="button" data-sidebar-row="" aria-current="page">
          Thread 1
        </button>
      </aside>
      <div
        style={{
          position: "relative",
          display: "flex",
          flexDirection: "column",
          width: 440,
          height: 600,
        }}
      >
        <div
          {...workspaceAreaProps("conversation", 1, "Conversation")}
          data-testid="pane-conversation"
          style={{ flex: 1 }}
        >
          <div data-workspace-focus-default="" tabIndex={-1} data-testid="timeline-focus">
            Messages
          </div>
        </div>
        <div
          {...workspaceAreaProps("composer", 2, "Composer")}
          data-testid="pane-composer"
          style={{ position: "absolute", left: 0, right: 0, bottom: 120, height: 100 }}
        >
          <div data-chat-composer-stack="true" data-testid="composer-stack" style={{ height: 100 }}>
            <div contentEditable suppressContentEditableWarning data-testid="composer-input">
              Draft
            </div>
          </div>
        </div>
        <div
          {...workspaceAreaProps("terminal", 5, "Terminal")}
          data-testid="pane-terminal"
          style={{ height: 120 }}
        >
          <textarea aria-label="Terminal input" />
        </div>
      </div>
      <div
        {...workspaceAreaProps("panel", 4, "Panel")}
        style={{ display: "flex", width: 360, height: 600 }}
      >
        <div
          data-vim-pane="file-viewer"
          tabIndex={-1}
          data-testid="pane-file-viewer"
          style={{ width: 200, height: 600 }}
        >
          File content
        </div>
        <aside
          data-vim-pane="file-explorer"
          tabIndex={-1}
          data-testid="pane-file-explorer"
          style={{ width: 160, height: 600 }}
        >
          <div role="tree">
            <div role="treeitem" aria-selected="true" tabIndex={0} data-testid="tree-item">
              index.ts
            </div>
          </div>
        </aside>
      </div>
    </div>,
  );

  const controller = createWorkspaceFocusController(document);
  using _controller = { [Symbol.dispose]: controller.dispose };

  const sidebarBtn = screen.getByRole("button", { name: "Thread 1" }).element() as HTMLElement;
  sidebarBtn.focus();

  expect(controller.moveDirection("right")).toBe(true);
  expect(document.activeElement).toBe(screen.getByTestId("timeline-focus").element());
  expect(
    screen.getByTestId("pane-conversation").element().getAttribute("data-vim-pane-focused"),
  ).toBe("true");

  expect(controller.moveDirection("down")).toBe(true);
  expect(document.activeElement).toBe(screen.getByTestId("composer-input").element());
  expect(screen.getByTestId("composer-stack").element().getAttribute("data-vim-pane-focused")).toBe(
    "true",
  );
  expect(
    screen.getByTestId("pane-conversation").element().getAttribute("data-vim-pane-focused"),
  ).toBeNull();

  expect(controller.moveDirection("down")).toBe(true);
  expect(document.activeElement).toBe(screen.getByLabelText("Terminal input").element());
  expect(screen.getByTestId("pane-terminal").element().getAttribute("data-vim-pane-focused")).toBe(
    "true",
  );

  expect(controller.moveDirection("up")).toBe(true);
  expect(document.activeElement).toBe(screen.getByTestId("composer-input").element());

  expect(controller.moveDirection("up")).toBe(true);
  expect(document.activeElement).toBe(screen.getByTestId("timeline-focus").element());

  expect(controller.moveDirection("right")).toBe(true);
  expect(document.activeElement).toBe(screen.getByTestId("pane-file-viewer").element());
  expect(
    screen.getByTestId("pane-file-viewer").element().getAttribute("data-vim-pane-focused"),
  ).toBe("true");

  expect(controller.moveDirection("right")).toBe(true);
  expect(document.activeElement).toBe(screen.getByTestId("tree-item").element());
  expect(
    screen.getByTestId("pane-file-explorer").element().getAttribute("data-vim-pane-focused"),
  ).toBe("true");

  expect(controller.moveDirection("left")).toBe(true);
  expect(document.activeElement).toBe(screen.getByTestId("pane-file-viewer").element());

  expect(controller.moveDirection("left")).toBe(true);
  expect(document.activeElement).toBe(screen.getByTestId("timeline-focus").element());

  expect(controller.moveDirection("left")).toBe(true);
  expect(document.activeElement).toBe(sidebarBtn);
});
