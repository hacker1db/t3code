# Keybindings

Customize shortcuts in **Settings → Keybindings** on web and desktop. That page
also lists the command IDs and defaults available in your version.

To free a default shortcut for another command, choose **Unassign** from its row's
actions menu. **Reset to default** brings it back.

## Composer controls

`mod+shift+d` starts dictation in the focused editor, or the composer, and finishes it on the next press;
`Esc` discards the recording. Change the chord under **Composer: Start or Finish
Dictation**, and the hold or toggle behavior in **Settings → Voice**. See
[Voice input](./voice-input.md).

In **Settings → Chat → Send shortcut**, choose whether Enter sends, requires
`mod+Enter` for multiline prompts, or always requires `mod+Enter`. `Shift+Enter`
inserts a new line. This applies to the web and desktop composer at desktop widths.

**Follow-up behavior** chooses Queue or Steer while the agent runs. Use
`mod+Enter` to do the opposite for one message, even when the send shortcut
requires a modifier. `mod+Alt+Enter` sends, keeps that thread running in the
background, and opens a fresh new-thread composer. In a new thread, `mod+Enter`
does the same. Change these shortcuts in **Settings → Keybindings** under
**Composer: Opposite Queue or Steer Action**, **Composer: Start in Background**,
or **Composer: Send and Start New Thread**. These bindings take priority over the
send shortcut. Click the send button to use the configured follow-up behavior.

When a thread has queued messages, `mod+Shift+Enter` sends the first one as a steer
while a turn is running, or as a new turn when the thread is stopped. Change it under
**Queue: Send First Queued Message** in Keybindings.

Use `mod+shift+m` to choose a model and `mod+shift+h` to choose a host.
To step a new thread to the next machine instead of opening the menu, bind
**Composer: Cycle Host** in Keybindings. It has no default shortcut.
Use `mod+shift+e` for effort, `mod+shift+a` for permissions, `mod+shift+x` for the
workspace, and `mod+shift+g` for the Git branch. The workspace menu includes the
current checkout, a new worktree, and the previous worktree when available.
Use `mod+shift+l` to reuse the previous worktree directly.

To change effort one step without opening the picker, bind
**Composer: Increase Effort** and **Composer: Decrease Effort** in Keybindings.
Both are unbound by default. Increase wraps from the highest level to the
lowest, and decrease wraps from the lowest level to the highest.

In the model picker, press Left in an empty search field or Shift+Tab to reach
the provider list. Use Up/Down to move and Enter to choose. Right returns to
model search. Right at the end of the search moves to the highlighted model's effort
levels, and Left comes back. Choosing a model keeps the picker open on its effort. `mod+shift+up` and `mod+shift+down` switch providers directly and clear the
search. These provider shortcuts can also be changed in Settings.

These shortcuts run inside the focused web or desktop client. `mod` uses Command
on macOS and Ctrl on Windows and Linux, including GNOME, KDE Plasma, Niri, and
Hyprland. If a custom desktop shortcut takes the same keys, choose another binding
in Settings.

## Cycle through threads

`ctrl+tab` opens the next thread in the sidebar and `ctrl+shift+tab` the previous one, in the
order the sidebar shows them, the same as `mod+shift+]` and `mod+shift+[`. They work everywhere
except a terminal, which keeps Tab for itself.

## Vim mode

Vim mode is on by default. Turn it off, or back on, with **Settings → Keybindings → Vim mode**.

It has two modes:

- **NORMAL** whenever the keyboard is not in a text field: no composer, input, terminal,
  browser page, or code editor has focus, and no dialog, menu, or popover is open.
  Plain keys run commands instead of typing. The rest of the right panel, such as the diff,
  is NORMAL too.
- **INSERT** while you type in any of those. Every key types as usual.

A small label above the composer shows the mode and the active pane, such as **Normal ·
Sidebar**, while vim mode is on. A ring marks the active pane.

