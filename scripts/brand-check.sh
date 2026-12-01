#!/usr/bin/env bash
# Checks that Zerobit Code carries none of stock T3 Code's runtime identity, so both install and
# run side by side. Values belong in packages/brand/src/index.ts.
#
#   scripts/brand-check.sh                      source mode: scan tracked files (identity and copy)
#   scripts/brand-check.sh --copy               only the user-visible copy rule
#   scripts/brand-check.sh --built [--app <Zerobit Code.app>] [--cli <command>]
#                                               built mode: a packaged app, the rendered service
#                                               units, the resolved defaults and `zerobit --help`
#
# Source mode fails on ~/.t3, ".t3" path joins, $HOME/.t3, port 3773, com.t3tools, t3code://,
# dev.hacker1db.t3code, the old -h1db. version suffix and t3code-hacker1db names outside
# packages/brand, tests and scripts/brand-check.allowlist. It does not flag @t3tools/* package
# names or other t3code substrings, which are not runtime identity.
#
# It also fails on user-visible copy that names stock T3 Code: a "T3 Code" or whole "T3Code"
# string, or a quoted `t3 <subcommand>` / `npx t3` command, in UI, CLI and server sources outside
# comments, tests, attribution and the allowlist. Copy takes the name from packages/brand
# (PRODUCT_NAME, PRODUCT_SHORT_NAME, CLI_NAME).
set -euo pipefail

repo_root="$(CDPATH='' cd -P -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd)"
allowlist="$repo_root/scripts/brand-check.allowlist"

# Stock T3 Code's runtime identity, as extended regular expressions (literal, never expanded).
# shellcheck disable=SC2016,SC2088
PATTERNS=(
  '~/\.t3([^A-Za-z0-9_.-]|$)'
  "[\"']\\.t3[\"']"
  '\$HOME/\.t3([^A-Za-z0-9_.-]|$)'
  '(^|[^0-9A-Za-z.])3773([^0-9A-Za-z]|$)'
  'com\.t3tools'
  't3code://'
  'dev\.hacker1db\.t3code'
  '-h1db\.'
  't3code-hacker1db'
)

