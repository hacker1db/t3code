# Working from the terminal

You can run T3 Code with no app open and drive it from a shell or tmux: list
projects, start threads, watch what is running, steer or stop it, answer an
agent's questions, and settle finished threads. The desktop, web, and mobile
apps still work against the same server whenever you open them.

## Run the server without the app

```sh
t3 service install   # starts at login, keeps running with no window open
t3 service status    # health, port, and log location
```

Every `t3 project` and `t3 thread` command talks to the server that owns your
T3 home (`~/.t3` unless you pass `--base-dir`). That can be the background
service, a `t3 serve` in a terminal, or the desktop app.

To use the desktop app too, open it while the service runs. It sees the
service owns the T3 home and offers **Connect**, which pairs the app with the
service instead of starting a second server. Everything you do in the app and
in the terminal then lands in the same threads. To give the app its own server
back, stop the service (`t3 service uninstall`) and turn **Local environment**
on in Settings > Environments.

To reach the same server from other devices, see [Remote access](./remote-access.md)
(`t3 up`, Tailscale, or T3 Connect).

## Projects

```sh
t3 project list
t3 project new "Scratch idea"                # new git repo with a README and first commit
t3 project new "API" --path ~/src/api        # register (and create) a folder
t3 project clone owner/name ~/src/name       # clone, then add as a project
t3 project add ~/src/existing                # register an existing folder
t3 project rename . "API service"
t3 project scripts .                         # saved scripts
t3 project set . --auto-pull true --env-mode worktree
t3 project set . --default-provider claudeAgent --default-model claude-opus-5-5 --option effort=high
t3 project set . --pinned true               # or --archived true
t3 project providers . --deny codex          # which provider instances may run here
t3 project remove . [--force]
```

A bare repository or a worktree container folder (for example a Worktrunk
layout with `.bare` and one folder per branch) works as a project root; threads
run in the worktree you point them at.

## Threads

```sh
t3 thread list                     # this folder's project
t3 thread list --all --running     # everything with work in flight, every project
t3 thread list --all --active      # every thread that is not settled
t3 thread start . "Fix the flaky test" [--worktree main]
t3 thread show <id>
t3 thread steer <id> "use the existing helper"   # into the running turn
t3 thread send <id> "next, update the docs"      # queued as the next turn
t3 thread stop <id>
t3 thread wait <id>                              # wait for the latest run, print its reply
t3 thread search "flaky test" [--project .]
t3 thread rename <id> "New title"                # or --generate
t3 thread config <id>                            # provider, model, options, modes
t3 thread config <id> --provider <instance> --model <slug> --option effort=high
t3 thread fork <id> [--title "Try another way"]  # prints the new thread id
t3 thread branches <id> [--worktrees]            # branches and their worktrees
t3 thread prs <id>                               # linked pull requests
```

When `list` shows a thread as `waiting`, the agent asked you something:

```sh
t3 thread questions <id>
t3 thread answer <id>                 # asks each question; type an option number or your own answer
t3 thread answer <id> --answer q1=2   # scripted
```

Permission approvals are not answered from the terminal; open the thread in an
app for those.

Settle threads you are done with, so the active list only shows open work:

```sh
t3 thread settle <id> [<id>…]
t3 thread settle --done --all --dry-run   # preview: every unsettled thread with nothing in flight
t3 thread settle --done --all
t3 thread unsettle <id>
t3 thread archive <id>     # and unarchive
t3 thread pin <id>         # and unpin
t3 thread snooze <id> --until 2h   # 30m, 1d, 1w, or an ISO date-time; unsnooze wakes it
t3 thread mark-unread <id>
t3 thread list --settled   # or --active, --snoozed, --running, --status <s>
```

A running thread you settle settles when its turn ends. Add `--json` to any of
these for script-friendly output.

## Interactive view

`t3 tui` opens a full-screen list of threads across every project, running
work first, refreshing every few seconds.

| Key       | Action                                    |
| --------- | ----------------------------------------- |
| `j` / `k` | Move                                      |
| Enter     | Read the latest messages                  |
| `m`       | Steer the running turn                    |
| `i`       | Send a message as the next turn           |
| `n`       | Start a thread in the shown project       |
| `x`       | Stop                                      |
| `a`       | Answer the thread's questions             |
| `s` / `S` | Settle / unsettle                         |
| `A`       | Archive                                   |
| `P`       | Pin or unpin                              |
| `t`       | Switch between active and settled threads |
| `p`       | Switch between this project and all       |
| `q`       | Quit                                      |

`t3 tui --project <id-or-path>` starts scoped to one project.
