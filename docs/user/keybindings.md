# Keybindings

Customize keyboard shortcuts in **Settings → Keybindings** on web and desktop. That page lists every available command ID and default binding.

To free a default shortcut, choose **Unassign** from its row menu (**Reset to default** restores it).

> Note: `mod` means `Cmd` on macOS and `Ctrl` on Windows and Linux.

## Common composer shortcuts

| Action                      | Default           | Notes                                                              |
| --------------------------- | ----------------- | ------------------------------------------------------------------ |
| Start / finish dictation    | `mod+shift+d`     | `Esc` discards. See [Voice input](./voice-input.md).               |
| Opposite queue/steer action | `mod+Enter`       | Uses the non-default follow-up behavior while a turn runs.         |
| Start thread in background  | `mod+Alt+Enter`   | Also `mod+Enter` in a new thread; opens a fresh draft immediately. |
| Send first queued message   | `mod+Shift+Enter` | Steers if running, or starts a turn if stopped.                    |
| Pick model                  | `mod+shift+m`     | `mod+shift+up/down` switches providers inside the picker.          |
| Pick host / environment     | `mod+shift+h`     | Bind **Composer: Cycle Host** to step without a menu.              |
| Pick effort                 | `mod+shift+e`     | Bind **Increase/Decrease Effort** to step without a menu.          |
| Pick permissions            | `mod+shift+a`     |                                                                    |
| Pick workspace mode         | `mod+shift+x`     | `mod+shift+l` reuses the previous worktree directly.               |
| Pick Git branch             | `mod+shift+g`     |                                                                    |

Configure whether `Enter` sends or requires `mod+Enter` in **Settings → Chat → Send shortcut** (`Shift+Enter` always inserts a newline).

In the model picker, use `Left`/`Shift+Tab` to move to the provider list, `Right` to return to search or move into effort levels, and `Up`/`Down`/`Enter` to select.

## Cycle through threads

`ctrl+tab` opens the next thread in the sidebar and `ctrl+shift+tab` the previous one, in the
order the sidebar shows them, the same as `mod+shift+]` and `mod+shift+[`. They work everywhere
except a terminal, which keeps Tab for itself.

## Move through a thread

When the keyboard is not in a text field, plain keys scroll the open thread. Click the
thread, or press `Esc` in the composer, to use them:

| Key                 | Command                    | Action                                       |
| ------------------- | -------------------------- | -------------------------------------------- |
| `j` / `k`           | `thread.scrollDown` / `Up` | Scroll to the next or previous message/block |
| `d` / `u`           | `thread.scrollHalfPage…`   | Scroll forward or back half a screen         |
| `ctrl+d` / `ctrl+u` | `thread.scrollHalfPage…`   | The same, on macOS                           |
| `g`                 | `thread.scrollToTop`       | Jump to the start of the thread              |
| `G`                 | `thread.scrollToBottom`    | Jump to the end and follow new output again  |

These keys never fire while the composer, an input, a terminal, a browser page, or a code
editor has focus, or while a dialog, menu, or popover is open. Any other letter typed
outside a text field still jumps into the composer, so start typing to return to it.

`Esc` in the composer leaves it and keeps the draft. `Esc` keeps its other meanings first:
it closes the mention or slash menu, dismisses a prompt suggestion, cancels dictation, and
closes any open popover or menu. Only an `Esc` that nothing else used leaves the composer.

Scrolling back stops following new output; `G`, or scrolling to the end, follows it again.
A scroll press moves to the start of the nearest message or tool block, between a quarter
and most of the visible screen. Hold the key to keep scrolling.

These chords open related threads, from anywhere but a terminal, browser preview, or text
field other than the composer:

| Shortcut | Command               | Action                                     |
| -------- | --------------------- | ------------------------------------------ |
| `ctrl+l` | `thread.openSubagent` | Open a subagent's thread                   |
| `ctrl+h` | `thread.openParent`   | Return to the thread that started this one |

On Windows and Linux, Ctrl is `mod`, so the defaults use `alt+l` and `alt+h`.
`thread.openSubagent` opens the subagent card that has keyboard focus. Otherwise it opens
the lowest card on screen, which is usually the latest one. With no card on screen, it
opens the latest subagent in the thread. `thread.openParent` returns from a subagent, side
chat, or delegated thread to its parent. In a top-level thread it does nothing, so `ctrl+h`
keeps its usual meaning. In the composer, `ctrl+h` deletes backward on macOS unless the
caret is at the very start.