# Files whose matches are not runtime identity: Zerobit's own brand package and tests.
excluded() {
  case "$1" in
    packages/brand/* | scripts/brand-check.sh | scripts/brand-check.allowlist) return 0 ;;
    *.test.ts | *.test.tsx | *.test.mjs | *.test.py | *.test.rs | *_tests.rs) return 0 ;;
    */testkit/* | */fixtures/* | *.ndjson) return 0 ;;
  esac
  return 1
}

ALLOW=()
load_allowlist() {
  local line glob
  [[ -f "$allowlist" ]] || return 0
  while IFS= read -r line || [[ -n "$line" ]]; do
    glob="${line%%#*}"
    glob="${glob%"${glob##*[![:space:]]}"}"
    [[ -n "$glob" ]] && ALLOW+=("$glob")
  done <"$allowlist"
}

allowed() {
  local glob
  for glob in ${ALLOW[@]+"${ALLOW[@]}"}; do
    # shellcheck disable=SC2053 # the allowlist holds glob patterns; * also matches /
    [[ "$1" == $glob ]] && return 0
  done
  return 1
}

source_mode() {
  load_allowlist
  local joined failures=0 file hit
  joined="$(IFS='|'; printf '%s' "${PATTERNS[*]}")"
  # git grep searches the tracked files once; each hit is then filtered by file.
  while IFS= read -r hit; do
    file="${hit%%:*}"
    excluded "$file" && continue
    allowed "$file" && continue
    printf '%s\n' "$hit"
    failures=$((failures + 1))
  done < <(git -C "$repo_root" grep -nIE -e "$joined" || true)
  if ((failures > 0)); then
    printf '\nbrand-check: %d stock T3 Code identity string(s) outside packages/brand.\n' "$failures" >&2
    printf 'Route the value through packages/brand, or allowlist the file with a reason in %s.\n' \
      "scripts/brand-check.allowlist" >&2
    return 1
  fi
  echo "brand-check: source OK (no stock T3 Code identity outside packages/brand and the allowlist)."
}

# User-visible copy: where it is scanned, what it flags, and what may keep stock names.
COPY_PATHS=(
  'apps/web/src' 'apps/web/index.html' 'apps/web/public/manifest.webmanifest'
  'apps/desktop/src' 'apps/desktop/scripts' 'apps/server/src' 'apps/mobile/src' 'packages/*/src'
  'scripts/build-desktop-artifact.ts'
)
# shellcheck disable=SC2016
COPY_PATTERNS=(
  'T3 Code'
  "[\"'\`]T3Code[\"'\`]"
  "[\"'\`]t3 [a-z<-]"
  'npx t3[ @]'
)
# Lines that may keep them: attribution, names of upstream's own services, agent protocol markers,
# i18n disambiguation context, identifiers inside strings, and a trailing `// brand-check: allow -- <why>`.
# shellcheck disable=SC2016
COPY_ALLOWED=(
  'based on T3 Code' 'T3 Code by Ping' 'T3 Code for GitHub' 'T3 Code GitHub App' 'give the T3 Code$'
  'T3 Code Relay API' '\[T3 Code: ' "T3 Code's tools, not from the user" '\$context'
  '"T3Code", PRODUCT_NAME' '(ref|name)="(SUPPORTED_)?T3Code"' 't3 checkpoint'
)
copy_excluded() {
  case "$1" in
    */i18n/translations/* | packages/brand/* | packages/provider-testing/* | *.testkit.ts) return 0 ;;
    apps/server/src/feedback/FeedbackReport.ts) return 0 ;; # upstream's command list for reports to the T3 team
    apps/web/src/components/settings/settingsSearch.ts) return 0 ;; # search terms ("t3 connect" finds T3 Connect)
  esac
  excluded "$1"
}

copy_check() {
  local joined allowed failures=0 hit file text comment_re='^[[:space:]]*(//|/[*]|[*]|#|<!--)'
  joined="$(IFS='|'; printf '%s' "${COPY_PATTERNS[*]}")"
  allowed="$(IFS='|'; printf '%s' "${COPY_ALLOWED[*]}")"
  while IFS= read -r hit; do
    file="${hit%%:*}"
    text="${hit#*:*:}"
    copy_excluded "$file" && continue
    allowed "$file" && continue
    # Comments are not copy: whole-line comments, and a trailing ` // ...`.
    [[ "$text" =~ $comment_re ]] && continue
    [[ "$text" == *"brand-check: allow"* ]] && continue
    text="${text%% // *}"
    printf '%s' "$text" | grep -qE -e "$joined" || continue
    printf '%s' "$text" | grep -qE -e "$allowed" && continue
    printf '%s\n' "$hit"
    failures=$((failures + 1))
  done < <(git -C "$repo_root" grep -nIE -e "$joined" -- "${COPY_PATHS[@]}" || true)
  if ((failures > 0)); then
    printf '\nbrand-check: %d user-visible string(s) still name stock T3 Code or its t3 command.\n' "$failures" >&2
    printf 'Use PRODUCT_NAME, PRODUCT_SHORT_NAME or CLI_NAME from @t3tools/brand (i18n: {productName},\n' >&2
    printf '{productShortName}, {cliName}), or allowlist the file with a reason in %s.\n' \
      "scripts/brand-check.allowlist" >&2
    return 1
  fi
  echo "brand-check: copy OK (no user-visible T3 Code name or t3 command outside the allowlist)."
}

FAILED=0
check() {
  # check <name> <condition result 0|1> <detail>
  if [[ "$2" == 0 ]]; then printf '  PASS  %s: %s\n' "$1" "$3"
  else printf '  FAIL  %s: %s\n' "$1" "$3"; FAILED=1; fi
}

# An .icns built from a 1024px PNG exactly as scripts/build-desktop-artifact.ts builds it.
macos_icns_from_png() {
  local png="$1" icns="$2" work size
  work="$(mktemp -d)"
  mkdir "$work/icon.iconset"
  for size in 16 32 128 256 512; do
    sips -z "$size" "$size" "$png" --out "$work/icon.iconset/icon_${size}x${size}.png" >/dev/null
    sips -z $((size * 2)) $((size * 2)) "$png" --out "$work/icon.iconset/icon_${size}x${size}@2x.png" >/dev/null
  done
  iconutil -c icns "$work/icon.iconset" -o "$icns"
  rm -rf "$work"
}

# The packaged icon must be built from Zerobit's art (assets/zerobit), never stock T3 Code's.
app_icon_check() {
  local app="$1" plist="$2" icon_file icns work art app_hash hash match="" stock=""
  icon_file="$(/usr/libexec/PlistBuddy -c 'Print :CFBundleIconFile' "$plist" 2>/dev/null || true)"
  icns="$app/Contents/Resources/${icon_file%.icns}.icns"
  if [[ -z "$icon_file" || ! -f "$icns" ]] || ! command -v iconutil >/dev/null; then
    check "app icon" 1 "no icns at ${icns} (or iconutil missing)"
    return
  fi
  app_hash="$(shasum -a 256 "$icns" | cut -d' ' -f1)"
  work="$(mktemp -d)"
  for art in assets/zerobit/prod/macos-1024.png assets/zerobit/nightly/macos-1024.png \
    assets/prod/black-macos-1024.png assets/nightly/nightly-macos-1024.png; do
    macos_icns_from_png "$repo_root/$art" "$work/reference.icns"
    hash="$(shasum -a 256 "$work/reference.icns" | cut -d' ' -f1)"
    [[ "$hash" != "$app_hash" ]] && continue
    if [[ "$art" == assets/zerobit/* ]]; then match="$art"; else stock="$art"; fi
  done
  rm -rf "$work"
  local rc=0
  [[ -n "$match" && -z "$stock" ]] || rc=1
  check "app icon" "$rc" "${icns##*/} built from ${match:-${stock:-unknown art}}"
}

