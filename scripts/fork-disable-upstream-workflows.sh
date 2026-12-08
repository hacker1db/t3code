#!/usr/bin/env bash
# One-time setup for the hacker1db/t3code fork: disables upstream's GitHub Actions workflows,
# which expect pingdotgg's Blacksmith runners, secrets and infrastructure (relay, mobile, AUR,
# Vercel, npm). Disabling them in the repository settings, rather than editing the files, keeps
# upstream syncs free of conflicts in .github/workflows.
#
#   scripts/fork-disable-upstream-workflows.sh [--dry-run]
#
# Keeps the fork's release, CI, and PR moderation workflows.
set -euo pipefail

repo="${GH_REPO:-hacker1db/t3code}"
dry_run=false
[[ "${1:-}" == "--dry-run" ]] && dry_run=true

keep=(
  fork-release.yml
  fork-sync-upstream.yml
  release-desktop.yml
  ci.yml
  mobile-fingerprint-check.yml
  agent-context-budget.yml
  pr-vouch.yml
)

command -v gh >/dev/null 2>&1 || {
  echo "This needs the GitHub CLI (gh)." >&2
  exit 1
}

gh workflow list --repo "$repo" --all --json path,state --jq '.[] | "\(.path) \(.state)"' |
  while read -r path state; do
    [[ "$path" == .github/workflows/* ]] || continue
    name="$(basename "$path")"
    for kept in "${keep[@]}"; do
      [[ "$name" == "$kept" ]] && continue 2
    done
    [[ "$state" == "active" ]] || continue
    if $dry_run; then
      echo "would disable $name"
    else
      gh workflow disable "$name" --repo "$repo"
      echo "disabled $name"
    fi
  done
