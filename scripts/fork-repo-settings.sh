#!/usr/bin/env bash
# Security settings for the hacker1db/t3code fork, applied through the GitHub API so they are
# reviewable and repeatable (no clicking through repository settings). Idempotent: running it
# again changes nothing that is already right.
#
#   scripts/fork-repo-settings.sh [--dry-run]   print what would be set (default; reads only)
#   scripts/fork-repo-settings.sh --apply       set it (needs admin on the repository)
#
# Sets:
#   - Actions: only GitHub-owned actions and the external actions the fork's own workflows use
#     (computed from fork-release.yml, release-desktop.yml, fork-sync-upstream.yml and
#     .github/actions/**), each pinned to a full commit SHA.
#   - Environment `release`: the repository owner must approve, and only v* release tags deploy (stable v<x.y.z> and nightly v<x.y.z>-nightly.<YYYYMMDD>.<n> both match).
#     fork-release.yml's macOS jobs sign inside it; move the signing secrets there with
#     scripts/fork-signing-secrets.sh push --env release, then cleanup-repo-secrets.
#   - Tag ruleset on refs/tags/v*: only repository admins create, move or delete release tags.
#   - Branch ruleset on the default branch: no deletion, no force push, changes land by PR.
#   - Dependabot vulnerability alerts and private vulnerability reporting.
set -euo pipefail

repo="${GH_REPO:-hacker1db/t3code}"
mode=dry-run
case "${1:---dry-run}" in
  --dry-run) mode=dry-run ;;
  --apply) mode=apply ;;
  -h | --help)
    sed -n '2,18p' "$0" | sed 's/^# \{0,1\}//'
    exit 0
    ;;
  *)
    echo "usage: $0 [--dry-run|--apply]" >&2
    exit 2
    ;;
esac

command -v gh >/dev/null 2>&1 || {
  echo "This needs the GitHub CLI (gh)." >&2
  exit 1
}

root="$(CDPATH='' cd -P -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd)"
tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT

TAG_RULESET="fork release tags"
BRANCH_RULESET="fork default branch"
# GitHub's built-in "Repository admin" role, as a ruleset bypass actor.
REPOSITORY_ADMIN_ROLE_ID=5

# Sends one API request, or prints it in a dry run. Body (JSON) on stdin when $3 is "-".
call() {
  local method="$1" path="$2" body="${3:-}"
  if [[ "$mode" == dry-run ]]; then
    echo "would $method $path"
    [[ "$body" != - ]] || sed 's/^/    /'
    return 0
  fi
  if [[ "$body" == - ]]; then
    gh api --method "$method" "$path" --input - >/dev/null
  else
    gh api --method "$method" "$path" >/dev/null
  fi
  echo "set   $method $path"
}

# --- Actions allow list -----------------------------------------------------------------------

external_actions() {
  local files=(
    "$root/.github/workflows/fork-release.yml"
    "$root/.github/workflows/release-desktop.yml"
    "$root/.github/workflows/fork-sync-upstream.yml"
  )
  while IFS= read -r file; do files+=("$file"); done < <(find "$root/.github/actions" -type f \( -name '*.yml' -o -name '*.yaml' \))
  # `uses: owner/repo[/path]@ref`, minus local (./) and GitHub-owned (actions/, github/) ones.
  sed -n 's/^[[:space:]-]*uses:[[:space:]]*\([^[:space:]#]*\).*/\1/p' "${files[@]}" |
    grep -v '^\./' |
    sed 's/["'\'']//g' |
    awk -F/ '{ split($2, r, "@"); print $1 "/" r[1] "@*" }' |
    grep -Ev '^(actions|github)/' |
    sort -u
}

patterns="$(external_actions)"
[[ -n "$patterns" ]] || {
  echo "found no external actions; refusing to set an empty allow list" >&2
  exit 1
}
python3 -I -c '
import json, sys
print(json.dumps({"enabled": True, "allowed_actions": "selected", "sha_pinning_required": True}))' |
  call PUT "repos/$repo/actions/permissions" -
