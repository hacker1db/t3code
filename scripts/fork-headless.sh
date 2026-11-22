#!/usr/bin/env bash
# Headless profile for this fork: the server, its web client, the shared packages, and the CLI.
#
#   scripts/fork-headless.sh strip     sparse-check-out only what the headless server and CLI need
#   scripts/fork-headless.sh full      check out everything again (desktop, mobile, marketing, ...)
#   scripts/fork-headless.sh install   install dependencies for the current profile (lockfile untouched)
#   scripts/fork-headless.sh status    show which profile this worktree uses
#   scripts/fork-headless.sh link      put a `t3h` command on PATH that runs this checkout's CLI
#
# Stripping only changes which files this worktree checks out; history and branches keep every
# file, so merges from upstream still apply (git checks out a conflicted file even if it is
# outside the profile). The desktop app you installed keeps working: it attaches to the server
# the CLI or `t3 service` runs.
set -euo pipefail

fail() {
  echo "fork-headless: $*" >&2
  exit 1
}

root="$(git rev-parse --show-toplevel 2>/dev/null)" || fail "run this inside a worktree of the fork."
cd "$root"

# Directories a headless checkout keeps besides every top-level file.
keep=(
  apps/server
  apps/web
  packages
  scripts
  docs
  patches
  infra
  assets
  oxlint-plugin-t3code
  third-party-licenses
  .github
)

case "${1:-status}" in
  strip)
    if [[ -n "$(git status --porcelain --untracked-files=no)" ]]; then
      fail "commit or stash your changes first; stripping removes files from this worktree."
    fi
    git sparse-checkout init --cone
    git sparse-checkout set "${keep[@]}"
    echo "Headless profile on. Kept: ${keep[*]}"
    echo "Run 'scripts/fork-headless.sh install' to install its dependencies."
    ;;
  full)
    git sparse-checkout disable
    echo "Full checkout restored. Run 'vp i' to install the other apps' dependencies."
    ;;
  install)
    vp_bin="$(command -v vp || true)"
    [[ -n "$vp_bin" ]] || vp_bin="$root/node_modules/.bin/vp"
    [[ -x "$vp_bin" ]] || fail "vp not found; install Vite+ or run 'pnpm install' once."
    # The lockfile and patch list name the apps a stripped checkout leaves out: keep the lockfile
    # as committed and let the patches for absent packages go unused.
    pnpm_config_allow_unused_patches=true "$vp_bin" i --frozen-lockfile
    ;;
  status)
    if [[ "$(git config --get core.sparseCheckout || echo false)" == "true" ]]; then
      echo "headless (sparse):"
      git sparse-checkout list | sed 's/^/  /'
    else
      echo "full checkout"
    fi
    ;;
  link)
    bin_dir="${T3H_BIN_DIR:-$HOME/.local/bin}"
    mkdir -p "$bin_dir"
    target="$bin_dir/t3h"
    if [[ -e "$target" ]] && ! grep -q "fork-headless" "$target"; then
      fail "$target exists and was not written by this script; remove it or set T3H_BIN_DIR."
    fi
    cat >"$target" <<EOF
#!/usr/bin/env bash
# Written by scripts/fork-headless.sh link: this fork's t3 CLI, run from source.
exec node "$root/apps/server/src/bin.ts" "\$@"
EOF
    chmod +x "$target"
    echo "Linked $target -> $root/apps/server/src/bin.ts"
    ;;
  *)
    fail "unknown command '$1'. Use strip, full, install, status, or link."
    ;;
esac
