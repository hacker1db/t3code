#!/usr/bin/env bash
# Installs Zerobit Code (the hacker1db fork of T3 Code) on macOS or Linux, beside stock T3 Code.
# Idempotent: running it again repairs what is missing and changes nothing that is correct.
#
#   scripts/zerobit-install.sh [install] [flags]    install or repair (the default)
#   scripts/zerobit-install.sh verify [--json]      check this machine's install
#   scripts/zerobit-install.sh status [--json]      one-screen summary
#   scripts/zerobit-install.sh uninstall [--yes]    remove Zerobit's app, commands and service
#
# every command:
#   --channel <name>        stable (default) or nightly; also ZEROBIT_CHANNEL. Nightly is Zerobit Code
#                           Nightly, a separate install: "Zerobit Code Nightly.app"
#                           (dev.hacker1db.zerobitcode.nightly), zerobit-nightly / zb-nightly, its
#                           own data home, and v<x.y.z>-nightly.<YYYYMMDD>.<n> prereleases. It has
#                           no background service (the service unit is stable's), so it never
#                           touches the stable install.
#
# install flags:
#   --headless              CLI and service only; no desktop app (fleet hosts). Implied on Linux.
#   --app-from <path>       app to install: a .app, .zip, or .dmg (default: the latest release)
#   --cli-from <path>       CLI from a local release archive (.tar.gz) or unpacked folder
#   --version <x.y.z>       release to install (default: the channel's newest)
#   --allow-unsigned-app    test builds only: skip the Developer ID / notarization check of the app
#   --no-service            do not install the background service
#   --dry-run               print what would change and change nothing
#   --json                  print the final summary as JSON
#
# It never reads or writes stock T3 Code's ~/.t3, its apps, its `t3` command, its service units
# (com.t3tools.t3code.service, t3code.service), its Keychain item or its hooks. Uninstall removes
# only Zerobit's own files and units and keeps the data home. See docs/zerobit-install.md.
set -euo pipefail

# Exit codes Fleet Manager can act on.
EXIT_OK=0
EXIT_VERIFY_FAILED=1
EXIT_USAGE=2
EXIT_REFUSED=3
EXIT_STEP_FAILED=4

# The channel comes first: every identity value below depends on it.
CHANNEL="${ZEROBIT_CHANNEL:-stable}"
for ((i = 1; i <= $#; i++)); do
  case "${!i}" in
    --channel) j=$((i + 1)); CHANNEL="${!j:-}" ;;
    --channel=*) CHANNEL="${!i#*=}" ;;
  esac
done
case "$CHANNEL" in
  stable | nightly) ;;
  *) echo "zerobit-install: unknown channel '${CHANNEL}'; use stable or nightly" >&2; exit "$EXIT_USAGE" ;;
esac

# Identity; keep in sync with packages/brand/src/index.ts (BRAND_CHANNELS).
REPO="${ZEROBIT_INSTALL_REPO:-hacker1db/t3code}"
LAUNCHD_LABEL="dev.hacker1db.zerobitd"
SYSTEMD_UNIT="zerobitd.service"
if [[ "$CHANNEL" == nightly ]]; then
  APP_NAME="Zerobit Code Nightly"
  BUNDLE_ID="dev.hacker1db.zerobitcode.nightly"
  ARTIFACT_PREFIX="Zerobit-Code-Nightly"
  HOME_NAME_DARWIN="Zerobit Code Nightly"
  HOME_NAME_LINUX="zerobit-code-nightly"
  CLI_NAMES=(zerobit-nightly zb-nightly)
  # zerobitd's label and unit name are the stable install's; the nightly never installs a service.
  HAS_SERVICE=false
else
  APP_NAME="Zerobit Code"
  BUNDLE_ID="dev.hacker1db.zerobitcode"
  ARTIFACT_PREFIX="Zerobit-Code"
  HOME_NAME_DARWIN="Zerobit Code"
  HOME_NAME_LINUX="zerobit-code"
  CLI_NAMES=(zerobit zb)
  HAS_SERVICE=true
fi
CLI="${CLI_NAMES[0]}"
ALIAS="${CLI_NAMES[1]}"
# The Apple team that signs Zerobit Code (scripts/fork-signing-secrets.sh, APPLE_TEAM_ID).
TEAM_ID="${ZEROBIT_INSTALL_TEAM_ID:-DYY5WB84FX}"
# Signature checks call these, so a fake-home test can stub them.
CODESIGN="${ZEROBIT_INSTALL_CODESIGN:-codesign}"
SPCTL="${ZEROBIT_INSTALL_SPCTL:-spctl}"

script_dir="$(CDPATH='' cd -P -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"

