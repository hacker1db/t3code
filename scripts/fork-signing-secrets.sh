#!/usr/bin/env bash
# Apple signing and release secrets for this fork, read from 1Password (never from files on disk).
#
#   scripts/fork-signing-secrets.sh check            show which 1Password items/fields are present
#   scripts/fork-signing-secrets.sh push             copy them into GitHub secrets on the fork repo
#   scripts/fork-signing-secrets.sh run -- <cmd...>  run a local command (e.g. the TestFlight script)
#                                                    with APPLE_TEAM_ID / ASC_KEY_* set from 1Password
#
# Items in the 1Password vault (default "Automation", override with OP_VAULT). Titles are matched
# ignoring case and surrounding spaces; files are found by extension, so their names don't matter:
#
#   "Apple Developer ID"   a .p12 file (or one named "p12"), fields "password" and "team id"
#   "App Store"            the AuthKey_<KEYID>.p8 file, field "issuer id" (the key id comes from the
#                          file name unless a "key id" field exists)
#   "Homebrew Tap Token"   field "credential" (optional)
#   "Apple Provisioning Profile"  a .provisionprofile file (optional until created)
#
# Override titles with OP_ITEM_DEVELOPER_ID, OP_ITEM_ASC_KEY, OP_ITEM_TAP_TOKEN, OP_ITEM_PROFILE.
#
# No value is ever printed. Each item is fetched once (one 1Password approval per item); secrets
# go op -> pipe -> gh, or into a 0600 temp dir deleted on exit. Re-running overwrites the same values.
set -euo pipefail

vault="${OP_VAULT:-Automation}"
repo="${T3CODE_FORK_REPO:-hacker1db/t3code}"

fail() {
  echo "fork-signing-secrets: $*" >&2
  exit 1
}

command -v op >/dev/null || fail "1Password CLI (op) not found."

tmp="$(mktemp -d)"
chmod 700 "$tmp"
trap 'rm -rf "$tmp"' EXIT

dev_title="${OP_ITEM_DEVELOPER_ID:-Apple Developer ID}"
asc_title="${OP_ITEM_ASC_KEY:-App Store}"
tap_title="${OP_ITEM_TAP_TOKEN:-Homebrew Tap Token}"
profile_title="${OP_ITEM_PROFILE:-Apple Provisioning Profile}"

op item list --vault "$vault" --format json >"$tmp/items.json" || fail "cannot list vault $vault."

item_id() { # title -> id, or empty
  python3 -I -c '
import json, sys
want = sys.argv[2].strip().lower()
for item in json.load(open(sys.argv[1])):
    if item.get("title", "").strip().lower() == want:
        print(item["id"]); break' "$tmp/items.json" "$1"
}

load() { # title -> writes $tmp/<id>.json (with values) and prints the id, or nothing
  local id
  id="$(item_id "$1")"
  [[ -n "$id" ]] || return 0
  [[ -f "$tmp/$id.json" ]] || op item get "$id" --vault "$vault" --format json --reveal >"$tmp/$id.json"
  printf '%s' "$id"
}

field() { # id, label -> value on stdout (for pipes only)
  python3 -I -c '
import json, sys
want = sys.argv[2].lower()
for f in json.load(open(sys.argv[1])).get("fields", []):
    if (f.get("label") or "").strip().lower() == want and f.get("value"):
        sys.stdout.write(f["value"]); break' "$tmp/$1.json" "$2"
}

file_name() { # id, extension -> attached file name matching *.ext or named ext
  python3 -I -c '
import json, sys
ext = sys.argv[2].lower()
for f in json.load(open(sys.argv[1])).get("files", []):
    name = f.get("name", "")
    if name.lower().endswith("." + ext) or name.lower() == ext:
        print(name); break' "$tmp/$1.json" "$2"
}

read_file() { # id, extension -> path of a 0600 copy
  local name out
  name="$(file_name "$1" "$2")"
  [[ -n "$name" ]] || fail "no .$2 file attached to the 1Password item."
  out="$tmp/$1.$2"
  op read --force --out-file "$out" "op://$vault/$1/$name" >/dev/null
  chmod 600 "$out"
  printf '%s' "$out"
}

asc_key_id() { # id -> key id from a field or from AuthKey_<id>.p8
  local value
  value="$(field "$1" "key id")"
  if [[ -z "$value" ]]; then
    value="$(file_name "$1" p8)"
    value="${value#AuthKey_}"
    value="${value%.p8}"
  fi
  printf '%s' "$value"
}

