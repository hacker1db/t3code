#!/usr/bin/env bash
# Brings upstream T3 Code (pingdotgg/t3code) into this fork.
#
#   scripts/sync-upstream.sh
#
# 1. Fetches upstream's main branch (no tags: upstream's release tags are not the fork's).
# 2. Fast-forwards the local main branch to it. In a bare-repository layout main is checked out
#    in its own worktree; that worktree is fast-forwarded in place and must be clean.
# 3. Merges main into the current branch (unless the current branch is main).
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

if [[ -n "$main_worktree" ]]; then
  if [[ -n "$(git -C "$main_worktree" status --porcelain --untracked-files=no)" ]]; then
    fail "$main_worktree (where $main_branch is checked out) has uncommitted changes."
  fi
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

echo "Merging $main_branch into $current_branch..."
if ! git merge --no-edit "refs/heads/${main_branch}"; then
  echo "sync-upstream: the merge stopped on conflicts. Resolve them and run 'git merge --continue', or 'git merge --abort'." >&2
  exit 1
fi
echo "Merged $main_branch ($(git rev-parse --short "refs/heads/${main_branch}")) into $current_branch."