# Stock T3 Code's settings never steer this script or the commands it runs.
for name in $(env | sed -n 's/^\(T3CODE_[A-Za-z0-9_]*\)=.*/\1/p'); do unset "$name"; done
unset T3_BOOT_SERVICE_UNIT T3_SERVICE_LAUNCHER_CONTEXT

case "${ZEROBIT_INSTALL_OS:-$(uname -s)}" in
  Darwin | darwin) OS=darwin ;;
  Linux | linux) OS=linux ;;
  *) echo "zerobit-install: unsupported operating system $(uname -s)" >&2; exit "$EXIT_REFUSED" ;;
esac
case "${ZEROBIT_INSTALL_ARCH:-$(uname -m)}" in
  arm64 | aarch64) ARCH=arm64 ;;
  x86_64 | amd64) ARCH=x64 ;;
  *) ARCH="$(uname -m)" ;;
esac

# Every path is overridable so the whole flow can run against a fake home.
if [[ "$OS" == darwin ]]; then
  default_home="$HOME/Library/Application Support/$HOME_NAME_DARWIN"
elif [[ "${XDG_DATA_HOME:-}" == /* ]]; then
  default_home="$XDG_DATA_HOME/$HOME_NAME_LINUX"
else
  default_home="$HOME/.local/share/$HOME_NAME_LINUX"
fi
ZB_HOME="${ZEROBIT_HOME:-$default_home}"
ZB_HOME="${ZB_HOME%/}"
STOCK_HOME="$HOME/.t3"
APPS_DIR="${APPS_DIR:-/Applications}"
LAUNCH_AGENTS_DIR="${LAUNCH_AGENTS_DIR:-$HOME/Library/LaunchAgents}"
SYSTEMD_USER_DIR="${SYSTEMD_USER_DIR:-${XDG_CONFIG_HOME:-$HOME/.config}/systemd/user}"
LOCAL_BIN="${ZEROBIT_INSTALL_BIN_DIR:-$HOME/.local/bin}"
LOCAL_BIN="${LOCAL_BIN%/}"
INSTALL_SH="${ZEROBIT_INSTALL_SH:-$script_dir/install.sh}"
VERIFY_TIMEOUT="${ZEROBIT_INSTALL_VERIFY_TIMEOUT:-90}"
VERSIONS_DIR="$ZB_HOME/runtime/versions"
RUNTIME_FILE="$ZB_HOME/userdata/server-runtime.json"
APP_PATH="$APPS_DIR/$APP_NAME.app"
if [[ "$OS" == darwin ]]; then
  SERVICE_FILE="$LAUNCH_AGENTS_DIR/$LAUNCHD_LABEL.plist"
else
  SERVICE_FILE="$SYSTEMD_USER_DIR/$SYSTEMD_UNIT"
fi

json_mode=false
dry_run=false
log() { if "$json_mode"; then printf '%s\n' "$*" >&2; else printf '%s\n' "$*"; fi; }
say() { printf '%s\n' "$*" >&2; }
step() { say ""; say "==> $*"; }
warn() { say "warning: $*"; }
die() {
  local code="$1"
  shift
  say "zerobit-install: $*"
  exit "$code"
}
# Runs a command, or only prints it under --dry-run.
run() {
  if "$dry_run"; then
    say "  would run: $*"
    return 0
  fi
  "$@"
}

json_str() {
  local s="$1"
  s="${s//\\/\\\\}"
  s="${s//\"/\\\"}"
  s="${s//$'\n'/\\n}"
  s="${s//$'\t'/\\t}"
  s="${s//$'\r'/}"
  printf '"%s"' "$s"
}
json_bool() { if [[ "$1" == true ]]; then printf true; else printf false; fi; }

sha256() {
  if command -v sha256sum >/dev/null 2>&1; then
    sha256sum <"$1" | cut -d' ' -f1
  else
    shasum -a 256 <"$1" | cut -d' ' -f1
  fi
}

real_dir() { (CDPATH='' cd -P -- "$1" 2>/dev/null && pwd) || printf '%s' "$1"; }

# Refuses to touch anything of stock T3 Code's. Every write below goes through this check.
guard_path() {
  local p="$1" stock_real
  stock_real="$(real_dir "$STOCK_HOME")"
  case "$p" in
    "$STOCK_HOME" | "$STOCK_HOME"/* | "$stock_real" | "$stock_real"/*)
      die "$EXIT_REFUSED" "refusing to touch $p: it belongs to stock T3 Code (~/.t3)" ;;
    */com.t3tools.* | */t3code.service | "$APPS_DIR"/T3\ Code*.app)
      die "$EXIT_REFUSED" "refusing to touch $p: it belongs to stock T3 Code" ;;
  esac
}

