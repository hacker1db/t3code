# Releasing and installing the hacker1db fork

This fork (`hacker1db/t3code`) adds features public T3 Code lacks (for example
`t3 thread steer`/`stop`, `t3 thread send --mode`, `t3 project providers`) that the
Neovim and tmux integration depends on. This page covers how the fork is built,
released, installed, and kept in sync with upstream (`pingdotgg/t3code`).

## Channels

The desktop app builds as one of two identities. The build picks one with the
`T3CODE_FORK_CHANNEL` environment variable (read by
`scripts/build-desktop-artifact.ts`; identities live in
`packages/shared/src/forkIdentity.ts`):

|                   | `stable`                                         | `nightly` (default)               |
| ----------------- | ------------------------------------------------ | --------------------------------- |
| App name          | `T3 Code (hacker1db).app`                        | `T3 Code (Hacker1db Nightly).app` |
| Bundle id         | `dev.hacker1db.t3code`                           | `dev.hacker1db.t3code.nightly`    |
| T3 home           | `~/.t3` (public T3 Code's, used in place)        | `~/.t3-hacker1db-nightly`         |
| Electron userData | `~/Library/Application Support/t3code-hacker1db` | `…/t3code-hacker1db-nightly`      |
| URL scheme        | `t3code-hacker1db://`                            | `t3code-hacker1db://`             |
| Auto-update       | yes, from `hacker1db/t3code` releases only       | no (no feed)                      |
| Built by          | `.github/workflows/fork-release.yml`             | by hand                           |

```sh
# Stable (takes over ~/.t3):
T3CODE_FORK_CHANNEL=stable vp run dist:desktop:artifact --platform mac --target dmg --arch arm64
# Nightly (separate home, for testing):
vp run dist:desktop:artifact --platform mac --target dmg --arch arm64
```

The channel is stamped into the packaged app's `package.json`
(`t3codeForkChannel`); the app reads it at startup. Both channels register the
same URL scheme, so with both installed macOS sends provider sign-in callbacks
to whichever app it picked. Keep only the stable app installed day to day.

## Version scheme

Fork releases are `<upstream version>-h1db.<n>`, tagged `v<upstream>-h1db.<n>`:
`v0.1.10-h1db.1`, `v0.1.10-h1db.2`, then `v0.1.11-h1db.1` after syncing upstream
0.1.11.

- **Sorts correctly.** Semver compares the upstream base first, then the
  prerelease identifiers, so `0.1.10-h1db.2 > 0.1.10-h1db.1` and
  `0.1.11-h1db.1 > 0.1.10-h1db.9`. electron-updater (`semver.gt`) and Homebrew's
  version comparison both order them this way.
- **Never collides with upstream.** No upstream tag has an `-h1db.` suffix, and
  the fork never follows an upstream feed, so the fact that semver ranks
  `0.1.10-h1db.1` below upstream `0.1.10` never comes up.
- **Reads as stable.** The CLI and desktop treat only `-nightly.<date>.<n>` and
  `-preview.<date>.<n>` as other tracks, so `-h1db.<n>` is the stable track and
  no database "track switch" check triggers.
- **Always newer than the public app it replaces.** The fork's base is the
  upstream version it was synced from, which is at or past the installed public
  version.

The fork's GitHub Releases are published as normal (not pre-) releases and
marked latest. The stable app sets `allowPrerelease: false` and reads
`releases/latest` → `latest-mac.yml`, so the semver prerelease suffix does not
make it look for an `h1db-mac.yml` feed.

## One-time setup

### 1. Apple signing and notarization

You need a Developer ID Application certificate and an App Store Connect API
key. In the Apple Developer portal:

1. Register an App ID `dev.hacker1db.t3code` with the **Associated Domains**
   capability (the in-app browser's passkey entitlements need it).
2. Create a **Developer ID** provisioning profile for that App ID, and download it.
3. Export the Developer ID Application certificate and its private key as a
   `.p12` with a password.
4. Create an App Store Connect API key (role Developer), and note its key id and
   issuer id. Download the `.p8` file once.

### 2. GitHub secrets and variables on `hacker1db/t3code`

These are the names upstream's `release-desktop.yml` already reads, plus two
for the fork. Add them from 1Password; for example
`gh secret set CSC_LINK --repo hacker1db/t3code < <(op read 'op://…/cert.p12' | base64)`.

| Name                         | Kind               | Value                                                                               |
| ---------------------------- | ------------------ | ----------------------------------------------------------------------------------- |
| `CSC_LINK`                   | secret             | base64 of the Developer ID Application `.p12`                                       |
| `CSC_KEY_PASSWORD`           | secret             | the `.p12` password                                                                 |
| `APPLE_API_KEY`              | secret             | contents of `AuthKey_<id>.p8` (the PEM text, not a path)                            |
| `APPLE_API_KEY_ID`           | secret             | the API key id                                                                      |
| `APPLE_API_ISSUER`           | secret             | the API key issuer id                                                               |
| `MACOS_PROVISIONING_PROFILE` | secret             | base64 of the Developer ID provisioning profile for `dev.hacker1db.t3code`          |
| `APPLE_TEAM_ID`              | **variable**       | your 10-character Team ID (`gh variable set APPLE_TEAM_ID`)                         |
| `HOMEBREW_TAP_TOKEN`         | secret             | fine-grained PAT, repository `hacker1db/homebrew-tap`, **Contents: read and write** |
| `CLERK_PASSKEY_RP_DOMAINS`   | variable, optional | only to override the passkey RP domain derived from the public Clerk key            |

The six signing secrets and `APPLE_TEAM_ID` belong in the protected `release`
environment (step 4), not at repository level: only the two macOS jobs run in
it, and only after the owner approves a `v*-h1db.*` tag. Push them there with
`scripts/fork-signing-secrets.sh push --env release`, then delete the
repository-level copies with `scripts/fork-signing-secrets.sh
cleanup-repo-secrets`. `HOMEBREW_TAP_TOKEN` stays a repository secret.

The stable fork release fails, rather than shipping unsigned, when an Apple
signing secret is missing. If the five signing
secrets are set, `APPLE_TEAM_ID` and `MACOS_PROVISIONING_PROFILE` are required
too, or the build fails. Without `HOMEBREW_TAP_TOKEN` the release still
publishes and the tap job only warns.

### 3. Turn off upstream's workflows in the fork

Upstream's workflows expect pingdotgg's Blacksmith runners, secrets and
infrastructure (relay, mobile, AUR, Vercel, npm). `release.yml` is already
gated to `pingdotgg/t3code` and skips every job, but its 30-minute schedule
still creates runs. Disable them in the repository instead of editing them, so
upstream syncs never conflict there:

```sh
scripts/fork-disable-upstream-workflows.sh --dry-run
scripts/fork-disable-upstream-workflows.sh
```

It keeps `fork-release.yml`, `fork-sync-upstream.yml`, and `release-desktop.yml`
(which `fork-release.yml` calls). The only upstream workflow file the fork
edits is `release-desktop.yml`, which gained three optional inputs
(`fork_channel`, `timeout_minutes`, `signing_environment`) that default to
upstream's behavior.

### 4. Lock down the repository

```sh
scripts/fork-repo-settings.sh --dry-run
scripts/fork-repo-settings.sh --apply
```

It allows only GitHub-owned actions and the SHA-pinned external actions the
fork's workflows use, creates the `release` environment (owner approval, tags
`v*-h1db.*` only), restricts `refs/tags/v*` to repository admins, requires pull
requests on the default branch (no deletion or force push), and turns on
vulnerability alerts and private vulnerability reporting. Re-running a
release with **Run workflow** must pick the tag under "Use workflow from",
because the `release` environment refuses branch refs.

## Cutting a release

1. Bring upstream in (see [Syncing upstream](#syncing-upstream)) and make sure
   the integration branch (`feat/hacker1db-all`) passes `pnpm run typecheck`
   and `pnpm run lint`.
2. Pick the version: the upstream version in `apps/desktop/package.json`, plus
   `-h1db.<n>` where `<n>` counts up from 1 for each fork release on that base.
3. Tag the commit and push the tag:

   ```sh
   git tag -a v0.1.10-h1db.1 -m "T3 Code (hacker1db) 0.1.10-h1db.1" <commit>
   git push origin v0.1.10-h1db.1
   ```

`fork-release.yml` then:

1. checks the tag shape and finds the previous `v*-h1db.*` tag for release notes;
2. builds the JS bundle once, with the public T3 Connect ids from `.env.example`;
3. builds, through `release-desktop.yml` with `fork_channel: stable`:
   macOS arm64 and x64 DMG/zip (signed and notarized), Linux x64 and arm64
   AppImage/deb, and the `t3` CLI archives for darwin-arm64, linux-x64 and
   linux-arm64 (signed and notarized on macOS);
4. merges the two macOS updater manifests into `latest-mac.yml`, writes
   `SHA256SUMS`, and publishes one GitHub Release (latest) with every asset,
   the `latest-*.yml` feeds, blockmaps, and `install.sh`;
5. renders `packaging/homebrew/*.rb.in` with the release's checksums
   (`packaging/homebrew/render.sh`) and pushes `Casks/t3-code-hacker1db.rb` and
   `Formula/t3.rb` to `hacker1db/homebrew-tap`.

To rebuild an existing tag, run the workflow by hand (**Actions → Fork release →
Run workflow**) with that tag.

There is no Windows build and no darwin-x64 CLI (Node single executables do not
run on Intel Macs); the Intel Mac desktop app is built.

## Installing

```sh
brew tap hacker1db/tap
# Desktop app (macOS). Conflicts with the public `t3-code` cask.
brew install --cask hacker1db/tap/t3-code-hacker1db
# t3 CLI and server (macOS arm64, Linux x64/arm64), e.g. on the headless Linux server.
brew install hacker1db/tap/t3
```

Or install the CLI the way public T3 Code does, into
`~/.t3/runtime/versions/<version>/t3` with `~/.local/bin/t3` linked to it:

```sh
curl -fsSL https://github.com/hacker1db/t3code/releases/latest/download/install.sh | sh
```

On a Mac, prefer `install.sh`: it replaces the existing `~/.local/bin/t3` link
public T3 Code's installer made, and `t3 update` keeps it current from the
fork's releases. A Homebrew `t3` lands in `$(brew --prefix)/bin`, which a
leftover `~/.local/bin/t3` shadows on most PATHs; remove that link if you use
the formula. On the Linux server either works; `t3 service install` sets up the
boot service, which downloads its pinned runtime from the fork's releases.

## Migrating off public T3 Code

The stable app opens `~/.t3` in place: threads, projects, worktree paths,
attachments, settings, and the server database are used as they are, with no
import step.

1. **Quit public T3 Code.** If you run its background service, check it with
   `t3 service status`; the fork's CLI updates it in step 4. Public T3 Code and
   the fork never serve `~/.t3` at once: whichever server starts second finds
   `~/.t3/userdata/server-owner.sqlite` locked and refuses to start.
2. **Uninstall the public cask without zapping:** `brew uninstall --cask t3-code`.
   Do not pass `--zap`: a zap stanza may remove T3 Code's data, and `~/.t3` is
   what the fork opens.
3. **Install the fork:** `brew install --cask hacker1db/tap/t3-code-hacker1db`,
   then open **T3 Code (hacker1db)**.
4. **Install the fork's CLI:** run the `install.sh` line above (it relinks
   `~/.local/bin/t3`), then `t3 --version` should print `…-h1db.…`. With a
   background service, run `t3 update` once so the service moves to the fork.

On first launch:

- **Database backup.** Before the fork migrates a database written by an older
  build (public 0.1.9 is at migration 81; the fork is further along), the server
  copies `statev2.sqlite` and the settings files (`settings.json`,
  `desktop-settings.json`, `client-settings.json`, `keybindings.json`,
  `saved-environments.json`, `connection-catalog.json`) to
  `~/.t3/backups/pre-migration-<time>-m<from>-to-m<to>/`, and logs that path in
  the server log (`~/.t3/userdata/logs/`). The newest three backups are kept. A
  failed backup stops startup before anything migrates. Every later fork release
  that adds migrations takes another backup the same way.
- **Browser storage.** Server state lives in `~/.t3`, but the renderer keeps
  some UI state in Chromium Local Storage under Electron's userData. The stable
  app's userData (`t3code-hacker1db`) starts empty, so on its first launch it
  imports public T3 Code's Local Storage from
  `~/Library/Application Support/t3code-v2` (or the older V1 profile), the same
  way public V2 imported V1. Window bounds and desktop settings are already in
  `~/.t3/userdata/desktop-settings.json`. Cookies, IndexedDB and caches are not
  copied.
- **Keychain prompt.** Saved remote environments in `~/.t3/userdata` are
  encrypted with Electron `safeStorage`. The stable app keeps public T3 Code's
  Electron app name, so it asks to use the same "T3 Code Beta Safe Storage"
  Keychain item; choose **Always Allow**. If a saved environment still asks to
  pair again, pair it again.

### Rolling back

1. Quit the fork app, and stop the service if you run one (`t3 service stop`).
2. Restore the database from the newest backup:

   ```sh
   cd ~/.t3/userdata
   b="$(ls -d ~/.t3/backups/pre-migration-* | tail -n 1)"
   mkdir -p ~/.t3/rollback && mv statev2.sqlite statev2.sqlite-wal statev2.sqlite-shm ~/.t3/rollback/ 2>/dev/null
   cp "$b/statev2.sqlite" statev2.sqlite
   ```

   Copy back any settings file from `$b` you want as it was. Each backup's
   `README.txt` repeats these steps with its own paths.

3. `brew uninstall --cask t3-code-hacker1db && brew install --cask t3-code`, and
   reinstall public's CLI with `curl -fsSL https://t3.codes/install.sh | sh`.

Public T3 Code cannot open a database the fork has migrated past what it
knows, so restore the backup before opening it.

## How updates flow

- **Desktop app:** the stable app checks `hacker1db/t3code` releases
  (`releases/latest` → `latest-mac.yml` / `latest-linux*.yml`), downloads the
  zip or AppImage, and installs it on restart. The feed repository is fixed at
  build time to `hacker1db/t3code`; `T3CODE_DESKTOP_UPDATE_REPOSITORY` can point
  a test build at a sandbox repository but never at `pingdotgg/*`. The nightly
  update track is turned off in the stable app, since the fork publishes no
  nightly feed. `T3CODE_DISABLE_AUTO_UPDATE=1` turns updates off.
- **Homebrew:** the cask has `auto_updates true`, so `brew upgrade` leaves the
  app to its own updater (use `brew upgrade --greedy` to force it). The formula
  updates with `brew upgrade t3`.
- **CLI from `install.sh`:** `t3 update` reads `hacker1db/t3code` releases and
  installs the newest fork CLI archive (and updates the background service).
- **Remote hosts:** the desktop app updates a remote host's server from the
  fork's CLI archives. Hosts it installs through npm (`npx t3`) still get
  upstream's npm package, since the fork publishes none.

## Syncing upstream

- **Automatically:** `fork-sync-upstream.yml` runs daily (or by hand). When
  upstream's `main` has commits the fork's `main` lacks, it pushes upstream's
  `main` to `sync/upstream-main` and opens or updates a PR into `main`. Merge
  it with a merge commit or fast-forward, not a squash, so the next sync is a
  fast-forward again. The job pushes only with `GITHUB_TOKEN`, whose pushes start
  no workflows, so upstream code never runs here with the fork's secrets. When
  upstream changes anything under `.github`, the job stops instead; review the
  change, sync locally with `scripts/sync-upstream.sh`, and run
  `scripts/fork-disable-upstream-workflows.sh` for new workflows. For more
  isolation, move the signing secrets and `HOMEBREW_TAP_TOKEN` into a GitHub
  environment limited to `v*-h1db.*` tags.
- **Locally:** `scripts/sync-upstream.sh` fetches `upstream/main` (adding the
  `upstream` remote with pushes disabled if it is missing), fast-forwards local
  `main` (in place in its own worktree in a bare layout), and merges `main` into
  the current branch:

  ```sh
  cd ~/Developer/osc/t3code/feat-hacker1db-all
  scripts/sync-upstream.sh
  ```

  It refuses to run with uncommitted changes, and stops for you to resolve
  merge conflicts.

### Keeping fork changes easy to merge

Upstream merges stay quiet when fork work lives in files upstream does not
have. The terminal workflow ([Working from the terminal](user/command-line.md))
follows that: its commands live in fork-only files (`apps/server/src/cli/threadOps.ts`,
`projectNew.ts`, `tui.ts`), and upstream files only gain exports and one
registration line each (`binCli.ts`, `cli/thread.ts`, `cli/project.ts`). Do the
same for new fork features, and prefer adding to a fork file over editing an
upstream one. `git config rerere.enabled true` (already set here) replays
conflict resolutions you made once. Before a sync, preview conflicts without
touching a worktree:

```sh
git fetch --no-tags upstream main
git merge-tree --write-tree --name-only upstream/main HEAD
```

## Mobile app

The iOS and iPad app builds as the fork's own app when `T3CODE_FORK_MOBILE=1` is
set (read by `apps/mobile/app.config.ts`; without it, upstream's config is
unchanged). It installs beside public T3 Code's app and pairs directly with your
servers, for example a fleet host's Tailscale Serve URL from `t3 pair`.

| `APP_VARIANT`          | App name                      | Bundle id                             | URL scheme                    |
| ---------------------- | ----------------------------- | ------------------------------------- | ----------------------------- |
| `production` (default) | `T3 Code (hacker1db)`         | `dev.hacker1db.t3code.mobile`         | `t3code-hacker1db://`         |
| `preview`              | `T3 Code (hacker1db) Preview` | `dev.hacker1db.t3code.mobile.preview` | `t3code-hacker1db-preview://` |
| `development`          | `T3 Code (hacker1db) Dev`     | `dev.hacker1db.t3code.mobile.dev`     | `t3code-hacker1db-dev://`     |

Fork builds sign with `APPLE_TEAM_ID` (required for `production`, optional for
unsigned simulator builds of the other variants), drop the `app.t3.codes` and
Clerk associated domains and Apple sign-in, turn off Expo OTA updates (no EAS
project), and ignore any relay, Clerk, or OTLP values in `.env` files. With no
relay or Clerk the app hides T3 Connect and sign-in; pairing, threads, and
settings work as in upstream's self-hosted builds. The widget and share
extensions use `dev.hacker1db.t3code.mobile.widgets`/`.sharing` and the App
Group `group.dev.hacker1db.t3code.mobile`. Android is not built for the fork.

### TestFlight

`scripts/fork-mobile-testflight.sh` builds on this Mac without EAS: `expo
prebuild --clean`, `xcodebuild archive` with automatic signing, then
`-exportArchive` with `destination` `upload`. The marketing version is the
upstream part of the fork version (`0.1.13` for `0.1.13-h1db.2`); the build
number is `major*1000000 + minor*10000 + patch*100 + n` (`11302`). Rerunning for
a build App Store Connect already has exits without uploading.

One-time setup:

1. Create a Team App Store Connect API key (Users and Access → Integrations)
   with role **Admin**, or App Manager with access to certificates and
   cloud-managed distribution certificates, so automatic signing can register
   App IDs and sign for distribution. Download the `.p8` once.
2. Run `scripts/fork-mobile-testflight.sh --export-only` once. Its archive
   registers the App IDs (app, `.widgets`, `.sharing`), the App Group, and the
   capabilities through `-allowProvisioningUpdates`.
3. Create the app record in App Store Connect (Apps → New App), choosing bundle
   id `dev.hacker1db.t3code.mobile` and a free name such as
   `T3 Code (hacker1db)`. The public App Store Connect API can register bundle
   ids but cannot create app records, so this step stays manual (or
   `fastlane produce`, which signs in with your Apple ID instead of the key).
4. Run the script without `--export-only` to upload, then add yourself as an
   internal tester in TestFlight.

```sh
export APPLE_TEAM_ID=… ASC_KEY_PATH=~/keys/AuthKey_….p8 ASC_KEY_ID=… ASC_ISSUER_ID=…
git fetch --tags origin
scripts/fork-mobile-testflight.sh --dry-run
scripts/fork-mobile-testflight.sh                       # newest v*-h1db.* tag
scripts/fork-mobile-testflight.sh --version 0.1.13-h1db.2
```

## Headless checkout

To work on the server, web client, and CLI without the desktop and mobile
sources, strip a worktree to the headless profile. It is a sparse checkout, so history,
branches, and upstream merges are unchanged; a conflict in a left-out file still checks
that file out for you to resolve.

```sh
scripts/fork-headless.sh strip     # keep apps/server, apps/web, packages, and tooling
scripts/fork-headless.sh install   # dependencies, with the committed lockfile untouched
scripts/fork-headless.sh link      # `t3h`: this checkout's CLI on PATH, next to the installed `t3`
scripts/fork-headless.sh full      # back to everything
```
