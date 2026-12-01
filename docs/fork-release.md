# Releasing and installing Zerobit Code

Zerobit Code is the hacker1db fork of T3 Code (`hacker1db/t3code`, upstream
`pingdotgg/t3code`, MIT). It adds features T3 Code lacks (for example
`zerobit thread steer`/`stop`, `zerobit thread send --mode`, `zerobit project providers`) and
installs and runs fully beside stock T3 Code. This page covers how it is built, released,
installed, and kept in sync with upstream.

## Identity

Every value that must differ from stock T3 Code lives in `packages/brand/src/index.ts`; upstream
code reads it through that one layer (and `@t3tools/shared/forkIdentity` for the desktop). The
build picks a channel with `T3CODE_FORK_CHANNEL` (default `stable`):

|                   | `stable` (default)                            | `nightly`                             | stock T3 Code                                   |
| ----------------- | --------------------------------------------- | ------------------------------------- | ----------------------------------------------- |
| App name          | `Zerobit Code.app`                            | `Zerobit Code Nightly.app`            | `T3 Code (Beta).app`                            |
| Bundle id         | `dev.hacker1db.zerobitcode`                   | `dev.hacker1db.zerobitcode.nightly`   | `com.t3tools.t3code`                            |
| Data home (macOS) | `~/Library/Application Support/Zerobit Code`  | `…/Zerobit Code Nightly`              | `~/.t3`                                         |
| Data home (Linux) | `~/.local/share/zerobit-code`                 | `~/.local/share/zerobit-code-nightly` | `~/.t3`                                         |
| Electron userData | `zerobit-code`                                | `zerobit-code-nightly`                | `t3code-v2`                                     |
| Keychain item     | `Zerobit Code Safe Storage`                   | `Zerobit Code Nightly Safe Storage`   | `T3 Code Beta Safe Storage`                     |
| Default port      | 4873                                          | 4874                                  | 3773                                            |
| URL scheme        | `zerobit://`                                  | `zerobit-nightly://`                  | `t3code://`                                     |
| Commands          | `zerobit`, `zb`                               | (desktop shim only)                   | `t3`                                            |
| Service           | `dev.hacker1db.zerobitd` / `zerobitd.service` |                                       | `com.t3tools.t3code.service` / `t3code.service` |
| Auto-update       | yes, from `hacker1db/t3code` releases only    | no (no feed)                          |                                                 |