printf '%s\n' "$patterns" | python3 -I -c '
import json, sys
patterns = [line.strip() for line in sys.stdin if line.strip()]
print(json.dumps({"github_owned_allowed": True, "verified_allowed": False, "patterns_allowed": patterns}))' |
  call PUT "repos/$repo/actions/permissions/selected-actions" -

# --- Environment `release` --------------------------------------------------------------------

owner="${repo%%/*}"
owner_id="$(gh api "users/$owner" --jq .id)"
python3 -I -c '
import json, sys
print(json.dumps({
    "wait_timer": 0,
    "prevent_self_review": False,
    "reviewers": [{"type": "User", "id": int(sys.argv[1])}],
    "deployment_branch_policy": {"protected_branches": False, "custom_branch_policies": True},
}))' "$owner_id" | call PUT "repos/$repo/environments/release" -

release_tag_pattern='v*'
existing_policies=""
if gh api "repos/$repo/environments/release" >/dev/null 2>&1; then
  existing_policies="$(gh api "repos/$repo/environments/release/deployment-branch-policies" \
    --jq '.branch_policies[] | "\(.type // "branch") \(.name)"' 2>/dev/null || true)"
fi
if grep -qxF "tag $release_tag_pattern" <<<"$existing_policies"; then
  echo "ok    environment release deploys tag $release_tag_pattern"
else
  printf '{"name": "%s", "type": "tag"}\n' "$release_tag_pattern" |
    call POST "repos/$repo/environments/release/deployment-branch-policies" -
fi
while read -r type name; do
  [[ -n "$name" && "$type $name" != "tag $release_tag_pattern" ]] || continue
  echo "warning: environment release also deploys $type $name; remove it if it was not intended" >&2
done <<<"$existing_policies"

# --- Rulesets ---------------------------------------------------------------------------------

gh api "repos/$repo/rulesets?includes_parents=false" --paginate --jq '.[] | "\(.id)\t\(.name)"' >"$tmp/rulesets" 2>/dev/null || : >"$tmp/rulesets"

# Creates the ruleset named $1, or replaces the one with that name. Body on stdin.
upsert_ruleset() {
  local name="$1" id
  id="$(awk -F'\t' -v n="$name" '$2 == n { print $1; exit }' "$tmp/rulesets")"
  if [[ -n "$id" ]]; then
    call PUT "repos/$repo/rulesets/$id" -
  else
    call POST "repos/$repo/rulesets" -
  fi
}

python3 -I -c '
import json, sys
print(json.dumps({
    "name": sys.argv[1],
    "target": "tag",
    "enforcement": "active",
    "conditions": {"ref_name": {"include": ["refs/tags/v*"], "exclude": []}},
    "bypass_actors": [
        {"actor_id": int(sys.argv[2]), "actor_type": "RepositoryRole", "bypass_mode": "always"}
    ],
    "rules": [
        {"type": "creation"},
        {"type": "update"},
        {"type": "deletion"},
        {"type": "non_fast_forward"},
    ],
}, indent=2))' "$TAG_RULESET" "$REPOSITORY_ADMIN_ROLE_ID" | upsert_ruleset "$TAG_RULESET"

python3 -I -c '
import json, sys
print(json.dumps({
    "name": sys.argv[1],
    "target": "branch",
    "enforcement": "active",
    "conditions": {"ref_name": {"include": ["~DEFAULT_BRANCH"], "exclude": []}},
    "bypass_actors": [],
    "rules": [
        {"type": "deletion"},
        {"type": "non_fast_forward"},
        {"type": "pull_request", "parameters": {
            "required_approving_review_count": 0,
            "dismiss_stale_reviews_on_push": False,
            "require_code_owner_review": False,
            "require_last_push_approval": False,
            "required_review_thread_resolution": False,
        }},
    ],
}, indent=2))' "$BRANCH_RULESET" | upsert_ruleset "$BRANCH_RULESET"

# --- Vulnerability reporting ------------------------------------------------------------------

call PUT "repos/$repo/vulnerability-alerts"
call PUT "repos/$repo/private-vulnerability-reporting"

if [[ "$mode" == dry-run ]]; then
  echo ""
  echo "dry run: nothing changed. Run with --apply to set these on $repo."
fi
