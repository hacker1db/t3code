#!/usr/bin/env bash
# Apple signing and release secrets for this fork, read from 1Password (never from files on disk).
#
#   scripts/fork-signing-secrets.sh check            show which 1Password items/fields are present
#   scripts/fork-signing-secrets.sh push             copy them into GitHub secrets on the fork repo
#   scripts/fork-signing-secrets.sh run -- <cmd...>  run a local command (e.g. the TestFlight script)
#                                                    with APPLE_TEAM_ID / ASC_KEY_* set from 1Password
#
# Expected items in the 1Password vault (default "Automation", override with OP_VAULT):
#
#   "Apple Developer ID"         file "developer-id.p12", fields "password", "team id"
#   "App Store Connect API Key"  file "AuthKey.p8", fields "key id", "issuer id"
#   "Homebrew Tap Token"         field "credential" (fine-grained PAT, Contents: read/write on the tap)
#   "Apple Provisioning Profile" file "developer-id.provisionprofile" (optional until created)
#
# No value is ever printed. Secrets travel op -> pipe -> gh, or into a 0600 temp file that is
# deleted on exit. Running it again overwrites the GitHub secrets with the same values.
set -euo pipefail

vault="${OP_VAULT:-Automation}"
repo="${T3CODE_FORK_REPO:-hacker1db/t3code}"

fail() {
  echo "fork-signing-secrets: $*" >&2
  exit 1
}

command -v op >/dev/null || fail "1Password CLI (op) not found."

ref() { printf 'op://%s/%s/%s' "$vault" "$1" "$2"; }

has() { op read --no-newline "$(ref "$1" "$2")" >/dev/null 2>&1; }

tmp="$(mktemp -d)"
chmod 700 "$tmp"
trap 'rm -rf "$tmp"' EXIT

read_file() { # item, file name -> path of a 0600 copy
  local out="$tmp/$2"
  op read --force --out-file "$out" "$(ref "$1" "$2")" >/dev/null
  chmod 600 "$out"
  printf '%s' "$out"
}

items=(
  "Apple Developer ID|developer-id.p12|required"
  "Apple Developer ID|password|required"
  "Apple Developer ID|team id|required"
  "App Store Connect API Key|AuthKey.p8|required"
  "App Store Connect API Key|key id|required"
  "App Store Connect API Key|issuer id|required"
  "Homebrew Tap Token|credential|optional"
  "Apple Provisioning Profile|developer-id.provisionprofile|optional"
)

check() {
  local missing=0 entry item field need
  for entry in "${items[@]}"; do
    IFS='|' read -r item field need <<<"$entry"
    if has "$item" "$field"; then
      echo "  ok       $item / $field"
    else
      echo "  missing  $item / $field ($need)"
      [[ "$need" == required ]] && missing=1
    fi
  done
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
    base64 <"$(read_file "Apple Developer ID" developer-id.p12)" |
      gh secret set CSC_LINK --repo "$repo"
    op read --no-newline "$(ref "Apple Developer ID" password)" |
      gh secret set CSC_KEY_PASSWORD --repo "$repo"
    gh secret set APPLE_API_KEY --repo "$repo" \
      <"$(read_file "App Store Connect API Key" AuthKey.p8)"
    op read --no-newline "$(ref "App Store Connect API Key" "key id")" |
      gh secret set APPLE_API_KEY_ID --repo "$repo"
    op read --no-newline "$(ref "App Store Connect API Key" "issuer id")" |
      gh secret set APPLE_API_ISSUER --repo "$repo"
    # The Team ID is public (it is in every signature), so it is a variable, not a secret.
    gh variable set APPLE_TEAM_ID --repo "$repo" \
      --body "$(op read --no-newline "$(ref "Apple Developer ID" "team id")")"
    if has "Apple Provisioning Profile" developer-id.provisionprofile; then
      base64 <"$(read_file "Apple Provisioning Profile" developer-id.provisionprofile)" |
        gh secret set MACOS_PROVISIONING_PROFILE --repo "$repo"
    else
      echo "skipped MACOS_PROVISIONING_PROFILE (not in 1Password yet)"
    fi
    if has "Homebrew Tap Token" credential; then
      op read --no-newline "$(ref "Homebrew Tap Token" credential)" |
        gh secret set HOMEBREW_TAP_TOKEN --repo "$repo"
    else
      echo "skipped HOMEBREW_TAP_TOKEN (not in 1Password yet)"
    fi
    echo "GitHub secrets updated on $repo (values not shown)."
    ;;
  run)
    shift
    [[ "${1:-}" == "--" ]] && shift
    [[ $# -gt 0 ]] || fail "usage: $0 run -- <command...>"
    APPLE_TEAM_ID="$(op read --no-newline "$(ref "Apple Developer ID" "team id")")"
    ASC_KEY_ID="$(op read --no-newline "$(ref "App Store Connect API Key" "key id")")"
    ASC_ISSUER_ID="$(op read --no-newline "$(ref "App Store Connect API Key" "issuer id")")"
    # xcodebuild wants the key as a file named AuthKey_<id>.p8.
    ASC_KEY_PATH="$tmp/AuthKey_${ASC_KEY_ID}.p8"
    op read --force --out-file "$ASC_KEY_PATH" "$(ref "App Store Connect API Key" AuthKey.p8)" >/dev/null
    chmod 600 "$ASC_KEY_PATH"
    export APPLE_TEAM_ID ASC_KEY_ID ASC_ISSUER_ID ASC_KEY_PATH
    "$@"
    ;;
  *)
    fail "unknown command '$1' (check, push, run)"
    ;;
esac