## Move between projects and their threads

With project folders on, these chords move across the sidebar:

| Shortcut       | Command                    | Action                                             |
| -------------- | -------------------------- | -------------------------------------------------- |
| `ctrl+shift+j` | `thread.nextInProject`     | Open the next thread in this project, wrapping     |
| `ctrl+shift+k` | `thread.previousInProject` | Open the previous thread in this project, wrapping |
| `ctrl+shift+l` | `project.next`             | Open the next project at its newest thread         |
| `ctrl+shift+h` | `project.previous`         | Open the previous project at its newest thread     |

On Windows and Linux the defaults use `alt+shift` instead. They work everywhere except a
terminal or browser preview.

## Copy pull request and thread references

- `mod+shift+c`: Copies the open PR's URL (or copies a thread chip link when no PR is open).
- `mod+shift+k`: Copies the open PR's `#number`.

Remap under **Copy Link or Thread** and **Copy Number** in **Settings → Keybindings**.

## Find

- **Current thread** (`chat.find`, default `mod+f` outside terminals/previews): Searches all messages and plans in the thread (requires an up-to-date server). Use `Enter` / `Shift+Enter` to step through matches and `Esc` to close.
- **Diffs** (`mod+f` inside a diff or PR Code tab): Searches all loaded files in the diff, unfolding matching files. Not configurable. Very large uncommitted diffs only search files loaded so far.
- **Browser page** (`preview.find`, default `mod+f` in a desktop browser tab): Searches the open page. If a page handles `mod+f` itself, use the browser's **⋮** menu. Not supported in web clients or streamed browser tabs.

## Hardware keyboards on iPad and Android

- **iPad**: `Cmd+1`–`Cmd+9` open the first nine visible threads; `Cmd+K` opens the command palette (prefix with `>` for actions only); `Cmd+Shift+H` cycles host on a new thread. `Return` sends (`Shift+Return` for newline; `Cmd+Return` for opposite follow-up). Change Return behavior in **Settings → Keyboard**.
- **Android**: Same composer Return behavior using `Ctrl` instead of `Cmd`. The on-screen keyboard's Return always inserts a newline.

## Vim mode

Enable **Settings → Chat → Vim mode** (`composerVimMode`) for Neovim-style modal editing in the composer, viewer navigation, output scrolling, and directional pane jumps. Turning Vim mode off restores all default non-Vim behavior.

### Composer

- `Esc` switches from `INSERT` to `NORMAL` mode; a lone `Esc` in `NORMAL` mode passes to the app.
- Standard motions, operators, visual (`v` / `V`), yank/paste (`y` / `p`), and undo/redo (`u` / `Ctrl+r`).

### File and diff viewers

Click or focus a file or diff viewer to enter `VIEW` mode:

- `j` / `k` (or `Ctrl+e` / `Ctrl+y`): move down or up by line (counts supported)
- `h` / `l`: scroll horizontally when content overflows
- `Ctrl+d` / `Ctrl+u`: half-page down or up; `Ctrl+f` / `Ctrl+b`: page down or up
- `gg` / `G`: top or bottom; `zz`: center the current line
- `/` / `?`, `n` / `N`: search forward or backward and step through matches
- `]c` / `[c`: next or previous diff hunk; `v` / `V` / `y` / `yy`: visual select and yank; `gf`: open path in editor
- `Esc`: clears `VISUAL` selection, search highlight, or a pending command; in plain `VIEW` mode, `Esc` is inert and does not close the viewer
- `q` (in `VIEW` mode) or `mod+w` (`rightPanel.close`): closes the viewer

### Chat / output pane

Click or focus the chat output pane to enter `VIEW` mode:

- `j` / `k`: scroll by line; `h` / `l`: scroll overflowing code blocks horizontally
- `Ctrl+d` / `Ctrl+u`: half-page scroll; `Ctrl+f` / `Ctrl+b`: full-page scroll
- `gg` / `G`: jump to top or bottom of the thread

### Directional pane jumps

Move focus between visible regions (sidebar, chat output, composer, right panel / file viewer / file explorer, and terminal) using their on-screen geometry:

| Shortcut | Command                | Action           |
| -------- | ---------------------- | ---------------- |
| `ctrl+h` | `workspace.focusLeft`  | Focus pane left  |
| `ctrl+j` | `workspace.focusDown`  | Focus pane down  |
| `ctrl+k` | `workspace.focusUp`    | Focus pane up    |
| `ctrl+l` | `workspace.focusRight` | Focus pane right |