plist_get() {
  local file="$1" key="$2"
  [[ -f "$file" ]] || return 0
  if [[ -x /usr/libexec/PlistBuddy ]]; then
    /usr/libexec/PlistBuddy -c "Print :$key" "$file" 2>/dev/null || true
  else
    awk -v k="<key>${key}</key>" 'found && /<string>/ { sub(/.*<string>/, ""); sub(/<\/string>.*/, ""); print; exit } index($0, k) { found = 1 }' "$file"
  fi
}

json_field() {
  # Minimal reader for flat JSON files the runtime writes: prints the value of "$2".
  [[ -f "$1" ]] || return 0
  sed -n "s/.*\"$2\"[[:space:]]*:[[:space:]]*\"\\{0,1\\}\\([^\",}]*\\)\"\\{0,1\\}.*/\\1/p" "$1" | head -n 1
}

# Keep in sync with RELEASE_VERSION_PATTERN and NIGHTLY_VERSION_PATTERN in packages/brand.
is_release_version() {
  if [[ "$CHANNEL" == nightly ]]; then
    [[ "$1" =~ ^[0-9]+\.[0-9]+\.[0-9]+-nightly\.[0-9]{8}\.[0-9]+$ ]]
  else
    [[ "$1" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]]
  fi
}

with_timeout() {
  local secs="$1"
  shift
  "$@" &
  local pid=$!
  (
    sleep "$secs"
    kill -TERM "$pid" 2>/dev/null
  ) >/dev/null 2>&1 &
  local watcher=$!
  local rc=0
  wait "$pid" || rc=$?
  kill "$watcher" 2>/dev/null || true
  wait "$watcher" 2>/dev/null || true
  return "$rc"
}

# The version a Zerobit executable reports ("zerobit v0.1.0" -> 0.1.0), or nothing. Stock T3
# Code's `t3 v...` never matches.
zerobit_version_of() {
  [[ -x "$1" ]] || return 0
  local out
  out="$(with_timeout 15 "$1" --version 2>/dev/null </dev/null | head -n 1)" || true
  case "$out" in "zerobit v"*) printf '%s' "${out#zerobit v}" ;; esac
}

