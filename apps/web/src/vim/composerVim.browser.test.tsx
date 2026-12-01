import type { Editor } from "@tiptap/core";
import { createRef, useState } from "react";
import { expect, it, vi } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";

import "~/index.css";
import { act, render } from "../../test/render";

import {
  ComposerPromptEditorTiptap,
  type ComposerPromptEditorHandle,
} from "~/components/ComposerPromptEditorTiptap";

function Composer() {
  const [prompt, setPrompt] = useState({ value: "", cursor: 0 });
  return (
    <ComposerPromptEditorTiptap
      editorRef={createRef<ComposerPromptEditorHandle>()}
      value={prompt.value}
      cursor={prompt.cursor}
      richTextEnabled
      contextRecords={new Map()}
      skills={[]}
      disabled={false}
      placeholder=""
      onChange={(value, cursor) => setPrompt({ value, cursor })}
      onPaste={() => {}}
      onCommandKeyDown={() => false}
    />
  );
}

it("edits the composer with vim keys: type, Esc, dw, u, i", async () => {
  await using screen = await render(<Composer />);
  const element = screen.container.querySelector<HTMLElement & { editor: Editor }>(".tiptap");
  if (!element) throw new Error("Composer did not mount");
  const editor = element.editor;
  const label = () => screen.container.querySelector('[data-testid="composer-vim-mode"]');
  await act(async () => {
    editor.commands.focus("end");
  });
  await vi.waitFor(() => expect(document.activeElement).toBe(editor.view.dom));
  await vi.waitFor(() => expect(label()?.textContent).toBe("INSERT"));

  await userEvent.keyboard("hello world");
  expect(editor.getText()).toBe("hello world");

  await userEvent.keyboard("{Escape}");
  await vi.waitFor(() => expect(label()?.textContent).toBe("NORMAL"));
  // Esc in insert mode switches modes; it must not blur the composer.
  expect(document.activeElement).toBe(editor.view.dom);

  await userEvent.keyboard("0dw");
  expect(editor.getText()).toBe("world");

  await userEvent.keyboard("u");
  expect(editor.getText()).toBe("hello world");

  await userEvent.keyboard("i");
  await vi.waitFor(() => expect(label()?.textContent).toBe("INSERT"));
  await userEvent.keyboard("X");
  expect(editor.getText()).toBe("Xhello world");
});

it("moves between lines with j and k", async () => {
  await using screen = await render(<Composer />);
  const element = screen.container.querySelector<HTMLElement & { editor: Editor }>(".tiptap");
  if (!element) throw new Error("Composer did not mount");
  const editor = element.editor;
  await act(async () => {
    editor.commands.focus("end");
  });
  await vi.waitFor(() => expect(document.activeElement).toBe(editor.view.dom));
  await userEvent.keyboard("abc{Shift>}{Enter}{/Shift}def");
  await userEvent.keyboard("{Escape}");
  await userEvent.keyboard("kx");
  expect(editor.getText({ blockSeparator: "\n" })).toBe("ab\ndef");
  await userEvent.keyboard("jdd");
  expect(editor.getText({ blockSeparator: "\n" })).toBe("ab");
});
