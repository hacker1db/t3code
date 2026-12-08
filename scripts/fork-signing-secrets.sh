#!/usr/bin/env bash
# Apple signing and release secrets for this fork, read from 1Password (never from files on disk).
#
#   scripts/fork-signing-secrets.sh check            show which 1Password items/fields are present
#   scripts/fork-signing-secrets.sh push [--env <name>]
#                                                    copy them into GitHub secrets on the fork repo;
#                                                    with --env (use `release`), the signing secrets
#                                                    and APPLE_TEAM_ID go into that environment
#   scripts/fork-signing-secrets.sh cleanup-repo-secrets
#                                                    delete the repository-level signing secrets
#                                                    once the `release` environment holds them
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
#   "Apple Provisioning Profile"  a .provisionprofile file for dev.hacker1db.zerobitcode
#                          (MACOS_PROVISIONING_PROFILE; optional until created)
#   "Apple Provisioning Profile Nightly"  a .provisionprofile file for
#                          dev.hacker1db.zerobitcode.nightly (MACOS_PROVISIONING_PROFILE_NIGHTLY,
#                          which signs Zerobit Code Nightly; optional until created)
#
# Override titles with OP_ITEM_DEVELOPER_ID, OP_ITEM_ASC_KEY, OP_ITEM_TAP_TOKEN, OP_ITEM_PROFILE,
# OP_ITEM_PROFILE_NIGHTLY.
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

tmp="$(mktemp -d)"
chmod 700 "$tmp"
trap 'rm -rf "$tmp"' EXIT

dev_title="${OP_ITEM_DEVELOPER_ID:-Apple Developer ID}"
asc_title="${OP_ITEM_ASC_KEY:-App Store}"
tap_title="${OP_ITEM_TAP_TOKEN:-Homebrew Tap Token}"
profile_title="${OP_ITEM_PROFILE:-Apple Provisioning Profile}"
nightly_profile_title="${OP_ITEM_PROFILE_NIGHTLY:-Apple Provisioning Profile Nightly}"

# cleanup-repo-secrets only talks to GitHub.
if [[ "${1:-check}" != cleanup-repo-secrets ]]; then
  command -v op >/dev/null || fail "1Password CLI (op) not found."
  op item list --vault "$vault" --format json >"$tmp/items.json" || fail "cannot list vault $vault."
fi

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

dev_id="" asc_id="" tap_id="" profile_id="" nightly_profile_id=""
load_all() {
  dev_id="$(load "$dev_title")"
  asc_id="$(load "$asc_title")"
  tap_id="$(load "$tap_title")"
  profile_id="$(load "$profile_title")"
  nightly_profile_id="$(load "$nightly_profile_title")"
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
  status "$profile_title / .provisionprofile -> MACOS_PROVISIONING_PROFILE (optional)" "$([[ -n "$profile_id" && -n "$(file_name "$profile_id" provisionprofile)" ]] && echo 1 || echo 0)"
  status "$nightly_profile_title / .provisionprofile -> MACOS_PROVISIONING_PROFILE_NIGHTLY (optional)" "$([[ -n "$nightly_profile_id" && -n "$(file_name "$nightly_profile_id" provisionprofile)" ]] && echo 1 || echo 0)"
  return "$missing"
}

