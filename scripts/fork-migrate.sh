#!/usr/bin/env bash
# Moves a machine from upstream T3 Code ("T3 Code (Beta)" or "T3 Code (Nightly)") to this fork,
# "T3 Code (hacker1db)", on macOS and Linux. Idempotent and reversible.
#
#   scripts/fork-migrate.sh [plan] [--json]       show what is installed and what migrate would do
#   scripts/fork-migrate.sh migrate [flags]       back up, remove upstream, install the fork, verify
#   scripts/fork-migrate.sh verify [--json]       check a migrated machine
#   scripts/fork-migrate.sh status [--json]       one-screen summary
#   scripts/fork-migrate.sh rollback [<backup>]   undo a migration from its backup
#
# migrate flags:
#   --headless              service and CLI only; no desktop app (fleet hosts). Implied on Linux.
#   --app-from <path>       fork app to install: a .app, .zip, or .dmg (default: latest release)
#   --cli-version <v>       fork CLI release to install, <upstream>-h1db.<n> (default: latest stable)
#   --cli-from <path>       install the CLI from a local release archive (.tar.gz) or folder
#   --allow-unsigned-app    test builds only: skip the Developer ID / notarization check of the app
#   --no-service            do not install the background service
#   --yes                   do not ask; required to quit running upstream apps or services
#   --dry-run               print the plan and change nothing
#   --json                  print the final summary as JSON (plan, status, verify, migrate)
#
# The fork's stable channel opens upstream's ~/.t3 in place, so nothing is copied into a new home:
# migrate swaps the app, the CLI, and the service, and keeps a backup that rollback restores.
# See docs/fork-migration.md.
set -euo pipefail

# Exit codes Fleet Manager can act on.
EXIT_OK=0
EXIT_VERIFY_FAILED=1
EXIT_USAGE=2
EXIT_REFUSED=3
EXIT_STEP_FAILED=4

FORK_REPO="${T3_FORK_REPO:-hacker1db/t3code}"
FORK_APP_NAME="T3 Code (hacker1db)"
FORK_BUNDLE_ID="dev.hacker1db.t3code"
FORK_ARTIFACT_PREFIX="T3-Code-hacker1db"
FORK_USERDATA="t3code-hacker1db"
FORK_NIGHTLY_APP_NAME="T3 Code (Hacker1db Nightly)"
UPSTREAM_APP_NAMES=("T3 Code (Beta)" "T3 Code (Nightly)" "T3 Code" "T3 Code (Alpha)")
UPSTREAM_USERDATA=("t3code-v2" "T3 Code (Alpha)" "t3code")
UPSTREAM_BREW_CASKS=("t3-code" "t3-code@nightly" "t3code")
UPSTREAM_BREW_FORMULAE=("t3" "t3code" "t3-code")
LAUNCHD_LABEL="com.t3tools.t3code.service"
SYSTEMD_UNIT="t3code.service"
# The Apple team that signs the fork's stable app (scripts/fork-signing-secrets.sh, APPLE_TEAM_ID).
FORK_TEAM_ID="${T3_MIGRATE_TEAM_ID:-DYY5WB84FX}"
# Signature checks call these, so a fake-home test can stub them.
CODESIGN="${T3_MIGRATE_CODESIGN:-codesign}"
SPCTL="${T3_MIGRATE_SPCTL:-spctl}"
ALLOW_UNSIGNED_APP=false

script_dir="$(CDPATH='' cd -P -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"

case "${T3_MIGRATE_OS:-$(uname -s)}" in
  Darwin | darwin) OS=darwin ;;
  Linux | linux) OS=linux ;;
  *) echo "fork-migrate: unsupported operating system $(uname -s)" >&2; exit "$EXIT_REFUSED" ;;
esac
case "${T3_MIGRATE_ARCH:-$(uname -m)}" in
  arm64 | aarch64) ARCH=arm64 ;;
  x86_64 | amd64) ARCH=x64 ;;
  *) ARCH="$(uname -m)" ;;
esac

# Every path is overridable so the whole flow can run against a fake home.
T3_HOME="${T3CODE_HOME:-$HOME/.t3}"
T3_HOME="${T3_HOME%/}"
APPS_DIR="${APPS_DIR:-/Applications}"
LAUNCH_AGENTS_DIR="${LAUNCH_AGENTS_DIR:-$HOME/Library/LaunchAgents}"
SYSTEMD_USER_DIR="${SYSTEMD_USER_DIR:-${XDG_CONFIG_HOME:-$HOME/.config}/systemd/user}"
if [[ "$OS" == darwin ]]; then
  APP_SUPPORT_DIR="${APP_SUPPORT_DIR:-$HOME/Library/Application Support}"
else
  APP_SUPPORT_DIR="${APP_SUPPORT_DIR:-${XDG_CONFIG_HOME:-$HOME/.config}}"
fi
BACKUP_ROOT="${T3_MIGRATION_BACKUP_ROOT:-$HOME/.t3-migration-backups}"
LOCAL_BIN="${T3CODE_INSTALL_BIN_DIR:-$HOME/.local/bin}"
T3_BIN_DIRS="${T3_BIN_DIRS:-$LOCAL_BIN:$T3_HOME/bin:/opt/homebrew/bin:/usr/local/bin}"
INSTALL_SH="${T3_INSTALL_SH:-$script_dir/install.sh}"
VERIFY_TIMEOUT="${T3_MIGRATE_VERIFY_TIMEOUT:-90}"
MARKER="$T3_HOME/fork-migration.json"
VERSIONS_DIR="$T3_HOME/runtime/versions"
STATE_FILE="$T3_HOME/runtime/service-state.json"
RUNTIME_FILE="$T3_HOME/userdata/server-runtime.json"
DB_DIR="$T3_HOME/userdata"
if [[ "$OS" == darwin ]]; then
  SERVICE_FILE="$LAUNCH_AGENTS_DIR/$LAUNCHD_LABEL.plist"
else
  SERVICE_FILE="$SYSTEMD_USER_DIR/$SYSTEMD_UNIT"
fi

# ---------------------------------------------------------------------------------------------
# Output helpers