# The executable a launcher script at $1 runs (`exec '<path>' "$@"`), or a symlink's target.
launcher_target() {
  if [[ -L "$1" ]]; then
    local next
    next="$(readlink "$1")"
    [[ "$next" == /* ]] || next="$(dirname -- "$1")/$next"
    printf '%s' "$next"
    return 0
  fi
  [[ -f "$1" && "$(wc -c <"$1" | tr -d ' ')" -le 4096 ]] || return 0
  sed -n "s/^exec '\\(.*\\)' \"\\\$@\"\$/\\1/p" "$1" | head -n 1
}

# True when $1 is a launcher into this data home's runtime versions.
ours() {
  local target versions_real
  target="$(launcher_target "$1")"
  [[ -n "$target" ]] || return 1
  versions_real="$(real_dir "$VERSIONS_DIR")"
  case "$target" in "$VERSIONS_DIR"/*/t3 | "$versions_real"/*/t3) return 0 ;; esac
  return 1
}

http_status() {
  if command -v curl >/dev/null 2>&1; then
    curl -s -o /dev/null -w '%{http_code}' --max-time 10 "$1" 2>/dev/null || true
  fi
}

# ---- detection -------------------------------------------------------------------------------

detect() {
  D_CLI_VERSION="$(zerobit_version_of "$LOCAL_BIN/$CLI")"
  D_ALIAS=false
  if ours "$LOCAL_BIN/$ALIAS"; then D_ALIAS=true; fi
  D_APP_BUNDLE=""
  D_APP_VERSION=""
  if [[ -d "$APP_PATH" ]]; then
    D_APP_BUNDLE="$(plist_get "$APP_PATH/Contents/Info.plist" CFBundleIdentifier)"
    D_APP_VERSION="$(plist_get "$APP_PATH/Contents/Info.plist" CFBundleShortVersionString)"
  fi
  D_SVC_INSTALLED=false
  D_SVC_RUNNING=false
  if "$HAS_SERVICE" && [[ -f "$SERVICE_FILE" ]]; then
    D_SVC_INSTALLED=true
    if [[ "$OS" == darwin ]]; then
      launchctl print "gui/$(id -u)/$LAUNCHD_LABEL" >/dev/null 2>&1 && D_SVC_RUNNING=true
    else
      systemctl --user is-active --quiet "$SYSTEMD_UNIT" 2>/dev/null && D_SVC_RUNNING=true
    fi
  fi
  D_SERVER_PID="$(json_field "$RUNTIME_FILE" pid)"
  D_SERVER_ORIGIN="$(json_field "$RUNTIME_FILE" origin)"
  D_SERVER_ALIVE=false
  if [[ -n "$D_SERVER_PID" ]] && kill -0 "$D_SERVER_PID" 2>/dev/null; then D_SERVER_ALIVE=true; fi
}

print_status_json() {
  printf '{"channel":%s,"home":%s,"cli":%s,"alias":%s,"app":{"path":%s,"bundle":%s,"version":%s},' \
    "$(json_str "$CHANNEL")" "$(json_str "$ZB_HOME")" "$(json_str "$D_CLI_VERSION")" "$(json_bool "$D_ALIAS")" \
    "$(json_str "$APP_PATH")" "$(json_str "$D_APP_BUNDLE")" "$(json_str "$D_APP_VERSION")"
  printf '"service":{"file":%s,"installed":%s,"running":%s},"server":{"origin":%s,"alive":%s}}\n' \
    "$(json_str "$SERVICE_FILE")" "$(json_bool "$D_SVC_INSTALLED")" "$(json_bool "$D_SVC_RUNNING")" \
    "$(json_str "$D_SERVER_ORIGIN")" "$(json_bool "$D_SERVER_ALIVE")"
}

cmd_status() {
  detect
  if "$json_mode"; then print_status_json; return 0; fi
  log "$APP_NAME on this machine"
  log "  Data home: $ZB_HOME"
  log "  CLI:       ${D_CLI_VERSION:+$CLI $D_CLI_VERSION ($LOCAL_BIN/$CLI)}${D_CLI_VERSION:-not installed}"
  log "  Alias $ALIAS:  $D_ALIAS"
  if [[ "$OS" == darwin ]]; then
    log "  App:       ${D_APP_VERSION:+$APP_PATH $D_APP_VERSION}${D_APP_VERSION:-not installed}"
  fi
  log "  Service:   installed=$D_SVC_INSTALLED running=$D_SVC_RUNNING ($SERVICE_FILE)"
  log "  Server:    ${D_SERVER_ORIGIN:-none}${D_SERVER_ALIVE:+ (alive=$D_SERVER_ALIVE)}"
}

# ---- verify ----------------------------------------------------------------------------------

V_RESULTS=()
v_check() {
  V_RESULTS+=("$1|$2|$3")
  log "  $2  $1${3:+: $3}"
}

run_verify() {
  local headless="$1" no_service="$2" ok=true
  V_RESULTS=()
  detect
  log ""
  log "Verify:"
  if is_release_version "$D_CLI_VERSION"; then v_check cli PASS "$LOCAL_BIN/$CLI is zerobit $D_CLI_VERSION"
  else v_check cli FAIL "$LOCAL_BIN/$CLI reports '${D_CLI_VERSION:-nothing}'"; ok=false; fi
  if "$D_ALIAS"; then v_check alias PASS "$LOCAL_BIN/$ALIAS"
  else v_check alias FAIL "$LOCAL_BIN/$ALIAS is missing or not Zerobit's"; ok=false; fi
  case "$(real_dir "$ZB_HOME")" in
    "$(real_dir "$STOCK_HOME")" | "$(real_dir "$STOCK_HOME")"/*) v_check isolation FAIL "data home $ZB_HOME is stock T3 Code's"; ok=false ;;
    *) v_check isolation PASS "data home $ZB_HOME" ;;
  esac
  if "$no_service"; then
    v_check service SKIP "--no-service"
  elif "$D_SVC_INSTALLED" && "$D_SVC_RUNNING"; then
    if grep -q "$ZB_HOME" "$SERVICE_FILE" 2>/dev/null; then v_check service PASS "running ($SERVICE_FILE)"
    else v_check service FAIL "$SERVICE_FILE does not serve $ZB_HOME"; ok=false; fi
  else
    v_check service FAIL "installed=$D_SVC_INSTALLED running=$D_SVC_RUNNING"; ok=false
  fi
  # The server records its origin once it listens.
  local origin="" waited=0
  if ! "$no_service" || "$D_SERVER_ALIVE"; then
    while ((waited < VERIFY_TIMEOUT)); do
      detect
      if "$D_SERVER_ALIVE" && [[ -n "$D_SERVER_ORIGIN" ]]; then origin="$D_SERVER_ORIGIN"; break; fi
      sleep 2
      waited=$((waited + 2))
    done
  fi
  if [[ -z "$origin" ]]; then
    if "$no_service"; then v_check server SKIP "no server running"
    else v_check server FAIL "no server recorded in $RUNTIME_FILE after ${VERIFY_TIMEOUT}s"; ok=false; fi
  else
    local code
    code="$(http_status "$origin/.well-known/t3/environment")"
    if [[ "$code" == 200 ]]; then v_check server PASS "$origin answers /.well-known/t3/environment"
    else v_check server FAIL "$origin/.well-known/t3/environment: HTTP ${code:-no answer}"; ok=false; fi
  fi
  if ! "$headless"; then
    if [[ "$D_APP_BUNDLE" == "$BUNDLE_ID" ]]; then v_check app PASS "$APP_PATH $D_APP_VERSION"
    else v_check app FAIL "$APP_PATH is ${D_APP_BUNDLE:-missing}, not $BUNDLE_ID"; ok=false; fi
  fi
  if "$json_mode"; then
    local sep="" r name st detail
    printf '{"pass":%s,"checks":[' "$(json_bool "$ok")"
    for r in "${V_RESULTS[@]}"; do
      name="${r%%|*}"
      st="${r#*|}"
      detail="${st#*|}"
      st="${st%%|*}"
      printf '%s{"name":%s,"status":%s,"detail":%s}' "$sep" "$(json_str "$name")" "$(json_str "$st")" "$(json_str "$detail")"
      sep=","
    done
    printf ']}\n'
  fi
  log ""
  if "$ok"; then log "VERIFY: PASS"; else log "VERIFY: FAIL"; fi
  "$ok"
}

# ---- install steps ---------------------------------------------------------------------------

# The channel's newest release: stable is marked latest; nightlies are prereleases, newest first on
# the releases API.
latest_version() {
  if [[ "$CHANNEL" == nightly ]]; then
    local page tags
    for page in 1 2 3; do
      tags="$(curl -fsSL -H 'Accept: application/vnd.github+json' \
        "https://api.github.com/repos/$REPO/releases?per_page=100&page=$page" 2>/dev/null |
        sed -n 's/.*"tag_name": *"v\([^"]*\)".*/\1/p')" || return 0
      [[ -n "$tags" ]] || return 0
      while IFS= read -r tag; do
        if is_release_version "$tag"; then printf '%s' "$tag"; return 0; fi
      done <<<"$tags"
    done
    return 0
  fi
  curl -fsSL -H 'Accept: application/json' "https://github.com/$REPO/releases/latest" 2>/dev/null |
    sed -n 's/.*"tag_name": *"v\([0-9][0-9]*\.[0-9][0-9]*\.[0-9][0-9]*\)".*/\1/p' | head -n 1
}

write_launcher() {
  # write_launcher <path> <executable>
  local tmp q="${2//\'/\'\\\'\'}"
  guard_path "$1"
  if [[ -e "$1" || -L "$1" ]] && ! ours "$1"; then
    die "$EXIT_REFUSED" "$1 exists and is not Zerobit's; remove it and run this again"
  fi
  if "$dry_run"; then say "  would write $1 -> $2"; return 0; fi
  mkdir -p "$(dirname -- "$1")"
  tmp="$(mktemp "$(dirname -- "$1")/.zerobit-install.XXXXXX")"
  printf "#!/bin/sh\nexec '%s' \"\$@\"\n" "$q" >"$tmp"
  chmod 755 "$tmp"
  mv -f "$tmp" "$1"
}

record_launchers() {
  "$dry_run" && return 0
  local launchers="$ZB_HOME/runtime/launchers" name real
  mkdir -p "$ZB_HOME/runtime"
  for name in "${CLI_NAMES[@]}"; do
    real="$(real_dir "$LOCAL_BIN")/$name"
    grep -qxF "$real" "$launchers" 2>/dev/null || printf '%s\n' "$real" >>"$launchers"
  done
}

INSTALLED_VERSION=""
install_cli_from_local() {
  local src="$1" staging version
  guard_path "$VERSIONS_DIR"
  if "$dry_run"; then say "  would unpack $src into $VERSIONS_DIR"; INSTALLED_VERSION="${2:-local}"; return 0; fi
  mkdir -p "$VERSIONS_DIR"
  staging="$(mktemp -d "$VERSIONS_DIR/.staging-XXXXXX")"
  if [[ -d "$src" ]]; then
    cp -pR "$src/." "$staging/"
  else
    case "$src" in
      *.tar.gz | *.tgz) tar -xzf "$src" -C "$staging" --strip-components=1 ;;
      *) rm -rf "$staging"; die "$EXIT_USAGE" "--cli-from takes a release archive (.tar.gz) or a folder" ;;
    esac
  fi
  [[ -x "$staging/t3" ]] || { rm -rf "$staging"; die "$EXIT_STEP_FAILED" "$src has no runtime executable (t3)"; }
  version="$(zerobit_version_of "$staging/t3")"
  if ! is_release_version "$version"; then
    rm -rf "$staging"
    die "$EXIT_REFUSED" "$src does not report a Zerobit $CHANNEL release (zerobit v<version>); stock T3 Code runtimes and the other channel's are refused"
  fi
  if [[ "$(cat "$VERSIONS_DIR/$version/.install-complete" 2>/dev/null || true)" == "$version" ]]; then
    say "  zerobit $version is already in $VERSIONS_DIR"
    rm -rf "$staging"
  else
    printf '%s\n' "$version" >"$staging/.install-complete"
    rm -rf "${VERSIONS_DIR:?}/$version"
    mv "$staging" "$VERSIONS_DIR/$version"
  fi
  local name
  for name in "${CLI_NAMES[@]}"; do write_launcher "$LOCAL_BIN/$name" "$VERSIONS_DIR/$version/t3"; done
  record_launchers
  INSTALLED_VERSION="$version"
}

