# Lua configuration (init.lua)

Zerobit Code can read its settings from a Lua file, `~/.config/zerobit-code/init.lua`, the way Neovim reads `init.lua`. Without that file nothing changes: settings come from the JSON files in the data directory, exactly as before.

## Where the files live

| File                                | What it is                                                                      |
| ----------------------------------- | ------------------------------------------------------------------------------- |
| `~/.config/zerobit-code/init.lua`   | Your config. Returns a table. Safe to keep in dotfiles.                         |
| `~/.config/zerobit-code/lua/`       | Modules for `require("name")` (`lua/name.lua` or `lua/name/init.lua`).          |
| `<data dir>/userdata/overrides.lua` | Changes you make in the app to settings that init.lua sets. Written by the app. |
| `<data dir>/types/zerobit.d.lua`    | LuaLS annotations from `zerobit config types`.                                  |

`ZEROBIT_CONFIG` (or `--config` on `zerobit config`) points at another directory or `.lua` file. `$XDG_CONFIG_HOME` moves the default. The app never writes into the config directory, so a symlinked dotfiles checkout stays clean.

## Example

```lua
---@type zerobit.Config
local config = {
  theme = "dark-night",
  appearance = "dark",
  themes = {
    ["dark-night"] = require("themes.dark-night"),
  },
  client = {
    composerVimMode = true,
    diffLayout = "stacked",
    titleBarNowPlaying = zerobit.os == "macos",
  },
  server = {
    worktreeManager = "worktrunk",
    newWorktreesStartFromOrigin = zerobit.lock(true),
    enableAgentDeviceAccess = zerobit.os == "macos",
  },
  providers = require("providers"),
  keybindings = {
    mode = "merge",
    rules = {
      { key = "mod+o", command = "editor.openFavorite" },
    },
    unbind = {
      { command = "chat.newLocal" },
    },
  },
}

local host_module = zerobit.config_dir .. "/lua/hosts/" .. zerobit.host .. ".lua"
if zerobit.is_file(host_module) then
  config = zerobit.merge(config, require("hosts." .. zerobit.host))
end

return config
```

Keys use the same camelCase names as the app's settings. Any setting the app knows is valid here, including ones added in later releases; `zerobit config types` regenerates completions for them.

## Sections

| Section       | Applies to                                                                                       |
| ------------- | ------------------------------------------------------------------------------------------------ |
| `server`      | Server settings (what `settings.json` holds).                                                    |
| `providers`   | Provider instances by id. The app cannot edit or remove an instance init.lua defines.            |
| `client`      | Client preferences. Applied by the desktop app.                                                  |
| `keybindings` | A list of rules, or `{ mode = "merge" \| "replace", rules = {...}, unbind = {...} }`.            |
| `theme`       | The environment theme id (built in or from `themes`).                                            |
| `appearance`  | `"dark"`, `"light"` or `"system"`.                                                               |
| `themes`      | Theme definitions by id, in the same shape as a theme JSON file. They win over published themes. |
| `editor`      | `{ default = "...", fallback = {...} }`. Validated; not applied yet.                             |
| `projects`    | Project overrides keyed by path or glob. Validated; not applied yet.                             |
| `desktop`     | Desktop app preferences. Validated; not applied yet.                                             |
| `meta`        | `{ uiWrites = "readonly" }` locks every section against changes from the app.                    |

An unknown section or key is an error, so a typo such as `fontSzieCode` is reported instead of ignored.

## The `zerobit` global

| Field or function                                          | Returns                                                                 |
| ---------------------------------------------------------- | ----------------------------------------------------------------------- |
| `zerobit.host`, `zerobit.hostname`                         | Short lowercased host name (`davids-mbp`), full host name.              |
| `zerobit.os`, `zerobit.arch`, `zerobit.channel`            | `"macos"`, `"linux"` or `"windows"`; CPU architecture; release channel. |
| `zerobit.home`, `zerobit.config_dir`, `zerobit.data_dir`   | Directories.                                                            |
| `zerobit.env(name)`                                        | An environment variable, or `nil`.                                      |
| `zerobit.expand_path(p)`                                   | `p` with a leading `~/` expanded.                                       |
| `zerobit.path_exists(p)`, `is_file(p)`, `is_executable(p)` | Read-only checks.                                                       |
| `zerobit.which(cmd)`                                       | The command's path on `PATH`, or `nil`.                                 |
| `zerobit.glob(pattern)`                                    | Matching paths (`*` and `?` within a segment), at most 256.             |
| `zerobit.merge(a, b, ...)`                                 | Deep merge; later tables win, lists are replaced.                       |
| `zerobit.lock(value)`                                      | The same value, marked so the app cannot change it.                     |
| `zerobit.secret(provider, reference)`                      | A secret reference, so no secret is written in the file.                |

`zb` is an alias. The file runs in a sandbox: no `io`, `os.execute`, `debug`, `load`, `dofile` or `package`; `require` only finds modules inside the config directory; a runaway loop stops after two million instructions.

## Precedence

From lowest to highest:

1. Built-in defaults
2. The repository's `t3.json` (project keys)
3. `settings.json` and the other JSON files
4. `init.lua`
5. `overrides.lua` (your changes in the app)
6. Command-line flags and environment variables (startup options)
7. An administrator's managed policy

## Changing settings in the app

A setting init.lua does not set is saved to the JSON files as usual. A setting init.lua sets is saved to `overrides.lua`, and its row in Settings shows **Overrides init.lua** with Reset and Open in editor. Rows init.lua sets show **init.lua**; rows under `zerobit.lock()` show **Locked by init.lua** and cannot be changed in the app.

When you later edit that setting in init.lua, the app drops its override, so the newest edit wins. `zerobit config diff` lists overrides, `zerobit config promote --to lua/promoted.lua` moves them into a module, and `zerobit config reset-overrides --all` clears them.

Secrets set in init.lua never leave the server: Settings receives only where each value comes from.

## Live reload and errors

Saving init.lua or any module it requires reloads the config within a fraction of a second. If the new version has an error, the previous one stays in effect and Settings shows a banner with the file, line and message. `zerobit config check` reports the same errors in the terminal.

## Commands

```sh
zerobit config path          # where everything is
zerobit config check         # evaluate and validate (--strict fails on warnings)
zerobit config edit [section]
zerobit config dump [--json] [--user|--overrides] [--section client]
zerobit config diff
zerobit config promote [--keys server.x,client.y] [--to lua/promoted.lua]
zerobit config reset-overrides --key client.diffLayout | --all
zerobit config types [--init-luarc]
zerobit config migrate [--from-dotfiles <dir>] [--from-t3] [--out <dir>] [--write]
```

Output hides values under secret-looking keys. `migrate` prints a plan until you pass `--write`; it checks the generated config first and never changes or deletes the JSON files it reads.
