#!/usr/bin/env bash
# Checks that Zerobit Code carries none of stock T3 Code's runtime identity, so both install and
# run side by side. Values belong in packages/brand/src/index.ts.
#
#   scripts/brand-check.sh                      source mode: scan tracked files
#   scripts/brand-check.sh --built [--app <Zerobit Code.app>] [--cli <command>]
#                                               built mode: a packaged app, the rendered service
#                                               units, the resolved defaults and `zerobit --help`
#
# Source mode fails on ~/.t3, ".t3" path joins, $HOME/.t3, port 3773, com.t3tools, t3code://,
# dev.hacker1db.t3code, the old -h1db. version suffix and t3code-hacker1db names outside
# packages/brand, tests and scripts/brand-check.allowlist. It does not flag @t3tools/* package
# names or other t3code substrings, which are not runtime identity.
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
  local joined failures=0 file hits
  joined="$(IFS='|'; printf '%s' "${PATTERNS[*]}")"
  hits="$(mktemp)"
  while IFS= read -r -d '' file; do
    excluded "$file" && continue
    allowed "$file" && continue
    [[ -f "$repo_root/$file" ]] || continue
    if grep -nIE -- "$joined" "$repo_root/$file" >"$hits" 2>/dev/null; then
      while IFS= read -r hit; do
        printf '%s:%s\n' "$file" "$hit"
        failures=$((failures + 1))
      done <"$hits"
    fi
  done < <(git -C "$repo_root" ls-files -z)
  rm -f "$hits"
  if ((failures > 0)); then
    printf '\nbrand-check: %d stock T3 Code identity string(s) outside packages/brand.\n' "$failures" >&2
    printf 'Route the value through packages/brand, or allowlist the file with a reason in %s.\n' \
      "scripts/brand-check.allowlist" >&2
    return 1
  fi
  echo "brand-check: source OK (no stock T3 Code identity outside packages/brand and the allowlist)."
}

FAILED=0
check() {
  # check <name> <condition result 0|1> <detail>
  if [[ "$2" == 0 ]]; then printf '  PASS  %s: %s\n' "$1" "$3"
  else printf '  FAIL  %s: %s\n' "$1" "$3"; FAILED=1; fi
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
  "" | --source) source_mode ;;
  -h | --help) sed -n '2,13p' "${BASH_SOURCE[0]}" | sed 's/^# \{0,1\}//' ;;
  *) echo "brand-check: unknown argument $1" >&2; exit 2 ;;
esac