# install.sh downloads the archive, checks it against SHA256SUMS and writes the channel's commands.
install_cli_from_release() {
  local version="$1" installer="$INSTALL_SH" tmp=""
  if "$dry_run"; then say "  would install $CLI $version into $VERSIONS_DIR and $LOCAL_BIN"; INSTALLED_VERSION="$version"; return 0; fi
  if [[ ! -f "$installer" ]]; then
    tmp="$(mktemp)"
    curl -fsSL "https://github.com/$REPO/releases/download/v$version/install.sh" -o "$tmp" ||
      die "$EXIT_STEP_FAILED" "could not download install.sh for v$version"
    installer="$tmp"
  fi
  ZEROBIT_HOME="$ZB_HOME" ZEROBIT_INSTALL_BIN_DIR="$LOCAL_BIN" ZEROBIT_VERSION="$version" \
    ZEROBIT_CHANNEL="$CHANNEL" sh "$installer" </dev/null >&2 ||
    die "$EXIT_STEP_FAILED" "install.sh could not install $CLI $version"
  [[ -z "$tmp" ]] || rm -f "$tmp"
  local reported
  reported="$(zerobit_version_of "$LOCAL_BIN/$CLI")"
  [[ "$reported" == "$version" ]] || die "$EXIT_STEP_FAILED" "$LOCAL_BIN/$CLI reports '${reported:-nothing}', expected $version"
  INSTALLED_VERSION="$version"
}

