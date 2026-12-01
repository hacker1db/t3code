#!/usr/bin/env bash
# Brings upstream T3 Code (pingdotgg/t3code) into this fork.
#
#   scripts/sync-upstream.sh
#
# 1. Fetches upstream's main branch (no tags: upstream's release tags are not the fork's).
# 2. Fast-forwards the local main branch to it. In a bare-repository layout main is checked out
#    in its own worktree; that worktree is fast-forwarded in place and must be clean.
# 3. Merges main into the current branch (unless the current branch is main). If main's worktree has
#    uncommitted changes, main is left alone and upstream is merged directly.
# 4. Keeps paths listed in scripts/fork-stripped-paths out of the fork, re-prunes pnpm-lock.yaml
#    when it conflicts, and stages conflicts git rerere already knows how to resolve.
#
# Environment:
#   UPSTREAM_REMOTE  remote name for upstream (default: upstream; added if missing)
#   UPSTREAM_URL     upstream fetch URL (default: https://github.com/pingdotgg/t3code.git)
#   MAIN_BRANCH      branch to sync (default: main)
set -euo pipefail

upstream_remote="${UPSTREAM_REMOTE:-upstream}"
upstream_url="${UPSTREAM_URL:-https://github.com/pingdotgg/t3code.git}"
main_branch="${MAIN_BRANCH:-main}"

fail() {
  echo "sync-upstream: $*" >&2
  exit 1
}

git rev-parse --is-inside-work-tree >/dev/null 2>&1 || fail "run this inside a worktree of the fork."

current_branch="$(git symbolic-ref --quiet --short HEAD)" ||
  fail "HEAD is detached; check out the branch to merge into first."

if [[ -n "$(git status --porcelain --untracked-files=no)" ]]; then
  fail "the current worktree has uncommitted changes; commit or stash them first."
fi

if ! git remote get-url "$upstream_remote" >/dev/null 2>&1; then
  echo "Adding remote $upstream_remote -> $upstream_url"
  git remote add "$upstream_remote" "$upstream_url"
  # Never push to upstream by accident.
  git remote set-url --push "$upstream_remote" DISABLED
fi

echo "Fetching $upstream_remote/$main_branch..."
git fetch --no-tags "$upstream_remote" \
  "+refs/heads/${main_branch}:refs/remotes/${upstream_remote}/${main_branch}"
upstream_ref="refs/remotes/${upstream_remote}/${main_branch}"

# The worktree that has main checked out, if any.
main_worktree="$(
  git worktree list --porcelain |
    awk -v ref="refs/heads/${main_branch}" '
      /^worktree / { path = substr($0, 10) }
      $0 == "branch " ref { print path; exit }
    '
)"

if git show-ref --verify --quiet "refs/heads/${main_branch}"; then
  if ! git merge-base --is-ancestor "refs/heads/${main_branch}" "$upstream_ref"; then
    fail "local $main_branch has commits upstream does not; it can only be fast-forwarded. Move fork work to a feature branch, or reset $main_branch yourself."
  fi
fi

merge_ref="refs/heads/${main_branch}"
if [[ -n "$main_worktree" ]] && [[ -n "$(git -C "$main_worktree" status --porcelain --untracked-files=no)" ]]; then
  echo "Leaving $main_branch alone: $main_worktree has uncommitted changes. Merging $upstream_remote/$main_branch directly."
  merge_ref="$upstream_ref"
elif [[ -n "$main_worktree" ]]; then
  echo "Fast-forwarding $main_branch in $main_worktree..."
  git -C "$main_worktree" merge --ff-only "$upstream_ref"
else
  echo "Fast-forwarding $main_branch..."
  # A fetch refspec without + refuses anything but a fast-forward.
  git fetch . "${upstream_ref}:refs/heads/${main_branch}"
fi

if [[ "$current_branch" == "$main_branch" ]]; then
  echo "$main_branch is now $(git rev-parse --short "refs/heads/${main_branch}")."
  exit 0
fi

echo "Merging $merge_ref into $current_branch..."
merge_ok=true
git -c rerere.autoUpdate=true merge --no-commit --no-ff "$merge_ref" || merge_ok=false
if [[ "$(git rev-parse -q --verify MERGE_HEAD || true)" == "" ]]; then
  if [[ "$merge_ok" == true ]]; then
    echo "$current_branch already has $merge_ref."
    exit 0
  fi
  fail "the merge did not start; see the message above."
fi

stripped_list="$(git rev-parse --show-toplevel)/scripts/fork-stripped-paths"
if [[ -f "$stripped_list" ]]; then
  while IFS= read -r stripped; do
    [[ -z "$stripped" || "$stripped" == \#* ]] && continue
    if [[ -n "$(git ls-files -- "$stripped")" ]]; then
      echo "Keeping $stripped out of the fork."
      git rm -r -q -f --ignore-unmatch -- "$stripped"
    fi
  done <"$stripped_list"
fi

if git diff --name-only --diff-filter=U | grep -qx "pnpm-lock.yaml"; then
  echo "Re-pruning pnpm-lock.yaml from upstream's version..."
  git checkout --theirs -- pnpm-lock.yaml
  vp_bin="$(command -v vp || echo "$(git rev-parse --show-toplevel)/node_modules/.bin/vp")"
  "$vp_bin" i
  git add pnpm-lock.yaml
fi

unresolved="$(git diff --name-only --diff-filter=U)"
if [[ -n "$unresolved" ]]; then
  echo "sync-upstream: these conflicts need you; resolve them, then 'git commit' (or 'git merge --abort'):" >&2
  echo "$unresolved" | sed 's/^/  /' >&2
  exit 1
fi
git commit -q --no-edit
echo "Merged $merge_ref ($(git rev-parse --short "$merge_ref")) into $current_branch."