These commands are remappable or unassignable in **Settings → Keybindings**. Pass-through rules:

- **Composer**: active in `NORMAL` mode; passes through in `INSERT` mode (keeping `Ctrl+h` as backspace on macOS).
- **Embedded terminals**: always passes through to the terminal.
- **Other text inputs**: always passes through.

## Edit the configuration file

Keybindings are stored on the environment's machine at `~/.t3/userdata/keybindings.json` as a JSON array:

```json
[
  { "key": "mod+g", "command": "terminal.toggle" },
  { "key": "mod+shift+g", "command": "terminal.new", "when": "terminalFocus" }
]
```

New default bindings are added on startup without overwriting customized commands. Invalid rules are ignored; an unparseable file falls back to defaults.

### Rule shape and key syntax

Each rule requires `key` and `command`, plus an optional `when` condition. Project scripts use `script.{id}.run` (e.g. `script.test.run`).

Join modifiers and keys with `+` (`mod`, `cmd`/`meta`, `ctrl`/`control`, `alt`/`option`, `shift`).

### When conditions

Available context keys: `terminalFocus`, `terminalOpen`, `previewFocus`, `previewOpen`, `rightPanelOpen`, `modelPickerOpen`, `usagePageOpen`, `composerFocus`, `draftThreadRoute`, `turnRunning`, `composerEmpty`, `editableFocus`, `timelineKeys`, `vimMode`, `composerVimNormal`, `isWeb`, `isDesktop`, `isMac`. `timelineKeys` is true when plain keys can [scroll the thread](#move-through-a-thread); `vimMode` is true when **Vim mode** is enabled; `composerVimNormal` is true while the composer is in Vim `NORMAL` mode; `isMac` is true on macOS and iPadOS. Unknown keys evaluate to `false`.

Combine with `!`, `&&`, `||`, and parentheses:

```json
{ "key": "mod+j", "command": "terminal.toggle", "when": "terminalOpen && !terminalFocus" }
```

> Tip: `mod+1`–`mod+9` default to `isDesktop` so they don't hijack browser tabs. Remove that condition in Settings if you want thread jumps on web.

## Precedence

The last matching rule in `keybindings.json` wins, even across different commands. Place more specific rules after general ones.

## Commands with special behavior

- `thread.stop`: Interrupts the running turn (unbound by default).
- `thread.regenerateTitle`: Regenerates the focused thread's title (unbound by default).
- `plans.toggle`: Shows or hides the [Plans view](./plans.md) in the right panel (unbound by default).
- `plans.open`: Opens the full-screen [Plans page](./plans.md#plans-page) with the search, filters, and sort you used last (unbound by default).
- `issues.open` / `projectBoards.open`: Open the Issues and Project boards pages (see [Source control](./source-control.md#project-boards); unbound by default).
- `thread.undo` (`mod+z`): Undoes recent sidebar actions (unpin, settle, snooze, archive, discard draft) within 5 seconds, including consecutive actions of the same kind.
- `navigation.back` (`mod+[`) / `navigation.forward` (`mod+]`): Moves through visited pages.
- `chat.new` / `chat.newLocal` / `chat.newWithoutProject` (`mod+alt+n`): Start new threads using your [new-thread defaults](./thread-sidebar.md#start-a-thread) or [without a project](./thread-sidebar.md#start-without-a-project).

## Reserved and platform shortcuts

- `mod+w` (desktop) closes the focused terminal, the selected range of right-panel tabs, or the active tab if there is no range. On web, browsers intercept `mod+w`. Rebind `rightPanel.close` and `terminal.close` to a shortcut such as `alt+w`.
- `mod+shift+t`: Reopens the last closed panel tab (files, diffs, PRs, browsers, devices) in order. Browser tabs reopen as fresh sessions. Rebind on web if your browser intercepts it.
- Keep `!terminalFocus` when remapping shortcuts that shouldn't intercept terminal input. `sidebar.toggle` ignores `Ctrl+B` inside terminals so `tmux` keeps its prefix (`Cmd+B` still works on macOS).

## Desktop quit shortcut

`Cmd+Q` (macOS) or `Ctrl+Q` (Windows/Linux) defaults to **Hold** mode: hold for 1.2 seconds or press twice within 500 ms. Change this in **Settings → General → Confirmations → Quit shortcut** to **Direct** or **Double press**. Quitting from the application menu always exits immediately.