Press `Esc` in the composer to enter NORMAL mode; it leaves the composer. `Esc` keeps its
other meanings first: it closes the mention or slash menu, dismisses a prompt suggestion,
cancels dictation, closes thread find, and closes any open popover or menu. Only an `Esc`
that nothing else used leaves the composer. Press `i`, `a`, or `Enter` in NORMAL mode to
return to the composer. `Enter` on a focused button or link still activates it.

With vim mode on, typing a letter outside a text field no longer jumps into the composer.
Pasting still does.

### NORMAL-mode keys

| Key                 | Command                     | Action                                            |
| ------------------- | --------------------------- | ------------------------------------------------- |
| `j` / `k`           | `thread.scrollDown` / `Up`  | Scroll to the next or previous message or block   |
| `d` / `u`           | `thread.scrollHalfPage…`    | Scroll forward or back half a screen              |
| `ctrl+d` / `ctrl+u` | `thread.scrollHalfPage…`    | The same, on macOS                                |
| `gg`                | `thread.scrollToTop`        | Jump to the start of the thread                   |
| `G`                 | `thread.scrollToBottom`     | Jump to the end and follow new output again       |
| `l`                 | `thread.openSubagent`       | Open a subagent's thread                          |
| `h`                 | `thread.openParent`         | Return to the thread that started this one        |
| `J` / `K`           | `thread.nextInProject` / …  | Next or previous thread in this project, wrapping |
| `L` / `H`           | `project.next` / `previous` | Next or previous project, at its newest thread    |
| `1`–`9`             | `thread.jump.1`–`9`         | Open the first nine sidebar entries               |
| `/`                 | `chat.find`                 | Find in the current thread                        |
| `:`                 | `commandPalette.toggle`     | Open the command palette                          |
| `;`                 | `vim.leader`                | Start a leader key (below)                        |
| `i`, `a`, `Enter`   | `composer.focus`            | Focus the composer (INSERT)                       |

Scrolling back stops following new output; `G`, or scrolling to the end, follows it again.
A scroll press moves to the start of the nearest message or tool block, between a quarter
and most of the visible screen. Hold the key to keep scrolling.

`l` opens the subagent card that has keyboard focus. Otherwise it opens the lowest card on
screen, which is usually the latest one. With no card on screen, it opens the latest subagent
in the thread. `h` returns from a subagent, side chat, or delegated thread to its parent.

`J`, `K`, `L`, and `H` need project folders in the sidebar. `1`–`9` count a closed project
folder as one stop that opens it. `mod+1`–`mod+9` and `mod+shift+]` / `mod+shift+[` still work.
When a question card in the composer offers numbered options, `1`–`9` answer it instead.

### Panes

Like vim windows or tmux panes, the window has panes: the **sidebar**, the **thread** (its
composer is where INSERT types), the **right panel** (diff, plans, files, and other tabs) when
it is open, and the **terminal** under the thread when it is open. NORMAL-mode keys act on the
pane that has focus. Clicking into a pane makes it the active pane.

| Key                 | Command           | Action                                     |
| ------------------- | ----------------- | ------------------------------------------ |
| `ctrl+h` / `ctrl+l` | `pane.focusLeft`… | Move to the pane on the left or right      |
| `ctrl+j` / `ctrl+k` | `pane.focusDown`… | Move from the thread to its terminal, back |

On Windows and Linux these are `alt+h`, `alt+j`, `alt+k`, and `alt+l`, since Ctrl is the
main modifier there. Left and right walk sidebar, thread, right panel, and skip a closed pane.
The terminal keeps every key, including `ctrl+k`, so leave it with `mod+j` or a click.

These are ordinary NORMAL-mode keybindings. If your system takes one of these chords for a
global shortcut, rebind the `pane.focus…` commands in **Settings → Keybindings**. In the
thread, `h` and `l` also move to the sidebar or right panel when there is no parent thread or
subagent to open.