json_mode=false
log() { if "$json_mode"; then printf '%s\n' "$*" >&2; else printf '%s\n' "$*"; fi; }
say() { printf '%s\n' "$*" >&2; }
step() { say ""; say "==> $*"; }
warn() { say "warning: $*"; }
die() {
  local code="$1"
  shift
  say "fork-migrate: $*"
  exit "$code"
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

# ---------------------------------------------------------------------------------------------
# Small portable helpers (bash 3.2 on macOS: no associative arrays, guard empty arrays)

# Runs "$@" and kills it after $1 seconds.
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

sha256() {
  if command -v sha256sum >/dev/null 2>&1; then
    sha256sum <"$1" | cut -d' ' -f1
  else
    shasum -a 256 <"$1" | cut -d' ' -f1
  fi
}

# Physical path of a directory that exists, else the path unchanged.
real_dir() { (CDPATH='' cd -P -- "$1" 2>/dev/null && pwd) || printf '%s' "$1"; }

# Copy preserving modes; APFS clones on macOS and reflinks on Linux, so big trees cost nothing.
clone_copy() {
  if [[ "$OS" == darwin ]]; then
    cp -c -pR "$1" "$2" 2>/dev/null || cp -pR "$1" "$2"
  else
    cp -a --reflink=auto "$1" "$2" 2>/dev/null || cp -a "$1" "$2"
  fi
}

size_of() { du -sh "$1" 2>/dev/null | cut -f1 | tr -d ' '; }

plist_get() {
  local file="$1" key="$2"
  [[ -f "$file" ]] || return 0
  if [[ -x /usr/libexec/PlistBuddy ]]; then
    /usr/libexec/PlistBuddy -c "Print :$key" "$file" 2>/dev/null || true
  else
    awk -v k="<key>${key%%:*}</key>" 'found && /<string>/ { sub(/.*<string>/, ""); sub(/<\/string>.*/, ""); print; exit } index($0, k) { found = 1 }' "$file"
  fi
}

# The version a t3 executable reports ("t3 v0.1.13-h1db.2" -> 0.1.13-h1db.2), or nothing.
t3_version_of() {
  [[ -x "$1" ]] || return 0
  local out
  out="$(with_timeout 15 "$1" --version 2>/dev/null </dev/null | head -n 1)" || true
  out="${out#t3 }"
  out="${out#v}"
  printf '%s' "$out"
}

is_fork_version() { [[ "$1" == *-h1db.* ]]; }
# What a fork release version must look like before it is installed or written into a launcher.
# Keep in sync with FORK_RELEASE_VERSION_PATTERN in packages/shared/src/forkIdentity.ts.
is_release_version() { [[ "$1" =~ ^[0-9]+\.[0-9]+\.[0-9]+-h1db\.[0-9]+$ ]]; }

# Follows symlinks and T3 launcher scripts to the executable a `t3` entry finally runs.
t3_target_of() {
  local p="$1" hops=0 next content
  while ((hops < 16)); do
    hops=$((hops + 1))
    if [[ -L "$p" ]]; then
      next="$(readlink "$p")"
      [[ "$next" == /* ]] || next="$(dirname -- "$p")/$next"
      p="$next"
      continue
    fi
    [[ -f "$p" ]] || break
    [[ "$(wc -c <"$p" | tr -d ' ')" -le 4096 ]] || break
    content="$(cat "$p" 2>/dev/null || true)"
    # install.sh / `t3 install` launcher: exec '<path>' "$@"
    next="$(printf '%s\n' "$content" | sed -n "s/^exec '\\(.*\\)' \"\\\$@\"\$/\\1/p" | head -n 1)"
    if [[ -z "$next" ]]; then
      # Desktop app launcher: bin="$T3CODE_HOME/runtime/versions/<v>/t3"
      # shellcheck disable=SC2016 # literal $T3CODE_HOME in the launcher text
      next="$(printf '%s\n' "$content" | sed -n 's/^bin="\$T3CODE_HOME\/\(runtime\/versions\/[^"]*\)"$/\1/p' | head -n 1)"
      [[ -z "$next" ]] || next="$T3_HOME/$next"
    fi
    [[ -n "$next" && "$next" != "$p" ]] || break
    p="$next"
  done
  printf '%s' "$p"
}

# True when $1 lives in this T3 home's runtime versions or is its bin/t3 launcher.
in_t3_home() {
  local p="$1" home_real
  home_real="$(real_dir "$T3_HOME")"
  case "$p" in
    "$T3_HOME"/runtime/versions/* | "$home_real"/runtime/versions/* | "$T3_HOME/bin/t3" | "$home_real/bin/t3") return 0 ;;
  esac
  local dir_real
  dir_real="$(real_dir "$(dirname -- "$p")")"
  case "$dir_real" in "$home_real"/runtime/versions/*) return 0 ;; esac
  return 1
}

pid_alive() { [[ -n "$1" ]] && kill -0 "$1" 2>/dev/null; }

# Splits a colon-separated list into SPLIT (no globbing, keeps spaces).
SPLIT=()
split_colons() {
  SPLIT=()
  [[ -n "$1" ]] || return 0
  local IFS=:
  read -r -a SPLIT <<<"$1"
}

json_field() {
  # Minimal reader for flat JSON files the T3 runtime writes: prints the value of "$2".
  [[ -f "$1" ]] || return 0
  sed -n "s/.*\"$2\"[[:space:]]*:[[:space:]]*\"\\{0,1\\}\\([^\",}]*\\)\"\\{0,1\\}.*/\\1/p" "$1" | head -n 1
}

# ---------------------------------------------------------------------------------------------
# Detection

D_APP_NAME=() D_APP_PATH=() D_APP_KIND=() D_APP_BUNDLE=() D_APP_VERSION=() D_APP_RUNNING=()
D_BIN_PATH=() D_BIN_KIND=() D_BIN_LINK=() D_BIN_TARGET=() D_BIN_VERSION=() D_BIN_CLASS=()
D_UD_NAME=() D_UD_SIZE=()
D_BREW_CASKS=() D_BREW_FORMULAE=()

# pgrep and pkill take an extended regex; app names have parentheses.
# shellcheck disable=SC2016 # sed bracket expression, not a shell expansion
ere_escape() { printf '%s' "$1" | sed 's/[][\\.*^$(){}+?|]/\\&/g'; }
app_running() { pgrep -f "$(ere_escape "$1/Contents/MacOS/")" >/dev/null 2>&1; }
# Pids whose executable lives inside the app bundle $1 (not just a command line that mentions it).
app_pids() {
  local pid exe
  for pid in $(pgrep -f "$(ere_escape "$1/Contents/")" 2>/dev/null || true); do
    exe="$(ps -o comm= -p "$pid" 2>/dev/null || true)"
    case "$exe" in "$1"/Contents/*) printf '%s\n' "$pid" ;; esac
  done
}

detect_apps() {
  D_APP_NAME=() D_APP_PATH=() D_APP_KIND=() D_APP_BUNDLE=() D_APP_VERSION=() D_APP_RUNNING=()
  [[ "$OS" == darwin ]] || return 0
  local name kind path bundle
  for name in "${UPSTREAM_APP_NAMES[@]}" "$FORK_APP_NAME" "$FORK_NIGHTLY_APP_NAME"; do
    path="$APPS_DIR/$name.app"
    [[ -d "$path" ]] || continue
    bundle="$(plist_get "$path/Contents/Info.plist" CFBundleIdentifier)"
    case "$bundle" in
      "$FORK_BUNDLE_ID") kind=fork ;;
      "$FORK_BUNDLE_ID".*) kind="fork-other" ;;
      *) kind=upstream ;;
    esac
    D_APP_NAME+=("$name")
    D_APP_PATH+=("$path")
    D_APP_KIND+=("$kind")
    D_APP_BUNDLE+=("${bundle:-unknown}")
    D_APP_VERSION+=("$(plist_get "$path/Contents/Info.plist" CFBundleShortVersionString)")
    if app_running "$path"; then D_APP_RUNNING+=(true); else D_APP_RUNNING+=(false); fi
  done
}

detect_bins() {
  D_BIN_PATH=() D_BIN_KIND=() D_BIN_LINK=() D_BIN_TARGET=() D_BIN_VERSION=() D_BIN_CLASS=()
  local seen=":" dir p target version class kind link entries=()
  split_colons "$T3_BIN_DIRS:$PATH"
  for dir in ${SPLIT[@]+"${SPLIT[@]}"}; do
    [[ -n "$dir" ]] || continue
    dir="${dir%/}"
    case "$seen" in *":$dir:"*) continue ;; esac
    seen="$seen$dir:"
    entries+=("$dir/t3")
  done
  for p in ${entries[@]+"${entries[@]}"}; do
    [[ -e "$p" || -L "$p" ]] || continue
    if [[ -L "$p" ]]; then kind=symlink link="$(readlink "$p")"; else kind=file link=""; fi
    target="$(t3_target_of "$p")"
    version="$(t3_version_of "$p")"
    if is_fork_version "$version"; then class=fork
    elif ! in_t3_home "$target"; then class=foreign
    elif [[ -z "$version" ]]; then class=broken
    else class=upstream
    fi
    D_BIN_PATH+=("$p")
    D_BIN_KIND+=("$kind")
    D_BIN_LINK+=("$link")
    D_BIN_TARGET+=("$target")
    D_BIN_VERSION+=("$version")
    D_BIN_CLASS+=("$class")
  done
}

D_SVC_INSTALLED=false D_SVC_LOADED=false D_SVC_RUNNING=false D_SVC_PROGRAM=""
detect_service() {
  D_SVC_INSTALLED=false D_SVC_LOADED=false D_SVC_RUNNING=false D_SVC_PROGRAM=""
  [[ -f "$SERVICE_FILE" ]] && D_SVC_INSTALLED=true
  if [[ "$OS" == darwin ]]; then
    "$D_SVC_INSTALLED" && D_SVC_PROGRAM="$(plist_get "$SERVICE_FILE" ProgramArguments:0)"
    local out
    if out="$(launchctl print "gui/$(id -u)/$LAUNCHD_LABEL" 2>/dev/null)"; then
      D_SVC_LOADED=true
      [[ "$out" == *"state = running"* ]] && D_SVC_RUNNING=true
    fi
  else
    "$D_SVC_INSTALLED" && D_SVC_PROGRAM="$(sed -n 's/^ExecStart=//p' "$SERVICE_FILE" | head -n 1)"
    if command -v systemctl >/dev/null 2>&1; then
      systemctl --user is-enabled "$SYSTEMD_UNIT" >/dev/null 2>&1 && D_SVC_LOADED=true
      systemctl --user is-active "$SYSTEMD_UNIT" >/dev/null 2>&1 && D_SVC_RUNNING=true
    fi
  fi
  return 0
}

detect_brew() {
  D_BREW_CASKS=() D_BREW_FORMULAE=()
  command -v brew >/dev/null 2>&1 || return 0
  local casks formulae name
  casks="$(HOMEBREW_NO_AUTO_UPDATE=1 brew list --cask -1 2>/dev/null || true)"
  formulae="$(HOMEBREW_NO_AUTO_UPDATE=1 brew list --formula -1 2>/dev/null || true)"
  for name in "${UPSTREAM_BREW_CASKS[@]}"; do
    printf '%s\n' "$casks" | grep -qxF "$name" && D_BREW_CASKS+=("$name")
  done
  for name in "${UPSTREAM_BREW_FORMULAE[@]}"; do
    printf '%s\n' "$formulae" | grep -qxF "$name" && D_BREW_FORMULAE+=("$name")
  done
  return 0
}

detect_userdata() {
  D_UD_NAME=() D_UD_SIZE=()
  local name
  for name in "${UPSTREAM_USERDATA[@]}" "$FORK_USERDATA"; do
    [[ -d "$APP_SUPPORT_DIR/$name" ]] || continue
    D_UD_NAME+=("$name")
    D_UD_SIZE+=("$(size_of "$APP_SUPPORT_DIR/$name")")
  done
}

# Row counts of the tables that hold projects and threads, as key=value lines.
db_counts() {
  local dir="$1" live="${2:-false}" db table n uri
  command -v sqlite3 >/dev/null 2>&1 || return 0
  for db in statev2.sqlite state.sqlite; do
    [[ -f "$dir/$db" ]] || continue
    if "$live"; then uri="file:$dir/$db?mode=ro"; else uri="file:$dir/$db?immutable=1"; fi
    for table in projection_projects projection_threads orchestration_v2_projection_threads; do
      n="$(sqlite3 -cmd '.timeout 5000' "$uri" "select count(*) from $table;" 2>/dev/null || true)"
      [[ -n "$n" ]] && printf '%s.%s=%s\n' "${db%.sqlite}" "$table" "$n"
    done
  done
  return 0
}

D_SERVER_PID="" D_SERVER_ORIGIN="" D_SERVER_VERSION="" D_SERVER_ALIVE=false D_ACTIVE_VERSION=""
D_INSIDE=""
detect_runtime() {
  D_ACTIVE_VERSION="$(json_field "$STATE_FILE" activeVersion)"
  D_SERVER_PID="$(json_field "$RUNTIME_FILE" pid)"
  D_SERVER_ORIGIN="$(json_field "$RUNTIME_FILE" origin)"
  D_SERVER_VERSION="$(json_field "$RUNTIME_FILE" serverVersion)"
  D_SERVER_ALIVE=false
  pid_alive "$D_SERVER_PID" && D_SERVER_ALIVE=true
  # Quitting upstream would kill this script when it runs inside upstream T3 (an agent thread).
  D_INSIDE=""
  if [[ -n "${T3_BOOT_SERVICE_UNIT:-}" ]]; then D_INSIDE="the T3 Code service ($T3_BOOT_SERVICE_UNIT)"; fi
  local p=$$ cmd i=0 name
  while [[ -z "$D_INSIDE" && -n "$p" && "$p" != 0 && "$p" != 1 && $i -lt 64 ]]; do
    i=$((i + 1))
    if "$D_SERVER_ALIVE" && [[ "$p" == "$D_SERVER_PID" ]]; then D_INSIDE="the T3 Code server (pid $p)"; break; fi
    cmd="$(ps -o command= -p "$p" 2>/dev/null || true)"
    for name in "${UPSTREAM_APP_NAMES[@]}"; do
      case "$cmd" in "$APPS_DIR/$name.app/"*) D_INSIDE="$name (pid $p)" ;; esac
    done
    p="$(ps -o ppid= -p "$p" 2>/dev/null | tr -d ' ' || true)"
  done
  return 0
}

detect_all() {
  detect_apps
  detect_bins
  detect_service
  detect_brew
  detect_userdata
  detect_runtime
}

# Index helpers over the detected arrays.
upstream_apps_present() {
  local i
  for ((i = 0; i < ${#D_APP_NAME[@]}; i++)); do [[ "${D_APP_KIND[$i]}" == upstream ]] && return 0; done
  return 1
}
upstream_apps_running() {
  local i
  for ((i = 0; i < ${#D_APP_NAME[@]}; i++)); do
    [[ "${D_APP_KIND[$i]}" == upstream && "${D_APP_RUNNING[$i]}" == true ]] && return 0
  done
  return 1
}
fork_app_present() {
  local i
  for ((i = 0; i < ${#D_APP_NAME[@]}; i++)); do [[ "${D_APP_KIND[$i]}" == fork ]] && return 0; done
  return 1
}
path_t3() { command -v t3 2>/dev/null || true; }

# Machine state: fork, upstream, mixed, or none.
overall_state() {
  local fork=0 upstream=0 i
  for ((i = 0; i < ${#D_BIN_PATH[@]}; i++)); do
    case "${D_BIN_CLASS[$i]}" in fork) fork=1 ;; upstream) upstream=1 ;; esac
  done
  upstream_apps_present && upstream=1
  fork_app_present && fork=1
  if [[ -n "$D_ACTIVE_VERSION" ]]; then
    if is_fork_version "$D_ACTIVE_VERSION"; then fork=1; else upstream=1; fi
  fi
  if ((fork && upstream)); then echo mixed
  elif ((fork)); then echo fork
  elif ((upstream)); then echo upstream
  else echo none
  fi
}

# ---------------------------------------------------------------------------------------------
# Reports

print_detection() {
  local i
  log "Machine: $OS-$ARCH  T3 home: $T3_HOME ($(size_of "$T3_HOME" || echo missing))"
  log "State: $(overall_state)   active runtime: ${D_ACTIVE_VERSION:-none}"
  if [[ -n "$D_SERVER_PID" ]]; then
    log "Server: ${D_SERVER_ORIGIN:-?} pid $D_SERVER_PID ($( "$D_SERVER_ALIVE" && echo running || echo stale)) t3@${D_SERVER_VERSION:-?}"
  else
    log "Server: none recorded"
  fi
  log "Apps ($APPS_DIR):"
  if ((${#D_APP_NAME[@]} == 0)); then log "  none"; fi
  for ((i = 0; i < ${#D_APP_NAME[@]}; i++)); do
    log "  [${D_APP_KIND[$i]}] ${D_APP_NAME[$i]} ${D_APP_VERSION[$i]} (${D_APP_BUNDLE[$i]})$([[ "${D_APP_RUNNING[$i]}" == true ]] && echo '  RUNNING')"
  done
  log "t3 commands:"
  if ((${#D_BIN_PATH[@]} == 0)); then log "  none"; fi
  for ((i = 0; i < ${#D_BIN_PATH[@]}; i++)); do
    log "  [${D_BIN_CLASS[$i]}] ${D_BIN_PATH[$i]}$([[ -n "${D_BIN_LINK[$i]}" ]] && printf ' -> %s' "${D_BIN_LINK[$i]}") => ${D_BIN_TARGET[$i]} (${D_BIN_VERSION[$i]:-no version})"
  done
  log "  first on PATH: $(path_t3 || true)"
  log "Service ($SERVICE_FILE): installed=$D_SVC_INSTALLED loaded=$D_SVC_LOADED running=$D_SVC_RUNNING${D_SVC_PROGRAM:+ program=$D_SVC_PROGRAM}"
  log "Homebrew: casks=${D_BREW_CASKS[*]:-none} formulae=${D_BREW_FORMULAE[*]:-none}"
  log "Electron userData ($APP_SUPPORT_DIR):"
  if ((${#D_UD_NAME[@]} == 0)); then log "  none"; fi
  for ((i = 0; i < ${#D_UD_NAME[@]}; i++)); do log "  ${D_UD_NAME[$i]} (${D_UD_SIZE[$i]})"; done
  [[ -z "$D_INSIDE" ]] || log "Running inside: $D_INSIDE (migrate must run from a terminal outside upstream T3)"
  [[ ! -f "$MARKER" ]] || log "Migration marker: $(json_field "$MARKER" state) (backup $(json_field "$MARKER" backup))"
}

print_plan_steps() {
  local headless="$1" no_service="$2" i
  log ""
  log "migrate would:"
  log "  1. back up $T3_HOME (without worktrees/ scratch/ caches/ runtime/versions/), Electron userData, the service definition, and every t3 command to $BACKUP_ROOT/<UTC timestamp>/"
  if upstream_apps_running || "$D_SVC_RUNNING"; then
    log "  2. stop:$("$D_SVC_RUNNING" && printf ' the service (%s)' "$LAUNCHD_LABEL")"
    for ((i = 0; i < ${#D_APP_NAME[@]}; i++)); do
      [[ "${D_APP_KIND[$i]}" == upstream && "${D_APP_RUNNING[$i]}" == true ]] && log "     quit ${D_APP_NAME[$i]}  <-- ends every agent session running inside it"
    done
  else
    log "  2. stop: nothing is running"
  fi
  log "  3. remove upstream:"
  for ((i = 0; i < ${#D_APP_NAME[@]}; i++)); do
    [[ "${D_APP_KIND[$i]}" == upstream ]] && log "     move ${D_APP_PATH[$i]} into the backup"
  done
  for i in ${D_BREW_CASKS[@]+"${D_BREW_CASKS[@]}"}; do log "     brew uninstall --cask $i"; done
  for i in ${D_BREW_FORMULAE[@]+"${D_BREW_FORMULAE[@]}"}; do log "     brew uninstall $i"; done
  log "  4. install the fork CLI into $VERSIONS_DIR/<version>-h1db.<n> and point these at it:"
  for ((i = 0; i < ${#D_BIN_PATH[@]}; i++)); do
    case "${D_BIN_CLASS[$i]}" in
      upstream) log "     ${D_BIN_PATH[$i]} (now ${D_BIN_VERSION[$i]})" ;;
      foreign) log "     ${D_BIN_PATH[$i]}: not ours (${D_BIN_TARGET[$i]}), left alone" ;;
    esac
  done
  if "$no_service"; then log "  5. service: skipped (--no-service)"; else log "  5. t3 service install"; fi
  if "$headless"; then log "  6. desktop app: skipped (headless)"; else log "  6. install $FORK_APP_NAME.app into $APPS_DIR"; fi
  log "  7. verify the CLI version, service, health and MCP OAuth endpoints, and project/thread counts"
}

print_json_report() {
  local kind="$1" i sep
  printf '{"kind":%s,"os":%s,"arch":%s,"t3Home":%s,"state":%s,"activeVersion":%s,' \
    "$(json_str "$kind")" "$(json_str "$OS")" "$(json_str "$ARCH")" "$(json_str "$T3_HOME")" \
    "$(json_str "$(overall_state)")" "$(json_str "$D_ACTIVE_VERSION")"
  printf '"server":{"pid":%s,"origin":%s,"version":%s,"running":%s},' \
    "$(json_str "$D_SERVER_PID")" "$(json_str "$D_SERVER_ORIGIN")" "$(json_str "$D_SERVER_VERSION")" "$(json_bool "$D_SERVER_ALIVE")"
  printf '"apps":['
  sep=""
  for ((i = 0; i < ${#D_APP_NAME[@]}; i++)); do
    printf '%s{"name":%s,"path":%s,"kind":%s,"bundleId":%s,"version":%s,"running":%s}' "$sep" \
      "$(json_str "${D_APP_NAME[$i]}")" "$(json_str "${D_APP_PATH[$i]}")" "$(json_str "${D_APP_KIND[$i]}")" \
      "$(json_str "${D_APP_BUNDLE[$i]}")" "$(json_str "${D_APP_VERSION[$i]}")" "$(json_bool "${D_APP_RUNNING[$i]}")"
    sep=","
  done
  printf '],"t3":['
  sep=""
  for ((i = 0; i < ${#D_BIN_PATH[@]}; i++)); do
    printf '%s{"path":%s,"kind":%s,"link":%s,"target":%s,"version":%s,"class":%s}' "$sep" \
      "$(json_str "${D_BIN_PATH[$i]}")" "$(json_str "${D_BIN_KIND[$i]}")" "$(json_str "${D_BIN_LINK[$i]}")" \
      "$(json_str "${D_BIN_TARGET[$i]}")" "$(json_str "${D_BIN_VERSION[$i]}")" "$(json_str "${D_BIN_CLASS[$i]}")"
    sep=","
  done
  printf '],"pathT3":%s,' "$(json_str "$(path_t3)")"
  printf '"service":{"file":%s,"installed":%s,"loaded":%s,"running":%s,"program":%s},' \
    "$(json_str "$SERVICE_FILE")" "$(json_bool "$D_SVC_INSTALLED")" "$(json_bool "$D_SVC_LOADED")" \
    "$(json_bool "$D_SVC_RUNNING")" "$(json_str "$D_SVC_PROGRAM")"
  printf '"brew":{"casks":['
  sep=""
  for i in ${D_BREW_CASKS[@]+"${D_BREW_CASKS[@]}"}; do printf '%s%s' "$sep" "$(json_str "$i")"; sep=","; done
  printf '],"formulae":['
  sep=""
  for i in ${D_BREW_FORMULAE[@]+"${D_BREW_FORMULAE[@]}"}; do printf '%s%s' "$sep" "$(json_str "$i")"; sep=","; done
  printf ']},"insideUpstream":%s,"marker":{"state":%s,"backup":%s}' "$(json_str "$D_INSIDE")" \
    "$(json_str "$(json_field "$MARKER" state)")" "$(json_str "$(json_field "$MARKER" backup)")"
  if [[ -n "${VERIFY_JSON:-}" ]]; then printf ',"verify":%s' "$VERIFY_JSON"; fi
  printf '}\n'
}

# ---------------------------------------------------------------------------------------------
# Verify

VERIFY_JSON=""
V_RESULTS=()
v_check() {
  # name status(PASS|FAIL|SKIP) detail
  V_RESULTS+=("$1|$2|$3")
  log "  $2  $1${3:+: $3}"
}

http_status() {
  if command -v curl >/dev/null 2>&1; then
    curl -s -o /dev/null -w '%{http_code}' --max-time 10 "$1" 2>/dev/null || true
  elif command -v wget >/dev/null 2>&1; then
    wget -q -S -O /dev/null -T 10 "$1" 2>&1 | awk '/^  HTTP\//{c=$2} END{print c}'
  fi
}

# verify <no_service> <headless> <counts_before>
run_verify() {
  local no_service="$1" headless="$2" before="${3:-}" i ok=true version
  V_RESULTS=()
  detect_all
  log ""
  log "Verify:"
  # Every t3 this home owns, and the first t3 on PATH, must be the fork's.
  local bad=""
  for ((i = 0; i < ${#D_BIN_PATH[@]}; i++)); do
    case "${D_BIN_CLASS[$i]}" in
      upstream | broken) bad="$bad ${D_BIN_PATH[$i]}(${D_BIN_VERSION[$i]:-broken})" ;;
    esac
  done
  if [[ -x "$LOCAL_BIN/t3" ]]; then
    version="$(t3_version_of "$LOCAL_BIN/t3")"
  else
    version=""
  fi
  if is_fork_version "$version"; then v_check "cli-version" PASS "$LOCAL_BIN/t3 is t3@$version"
  else v_check "cli-version" FAIL "$LOCAL_BIN/t3 reports '${version:-nothing}'"; ok=false; fi
  if [[ -z "$bad" ]]; then v_check "t3-on-path" PASS "every T3-owned t3 runs the fork"
  else v_check "t3-on-path" FAIL "still upstream:$bad"; ok=false; fi
  local first
  first="$(path_t3)"
  if [[ -n "$first" ]]; then
    local first_version
    first_version="$(t3_version_of "$first")"
    if is_fork_version "$first_version"; then v_check "path-first" PASS "$first is t3@$first_version"
    else v_check "path-first" FAIL "$first (${first_version:-?}) runs first on PATH"; ok=false; fi
  else
    v_check "path-first" SKIP "no t3 on this PATH ($LOCAL_BIN missing from PATH?)"
  fi
  if is_fork_version "$D_ACTIVE_VERSION"; then v_check "active-runtime" PASS "$D_ACTIVE_VERSION"
  elif "$no_service" && [[ -z "$D_ACTIVE_VERSION" ]]; then v_check "active-runtime" SKIP "no service state"
  else v_check "active-runtime" FAIL "service-state activeVersion is '${D_ACTIVE_VERSION:-none}'"; ok=false; fi

  if "$no_service"; then
    v_check "service" SKIP "--no-service"
  else
    if "$D_SVC_INSTALLED" && "$D_SVC_RUNNING"; then v_check "service" PASS "running ($SERVICE_FILE)"
    else v_check "service" FAIL "installed=$D_SVC_INSTALLED running=$D_SVC_RUNNING"; ok=false; fi
  fi

  # The server records its origin once it listens; wait for the fork's server to come up.
  local origin="" waited=0
  if ! "$no_service" || "$D_SERVER_ALIVE"; then
    while ((waited < VERIFY_TIMEOUT)); do
      detect_runtime
      if "$D_SERVER_ALIVE" && [[ -n "$D_SERVER_ORIGIN" ]] && { [[ -z "$D_SERVER_VERSION" ]] || is_fork_version "$D_SERVER_VERSION"; }; then
        origin="$D_SERVER_ORIGIN"
        break
      fi
      sleep 2
      waited=$((waited + 2))
    done
  fi
  if [[ -z "$origin" ]]; then
    if "$no_service"; then v_check "server" SKIP "no server running"
    else v_check "server" FAIL "no fork server recorded in $RUNTIME_FILE after ${VERIFY_TIMEOUT}s (pid ${D_SERVER_PID:-none}, t3@${D_SERVER_VERSION:-?})"; ok=false; fi
  else
    v_check "server" PASS "$origin pid $D_SERVER_PID t3@${D_SERVER_VERSION:-?}"
    local code path
    for path in /.well-known/t3/environment /.well-known/oauth-protected-resource/mcp; do
      code="$(http_status "$origin$path")"
      if [[ "$code" == 200 ]]; then v_check "http $path" PASS "200"
      else v_check "http $path" FAIL "HTTP ${code:-no answer}"; ok=false; fi
    done
  fi

  if ! "$headless"; then
    if fork_app_present; then v_check "desktop-app" PASS "$APPS_DIR/$FORK_APP_NAME.app"
    else v_check "desktop-app" FAIL "$FORK_APP_NAME.app missing from $APPS_DIR"; ok=false; fi
  fi
  if upstream_apps_present; then v_check "upstream-apps" FAIL "an upstream app is still in $APPS_DIR"; ok=false
  else v_check "upstream-apps" PASS "none in $APPS_DIR"; fi

  if [[ -n "$before" ]]; then
    local after line key was now lost=""
    after="$(db_counts "$DB_DIR" true)"
    while IFS= read -r line; do
      [[ -n "$line" ]] || continue
      key="${line%%=*}"
      was="${line#*=}"
      now="$(printf '%s\n' "$after" | sed -n "s/^${key//./\\.}=//p")"
      if [[ -z "$now" || "$now" -lt "$was" ]]; then lost="$lost $key:$was->${now:-missing}"; fi
    done <<<"$before"
    if [[ -z "$lost" ]]; then v_check "database" PASS "$(printf '%s' "$after" | tr '\n' ' ')"
    else v_check "database" FAIL "rows missing:$lost"; ok=false; fi
  elif command -v sqlite3 >/dev/null 2>&1 && [[ -f "$DB_DIR/statev2.sqlite" ]]; then
    v_check "database" PASS "$(db_counts "$DB_DIR" true | tr '\n' ' ')"
  else
    v_check "database" SKIP "no sqlite3 or no database"
  fi

  local sep="" r name st detail
  VERIFY_JSON='{"pass":'"$(json_bool "$ok")"',"checks":['
  for r in "${V_RESULTS[@]}"; do
    name="${r%%|*}"
    st="${r#*|}"
    detail="${st#*|}"
    st="${st%%|*}"
    VERIFY_JSON="$VERIFY_JSON$sep{\"name\":$(json_str "$name"),\"status\":$(json_str "$st"),\"detail\":$(json_str "$detail")}"
    sep=","
  done
  VERIFY_JSON="$VERIFY_JSON]}"
  log ""
  if "$ok"; then log "VERIFY: PASS"; else log "VERIFY: FAIL (undo with: $0 rollback)"; fi
  "$ok"
}

# ---------------------------------------------------------------------------------------------
# Migrate steps

BK=""
record() { printf '%s\t%s\n' "$1" "$2" >>"$BK/actions.tsv"; }
recorded() { [[ -f "$BK/actions.tsv" ]] && grep -q "^$1	$2\$" "$BK/actions.tsv"; }

write_marker() {
  mkdir -p "$T3_HOME"
  printf '{"state":%s,"backup":%s,"updatedAt":%s}\n' "$(json_str "$1")" "$(json_str "$2")" \
    "$(json_str "$(date -u +%Y-%m-%dT%H:%M:%SZ)")" >"$MARKER.tmp"
  mv -f "$MARKER.tmp" "$MARKER"
}

DEFERRED_DBS=()
backup_sqlite() {
  local src="$1" dst="$2"
  if command -v sqlite3 >/dev/null 2>&1; then
    # VACUUM INTO reads one consistent snapshot even while the server writes.
    if sqlite3 -cmd '.timeout 30000' "file:$src?mode=ro" "VACUUM INTO '${dst//\'/\'\'}';" 2>/dev/null; then return 0; fi
    rm -f "$dst"
  fi
  DEFERRED_DBS+=("$src")
}

backup_t3_home() {
  local dest="$BK/t3home" entry name sub
  mkdir -p "$dest" "$dest/runtime" "$dest/userdata"
  : >"$BK/excluded.tsv"
  while IFS= read -r entry; do
    name="${entry##*/}"
    case "$name" in
      worktrees | scratch | caches)
        printf '%s\t%s\n' "$entry" "$(size_of "$entry")" >>"$BK/excluded.tsv"
        ;;
      runtime)
        while IFS= read -r sub; do
          if [[ "${sub##*/}" == versions ]]; then
            printf '%s\t%s\n' "$sub" "$(size_of "$sub")" >>"$BK/excluded.tsv"
          else
            clone_copy "$sub" "$dest/runtime/"
          fi
        done < <(find "$entry" -mindepth 1 -maxdepth 1)
        ;;
      userdata)
        while IFS= read -r sub; do
          case "${sub##*/}" in
            *.sqlite) backup_sqlite "$sub" "$dest/userdata/${sub##*/}" ;;
            *.sqlite-wal | *.sqlite-shm | *.sqlite-journal) ;;
            *) clone_copy "$sub" "$dest/userdata/" ;;
          esac
        done < <(find "$entry" -mindepth 1 -maxdepth 1)
        ;;
      fork-migration.json) ;;
      *) clone_copy "$entry" "$dest/" ;;
    esac
  done < <(find "$T3_HOME" -mindepth 1 -maxdepth 1)
  [[ ! -f "$dest/service.env" ]] || chmod 600 "$dest/service.env"
}