dev_id="" asc_id="" tap_id="" profile_id=""
load_all() {
  dev_id="$(load "$dev_title")"
  asc_id="$(load "$asc_title")"
  tap_id="$(load "$tap_title")"
  profile_id="$(load "$profile_title")"
}

status() { # label, ok?
  if [[ "$2" == 1 ]]; then echo "  ok       $1"; else echo "  missing  $1"; fi
}

check() {
  local missing=0 ok
  load_all
  for spec in "p12 file:dev:p12" "password:dev:password" "team id:dev:team id" \
    "AuthKey .p8 file:asc:p8" "issuer id:asc:issuer id"; do
    IFS=':' read -r label which what <<<"$spec"
    local id
    id="$([[ "$which" == dev ]] && echo "$dev_id" || echo "$asc_id")"
    ok=0
    if [[ -n "$id" ]]; then
      case "$what" in
        p12 | p8) [[ -n "$(file_name "$id" "$what")" ]] && ok=1 ;;
        *) [[ -n "$(field "$id" "$what")" ]] && ok=1 ;;
      esac
    fi
    status "$([[ "$which" == dev ]] && echo "$dev_title" || echo "$asc_title") / $label" "$ok"
    [[ "$ok" == 1 ]] || missing=1
  done
  if [[ -n "$asc_id" ]]; then
    if [[ -n "$(asc_key_id "$asc_id")" ]]; then
      status "$asc_title / key id" 1
    else
      status "$asc_title / key id" 0
      missing=1
    fi
  fi
  status "$tap_title / credential (optional)" "$([[ -n "$tap_id" && -n "$(field "$tap_id" credential)" ]] && echo 1 || echo 0)"
  status "$profile_title / .provisionprofile (optional)" "$([[ -n "$profile_id" && -n "$(file_name "$profile_id" provisionprofile)" ]] && echo 1 || echo 0)"
  return "$missing"
}

case "${1:-check}" in
  check)
    echo "1Password vault: $vault"
    check || fail "required items are missing."
    ;;
  push)
    command -v gh >/dev/null || fail "gh not found."
    check >/dev/null || fail "required items are missing; run '$0 check'."
    base64 <"$(read_file "$dev_id" p12)" | gh secret set CSC_LINK --repo "$repo"
    field "$dev_id" password | gh secret set CSC_KEY_PASSWORD --repo "$repo"
    gh secret set APPLE_API_KEY --repo "$repo" <"$(read_file "$asc_id" p8)"
    asc_key_id "$asc_id" | gh secret set APPLE_API_KEY_ID --repo "$repo"
    field "$asc_id" "issuer id" | gh secret set APPLE_API_ISSUER --repo "$repo"
    # The Team ID is public (it is in every signature), so it is a variable, not a secret.
    gh variable set APPLE_TEAM_ID --repo "$repo" --body "$(field "$dev_id" "team id")"
    if [[ -n "$profile_id" && -n "$(file_name "$profile_id" provisionprofile)" ]]; then
      base64 <"$(read_file "$profile_id" provisionprofile)" |
        gh secret set MACOS_PROVISIONING_PROFILE --repo "$repo"
    else
      echo "skipped MACOS_PROVISIONING_PROFILE (not in 1Password yet)"
    fi
    if [[ -n "$tap_id" && -n "$(field "$tap_id" credential)" ]]; then
      field "$tap_id" credential | gh secret set HOMEBREW_TAP_TOKEN --repo "$repo"
    else
      echo "skipped HOMEBREW_TAP_TOKEN (not in 1Password yet)"
    fi
    echo "GitHub secrets updated on $repo (values not shown)."
    ;;
  run)
    shift
    [[ "${1:-}" == "--" ]] && shift
    [[ $# -gt 0 ]] || fail "usage: $0 run -- <command...>"
    check >/dev/null || fail "required items are missing; run '$0 check'."
    APPLE_TEAM_ID="$(field "$dev_id" "team id")"
    ASC_KEY_ID="$(asc_key_id "$asc_id")"
    ASC_ISSUER_ID="$(field "$asc_id" "issuer id")"
    # xcodebuild wants the key as a file named AuthKey_<id>.p8.
    ASC_KEY_PATH="$tmp/AuthKey_${ASC_KEY_ID}.p8"
    mv "$(read_file "$asc_id" p8)" "$ASC_KEY_PATH"
    export APPLE_TEAM_ID ASC_KEY_ID ASC_ISSUER_ID ASC_KEY_PATH
    "$@"
    ;;
  *)
    fail "unknown command '$1' (check, push, run)"
    ;;
esac