**In the sidebar**, a cursor walks the visible rows: project folders, threads, and the pinned,
working, snoozed, and settled shelves.

| Key          | Action                                                                                           |
| ------------ | ------------------------------------------------------------------------------------------------ |
| `j` / `k`    | Next or previous row                                                                             |
| `d` / `u`    | Half a screen of rows down or up                                                                 |
| `gg` / `G`   | First or last row                                                                                |
| `l`, `Enter` | Open the thread (focus moves to the thread) or open the folder; on an open folder, `l` enters it |
| `h`          | Close the folder, or move to the row's folder                                                    |
| `o`, `Space` | Open or close the folder                                                                         |
| `/`          | Search threads                                                                                   |

**In the right panel**, `j`/`k`, `d`/`u`, and `gg`/`G` scroll its content.

**In the diff**, a line cursor works as if vim ran inside it. The cursor shows as the selected
line; on a closed file it rests on the file's header.

| Key                            | Action                                                            |
| ------------------------------ | ----------------------------------------------------------------- |
| `j` / `k`                      | Next or previous line                                             |
| `d` / `u`, `ctrl+d` / `ctrl+u` | Half a screen down or up                                          |
| `gg` / `G`                     | First or last line                                                |
| `]c` / `[c`                    | Next or previous hunk (a closed file counts as one)               |
| `]f` / `[f`                    | Next or previous file                                             |
| `zo` / `zc` / `za`             | Open, close, or toggle the file under the cursor                  |
| `l` / `h`                      | Open or close the file under the cursor                           |
| `Enter`, `o`                   | Open the file at the cursor's line; on a header, open or close it |
| `v`, `V`                       | Start or end a line selection                                     |
| `c`                            | Comment on the selected lines, or the cursor's line               |
| `Esc`                          | Clear the selection                                               |
| `/`                            | Find in the diff                                                  |

The cursor walks the lines a diff shows; unchanged lines folded between hunks are skipped.
A deleted line opens the new file where that line used to be. A selection stays in one file,
as a review comment does. `h` and `l` fold files instead of moving within a line, since the
diff selects whole lines.

### Leader key

Press `;`, then one key. A panel lists the keys while it waits; it closes after a few seconds
or on `Esc`.

| Keys | Action                       | Keys | Action                |
| ---- | ---------------------------- | ---- | --------------------- |
| `;n` | New thread in this project   | `;o` | Open file             |
| `;N` | New thread without a project | `;g` | Search project files  |
| `;s` | Toggle the sidebar           | `;f` | Find in thread        |
| `;d` | Toggle the diff              | `;m` | Choose a model        |
| `;r` | Toggle the right panel       | `;c` | Copy thread reference |
| `;t` | Toggle the terminal          | `;u` | Usage                 |
| `;b` | Toggle the browser preview   | `;,` | Settings              |
| `;p` | Toggle Plans view            | `;?` | Show every vim key    |
| `;P` | Open the Plans page          |      |                       |

Each leader key runs the same command as its normal shortcut.

### Rebind vim keys

The single NORMAL-mode keys are ordinary keybindings with the `vimNormal` condition, listed in
**Settings → Keybindings**. Change, unassign, or add them there or in `keybindings.json`:

```json
{ "key": "space", "command": "vim.leader", "when": "vimNormal" }
```

`vimNormal` is true only with vim mode on and the keyboard in NORMAL mode, so such bindings
never fire while you type. Customizing a command replaces all of its default shortcuts,
including its vim key. The `gg` sequence, the keys after the leader, and each pane's own keys
(`o`, `]c`, `zo`, `v`, and the rest above) are fixed in this version. The pane motions reuse the
thread's commands, so rebinding `thread.scrollDown` also changes `j` in the sidebar and diff.

## Copy pull request references