# Raw copies of databases sqlite3 could not snapshot; taken once nothing writes them.
backup_deferred_dbs() {
  local src name
  for src in ${DEFERRED_DBS[@]+"${DEFERRED_DBS[@]}"}; do
    name="${src##*/}"
    clone_copy "$src" "$BK/t3home/userdata/$name"
    for ext in -wal -shm -journal; do
      [[ ! -f "$src$ext" ]] || clone_copy "$src$ext" "$BK/t3home/userdata/$name$ext"
    done
  done
  DEFERRED_DBS=()
}

backup_bins() {
  mkdir -p "$BK/bins"
  : >"$BK/links.tsv"
  local dir n=0 p
  split_colons "$T3_BIN_DIRS"
  for dir in ${SPLIT[@]+"${SPLIT[@]}"}; do
    [[ -n "$dir" ]] || continue
    p="${dir%/}/t3"
    n=$((n + 1))
    if [[ -L "$p" ]]; then printf '%s\tsymlink\t%s\n' "$p" "$(readlink "$p")" >>"$BK/links.tsv"
    elif [[ -f "$p" ]]; then cp -p "$p" "$BK/bins/$n"; printf '%s\tfile\t%s\n' "$p" "$n" >>"$BK/links.tsv"
    else printf '%s\tabsent\t-\n' "$p" >>"$BK/links.tsv"
    fi
  done
}