Development runs use `zerobit-code-dev`, `zerobit-dev://` and the `Zerobit Code Dev` Keychain
item. Users configure Zerobit Code with `ZEROBIT_*` variables; every entry point deletes
inherited `T3CODE_*` values (stock T3 Code's) and maps `ZEROBIT_X` to the internal `T3CODE_X`.
Release builds carry no T3 Connect, relay or Clerk config (`ZEROBIT_T3_CLOUD=1` opts a local
build back in), and analytics are off by default. `NOTICE` and the About panel credit T3 Code.

```sh
# Stable (the default):
vp run dist:desktop:artifact --platform mac --target dmg --arch arm64
# Nightly, for testing:
T3CODE_FORK_CHANNEL=nightly vp run dist:desktop:artifact --platform mac --target dmg --arch arm64
```

`scripts/brand-check.sh` fails on stock identity strings outside `packages/brand` (allowlist:
`scripts/brand-check.allowlist`), and in `--built <app>` mode checks a packaged app, the
rendered service units, the resolved defaults and `zerobit --help`. `fork-release.yml` runs it
in its preflight. `scripts/zerobit-side-by-side-check.sh` runs a stock-compatible server and a
Zerobit server in temporary homes and proves they share nothing.

## Version scheme

Releases are plain semver, tagged `v<x.y.z>`: `v0.1.0`, `v0.1.1`, `v0.2.0`. The version is
Zerobit's own; the upstream T3 Code version a release builds on goes in its release notes.
Zerobit never follows an upstream feed, so the two version lines never meet.

## Cutting a release

1. Bring upstream in (see [Syncing upstream](#syncing-upstream)) and make sure the integration
   branch (`feat/hacker1db-all`) passes `pnpm run typecheck`, `pnpm run lint` and
   `scripts/brand-check.sh`.
2. Tag the commit with the next plain semver version and push the tag:

   ```sh
   git tag -a v0.1.0 -m "Zerobit Code 0.1.0" <commit>
   git push origin v0.1.0
   ```

`fork-release.yml` then:

1. checks the tag shape (`^[0-9]+.[0-9]+.[0-9]+$`), runs the brand check, and finds the
   previous plain semver tag for release notes;
2. builds the JS bundle once, without T3 Connect config;
3. builds, through `release-desktop.yml` with `fork_channel: stable`: macOS arm64 and x64
   DMG/zip (signed and notarized), Linux x64 and arm64 AppImage/deb, and the CLI archives for
   darwin-arm64, linux-x64 and linux-arm64;
4. merges the two macOS updater manifests into `latest-mac.yml`, writes `SHA256SUMS`, and
   publishes one GitHub Release (latest), "Zerobit Code v<x.y.z>", with every asset, the
   `latest-*.yml` feeds, blockmaps, and `install.sh`;
5. renders `packaging/homebrew/*.rb.in` (`packaging/homebrew/render.sh`) and pushes
   `Casks/zerobit-code.rb` and `Formula/zerobit.rb` to `hacker1db/homebrew-tap`.

To rebuild an existing tag, run the workflow by hand (**Actions → Fork release → Run
workflow**) from that tag.

There is no Windows build and no darwin-x64 CLI (Node single executables do not run on Intel
Macs); the Intel Mac desktop app is built.

## Installing

```sh
brew tap hacker1db/tap
brew install --cask hacker1db/tap/zerobit-code   # desktop app (macOS), beside t3-code
brew install hacker1db/tap/zerobit               # zerobit and zb (macOS arm64, Linux)
```

Or `curl -fsSL https://github.com/hacker1db/t3code/releases/latest/download/install.sh | sh`
for the CLI alone, or `scripts/zerobit-install.sh` for the CLI, service and app with signature
checks (see [zerobit-install.md](zerobit-install.md)). None of them touch stock T3 Code.

## How updates flow

- **Desktop app:** the stable app checks `hacker1db/t3code` releases (`releases/latest` →
  `latest-mac.yml` / `latest-linux*.yml`). The feed repository comes from `packages/brand`;
  `T3CODE_DESKTOP_UPDATE_REPOSITORY` can point a test build at a sandbox repository but never
  at `pingdotgg/*`. The nightly update track is off in the stable app.
- **Homebrew:** the cask has `auto_updates true`; the formula updates with `brew upgrade zerobit`.
- **CLI from `install.sh`:** `zerobit update` reads `hacker1db/t3code` releases and installs the
  newest CLI archive (and updates the background service).
- **Remote hosts:** the SSH launcher installs the Zerobit runtime into the remote's Zerobit data
  home, never its `~/.t3`.

## One-time setup

### 1. Apple signing and notarization

You need a Developer ID Application certificate and an App Store Connect API
key. In the Apple Developer portal:

1. Register an App ID `dev.hacker1db.zerobitcode` with the **Associated Domains**
   capability (the in-app browser's passkey entitlements need it). For a nightly
   build, also `dev.hacker1db.zerobitcode.nightly`.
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
| `MACOS_PROVISIONING_PROFILE` | secret             | base64 of the Developer ID provisioning profile for `dev.hacker1db.zerobitcode`     |
| `APPLE_TEAM_ID`              | **variable**       | your 10-character Team ID (`gh variable set APPLE_TEAM_ID`)                         |
| `HOMEBREW_TAP_TOKEN`         | secret             | fine-grained PAT, repository `hacker1db/homebrew-tap`, **Contents: read and write** |
| `CLERK_PASSKEY_RP_DOMAINS`   | variable, optional | domains the signed app claims for passkeys; without it the app claims none          |

The six signing secrets and `APPLE_TEAM_ID` belong in the protected `release`
environment (step 4), not at repository level: only the two macOS jobs run in
it, and only after the owner approves a plain semver `v*` tag. Push them there with
`scripts/fork-signing-secrets.sh push --env release`, then delete the
repository-level copies with `scripts/fork-signing-secrets.sh
cleanup-repo-secrets`. `HOMEBREW_TAP_TOKEN` stays a repository secret.

The stable release fails, rather than shipping unsigned, when an Apple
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
`v*` only), restricts `refs/tags/v*` to repository admins, requires pull
requests on the default branch (no deletion or force push), and turns on
vulnerability alerts and private vulnerability reporting. Re-running a
release with **Run workflow** must pick the tag under "Use workflow from",
because the `release` environment refuses branch refs.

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
  isolation, move `HOMEBREW_TAP_TOKEN` into the `release` environment too.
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

The iOS and iPad app builds as Zerobit Code when `ZEROBIT_MOBILE=1` is set (read by
`apps/mobile/app.config.ts`; `T3CODE_FORK_MOBILE=1` still works; without either, upstream's config
is unchanged). It installs beside stock T3 Code's app and pairs directly with Zerobit servers.

| `APP_VARIANT`          | App name               | Bundle id                                  | URL scheme           |
| ---------------------- | ---------------------- | ------------------------------------------ | -------------------- |
| `production` (default) | `Zerobit Code`         | `dev.hacker1db.zerobitcode.mobile`         | `zerobit://`         |
| `preview`              | `Zerobit Code Preview` | `dev.hacker1db.zerobitcode.mobile.preview` | `zerobit-preview://` |
| `development`          | `Zerobit Code Dev`     | `dev.hacker1db.zerobitcode.mobile.dev`     | `zerobit-dev://`     |

The widget and share extensions use `<bundle id>.widgets`/`.sharing` and the App Group
`group.<bundle id>`. Builds sign with `APPLE_TEAM_ID`, drop T3's associated domains, Apple
sign-in and OTA updates, and ignore relay, Clerk and OTLP values. Android is not built.

`scripts/zerobit-mobile-testflight.sh` builds on this Mac without EAS (`expo prebuild --clean`,
`xcodebuild archive` with automatic signing, `-exportArchive` with `destination` `upload`).
CFBundleShortVersionString is the release version; CFBundleVersion is
`major*1000000 + minor*1000 + patch` (`2003` for `0.2.3`). Rerunning for a build App Store
Connect already has exits without uploading.

```sh
export APPLE_TEAM_ID=… ASC_KEY_PATH=~/keys/AuthKey_….p8 ASC_KEY_ID=… ASC_ISSUER_ID=…
scripts/zerobit-mobile-testflight.sh --dry-run
scripts/zerobit-mobile-testflight.sh                  # newest plain semver tag
scripts/zerobit-mobile-testflight.sh --version 0.1.0
```

The App IDs (app, `.widgets`, `.sharing`, each variant), the App Group and the App Store
Connect app record for `dev.hacker1db.zerobitcode.mobile` must exist before the first upload.

## Headless checkout

To work on the server, web client, and CLI without the desktop and mobile
sources, strip a worktree to the headless profile. It is a sparse checkout, so history,
branches, and upstream merges are unchanged; a conflict in a left-out file still checks
that file out for you to resolve.

```sh
scripts/fork-headless.sh strip     # keep apps/server, apps/web, packages, and tooling
scripts/fork-headless.sh install   # dependencies, with the committed lockfile untouched
scripts/fork-headless.sh link      # `t3h`: this checkout's CLI on PATH, next to the installed `zerobit`
scripts/fork-headless.sh full      # back to everything
```