With a PR open in the right panel or on the Pull requests page, use `mod+shift+c`
to copy its URL and `mod+shift+k` to copy its number with a `#` prefix.
Both shortcuts can be changed in Settings. Search for “Copy Link or Thread”
or “Copy Number”. They copy the selected PR and leave terminal input alone.
Without a PR, `mod+shift+c` copies the thread itself, which pastes into a
composer as a thread chip.

## Find in a diff

Click into a diff in the Diff panel or a pull request's Code tab, then press
`mod+f` to search every file in it, including folded files and unchanged lines
hidden between changes. Enter and `Shift+Enter` move between matches, and a
match in a folded file opens it. Escape closes the search. This shortcut is not
configurable. A very large uncommitted diff loads its files as you scroll, and
find only searches the files loaded so far.

## iPad

With a hardware keyboard, use `Cmd+1` through `Cmd+9` to open the first nine
displayed threads. The shortcuts follow the current list filters and order.
`Cmd+K` opens the command palette to search commands, projects, and threads.
Use the arrow keys and Return to choose a result, or `Cmd+1` through `Cmd+9` to
choose directly. Escape or `Cmd+K` closes the palette. Start a search with `>`
to show only actions.

In a new thread, `Cmd+Shift+H` moves the draft to the next machine.

In the composer, Return sends and `Shift+Return` inserts a new line. While a
turn is running, `Cmd+Return` sends with the other follow-up action. To make
Return insert a new line instead, change the Return key behavior in Settings →
Keyboard; `Cmd+Return` then sends.

## Android

With a hardware keyboard, the composer handles Return as on iPad, with `Ctrl` in
place of `Cmd`. The on-screen keyboard's Return always inserts a new line.

## Edit the configuration file

Keybindings live on the environment's machine, in
`~/.t3/userdata/keybindings.json` by default. You can edit this file directly.
It is a JSON array of rules:

```json
[
  { "key": "mod+g", "command": "terminal.toggle" },
  { "key": "mod+shift+g", "command": "terminal.new", "when": "terminalFocus" }
]
```

