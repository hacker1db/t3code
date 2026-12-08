# Installing Zerobit Code

`scripts/zerobit-install.sh` installs Zerobit Code, the hacker1db fork of T3 Code, on macOS or
Linux. It is a fresh install beside stock T3 Code, not a migration: it never reads or writes
stock T3 Code's `~/.t3`, its apps, its `t3` command, its service units, its Keychain item or its
hooks. Running it again repairs what is missing and changes nothing that is already correct.

```sh
scripts/zerobit-install.sh [install] [flags]   # install or repair (default)
scripts/zerobit-install.sh verify [--json]     # check this machine
scripts/zerobit-install.sh status [--json]     # one-screen summary
scripts/zerobit-install.sh uninstall [--yes]   # remove Zerobit's app, commands and service
```

Every command takes `--channel stable|nightly` (or `ZEROBIT_CHANNEL`; default stable). The
nightly is Zerobit Code Nightly, a separate install: `Zerobit Code Nightly.app`
(`dev.hacker1db.zerobitcode.nightly`), `zerobit-nightly` and `zb-nightly`, the data home
`…/Zerobit Code Nightly` (`zerobit-code-nightly` on Linux), port 4874, and the newest
`v<x.y.z>-nightly.<YYYYMMDD>.<n>` prerelease. It installs no background service, since
`zerobitd` is the stable install's, and `uninstall --channel nightly` never touches stable.

```sh
scripts/zerobit-install.sh install --channel nightly           # Nightly app and CLI on a Mac
scripts/zerobit-install.sh verify --channel nightly --no-service
```

Install flags: `--headless` (CLI and service only; implied on Linux), `--app-from <.app|.zip|.dmg>`,
`--cli-from <archive.tar.gz|folder>`, `--version <x.y.z>` (or a nightly version with
`--channel nightly`), `--no-service`, `--dry-run`,
`--json`, and `--allow-unsigned-app` for local test builds only.

## What it installs

| Piece        | Where                                                                                                 |
| ------------ | ----------------------------------------------------------------------------------------------------- |
| Data home    | `~/Library/Application Support/Zerobit Code` (macOS), `${XDG_DATA_HOME:-~/.local/share}/zerobit-code` |
| CLI runtime  | `<data home>/runtime/versions/<version>/`                                                             |
| Commands     | `~/.local/bin/zerobit` and `~/.local/bin/zb` (`ZEROBIT_INSTALL_BIN_DIR` moves them)                   |
| Service      | `~/Library/LaunchAgents/dev.hacker1db.zerobitd.plist` or `~/.config/systemd/user/zerobitd.service`    |
| Desktop app  | `/Applications/Zerobit Code.app` (`dev.hacker1db.zerobitcode`), macOS only                            |
| Default port | 4873 (stock T3 Code uses 3773)                                                                        |

The CLI comes from the release's `install.sh`, which checks the archive against the release's
`SHA256SUMS`. The app comes from the release's `Zerobit-Code-<version>-<arch>.zip`, checked
against `SHA256SUMS`, and is installed only if its bundle id is `dev.hacker1db.zerobitcode`, it
passes `codesign --verify --deep --strict`, its `TeamIdentifier` is `DYY5WB84FX`, and Gatekeeper
(`spctl -a -t exec`) accepts it. A runtime that does not report `zerobit v<x.y.z>` (for example
stock T3 Code's `t3`) is refused.

## Settings

Zerobit Code reads `ZEROBIT_*` variables (`ZEROBIT_HOME`, `ZEROBIT_PORT`, ...). Every process
entry point deletes inherited `T3CODE_*` variables first, since they are stock T3 Code's, so a
shell profile or terminal configured for stock T3 Code never changes Zerobit Code.

## Uninstalling

`uninstall` stops and removes the `zerobitd` service, the `zerobit` and `zb` commands when they
point into Zerobit's data home, and `Zerobit Code.app` when its bundle id is Zerobit's. It keeps
the data home; delete it yourself if you mean to. Homebrew installs remove with
`brew uninstall zerobit` and `brew uninstall --cask zerobit-code`.

## Fleet Manager

Exit codes: 0 pass, 1 verify failed, 2 usage, 3 refused, 4 a step failed.

```sh
scripts/zerobit-install.sh install --headless --json   # exit 0 = installed and verified
scripts/zerobit-install.sh verify --headless --json
```

## Coming from the old `fork-migrate.sh`

Earlier fork builds took over `~/.t3`. Zerobit Code starts with an empty data home of its own;
nothing is copied from `~/.t3`. If an earlier fork build is installed, remove it with its own
cask or app (`T3 Code (hacker1db).app`) before or after installing Zerobit Code; this script does
not touch it.