step_service() {
  step "Installing the background service ($( [[ "$OS" == darwin ]] && printf '%s' "$LAUNCHD_LABEL" || printf '%s' "$SYSTEMD_UNIT"))"
  guard_path "$SERVICE_FILE"
  if [[ "$OS" == linux ]] && command -v loginctl >/dev/null 2>&1; then
    local linger
    linger="$(loginctl show-user "$(id -un)" -p Linger --value 2>/dev/null || true)"
    if [[ "$linger" != yes ]]; then
      run loginctl enable-linger "$(id -un)" 2>/dev/null || warn "could not enable lingering; run: sudo loginctl enable-linger $(id -un)"
    fi
  fi
  run env ZEROBIT_HOME="$ZB_HOME" "$LOCAL_BIN/zerobit" service install </dev/null >&2 ||
    die "$EXIT_STEP_FAILED" "zerobit service install failed; see the log it printed"
}

fetch_release_app() {
  local dest_dir="$1" version="$2" url tmp sums name expected
  url="https://github.com/$REPO/releases/download/v$version/$ARTIFACT_PREFIX-$version-$ARCH.zip"
  tmp="$dest_dir/app.zip"
  say "  downloading $url"
  curl -fSL "$url" -o "$tmp" || die "$EXIT_STEP_FAILED" "could not download $url; pass --app-from"
  # The release's SHA256SUMS lists every desktop asset; refuse a zip it does not vouch for.
  sums="$dest_dir/SHA256SUMS"
  name="${url##*/}"
  curl -fsSL "${url%/*}/SHA256SUMS" -o "$sums" || die "$EXIT_STEP_FAILED" "could not download SHA256SUMS to verify $name"
  expected="$(awk -v n="$name" '$2 == n || $2 == "*" n { print $1; exit }' "$sums")"
  [[ -n "$expected" ]] || die "$EXIT_REFUSED" "$name is not listed in the release's SHA256SUMS"
  [[ "$(sha256 "$tmp")" == "$expected" ]] || die "$EXIT_REFUSED" "$name does not match the release's SHA256SUMS"
  printf '%s' "$tmp"
}