T3 Code creates the file with its defaults and adds new defaults on later startups.
New defaults do not replace commands you customized. If a new default overlaps one
of your shortcuts, [rule order](#precedence) decides which runs.
Invalid rules are ignored; if the file cannot be parsed, T3 Code uses defaults.

## Rule shape

Each rule requires a `key` shortcut and a `command` ID. An optional `when`
expression restricts when it runs.

Project scripts use `script.{id}.run`, such as `script.test.run`.

## Key syntax

Join modifiers and a key with `+`, such as `mod+shift+d` or `ctrl+l`.
`mod` means Command on macOS and Control elsewhere. Other modifiers are
`cmd` / `meta`, `ctrl` / `control`, `alt` / `option`, and `shift`.

## When conditions

Available context keys are `terminalFocus`, `terminalOpen`, `previewFocus`,
`previewOpen`, `rightPanelOpen`, `modelPickerOpen`, `usagePageOpen`, `composerFocus`,
`draftThreadRoute`, `turnRunning`, `editableFocus`, `vimNormal`, `isWeb`, `isDesktop`, and `isMac`.
In a thread, `rightPanelOpen` is true while its right panel is open; the default
`mod+t` uses it to open the panel's new-tab menu.
`draftThreadRoute` is true on a draft thread, including a restored draft, until it is first sent.
`editableFocus` is true while a text field, the composer, or another editor has
the keyboard. `vimNormal` is true in [vim mode](#vim-mode)'s NORMAL mode. `isMac` is true on macOS and iPadOS. `isWeb` is true in a browser tab. `isDesktop` is true in the
desktop app. Unknown keys evaluate to `false`.

`mod+1` through `mod+9` jump to the first nine threads, and to models while the
model picker is open. The thread jumps do not run while the model picker is open.
Those defaults use `isDesktop` so they do not steal the
browser's tab-switch shortcuts. Remove that condition in Settings if you want
the same jumps in a browser.

Combine keys with `!` for not, `&&` for and, `||` for or, and parentheses:

```json
{ "key": "mod+j", "command": "terminal.toggle", "when": "terminalOpen && !terminalFocus" }
```

## Find in the current thread

`chat.find` searches conversation messages and proposed plans in the active thread. Entering a
query searches the entire thread, including older messages. Thread search requires server support;
update an older server to enable it. Select **Retry** if a search fails. It defaults to
`mod+f` outside terminals and previews. Press **Enter** or **Shift+Enter** to move between matches,
and **Escape** to close find.

## Find on a browser page

`preview.find` (`mod+f` while a browser has focus) searches the open page in the desktop app. It
is also in the browser's **⋮** menu and the command palette. A page that handles `mod+f` itself,
such as a code editor, keeps its own find. Use the **⋮** menu to reach the browser's find there.
Streamed browser tabs and T3 Code in a web browser do not support it.

## Precedence

The last rule whose key and condition both match wins, even if it belongs to a
different command. Put a more specific rule after a general one when they share
a shortcut.

## Commands with special behavior

`thread.stop` interrupts the running turn in the focused thread. It has no default
shortcut; assign one in **Settings → Keybindings**.

`thread.regenerateTitle` generates a new title for the focused thread, like
**Regenerate title** in the thread menu. It has no default shortcut.

`plans.toggle` shows or hides the [Plans view](./plans.md) in the right panel. It has
no default shortcut.

`plans.open` opens the full-screen [Plans page](./plans.md#plans-page), with the
search, filters, and sort you used last. It has no default shortcut.

`issues.open` opens the Issues page and `projectBoards.open` opens the Project boards page
(see [Source control](./source-control.md#project-boards)). Neither has a default shortcut.

`thread.undo` (`mod+z` by default) reverses the actions shown in the notice at the
bottom of the sidebar, such as unpin, settle, snooze, archive, or discarding a
draft. Consecutive
actions of the same kind undo together. The notice remains available for five
seconds after the latest action. Right after an action, the shortcut works even
in a text field such as the composer. Once you type or press another key, the
field gets its own undo back. Terminals always keep their native shortcut.

`navigation.back` (`mod+[` by default) and `navigation.forward` (`mod+]`) move
through the pages you have visited, like a browser's back and forward buttons.

`chat.new` may ask you to choose a project when there is more than one.
`chat.newLocal` skips that chooser. Both use your
[new-thread defaults](./thread-sidebar.md#start-a-thread). `chat.newWithoutProject`
(`mod+alt+n`) starts a thread [without a project](./thread-sidebar.md#start-without-a-project).

## Reserved shortcuts

In the desktop app, `mod+w` closes the focused terminal or the active right-panel
tab. When nothing remains to close, it does nothing; it never closes the window. In a browser, `mod+w`
closes the browser tab; rebind `rightPanel.close` and `terminal.close` to an available
shortcut such as `alt+w`.

`mod+shift+t` reopens the last closed tab across the app, including files,
diffs, pull requests, browsers, and devices, in the order you closed them.
A browser opens in a fresh session without its old page history. Incognito tabs
can reopen until you reload or quit the app. This shortcut does not undo deleted work.
Browsers also use it to reopen browser tabs; choose another binding in Settings
if the browser takes it first.

Many defaults include `!terminalFocus` so they do not intercept terminal input.
Keep that condition when remapping them if you want the same behavior.

## Desktop quit shortcut

Use `Cmd+Q` on macOS or `Ctrl+Q` on Windows and Linux. In the default **Hold** mode,
hold for 1.2 seconds or press twice within 500 milliseconds. Holding requires
keyboard repeat; if repeat is disabled, use two presses or the application menu.

Change **Settings → General → Confirmations → Quit shortcut** to **Direct** for a
single press or **Double press** for two presses only. Choosing **Quit** from the
application menu always quits immediately.