built_mode() {
  local app="" cli=""
  while [[ $# -gt 0 ]]; do
    case "$1" in
      --app) app="${2:?--app needs a path}"; shift ;;
      --cli) cli="${2:?--cli needs a command}"; shift ;;
      *) echo "brand-check: unknown argument $1" >&2; return 2 ;;
    esac
    shift
  done
  echo "brand-check: built mode"

  if [[ -n "$app" ]]; then
    local plist="$app/Contents/Info.plist" bundle schemes name
    bundle="$(/usr/libexec/PlistBuddy -c 'Print :CFBundleIdentifier' "$plist" 2>/dev/null || true)"
    name="$(/usr/libexec/PlistBuddy -c 'Print :CFBundleName' "$plist" 2>/dev/null || true)"
    schemes="$(/usr/libexec/PlistBuddy -c 'Print :CFBundleURLTypes' "$plist" 2>/dev/null | sed -n 's/^ *\([a-z0-9-]*\)$/\1/p' | tr '\n' ' ')"
    local rc
    rc=0; [[ "$bundle" == dev.hacker1db.zerobitcode || "$bundle" == dev.hacker1db.zerobitcode.nightly ]] || rc=1
    check "bundle id" "$rc" "${bundle:-missing}"
    rc=0; [[ "$name" == "Zerobit Code"* ]] || rc=1
    check "bundle name" "$rc" "${name:-missing}"
    rc=0
    [[ " $schemes " == *" zerobit "* || " $schemes " == *" zerobit-nightly "* ]] || rc=1
    [[ " $schemes " != *" t3code"* ]] || rc=1
    check "url schemes" "$rc" "${schemes:-none}"
    app_icon_check "$app" "$plist"
  else
    echo "  SKIP  app: pass --app <Zerobit Code.app> to check a packaged build"
  fi

  # Service units and defaults, rendered by the code that installs them.
  local rendered
  rendered="$(cd "$repo_root/apps/server" && node --input-type=module -e '
    const brand = await import("../../packages/brand/src/index.ts");
    const boot = await import("./src/cloud/bootService.ts");
    const plan = {
      program: ["/opt/zerobit/runtime/versions/0.0.0/t3", "__service-launcher"],
      baseDir: "/home/user/.local/share/zerobit-code",
      logPath: "/home/user/.local/share/zerobit-code/userdata/logs/boot-service.log",
      unitPath: "/home/user/.config/systemd/user/" + boot.BOOT_SERVICE_UNIT_FILE,
    };
    const home = "/Users/user";
    console.log("@@systemd");
    console.log(boot.renderBootServiceUnit(plan));
    console.log("@@launchd");
    console.log(boot.renderBootServicePlist(plan, { homeDir: home, environmentPath: "/usr/bin:/bin" }));
    console.log("@@defaults");
    console.log("port=" + brand.DEFAULT_PORT);
    console.log("darwin=" + brand.brandDataDirectory({ platform: "darwin", homeDirectory: home }));
    console.log("linux=" + brand.brandDataDirectory({ platform: "linux", homeDirectory: "/home/user" }));
    console.log("label=" + boot.BOOT_SERVICE_LAUNCHD_LABEL);
    console.log("unit=" + boot.BOOT_SERVICE_UNIT_FILE);
  ')"
  local systemd launchd defaults
  systemd="$(printf '%s\n' "$rendered" | sed -n '/^@@systemd$/,/^@@launchd$/p')"
  launchd="$(printf '%s\n' "$rendered" | sed -n '/^@@launchd$/,/^@@defaults$/p')"
  defaults="$(printf '%s\n' "$rendered" | sed -n '/^@@defaults$/,$p')"
  printf '%s' "$defaults" | grep -qx 'unit=zerobitd.service'
  check "systemd unit name" "$?" "$(printf '%s' "$defaults" | sed -n 's/^unit=//p')"
  printf '%s' "$systemd" | grep -q '^Environment=ZEROBIT_HOME=' && ! printf '%s' "$systemd" | grep -qE 'T3CODE_HOME|t3code\.service'
  check "systemd unit text" "$?" "sets ZEROBIT_HOME, no stock names"
  printf '%s' "$defaults" | grep -qx 'label=dev.hacker1db.zerobitd'
  check "launchd label" "$?" "$(printf '%s' "$defaults" | sed -n 's/^label=//p')"
  printf '%s' "$launchd" | grep -q '<string>dev.hacker1db.zerobitd</string>' && printf '%s' "$launchd" | grep -q '<key>ZEROBIT_HOME</key>' &&
    ! printf '%s' "$launchd" | grep -qE 'com\.t3tools|T3CODE_HOME'
  check "launchd plist text" "$?" "label and ZEROBIT_HOME, no stock names"
  printf '%s' "$defaults" | grep -qx 'port=4873'
  check "default port" "$?" "$(printf '%s' "$defaults" | sed -n 's/^port=//p')"
  printf '%s' "$defaults" | grep -qx 'darwin=/Users/user/Library/Application Support/Zerobit Code' &&
    printf '%s' "$defaults" | grep -qx 'linux=/home/user/.local/share/zerobit-code'
  check "default data homes" "$?" "$(printf '%s' "$defaults" | sed -nE 's/^(darwin|linux)=//p' | tr '\n' ';')"

  # The CLI's help names zerobit; run it in an empty temporary home.
  local tmp help
  tmp="$(mktemp -d)"
  if [[ -n "$cli" ]]; then
    help="$(HOME="$tmp" $cli --help 2>&1 || true)"
  else
    help="$(cd "$repo_root/apps/server" && HOME="$tmp" node src/bin.ts --help 2>&1 || true)"
  fi
  rm -rf "$tmp"
  printf '%s' "$help" | grep -q 'zerobit <subcommand>' && ! printf '%s' "$help" | grep -qE '(^|[^a-z])t3 (up|<subcommand>)'
  check "zerobit --help" "$?" "$(printf '%s' "$help" | grep -m1 'zerobit <subcommand>' | sed 's/^ *//')"

  if ((FAILED)); then echo "brand-check: built FAIL" >&2; return 1; fi
  echo "brand-check: built OK"
}

case "${1:-}" in
  --built) shift; built_mode "$@" ;;
  "" | --source) rc=0; source_mode || rc=$?; copy_check || rc=$?; exit "$rc" ;;
  --copy) load_allowlist; copy_check ;;
  -h | --help) sed -n '2,19p' "${BASH_SOURCE[0]}" | sed 's/^# \{0,1\}//' ;;
  *) echo "brand-check: unknown argument $1" >&2; exit 2 ;;
esac