# Refuses an app not signed by Zerobit's Apple team with a valid, notarized Developer ID signature.
verify_app_signature() {
  local app="$1" team
  if "$ALLOW_UNSIGNED_APP"; then
    warn "--allow-unsigned-app: not checking the signature of $app"
    return 0
  fi
  "$CODESIGN" --verify --deep --strict "$app" >/dev/null 2>&1 ||
    die "$EXIT_REFUSED" "$app has no valid code signature (codesign --verify --deep --strict failed)"
  team="$("$CODESIGN" -dv --verbose=2 "$app" 2>&1 | sed -n 's/^TeamIdentifier=//p' | head -n 1)"
  [[ "$team" == "$TEAM_ID" ]] || die "$EXIT_REFUSED" "$app is signed by team ${team:-none}, not $TEAM_ID"
  "$SPCTL" -a -t exec -vv "$app" >/dev/null 2>&1 ||
    die "$EXIT_REFUSED" "Gatekeeper rejects $app (spctl -a -t exec); it is not a notarized Developer ID build"
}

step_desktop() {
  local app_from="$1" version="$2" work src="" mount="" bundle
  step "Installing $APP_NAME.app"
  guard_path "$APP_PATH"
  if [[ -z "$app_from" && "$(plist_get "$APP_PATH/Contents/Info.plist" CFBundleIdentifier)" == "$BUNDLE_ID" &&
    "$(plist_get "$APP_PATH/Contents/Info.plist" CFBundleShortVersionString)" == "$version" ]]; then
    say "  $APP_NAME $version is already installed"
    return 0
  fi
  if "$dry_run"; then say "  would install $APP_PATH from ${app_from:-the v$version release}"; return 0; fi
  work="$(mktemp -d)"
  [[ -n "$app_from" ]] || app_from="$(fetch_release_app "$work" "$version")"
  case "$app_from" in
    *.app) src="$app_from" ;;
    *.zip)
      ditto -x -k "$app_from" "$work/unzipped" || die "$EXIT_STEP_FAILED" "could not unzip $app_from"
      src="$(find "$work/unzipped" -maxdepth 2 -name '*.app' -type d | head -n 1)"
      ;;
    *.dmg)
      mount="$work/mnt"
      mkdir -p "$mount"
      hdiutil attach -nobrowse -readonly -mountpoint "$mount" "$app_from" >/dev/null || die "$EXIT_STEP_FAILED" "could not mount $app_from"
      src="$(find "$mount" -maxdepth 1 -name '*.app' -type d | head -n 1)"
      ;;
    *) die "$EXIT_USAGE" "--app-from takes a .app, .zip, or .dmg" ;;
  esac
  bundle="$(plist_get "$src/Contents/Info.plist" CFBundleIdentifier)"
  if [[ "$bundle" != "$BUNDLE_ID" ]] || ! (verify_app_signature "$src"); then
    [[ -z "$mount" ]] || hdiutil detach "$mount" >/dev/null 2>&1 || true
    die "$EXIT_REFUSED" "refusing $app_from: it is ${bundle:-not an app}, not a signed $BUNDLE_ID"
  fi
  rm -rf "$APP_PATH.zerobit-install"
  ditto "$src" "$APP_PATH.zerobit-install" || die "$EXIT_STEP_FAILED" "could not copy the app into $APPS_DIR"
  rm -rf "$APP_PATH"
  mv "$APP_PATH.zerobit-install" "$APP_PATH"
  [[ -z "$mount" ]] || hdiutil detach "$mount" >/dev/null 2>&1 || true
  rm -rf "$work"
  say "  installed $APP_PATH ($(plist_get "$APP_PATH/Contents/Info.plist" CFBundleShortVersionString))"
}

ALLOW_UNSIGNED_APP=false
cmd_install() {
  local headless="$1" app_from="$2" cli_from="$3" version="$4" no_service="$5"
  guard_path "$ZB_HOME"
  guard_path "$LOCAL_BIN/$CLI"
  if [[ "$OS" == linux ]]; then headless=true; fi
  if ! "$HAS_SERVICE" && ! "$no_service"; then
    say "  $APP_NAME has no background service (zerobitd is the stable install's); skipping it"
    no_service=true
  fi
  if [[ -z "$cli_from" && -z "$version" ]]; then
    version="$(latest_version)"
    [[ -n "$version" ]] || die "$EXIT_STEP_FAILED" "could not find the newest $CHANNEL $REPO release; pass --version"
  fi
  if [[ -n "$version" ]] && ! is_release_version "$version"; then
    if [[ "$CHANNEL" == nightly ]]; then
      die "$EXIT_USAGE" "--version takes a nightly such as 0.1.0-nightly.20261201.1 with --channel nightly; got $version"
    fi
    die "$EXIT_USAGE" "--version takes plain semver such as 0.1.0 (nightlies need --channel nightly); got $version"
  fi
  step "Installing the $CLI CLI into $ZB_HOME"
  detect
  if [[ -z "$cli_from" && "$D_CLI_VERSION" == "$version" ]] && "$D_ALIAS"; then
    say "  $CLI $version is already installed"
    INSTALLED_VERSION="$version"
  elif [[ -n "$cli_from" ]]; then
    install_cli_from_local "$cli_from" "$version"
  else
    install_cli_from_release "$version"
  fi
  if "$no_service"; then
    say ""
    say "  skipping the background service (--no-service)"
  else
    step_service
  fi
  if ! "$headless"; then step_desktop "$app_from" "${INSTALLED_VERSION:-$version}"; fi
  if "$dry_run"; then log ""; log "Dry run: nothing changed."; return 0; fi
  run_verify "$headless" "$no_service" || exit "$EXIT_VERIFY_FAILED"
}

