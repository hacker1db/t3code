# Migrating from upstream T3 Code to the fork

`scripts/fork-migrate.sh` moves a macOS or Linux machine from upstream T3 Code
(`T3 Code (Beta)` or `T3 Code (Nightly)`) to the fork's stable channel,
`T3 Code (hacker1db)`. It is idempotent (a second run prints `already migrated`)
and reversible (`rollback` restores the backup it took).

The fork's stable channel opens upstream's `~/.t3` in place (see
[fork-release.md](fork-release.md#channels)), so no data is copied into a new home.
The migration swaps the app, the `t3` CLI, and the background service around the
same data. The fork's nightly channel (`~/.t3-hacker1db-nightly`) is not touched.

## Commands

```sh
scripts/fork-migrate.sh plan [--json]            # default; read-only. Same as --dry-run
scripts/fork-migrate.sh migrate [flags]
scripts/fork-migrate.sh verify [--headless] [--no-service] [--json]
scripts/fork-migrate.sh status [--json]
scripts/fork-migrate.sh rollback [<backup-dir>] [--yes] [--dry-run]
```

| `migrate` flag         | Effect                                                                                |
| ---------------------- | ------------------------------------------------------------------------------------- |
| `--headless`           | Service and CLI only, no desktop app. Always on for Linux.                            |
| `--app-from <path>`    | Fork app to install: `.app`, `.zip`, or `.dmg`. Default: the release's `.zip`.        |
| `--cli-version <v>`    | Fork release to install (`<upstream>-h1db.<n>`). Default: latest stable fork release. |
| `--cli-from <path>`    | Install the CLI from a local release archive (`.tar.gz`) or folder (testing).         |
| `--allow-unsigned-app` | Test builds only: install an app that fails the signature check below.                |
| `--no-service`         | Do not install the background service.                                                |
| `--yes`                | Do not prompt. Required without a terminal, and to quit running upstream apps.        |
| `--dry-run`            | Print the plan and change nothing.                                                    |
| `--json`               | Print a JSON summary on stdout (human output goes to stderr).                         |

Before installing the app (downloaded or `--app-from`), migrate requires
`codesign --verify --deep --strict` to pass, the signature's `TeamIdentifier` to be
the fork's Apple team (`DYY5WB84FX`, override with `T3_MIGRATE_TEAM_ID`), and
`spctl -a -t exec` to accept it (a notarized Developer ID build). A downloaded zip
must also match the release's `SHA256SUMS`.

Exit codes: `0` done or already migrated, `1` verify failed, `2` usage error,
`3` refused (no `--yes`, bare version, running inside upstream T3), `4` a step failed.

## What `migrate` does

1. **Preflight.** Stops with `already migrated` when every T3-owned `t3` runs a fork
   version, the active runtime is a fork version, no upstream app or Homebrew
   package is left, and the service runs. It refuses any CLI that reports a bare
   upstream version (for example `0.1.13`), because it would collide with upstream's
   `runtime/versions/0.1.13`. It also refuses to run inside upstream T3 Code (an
   agent thread or the service), because step 3 would kill it.
2. **Backup** to `~/.t3-migration-backups/<UTC timestamp>/` (mode 0700), then the
   fork CLI is downloaded into `~/.t3/runtime/versions/<version>`. Nothing upstream
   uses has changed at this point.
3. **Stop** the service (`launchctl bootout` or `systemctl --user stop`), and quit
   running upstream apps (AppleScript `quit`; SIGTERM, then SIGKILL, after 30 s).
4. **Remove upstream.** App bundles move into the backup, not to the Trash.
   Homebrew casks or formulae (`t3-code`) are uninstalled without `--zap`. A zap
   would delete `t3code-v2`, which the fork imports Local Storage from.
5. **Point `t3` at the fork.** Every `t3` in `~/.local/bin`, `~/.t3/bin`,
   `/opt/homebrew/bin`, and `/usr/local/bin` that runs a runtime in `~/.t3` is
   rewritten to run the fork. Links to `~/.t3/bin/t3` are kept, because that
   launcher is rewritten. A `t3` from somewhere else (npm, a copied binary) is
   left alone and reported.
6. **Install the service** with `t3 service install`. It passes `--allow-downgrade`
   when the previous runtime was upstream, because `0.1.13-h1db.1` sorts below
   `0.1.13`. On Linux, lingering is enabled first if it is off.
7. **Install the desktop app** (not `--headless`) into `/Applications`, after a
   check that its bundle id is `dev.hacker1db.t3code`.
8. **Verify** and print PASS or FAIL for each check: the CLI version contains `h1db`,
   the first `t3` on PATH is the fork, the service runs, the server in
   `~/.t3/userdata/server-runtime.json` is the fork, and `/.well-known/t3/environment`
   and `/.well-known/oauth-protected-resource/mcp` answer 200 on its origin. Project
   and thread row counts in the databases must be at least what the backup holds.

If a run stops part-way, run it again. It resumes against the first backup, so
that backup still holds the upstream state.

## Backup layout

```text
~/.t3-migration-backups/20261128T120000Z/
  manifest.json            what, where, versions, sha256 of the databases, service.env, service-state.json
  db-counts.txt            project and thread rows at backup time
  excluded.tsv             skipped paths and their sizes
  actions.tsv              what migrate changed; rollback reads it
  links.tsv, bins/         every t3 command before the migration (symlink target or file copy)
  t3home/                  ~/.t3 without worktrees/ scratch/ caches/ runtime/versions/
  electron/                t3code-v2, T3 Code (Alpha), t3code, t3code-hacker1db (Electron userData)
  service/                 com.t3tools.t3code.service.plist or t3code.service
  apps/                    upstream app bundles moved out of /Applications
```

Databases are copied with `sqlite3 VACUUM INTO`, which reads one consistent
snapshot while the server writes. Without `sqlite3`, the files are copied after the
server stops. Other files are APFS clones on macOS (`cp -c`) and reflinks where
Linux supports them, so a large `~/.t3` costs little space. `service.env` and
`userdata/secrets` keep their modes. The script copies these files but never
prints them.

Backups are sensitive: they hold the server's secrets, `service.env`, provider
credentials and every thread's history. Keep them only as long as you may roll
back, then delete them (`rm -rf ~/.t3-migration-backups/<ts>`), and do not sync or
share the folder.

## Rollback

```sh
scripts/fork-migrate.sh rollback --yes                     # latest backup
scripts/fork-migrate.sh rollback ~/.t3-migration-backups/<ts> --yes
```

Rollback runs `t3 service uninstall` with the fork CLI, quits the fork app, and
moves it into `<backup>/fork-apps/`. It then restores `t3home/` over `~/.t3`,
puts every `t3` command and the upstream apps back, and restores and loads the
upstream service if there was one. Before it overwrites the databases, it copies
them to `<backup>/pre-rollback-<ts>/`. Anything written while on the fork is kept
there and not in the restored home. The fork runtime in `runtime/versions/` is
left in place. Homebrew no longer tracks an uninstalled cask; the script prints the
`brew install --cask --force` command to adopt the restored app again. A second
`rollback` prints `already rolled back`.

## Fleet hosts (headless)

Fleet hosts run only the service:

```sh
scripts/fork-migrate.sh plan --json                        # inspect
scripts/fork-migrate.sh migrate --headless --yes --json    # migrate; exit 0 = PASS
scripts/fork-migrate.sh verify --headless --json           # check later
```

Run it over SSH as the user that owns `~/.t3`, not from a T3 Code thread on the
same host: stopping the service would end the session that runs the script.

## This Mac (desktop)

Run it from Terminal.app or iTerm, not from a T3 Code thread. Quitting
`T3 Code (Beta)` ends every agent session inside it, and the script refuses to run
inside it:

```sh
scripts/fork-migrate.sh plan
scripts/fork-migrate.sh migrate --yes            # or --app-from ~/Downloads/T3-Code-hacker1db-<v>-arm64.zip
open "/Applications/T3 Code (hacker1db).app"
```

Add `--no-service` to let the app start its own server, as upstream does when no
service is installed.

## Testing

Every path can be overridden, so the whole flow can run against a fake home:
`HOME`, `T3CODE_HOME`, `APPS_DIR`, `LAUNCH_AGENTS_DIR`, `SYSTEMD_USER_DIR`,
`APP_SUPPORT_DIR`, `T3_MIGRATION_BACKUP_ROOT`, `T3_BIN_DIRS` (colon-separated),
`T3_INSTALL_SH`, `T3_MIGRATE_OS` (`darwin` or `linux`), and
`T3_MIGRATE_VERIFY_TIMEOUT`. `T3_MIGRATE_CODESIGN` and `T3_MIGRATE_SPCTL` replace
`codesign` and `spctl` for the signature check (or pass `--allow-unsigned-app`). Put stubs for `launchctl`, `osascript`, `brew`,
`systemctl`, and `loginctl` first on `PATH`. `T3CODE_RELEASE_BASE_URL` reaches
`install.sh`, so a local HTTP mirror can serve the release.