write_manifest() {
  local f sep="" line counts
  counts="$(db_counts "$BK/t3home/userdata")"
  printf '%s\n' "$counts" >"$BK/db-counts.txt"
  {
    printf '{\n  "createdAt": %s,\n  "host": %s,\n  "os": %s,\n  "arch": %s,\n' \
      "$(json_str "$(date -u +%Y-%m-%dT%H:%M:%SZ)")" "$(json_str "$(hostname 2>/dev/null || echo unknown)")" \
      "$(json_str "$OS")" "$(json_str "$ARCH")"
    printf '  "t3Home": %s,\n  "backupDir": %s,\n  "activeVersion": %s,\n' \
      "$(json_str "$T3_HOME")" "$(json_str "$BK")" "$(json_str "$D_ACTIVE_VERSION")"
    printf '  "service": {"file": %s, "installed": %s, "wasRunning": %s, "program": %s},\n' \
      "$(json_str "$SERVICE_FILE")" "$(json_bool "$D_SVC_INSTALLED")" "$(json_bool "$D_SVC_RUNNING")" "$(json_str "$D_SVC_PROGRAM")"
    printf '  "apps": ['
    local i
    for ((i = 0; i < ${#D_APP_NAME[@]}; i++)); do
      printf '%s{"name": %s, "kind": %s, "version": %s}' "$sep" "$(json_str "${D_APP_NAME[$i]}")" \
        "$(json_str "${D_APP_KIND[$i]}")" "$(json_str "${D_APP_VERSION[$i]}")"
      sep=", "
    done
    printf '],\n  "brew": {"casks": "%s", "formulae": "%s"},\n' "${D_BREW_CASKS[*]:-}" "${D_BREW_FORMULAE[*]:-}"
    printf '  "excluded": ['
    sep=""
    while IFS=$'\t' read -r f line; do
      [[ -n "$f" ]] || continue
      printf '%s{"path": %s, "size": %s}' "$sep" "$(json_str "$f")" "$(json_str "$line")"
      sep=", "
    done <"$BK/excluded.tsv"
    printf '],\n  "dbCounts": %s,\n  "checksums": [' "$(json_str "$counts")"
    sep=""
    while IFS= read -r f; do
      printf '%s{"path": %s, "sha256": %s}' "$sep" "$(json_str "${f#"$BK"/}")" "$(json_str "$(sha256 "$f")")"
      sep=", "
    done < <(find "$BK/t3home" -maxdepth 2 \( -name '*.sqlite' -o -name 'service.env' -o -name 'service-state.json' \) -type f | sort)
    printf ']\n}\n'
  } >"$BK/manifest.json"
}

verify_backup() {
  local f expected rel ok=true entry name
  # Every top-level entry that was not excluded must be in the backup.
  while IFS= read -r entry; do
    name="${entry##*/}"
    case "$name" in worktrees | scratch | caches | fork-migration.json) continue ;; esac
    [[ -e "$BK/t3home/$name" ]] || { warn "backup is missing $name"; ok=false; }
  done < <(find "$T3_HOME" -mindepth 1 -maxdepth 1)
  # Checksums recorded in the manifest still match, and every database passes quick_check.
  while IFS= read -r line; do
    rel="$(printf '%s' "$line" | sed -n 's/.*"path": "\([^"]*\)".*/\1/p')"
    expected="$(printf '%s' "$line" | sed -n 's/.*"sha256": "\([^"]*\)".*/\1/p')"
    [[ -n "$rel" ]] || continue
    [[ "$(sha256 "$BK/$rel")" == "$expected" ]] || { warn "checksum mismatch: $rel"; ok=false; }
  done < <(tr '{' '\n' <"$BK/manifest.json" | grep '"sha256"')
  if command -v sqlite3 >/dev/null 2>&1; then
    while IFS= read -r f; do
      [[ "$(sqlite3 "file:$f?immutable=1" 'PRAGMA quick_check;' 2>&1 | head -n 1)" == ok ]] || { warn "database check failed: $f"; ok=false; }
    done < <(find "$BK/t3home/userdata" -maxdepth 1 -name '*.sqlite' -type f)
  fi
  if [[ -f "$T3_HOME/service.env" ]]; then
    [[ "$(sha256 "$T3_HOME/service.env")" == "$(sha256 "$BK/t3home/service.env")" ]] || { warn "service.env copy differs"; ok=false; }
  fi
  "$ok"
}

step_backup() {
  step "Backing up to $BK"
  mkdir -p "$BACKUP_ROOT" "$BK"
  chmod 700 "$BACKUP_ROOT" "$BK"
  : >"$BK/actions.tsv"
  backup_t3_home
  mkdir -p "$BK/electron" "$BK/service" "$BK/apps"
  local i
  for ((i = 0; i < ${#D_UD_NAME[@]}; i++)); do
    say "  Electron userData ${D_UD_NAME[$i]} (${D_UD_SIZE[$i]})"
    clone_copy "$APP_SUPPORT_DIR/${D_UD_NAME[$i]}" "$BK/electron/"
  done
  [[ ! -f "$SERVICE_FILE" ]] || cp -p "$SERVICE_FILE" "$BK/service/"
  backup_bins
  write_marker in-progress "$BK"
  say "  copied; excluded (re-downloadable or disposable):"
  sed 's/^/    /' "$BK/excluded.tsv" >&2
}

step_finish_backup() {
  backup_deferred_dbs
  write_manifest
  verify_backup || die "$EXIT_STEP_FAILED" "the backup in $BK did not verify; nothing upstream was removed. Restart upstream with: $0 rollback $BK"
  say "  backup verified: $(tr '\n' ' ' <"$BK/db-counts.txt")"
}

quit_app() {
  local path="$1" waited=0
  say "  quitting $path"
  osascript -e "tell application \"$path\" to quit" >/dev/null 2>&1 || true
  while app_running "$path" && ((waited < 30)); do sleep 1; waited=$((waited + 1)); done
  if app_running "$path"; then
    warn "$path did not quit in 30s; sending SIGTERM"
    local pids
    pids="$(app_pids "$path")"
    # shellcheck disable=SC2086 # one pid per word
    [[ -z "$pids" ]] || kill -TERM $pids 2>/dev/null || true
    waited=0
    while app_running "$path" && ((waited < 10)); do sleep 1; waited=$((waited + 1)); done
    pids="$(app_pids "$path")"
    # shellcheck disable=SC2086
    if [[ -n "$pids" ]]; then kill -KILL $pids 2>/dev/null || true; fi
  fi
}

stop_service() {
  if [[ "$OS" == darwin ]]; then
    if "$D_SVC_LOADED"; then
      say "  stopping launchd job $LAUNCHD_LABEL"
      launchctl bootout "gui/$(id -u)/$LAUNCHD_LABEL" 2>/dev/null || true
    fi
  elif "$D_SVC_RUNNING" || "$D_SVC_LOADED"; then
    say "  stopping systemd user unit $SYSTEMD_UNIT"
    systemctl --user stop "$SYSTEMD_UNIT" 2>/dev/null || true
  fi
}

step_stop() {
  step "Stopping upstream"
  local i any=false
  if "$D_SVC_LOADED" || "$D_SVC_RUNNING"; then
    stop_service
    any=true
    recorded service stopped || record service stopped
  fi
  for ((i = 0; i < ${#D_APP_NAME[@]}; i++)); do
    if [[ "${D_APP_KIND[$i]}" == upstream && "${D_APP_RUNNING[$i]}" == true ]]; then
      quit_app "${D_APP_PATH[$i]}"
      any=true
    fi
  done
  local waited=0
  while pid_alive "$D_SERVER_PID" && ((waited < 30)); do sleep 1; waited=$((waited + 1)); done
  if pid_alive "$D_SERVER_PID"; then
    warn "server pid $D_SERVER_PID still runs after 30s; stop it (t3 service uninstall, or quit the app that started it) and rerun"
    die "$EXIT_STEP_FAILED" "upstream server still running"
  fi
  "$any" || say "  nothing was running"
}

step_remove() {
  step "Removing upstream"
  local i name
  for ((i = 0; i < ${#D_APP_NAME[@]}; i++)); do
    [[ "${D_APP_KIND[$i]}" == upstream ]] || continue
    name="${D_APP_NAME[$i]}"
    if [[ -e "$BK/apps/$name.app" ]]; then
      die "$EXIT_STEP_FAILED" "$BK/apps/$name.app already exists; refusing to overwrite it"
    fi
    say "  moving ${D_APP_PATH[$i]} -> $BK/apps/"
    mv "${D_APP_PATH[$i]}" "$BK/apps/" || die "$EXIT_STEP_FAILED" "could not move ${D_APP_PATH[$i]} (owned by root? run: sudo chown -R $(id -un) \"${D_APP_PATH[$i]}\")"
    record app_moved "$name"
  done
  for name in ${D_BREW_CASKS[@]+"${D_BREW_CASKS[@]}"}; do
    say "  brew uninstall --cask $name (the app bundle is already in the backup)"
    HOMEBREW_NO_AUTO_UPDATE=1 brew uninstall --cask "$name" >&2 || warn "brew uninstall --cask $name failed"
    record brew_cask "$name"
  done
  for name in ${D_BREW_FORMULAE[@]+"${D_BREW_FORMULAE[@]}"}; do
    say "  brew uninstall $name"
    HOMEBREW_NO_AUTO_UPDATE=1 brew uninstall "$name" >&2 || warn "brew uninstall $name failed"
    record brew_formula "$name"
  done
}

launcher_script() {
  local q="${1//\'/\'\\\'\'}"
  printf "#!/bin/sh\nexec '%s' \"\$@\"\n" "$q"
}

desktop_launcher_script() {
  local home="${T3_HOME//\'/\'\\\'\'}" v="$1"
  cat <<EOF
#!/bin/sh
# Runs the standalone T3 Code runtime CLI (stable channel).
export T3CODE_CLI_PATH='$home/bin/t3'
home='$home'
export T3CODE_HOME="\${T3CODE_HOME:-\$home}"
bin="\$T3CODE_HOME/runtime/versions/$v/t3"
if [ ! -x "\$bin" ]; then
  echo "T3 Code has moved or been removed. Run 't3 update' or open the app once to update this command." >&2
  exit 127
fi
exec "\$bin" "\$@"
EOF
}

write_file_atomic() {
  # write_file_atomic <path> <content>
  local tmp
  tmp="$(mktemp "$(dirname -- "$1")/.t3-migrate.XXXXXX")" || return 1
  printf '%s' "$2" >"$tmp" && chmod 755 "$tmp" && mv -f "$tmp" "$1"
}

FORK_VERSION=""
install_cli_from_local() {
  local src="$1" staging version
  mkdir -p "$VERSIONS_DIR"
  staging="$(mktemp -d "$VERSIONS_DIR/.staging-XXXXXX")"
  if [[ -d "$src" ]]; then
    cp -pR "$src/." "$staging/"
  else
    case "$src" in
      *.tar.gz | *.tgz)
        tar -xzf "$src" -C "$staging" --strip-components=1
        [[ -x "$staging/t3" ]] || { rm -rf "$staging"; staging="$(mktemp -d "$VERSIONS_DIR/.staging-XXXXXX")"; tar -xzf "$src" -C "$staging"; }
        ;;
      *) rm -rf "$staging"; die "$EXIT_USAGE" "--cli-from takes a release archive (.tar.gz) or a folder with t3 in it" ;;
    esac
  fi
  [[ -x "$staging/t3" ]] || { rm -rf "$staging"; die "$EXIT_STEP_FAILED" "$src has no t3 executable"; }
  version="$(t3_version_of "$staging/t3")"
  if ! is_release_version "$version"; then
    rm -rf "$staging"
    die "$EXIT_REFUSED" "$src reports t3@${version:-nothing}, not a fork version (<upstream>-h1db.<n>); installing it would collide with upstream's runtime/versions/$version"
  fi
  if [[ -f "$VERSIONS_DIR/$version/.install-complete" && "$(cat "$VERSIONS_DIR/$version/.install-complete")" == "$version" ]]; then
    say "  t3@$version is already in $VERSIONS_DIR"
    rm -rf "$staging"
  else
    printf '%s\n' "$version" >"$staging/.install-complete"
    rm -rf "${VERSIONS_DIR:?}/$version"
    mv "$staging" "$VERSIONS_DIR/$version"
  fi
  FORK_VERSION="$version"
}

# Downloads the release into runtime/versions with install.sh. Its `t3` command goes to a throwaway
# folder: relink_bins points the real commands at it once upstream is stopped.
install_cli_from_release() {
  local cli_version="$1" installer="$INSTALL_SH" tmp="" scratch
  is_release_version "$cli_version" || die "$EXIT_REFUSED" "t3@$cli_version is not a fork release version (<upstream>-h1db.<n>)"
  if [[ ! -f "$installer" ]]; then
    tmp="$(mktemp)"
    local url="https://github.com/$FORK_REPO/releases/download/v$cli_version/install.sh"
    say "  downloading $url"
    curl -fsSL "$url" -o "$tmp" || die "$EXIT_STEP_FAILED" "could not download install.sh"
    installer="$tmp"
  fi
  scratch="$(mktemp -d)"
  T3CODE_HOME="$T3_HOME" T3CODE_INSTALL_BIN_DIR="$scratch" T3CODE_VERSION="$cli_version" \
    sh "$installer" </dev/null >&2 || die "$EXIT_STEP_FAILED" "install.sh could not install t3@$cli_version; nothing upstream was changed"
  [[ -z "$tmp" ]] || rm -f "$tmp"
  local launchers="$T3_HOME/runtime/launchers"
  if [[ -f "$launchers" ]]; then
    grep -vF "$(real_dir "$scratch")/t3" "$launchers" >"$launchers.tmp" || true
    mv -f "$launchers.tmp" "$launchers"
  fi
  rm -rf "$scratch"
  FORK_VERSION="$cli_version"
  local reported
  reported="$(t3_version_of "$VERSIONS_DIR/$FORK_VERSION/t3")"
  [[ "$reported" == "$FORK_VERSION" ]] || die "$EXIT_STEP_FAILED" "$VERSIONS_DIR/$FORK_VERSION/t3 reports t3@${reported:-nothing}; expected $FORK_VERSION"
}

# Points every T3-owned t3 command at the fork's runtime and leaves other programs alone.
relink_bins() {
  local fork_bin="$VERSIONS_DIR/$FORK_VERSION/t3" dir p link target version dirs
  split_colons "$T3_BIN_DIRS"
  dirs=(${SPLIT[@]+"${SPLIT[@]}"})
  for dir in ${dirs[@]+"${dirs[@]}"}; do
    [[ -n "$dir" ]] || continue
    dir="${dir%/}"
    p="$dir/t3"
    [[ -e "$p" || -L "$p" ]] || continue
    target="$(t3_target_of "$p")"
    version="$(t3_version_of "$p")"
    if [[ "$target" == "$fork_bin" ]] && is_fork_version "$version"; then continue; fi
    if ! in_t3_home "$target"; then
      warn "$p runs $target (t3@${version:-?}), which this T3 home does not own; left alone"
      continue
    fi
    if [[ -L "$p" ]]; then
      link="$(readlink "$p")"
      # A link to the desktop launcher follows it once that launcher is rewritten.
      if [[ "$link" == "$T3_HOME/bin/t3" && "$dir" != "$T3_HOME/bin" ]]; then continue; fi
    fi
    if [[ ! -w "$dir" ]]; then
      warn "$dir is not writable; run: sudo ln -sfn \"$LOCAL_BIN/t3\" \"$p\""
      continue
    fi
    say "  $p -> t3@$FORK_VERSION"
    if [[ "$dir" == "$T3_HOME/bin" ]]; then
      write_file_atomic "$p" "$(desktop_launcher_script "$FORK_VERSION")"$'\n'
    else
      write_file_atomic "$p" "$(launcher_script "$fork_bin")"
    fi
  done
  # Links into bin/t3 need that launcher to exist and run the fork.
  for dir in ${dirs[@]+"${dirs[@]}"}; do
    p="${dir%/}/t3"
    if [[ -L "$p" && "$(readlink "$p")" == "$T3_HOME/bin/t3" ]] && ! is_fork_version "$(t3_version_of "$T3_HOME/bin/t3")"; then
      mkdir -p "$T3_HOME/bin"
      write_file_atomic "$T3_HOME/bin/t3" "$(desktop_launcher_script "$FORK_VERSION")"$'\n'
      break
    fi
  done
  if [[ ! -e "$LOCAL_BIN/t3" ]]; then
    mkdir -p "$LOCAL_BIN"
    write_file_atomic "$LOCAL_BIN/t3" "$(launcher_script "$fork_bin")"
  fi
  local launchers="$T3_HOME/runtime/launchers" real
  real="$(real_dir "$LOCAL_BIN")/t3"
  mkdir -p "$T3_HOME/runtime"
  grep -qxF "$real" "$launchers" 2>/dev/null || printf '%s\n' "$real" >>"$launchers"
}

write_service_state() {
  local protocol
  protocol="$(json_field "$STATE_FILE" protocol)"
  mkdir -p "$(dirname -- "$STATE_FILE")"
  printf '{\n  "protocol": %s,\n  "activeVersion": %s\n}\n' "${protocol:-4}" "$(json_str "$FORK_VERSION")" >"$STATE_FILE.tmp"
  mv -f "$STATE_FILE.tmp" "$STATE_FILE"
}

# Puts the fork runtime into runtime/versions. Changes nothing upstream uses.
step_fetch_cli() {
  local cli_from="$1" cli_version="$2"
  step "Fetching the fork CLI"
  if [[ -n "$cli_from" ]]; then install_cli_from_local "$cli_from"
  else install_cli_from_release "$cli_version"
  fi
  say "  fork runtime: $VERSIONS_DIR/$FORK_VERSION"
}

step_link_cli() {
  local no_service="$1"
  step "Pointing t3 at the fork"
  relink_bins
  # `t3 service install` writes the active version itself; without a service, set it here.
  if "$no_service"; then write_service_state; fi
  recorded cli "$FORK_VERSION" || record cli "$FORK_VERSION"
}

step_service() {
  local prev_active="$1"
  step "Installing the background service"
  if [[ "$OS" == linux ]] && command -v loginctl >/dev/null 2>&1; then
    local linger
    linger="$(loginctl show-user "$(id -un)" -p Linger --value 2>/dev/null || true)"
    if [[ "$linger" != yes ]]; then
      say "  enabling lingering so the service runs without a login session"
      loginctl enable-linger "$(id -un)" 2>/dev/null || sudo -n loginctl enable-linger "$(id -un)" 2>/dev/null ||
        warn "could not enable lingering; run: sudo loginctl enable-linger $(id -un)"
    fi
  fi
  local args=(service install)
  # Fork versions sort below the upstream release they build on (0.1.13-h1db.1 < 0.1.13).
  if [[ -n "$prev_active" ]] && ! is_fork_version "$prev_active"; then args+=(--allow-downgrade); fi
  T3CODE_HOME="$T3_HOME" "$LOCAL_BIN/t3" "${args[@]}" </dev/null >&2 || die "$EXIT_STEP_FAILED" "t3 ${args[*]} failed; see the log it printed, then run: $0 rollback"
  record service installed
}

fetch_release_app() {
  local dest_dir="$1" url="" api tmp
  if [[ -n "$FORK_VERSION" ]]; then
    url="https://github.com/$FORK_REPO/releases/download/v$FORK_VERSION/$FORK_ARTIFACT_PREFIX-$FORK_VERSION-$ARCH.zip"
  fi
  tmp="$dest_dir/app.zip"
  if [[ -z "$url" ]] || ! curl -fsSL "$url" -o "$tmp"; then
    api="$(curl -fsSL "https://api.github.com/repos/$FORK_REPO/releases/latest" 2>/dev/null || true)"
    url="$(printf '%s\n' "$api" | sed -n "s/.*\"browser_download_url\": *\"\\([^\"]*\\/$FORK_ARTIFACT_PREFIX-[0-9][^\"]*-$ARCH\\.zip\\)\".*/\\1/p" | head -n 1)"
    [[ -n "$url" ]] || die "$EXIT_STEP_FAILED" "no $FORK_ARTIFACT_PREFIX-*-$ARCH.zip in the latest $FORK_REPO release; pass --app-from"
    say "  downloading $url"
    curl -fSL "$url" -o "$tmp" || die "$EXIT_STEP_FAILED" "could not download $url"
  fi
  # The release's SHA256SUMS lists every desktop asset; refuse a zip it does not vouch for.
  local sums="$dest_dir/SHA256SUMS" name expected
  name="${url##*/}"
  curl -fsSL "${url%/*}/SHA256SUMS" -o "$sums" || die "$EXIT_STEP_FAILED" "could not download ${url%/*}/SHA256SUMS to verify $name; pass --app-from"
  expected="$(awk -v n="$name" '$2 == n || $2 == "*" n { print $1; exit }' "$sums")"
  [[ -n "$expected" ]] || die "$EXIT_REFUSED" "$name is not listed in the release's SHA256SUMS; pass --app-from"
  [[ "$(sha256 "$tmp")" == "$expected" ]] || die "$EXIT_REFUSED" "$name does not match the release's SHA256SUMS"
  printf '%s' "$tmp"
}

# Refuses an app that is not signed by the fork's Apple team with a valid, notarized Developer ID
# signature. --allow-unsigned-app skips this for local test builds.
verify_app_signature() {
  local app="$1" team
  if "$ALLOW_UNSIGNED_APP"; then
    warn "--allow-unsigned-app: not checking the signature of $app"
    return 0
  fi
  "$CODESIGN" --verify --deep --strict "$app" >/dev/null 2>&1 ||
    die "$EXIT_REFUSED" "$app has no valid code signature (codesign --verify --deep --strict failed)"
  team="$("$CODESIGN" -dv --verbose=2 "$app" 2>&1 | sed -n 's/^TeamIdentifier=//p' | head -n 1)"
  [[ "$team" == "$FORK_TEAM_ID" ]] ||
    die "$EXIT_REFUSED" "$app is signed by team ${team:-none}, not the fork's team $FORK_TEAM_ID"
  "$SPCTL" -a -t exec -vv "$app" >/dev/null 2>&1 ||
    die "$EXIT_REFUSED" "Gatekeeper rejects $app (spctl -a -t exec); it is not a notarized Developer ID build"
}

step_desktop() {
  local app_from="$1" work src="" mount=""
  step "Installing $FORK_APP_NAME.app"
  local dest="$APPS_DIR/$FORK_APP_NAME.app"
  if [[ -d "$dest" && -z "$app_from" && "$(plist_get "$dest/Contents/Info.plist" CFBundleIdentifier)" == "$FORK_BUNDLE_ID" ]]; then
    say "  already installed"
    return 0
  fi
  work="$(mktemp -d)"
  [[ -n "$app_from" ]] || app_from="$(fetch_release_app "$work")"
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
  local bundle
  bundle="$(plist_get "$src/Contents/Info.plist" CFBundleIdentifier)"
  if [[ "$bundle" != "$FORK_BUNDLE_ID" ]]; then
    [[ -z "$mount" ]] || hdiutil detach "$mount" >/dev/null 2>&1 || true
    die "$EXIT_REFUSED" "$app_from is ${bundle:-not an app}, not the fork's stable app ($FORK_BUNDLE_ID)"
  fi
  if ! (verify_app_signature "$src"); then
    [[ -z "$mount" ]] || hdiutil detach "$mount" >/dev/null 2>&1 || true
    die "$EXIT_REFUSED" "refusing to install $app_from"
  fi
  if [[ -d "$dest" ]]; then
    mv "$dest" "$BK/apps/previous-$FORK_APP_NAME.app"
    record fork_app_replaced "$FORK_APP_NAME"
  fi
  ditto "$src" "$dest" || die "$EXIT_STEP_FAILED" "could not copy the app into $APPS_DIR"
  [[ -z "$mount" ]] || hdiutil detach "$mount" >/dev/null 2>&1 || true
  rm -rf "$work"
  record fork_app_installed "$FORK_APP_NAME"
  say "  installed $dest ($(plist_get "$dest/Contents/Info.plist" CFBundleShortVersionString)); open it when you are ready"
}

# The newest stable fork release (<upstream>-h1db.<n>), or nothing.
latest_fork_version() {
  local json
  json="$(curl -fsSL -H 'Accept: application/json' "https://github.com/$FORK_REPO/releases/latest" 2>/dev/null || true)"
  printf '%s\n' "$json" | sed -n 's/.*"tag_name": *"v\([0-9][0-9]*\.[0-9][0-9]*\.[0-9][0-9]*-h1db\.[0-9][0-9]*\)".*/\1/p' | head -n 1
}

# Fully migrated: nothing upstream left and the fork's pieces in place.
already_migrated() {
  local headless="$1" no_service="$2" i
  [[ "$(overall_state)" == fork ]] || return 1
  is_fork_version "$(t3_version_of "$LOCAL_BIN/t3")" || return 1
  for ((i = 0; i < ${#D_BIN_PATH[@]}; i++)); do
    case "${D_BIN_CLASS[$i]}" in upstream | broken) return 1 ;; esac
  done
  ((${#D_BREW_CASKS[@]} == 0 && ${#D_BREW_FORMULAE[@]} == 0)) || return 1
  if ! "$no_service"; then "$D_SVC_INSTALLED" && "$D_SVC_RUNNING" || return 1; fi
  if ! "$headless"; then fork_app_present || return 1; fi
  return 0
}

confirm() {
  local message="$1" answer
  [[ -t 0 ]] || return 1
  printf '%s Type "yes" to continue: ' "$message" >&2
  read -r answer
  [[ "$answer" == yes ]]
}

cmd_migrate() {
  local headless="$1" no_service="$2" yes="$3" dry_run="$4" app_from="$5" cli_version="$6" cli_from="$7"
  [[ "$OS" == darwin ]] || headless=true
  if [[ -n "$cli_version" ]] && ! is_release_version "$cli_version"; then
    die "$EXIT_REFUSED" "--cli-version $cli_version is not a fork version (<upstream>-h1db.<n>); a bare version would collide with upstream's runtime/versions/$cli_version"
  fi
  if [[ -n "$cli_from" && ! -e "$cli_from" ]]; then die "$EXIT_USAGE" "--cli-from $cli_from does not exist"; fi
  # Refuse a bare-version build before anything changes.
  if [[ -n "$cli_from" ]]; then
    local probe probe_version
    probe="$(mktemp -d)"
    if [[ -d "$cli_from" ]]; then probe_version="$(t3_version_of "$cli_from/t3")"
    else
      tar -xzf "$cli_from" -C "$probe" 2>/dev/null || true
      probe_version="$(t3_version_of "$(find "$probe" -maxdepth 2 -name t3 -type f | head -n 1)")"
    fi
    rm -rf "$probe"
    is_release_version "$probe_version" || die "$EXIT_REFUSED" "--cli-from $cli_from reports t3@${probe_version:-nothing}, not a fork version (<upstream>-h1db.<n>); it would collide with upstream's runtime/versions/${probe_version:-<v>}"
  fi
  if [[ -n "$app_from" && ! -e "$app_from" ]]; then die "$EXIT_USAGE" "--app-from $app_from does not exist"; fi
  if [[ "$app_from" == *.app && "$(plist_get "$app_from/Contents/Info.plist" CFBundleIdentifier)" != "$FORK_BUNDLE_ID" ]]; then
    die "$EXIT_REFUSED" "--app-from $app_from is not the fork's stable app ($FORK_BUNDLE_ID)"
  fi
  [[ "$app_from" != *.app ]] || verify_app_signature "$app_from"
  detect_all
  print_detection
  if already_migrated "$headless" "$no_service"; then
    log ""
    log "already migrated: $FORK_APP_NAME t3@$(t3_version_of "$LOCAL_BIN/t3")"
    if "$json_mode"; then print_json_report migrate; fi
    return "$EXIT_OK"
  fi
  # Pin the release now, so a bare-version tag is refused before anything changes.
  if [[ -z "$cli_from" && -z "$cli_version" ]] && ! "$dry_run"; then
    cli_version="$(latest_fork_version)"
    [[ -n "$cli_version" ]] || die "$EXIT_REFUSED" "could not find a $FORK_REPO release named v<upstream>-h1db.<n>; pass --cli-version or --cli-from"
    say "Latest fork release: $cli_version"
  fi
  print_plan_steps "$headless" "$no_service"
  "$dry_run" && { log ""; log "dry run: nothing changed"; "$json_mode" && print_json_report plan; return "$EXIT_OK"; }

  # Preflight.
  [[ -d "$T3_HOME" ]] || die "$EXIT_REFUSED" "$T3_HOME does not exist; nothing to migrate (install the fork with scripts/install.sh)"
  if [[ -n "$D_INSIDE" ]] && { upstream_apps_running || "$D_SVC_RUNNING"; }; then
    die "$EXIT_REFUSED" "this script runs inside $D_INSIDE, which migrate has to stop. Run it from a terminal outside T3 Code (Terminal.app, or ssh)."
  fi
  if upstream_apps_running; then
    say ""
    say "!!! Quitting upstream T3 Code ends every agent session running inside it. !!!"
  fi
  if ! "$yes" && ! confirm "Migrate this machine to $FORK_APP_NAME?"; then
    die "$EXIT_REFUSED" "pass --yes to migrate without a prompt"
  fi
  command -v curl >/dev/null 2>&1 || [[ -n "$cli_from" ]] || die "$EXIT_REFUSED" "curl is required"

  # A migration that stopped part-way keeps its first backup, which holds the upstream state.
  local marker_state marker_backup
  marker_state="$(json_field "$MARKER" state)"
  marker_backup="$(json_field "$MARKER" backup)"
  if [[ "$marker_state" == in-progress && -f "$marker_backup/manifest.json" ]]; then
    BK="$marker_backup"
    step "Resuming the migration that backed up to $BK"
    step_fetch_cli "$cli_from" "$cli_version"
    step_stop
  else
    BK="$BACKUP_ROOT/$(date -u +%Y%m%dT%H%M%SZ)"
    [[ ! -e "$BK" ]] || BK="$BK-$$"
    local prev_active="$D_ACTIVE_VERSION"
    step_backup
    printf '%s\n' "$prev_active" >"$BK/previous-active-version"
    step_fetch_cli "$cli_from" "$cli_version"
    step_stop
    step_finish_backup
  fi
  step_remove
  step_link_cli "$no_service"
  "$no_service" || step_service "$(cat "$BK/previous-active-version" 2>/dev/null || true)"
  "$headless" || step_desktop "$app_from"

  local before
  before="$(cat "$BK/db-counts.txt" 2>/dev/null || true)"
  if run_verify "$no_service" "$headless" "$before"; then
    write_marker migrated "$BK"
    log ""
    log "Migrated to $FORK_APP_NAME t3@$FORK_VERSION. Backup: $BK"
    "$json_mode" && print_json_report migrate
    return "$EXIT_OK"
  fi
  write_marker verify-failed "$BK"
  "$json_mode" && print_json_report migrate
  return "$EXIT_VERIFY_FAILED"
}

# ---------------------------------------------------------------------------------------------
# Rollback

latest_backup() {
  local marker_backup
  marker_backup="$(json_field "$MARKER" backup)"
  if [[ -n "$marker_backup" && -f "$marker_backup/manifest.json" ]]; then printf '%s' "$marker_backup"; return; fi
  find "$BACKUP_ROOT" -mindepth 2 -maxdepth 2 -name manifest.json 2>/dev/null | sort | tail -n 1 | sed 's,/manifest.json$,,'
}

cmd_rollback() {
  local yes="$1" bk="${2:-}"
  [[ -n "$bk" ]] || bk="$(latest_backup)"
  [[ -n "$bk" && -f "$bk/manifest.json" ]] || die "$EXIT_REFUSED" "no backup with a manifest.json found (looked in $BACKUP_ROOT)"
  BK="$bk"
  detect_all
  if [[ -f "$BK/rolled-back" && "$(overall_state)" != fork && "$(overall_state)" != mixed ]]; then
    log "already rolled back from $BK"
    return "$EXIT_OK"
  fi
  log "Rolling back from $BK"
  if [[ -n "$D_INSIDE" ]] && { "$D_SVC_RUNNING" || fork_app_running; }; then
    die "$EXIT_REFUSED" "this script runs inside $D_INSIDE, which rollback has to stop. Run it from a terminal outside T3 Code."
  fi
  if ! "$yes" && ! confirm "Restore upstream T3 Code from $BK? Changes made while on the fork are kept in $BK/pre-rollback but not in the restored home."; then
    die "$EXIT_REFUSED" "pass --yes to roll back without a prompt"
  fi

  step "Stopping the fork"
  if "$D_SVC_INSTALLED" || "$D_SVC_LOADED"; then
    if is_fork_version "$(t3_version_of "$LOCAL_BIN/t3")"; then
      T3CODE_HOME="$T3_HOME" "$LOCAL_BIN/t3" service uninstall </dev/null >&2 || stop_service
    else
      stop_service
    fi
  fi
  local fork_app="$APPS_DIR/$FORK_APP_NAME.app"
  if [[ -d "$fork_app" ]] && app_running "$fork_app"; then quit_app "$fork_app"; fi
  local waited=0
  detect_runtime
  while pid_alive "$D_SERVER_PID" && ((waited < 30)); do sleep 1; waited=$((waited + 1)); done
  pid_alive "$D_SERVER_PID" && die "$EXIT_STEP_FAILED" "server pid $D_SERVER_PID still runs; stop it and rerun rollback"

  step "Restoring $T3_HOME"
  local pre f name
  pre="$BK/pre-rollback-$(date -u +%Y%m%dT%H%M%SZ)"
  mkdir -p "$pre"
  # The fork-era databases, in case anything written since the migration is needed later.
  for f in "$DB_DIR"/*.sqlite "$DB_DIR"/*.sqlite-wal "$DB_DIR"/*.sqlite-shm; do
    [[ -f "$f" ]] && clone_copy "$f" "$pre/"
  done
  [[ ! -f "$STATE_FILE" ]] || cp -p "$STATE_FILE" "$pre/"
  # A restored database must not meet the fork's write-ahead log.
  for f in "$BK"/t3home/userdata/*.sqlite; do
    [[ -f "$f" ]] || continue
    name="${f##*/}"
    rm -f "$DB_DIR/$name-wal" "$DB_DIR/$name-shm" "$DB_DIR/$name-journal"
  done
  mkdir -p "$T3_HOME"
  if [[ "$OS" == darwin ]]; then
    cp -c -pR "$BK/t3home/." "$T3_HOME/" 2>/dev/null || cp -pR "$BK/t3home/." "$T3_HOME/"
  else
    cp -a --reflink=auto "$BK/t3home/." "$T3_HOME/" 2>/dev/null || cp -a "$BK/t3home/." "$T3_HOME/"
  fi
  [[ ! -f "$T3_HOME/service.env" ]] || chmod 600 "$T3_HOME/service.env"

  step "Restoring t3 commands"
  local p kind value
  while IFS=$'\t' read -r p kind value; do
    [[ -n "$p" ]] || continue
    case "$kind" in
      symlink)
        if [[ -L "$p" && "$(readlink "$p")" == "$value" ]]; then continue; fi
        [[ -w "$(dirname -- "$p")" ]] || { warn "cannot write $p; run: sudo ln -sfn \"$value\" \"$p\""; continue; }
        rm -f "$p" && ln -s "$value" "$p" && say "  $p -> $value"
        ;;
      file)
        [[ -w "$(dirname -- "$p")" ]] || { warn "cannot write $p; copy $BK/bins/$value there"; continue; }
        cp -p "$BK/bins/$value" "$p.t3-migrate" && mv -f "$p.t3-migrate" "$p" && say "  $p restored"
        ;;
      absent)
        if [[ -e "$p" || -L "$p" ]] && is_fork_version "$(t3_version_of "$p")"; then rm -f "$p" && say "  removed $p"; fi
        ;;
    esac
  done <"$BK/links.tsv"

  if [[ "$OS" == darwin ]]; then
    step "Restoring apps"
    if grep -q '^fork_app_installed	' "$BK/actions.tsv" 2>/dev/null && [[ -d "$fork_app" ]]; then
      mkdir -p "$BK/fork-apps"
      rm -rf "$BK/fork-apps/$FORK_APP_NAME.app"
      mv "$fork_app" "$BK/fork-apps/" && say "  moved $fork_app -> $BK/fork-apps/"
    fi
    if [[ -d "$BK/apps/previous-$FORK_APP_NAME.app" && ! -e "$fork_app" ]]; then
      mv "$BK/apps/previous-$FORK_APP_NAME.app" "$fork_app"
    fi
    local app
    for app in "$BK"/apps/*.app; do
      [[ -d "$app" ]] || continue
      name="${app##*/}"
      [[ "$name" == previous-* ]] && continue
      if [[ -e "$APPS_DIR/$name" ]]; then say "  $APPS_DIR/$name already present"; continue; fi
      mv "$app" "$APPS_DIR/" && say "  restored $APPS_DIR/$name"
    done
    while IFS=$'\t' read -r kind value; do
      case "$kind" in
        brew_cask) say "  Homebrew no longer tracks the $value cask; to let it manage the app again: brew install --cask --force $value" ;;
        brew_formula) say "  reinstall the Homebrew formula with: brew install $value" ;;
      esac
    done <"$BK/actions.tsv"
  fi
  # Electron userData is only read by the fork; restore a folder only if it went missing.
  local ud
  for ud in "$BK"/electron/*; do
    [[ -d "$ud" ]] || continue
    [[ -e "$APP_SUPPORT_DIR/${ud##*/}" ]] || { clone_copy "$ud" "$APP_SUPPORT_DIR/" && say "  restored $APP_SUPPORT_DIR/${ud##*/}"; }
  done

  step "Restoring the upstream service"
  local svc_backup="$BK/service/${SERVICE_FILE##*/}"
  if [[ -f "$svc_backup" ]]; then
    mkdir -p "$(dirname -- "$SERVICE_FILE")"
    cp -p "$svc_backup" "$SERVICE_FILE"
    if [[ "$OS" == darwin ]]; then
      launchctl bootstrap "gui/$(id -u)" "$SERVICE_FILE" 2>/dev/null || warn "launchctl bootstrap failed; run: launchctl bootstrap gui/$(id -u) \"$SERVICE_FILE\""
    else
      systemctl --user daemon-reload 2>/dev/null || true
      systemctl --user enable --now "$SYSTEMD_UNIT" 2>/dev/null || warn "could not start $SYSTEMD_UNIT; run: systemctl --user enable --now $SYSTEMD_UNIT"
    fi
    say "  restored $SERVICE_FILE"
  else
    [[ ! -f "$SERVICE_FILE" ]] || rm -f "$SERVICE_FILE"
    say "  there was no service before the migration"
  fi

  date -u +%Y-%m-%dT%H:%M:%SZ >"$BK/rolled-back"
  write_marker rolled-back "$BK"
  detect_all
  log ""
  log "Rolled back: state $(overall_state), t3 $(t3_version_of "$LOCAL_BIN/t3" || true), active runtime ${D_ACTIVE_VERSION:-none}"
  log "Fork-era databases: $pre"
  "$json_mode" && print_json_report rollback
  return "$EXIT_OK"
}

fork_app_running() { app_running "$APPS_DIR/$FORK_APP_NAME.app"; }

# ---------------------------------------------------------------------------------------------
# Status

cmd_status() {
  detect_all
  if "$json_mode"; then print_json_report status; return; fi
  local cli
  cli="$(t3_version_of "$LOCAL_BIN/t3")"
  log "T3 Code on $OS-$ARCH: $(overall_state)"
  log "  CLI:     ${cli:-none} ($LOCAL_BIN/t3); first on PATH: $(path_t3 || true)"
  log "  Runtime: ${D_ACTIVE_VERSION:-none}"
  log "  Service: installed=$D_SVC_INSTALLED running=$D_SVC_RUNNING"
  log "  Server:  ${D_SERVER_ORIGIN:-none} $("$D_SERVER_ALIVE" && echo "(t3@${D_SERVER_VERSION:-?})" || echo "(not running)")"
  local i
  for ((i = 0; i < ${#D_APP_NAME[@]}; i++)); do
    log "  App:     [${D_APP_KIND[$i]}] ${D_APP_NAME[$i]} ${D_APP_VERSION[$i]}"
  done
  [[ ! -f "$MARKER" ]] || log "  Migration: $(json_field "$MARKER" state), backup $(json_field "$MARKER" backup)"
}

# ---------------------------------------------------------------------------------------------
# CLI

usage() {
  sed -n '2,24p' "$0" | sed 's/^# \{0,1\}//'
}

main() {
  local cmd="" headless=false no_service=false yes=false dry_run=false app_from="" cli_version="" cli_from="" positional=""
  while (($#)); do
    case "$1" in
      plan | migrate | rollback | status | verify) [[ -z "$cmd" ]] && cmd="$1" || positional="$1" ;;
      --headless) headless=true ;;
      --no-service) no_service=true ;;
      --yes | -y) yes=true ;;
      --dry-run) dry_run=true ;;
      --json) json_mode=true ;;
      --app-from) app_from="${2:?--app-from needs a path}"; shift ;;
      --app-from=*) app_from="${1#*=}" ;;
      --cli-version) cli_version="${2:?--cli-version needs a version}"; shift ;;
      --cli-version=*) cli_version="${1#*=}" ;;
      --cli-from) cli_from="${2:?--cli-from needs a path}"; shift ;;
      --cli-from=*) cli_from="${1#*=}" ;;
      --allow-unsigned-app) ALLOW_UNSIGNED_APP=true ;;
      -h | --help) usage; exit "$EXIT_OK" ;;
      -*) say "unknown flag $1"; usage >&2; exit "$EXIT_USAGE" ;;
      *) if [[ -z "$positional" ]]; then positional="$1"; else say "unexpected argument $1"; exit "$EXIT_USAGE"; fi ;;
    esac
    shift
  done
  [[ -n "$cmd" ]] || cmd=plan
  case "$cmd" in
    plan)
      detect_all
      print_detection
      [[ "$OS" == darwin ]] || headless=true
      print_plan_steps "$headless" "$no_service"
      "$json_mode" && print_json_report plan
      return "$EXIT_OK"
      ;;
    migrate) cmd_migrate "$headless" "$no_service" "$yes" "$dry_run" "$app_from" "$cli_version" "$cli_from" ;;
    rollback)
      if "$dry_run"; then
        local bk="${positional:-$(latest_backup)}"
        log "rollback would restore from: ${bk:-no backup found}"
        [[ -z "$bk" || ! -f "$bk/actions.tsv" ]] || { log "recorded actions:"; sed 's/^/  /' "$bk/actions.tsv"; }
        return "$EXIT_OK"
      fi
      cmd_rollback "$yes" "$positional"
      ;;
    status) cmd_status ;;
    verify)
      [[ "$OS" == darwin ]] || headless=true
      local rc=0
      run_verify "$no_service" "$headless" "" || rc=$EXIT_VERIFY_FAILED
      "$json_mode" && print_json_report verify
      return "$rc"
      ;;
  esac
}

main "$@"