cmd_uninstall() {
  local yes="$1" name
  detect
  if ! "$yes" && ! "$dry_run"; then
    if [[ ! -t 0 ]]; then die "$EXIT_REFUSED" "pass --yes to uninstall without a prompt"; fi
    printf 'Remove %s'\''s app, commands and service (the data home %s stays)? [y/N] ' "$APP_NAME" "$ZB_HOME" >&2
    local answer
    read -r answer
    [[ "$answer" == y || "$answer" == Y ]] || die "$EXIT_REFUSED" "cancelled"
  fi
  # The nightly has no service; zerobitd is the stable install's, so it is left alone.
  if "$HAS_SERVICE"; then
    step "Removing the background service"
    guard_path "$SERVICE_FILE"
    if [[ -x "$LOCAL_BIN/zerobit" ]] && ours "$LOCAL_BIN/zerobit"; then
      run env ZEROBIT_HOME="$ZB_HOME" "$LOCAL_BIN/zerobit" service uninstall </dev/null >&2 || warn "zerobit service uninstall failed"
    fi
    if [[ -f "$SERVICE_FILE" ]]; then
      if [[ "$OS" == darwin ]]; then
        run launchctl bootout "gui/$(id -u)/$LAUNCHD_LABEL" 2>/dev/null || true
      else
        run systemctl --user disable --now "$SYSTEMD_UNIT" 2>/dev/null || true
      fi
      run rm -f "$SERVICE_FILE"
    fi
  fi
  step "Removing the $CLI and $ALIAS commands"
  for name in "${CLI_NAMES[@]}"; do
    if ours "$LOCAL_BIN/$name"; then run rm -f "$LOCAL_BIN/$name"
    elif [[ -e "$LOCAL_BIN/$name" ]]; then warn "$LOCAL_BIN/$name is not Zerobit's; left alone"; fi
  done
  if [[ "$OS" == darwin && -d "$APP_PATH" ]]; then
    step "Removing $APP_NAME.app"
    guard_path "$APP_PATH"
    if [[ "$D_APP_BUNDLE" == "$BUNDLE_ID" ]]; then run rm -rf "$APP_PATH"
    else warn "$APP_PATH is ${D_APP_BUNDLE:-unknown}, not $BUNDLE_ID; left alone"; fi
  fi
  log ""
  log "Removed. $APP_NAME's data stays in $ZB_HOME; delete it yourself if you mean to."
}

usage() { sed -n '2,30p' "${BASH_SOURCE[0]}" | sed 's/^# \{0,1\}//'; }

main() {
  local cmd=install headless=false app_from="" cli_from="" version="" no_service=false yes=false
  if [[ $# -gt 0 && "$1" != -* ]]; then cmd="$1"; shift; fi
  while [[ $# -gt 0 ]]; do
    case "$1" in
      --channel) shift ;; # read before the identity above
      --channel=*) ;;
      --headless) headless=true ;;
      --app-from) app_from="${2:?--app-from needs a path}"; shift ;;
      --cli-from) cli_from="${2:?--cli-from needs a path}"; shift ;;
      --version) version="${2:?--version needs a value such as 0.1.0}"; version="${version#v}"; shift ;;
      --allow-unsigned-app) ALLOW_UNSIGNED_APP=true ;;
      --no-service) no_service=true ;;
      --dry-run) dry_run=true ;;
      --json) json_mode=true ;;
      --yes) yes=true ;;
      -h | --help) usage; exit "$EXIT_OK" ;;
      *) say "unknown argument: $1"; usage >&2; exit "$EXIT_USAGE" ;;
    esac
    shift
  done
  case "$cmd" in
    install) cmd_install "$headless" "$app_from" "$cli_from" "$version" "$no_service" ;;
    verify)
      if [[ "$OS" == linux ]]; then headless=true; fi
      run_verify "$headless" "$no_service" || exit "$EXIT_VERIFY_FAILED"
      ;;
    status) cmd_status ;;
    uninstall) cmd_uninstall "$yes" ;;
    *) say "unknown command: $cmd"; usage >&2; exit "$EXIT_USAGE" ;;
  esac
}

main "$@"