case "${1:-check}" in
  check)
    echo "1Password vault: $vault"
    check || fail "required items are missing."
    ;;
  push)
    shift
    # Signing secrets and APPLE_TEAM_ID go to this environment when set; HOMEBREW_TAP_TOKEN stays
    # a repository secret (the tap job runs outside the environment and never signs).
    env_args=()
    case "${1:-}" in
      "") ;;
      --env) [[ -n "${2:-}" ]] || fail "--env needs an environment name"; env_args=(--env "$2") ;;
      --env=*) env_args=(--env "${1#*=}") ;;
      *) fail "unknown push option '$1' (--env <name>)" ;;
    esac
    command -v gh >/dev/null || fail "gh not found."
    check >/dev/null || fail "required items are missing; run '$0 check'."
    base64 <"$(read_file "$dev_id" p12)" | gh secret set CSC_LINK --repo "$repo" ${env_args[@]+"${env_args[@]}"}
    field "$dev_id" password | gh secret set CSC_KEY_PASSWORD --repo "$repo" ${env_args[@]+"${env_args[@]}"}
    gh secret set APPLE_API_KEY --repo "$repo" ${env_args[@]+"${env_args[@]}"} <"$(read_file "$asc_id" p8)"
    asc_key_id "$asc_id" | gh secret set APPLE_API_KEY_ID --repo "$repo" ${env_args[@]+"${env_args[@]}"}
    field "$asc_id" "issuer id" | gh secret set APPLE_API_ISSUER --repo "$repo" ${env_args[@]+"${env_args[@]}"}
    # The Team ID is public (it is in every signature), so it is a variable, not a secret.
    gh variable set APPLE_TEAM_ID --repo "$repo" ${env_args[@]+"${env_args[@]}"} --body "$(field "$dev_id" "team id")"
    if [[ -n "$profile_id" && -n "$(file_name "$profile_id" provisionprofile)" ]]; then
      base64 <"$(read_file "$profile_id" provisionprofile)" |
        gh secret set MACOS_PROVISIONING_PROFILE --repo "$repo" ${env_args[@]+"${env_args[@]}"}
    else
      echo "skipped MACOS_PROVISIONING_PROFILE (not in 1Password yet)"
    fi
    # Profiles are per bundle id; the nightly app (dev.hacker1db.zerobitcode.nightly) has its own.
    if [[ -n "$nightly_profile_id" && -n "$(file_name "$nightly_profile_id" provisionprofile)" ]]; then
      base64 <"$(read_file "$nightly_profile_id" provisionprofile)" |
        gh secret set MACOS_PROVISIONING_PROFILE_NIGHTLY --repo "$repo" ${env_args[@]+"${env_args[@]}"}
    else
      echo "skipped MACOS_PROVISIONING_PROFILE_NIGHTLY (\"$nightly_profile_title\" is not in 1Password yet)"
    fi
    if [[ -n "$tap_id" && -n "$(field "$tap_id" credential)" ]]; then
      field "$tap_id" credential | gh secret set HOMEBREW_TAP_TOKEN --repo "$repo"
    else
      echo "skipped HOMEBREW_TAP_TOKEN (not in 1Password yet)"
    fi
    echo "GitHub secrets updated on $repo${env_args[1]:+ (environment ${env_args[1]})} (values not shown)."
    ;;
  cleanup-repo-secrets)
    # Run after `push --env release`: removes the repository-level copies so only jobs in the
    # protected environment can read the signing secrets. Leaves HOMEBREW_TAP_TOKEN and the
    # repository variable APPLE_TEAM_ID (public) alone. Prints names only.
    command -v gh >/dev/null || fail "gh not found."
    env_name="${2:-release}"
    present="$(gh secret list --repo "$repo" --env "$env_name" --json name --jq '.[].name')" ||
      fail "cannot list secrets of environment $env_name."
    for name in CSC_LINK CSC_KEY_PASSWORD APPLE_API_KEY APPLE_API_KEY_ID APPLE_API_ISSUER \
      MACOS_PROVISIONING_PROFILE MACOS_PROVISIONING_PROFILE_NIGHTLY; do
      if ! grep -qxF "$name" <<<"$present"; then
        echo "kept     $name (environment $env_name does not have it)"
      elif gh secret list --repo "$repo" --json name --jq '.[].name' | grep -qxF "$name"; then
        gh secret delete "$name" --repo "$repo"
        echo "deleted  $name (repository level)"
      else
        echo "absent   $name (repository level)"
      fi
    done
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
    fail "unknown command '$1' (check, push, cleanup-repo-secrets, run)"
    ;;
esac
