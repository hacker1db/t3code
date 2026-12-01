#!/bin/sh
# Installs the Zerobit Code CLI (`zerobit`, alias `zb`) from a GitHub Release archive. Needs only
# sh, tar, sha256sum or shasum, and curl or wget; no Node, npm, or compiler.
#
#   curl -fsSL https://github.com/hacker1db/t3code/releases/latest/download/install.sh | sh
#   curl -fsSL <a nightly release's install.sh> | sh -s -- --channel nightly
#
# Zerobit Code is the hacker1db fork of T3 Code. It never reads or writes stock T3 Code's ~/.t3
# or its `t3` command, and ignores T3CODE_* settings, which are stock T3 Code's.
#
# Channels (--channel <name> or ZEROBIT_CHANNEL; default stable, or the channel of ZEROBIT_VERSION):
#   stable    Zerobit Code: `zerobit` and `zb`, plain v<x.y.z> releases
#   nightly   Zerobit Code Nightly, a separate install: `zerobit-nightly` and `zb-nightly`, its own
#             data home (".../Zerobit Code Nightly", zerobit-code-nightly) and port, and
#             v<x.y.z>-nightly.<YYYYMMDD>.<n> prereleases. It never replaces or shadows the stable
#             commands, so both can be installed side by side in the same bin folder.
#
# Environment:
#   ZEROBIT_CHANNEL           stable or nightly (as --channel)
#   ZEROBIT_VERSION           exact version to install (default: the newest of the channel)
#   ZEROBIT_HOME              data home (default: the channel's; stable is
#                             ~/Library/Application Support/Zerobit Code on macOS,
#                             ${XDG_DATA_HOME:-~/.local/share}/zerobit-code on Linux)
#   ZEROBIT_INSTALL_BIN_DIR   where the commands go (default: ~/.local/bin)
#   ZEROBIT_RELEASE_BASE_URL  mirror for releases/download (default: GitHub)
#
# The archive is unpacked into $ZEROBIT_HOME/runtime/versions/<version>, the
# same layout `zerobit service install` uses, so the service reuses this download
# instead of fetching the release again.
set -eu

usage_fail() {
  printf 'zerobit install: %s\nusage: install.sh [--channel stable|nightly]\n' "$1" >&2
  exit 2
}
channel="${ZEROBIT_CHANNEL:-}"
while [ $# -gt 0 ]; do
  case "$1" in
    --channel) [ $# -ge 2 ] || usage_fail "--channel needs stable or nightly"; channel="$2"; shift ;;
    --channel=*) channel="${1#*=}" ;;
    -h | --help) sed -n '2,32p' "$0" 2>/dev/null | sed 's/^# \{0,1\}//'; exit 0 ;;
    *) usage_fail "unknown argument $1" ;;
  esac
  shift
done
version="${ZEROBIT_VERSION:-}"
version="${version#v}"
# Keep in sync with RELEASE_VERSION_PATTERN and NIGHTLY_VERSION_PATTERN in packages/brand/src/index.ts.
stable_re='^[0-9]+\.[0-9]+\.[0-9]+$'
nightly_re='^[0-9]+\.[0-9]+\.[0-9]+-nightly\.[0-9]{8}\.[0-9]+$'
version_channel=
if [ -n "$version" ]; then
  if printf '%s\n' "$version" | grep -Eq "$nightly_re"; then version_channel=nightly
  elif printf '%s\n' "$version" | grep -Eq "$stable_re"; then version_channel=stable
  else
    printf '\nzerobit install: Zerobit Code versions are 0.1.0 (stable) or 0.1.0-nightly.20261201.1 (nightly); got %s\n' "$version" >&2
    exit 1
  fi
fi
case "${channel:-$version_channel}" in
  "" | stable) channel=stable ;;
  nightly) channel=nightly ;;
  *) usage_fail "unknown channel ${channel}; use stable or nightly" ;;
esac
if [ -n "$version_channel" ] && [ "$version_channel" != "$channel" ]; then
  usage_fail "${version} is a ${version_channel} version, not ${channel}"
fi
# The channel's identity, as packages/brand resolves it (BRAND_CHANNELS, forkCliCommandNames).
if [ "$channel" = nightly ]; then
  product="Zerobit Code Nightly" home_darwin="Zerobit Code Nightly" home_linux="zerobit-code-nightly"
  cli_name=zerobit-nightly cli_alias=zb-nightly
else
  product="Zerobit Code" home_darwin="Zerobit Code" home_linux="zerobit-code"
  cli_name=zerobit cli_alias=zb
fi

repo="hacker1db/t3code"
base_url="${ZEROBIT_RELEASE_BASE_URL:-https://github.com/${repo}/releases/download}"
# Zerobit's own data home, as brandDataDirectory in packages/brand resolves it.
case "$(uname -s)" in
  Darwin) default_home="$HOME/Library/Application Support/${home_darwin}" ;;
  *)
    case "${XDG_DATA_HOME:-}" in
      /*) default_home="$XDG_DATA_HOME/${home_linux}" ;;
      *) default_home="$HOME/.local/share/${home_linux}" ;;
    esac
    ;;
esac
t3_home="${ZEROBIT_HOME:-$default_home}"
case "$t3_home" in
  /*) ;;
  *)
    # Preserve cwd's trailing newlines; trim only pwd's newline and the sentinel.
    t3_cwd="$(pwd -P && printf .)"
    t3_home="${t3_cwd%??}/$t3_home"
    ;;
esac
bin_dir="${ZEROBIT_INSTALL_BIN_DIR:-$HOME/.local/bin}"
# Trailing slashes would put `//` in the paths the command guard compares.
while [ "${t3_home%/}" != "$t3_home" ] && [ "$t3_home" != / ]; do t3_home="${t3_home%/}"; done
while [ "${bin_dir%/}" != "$bin_dir" ] && [ "$bin_dir" != / ]; do bin_dir="${bin_dir%/}"; done
# Absolute, so the PATH hint never adds a folder that changes with the working directory.
case "$bin_dir" in /*) ;; *) bin_dir="$PWD/$bin_dir" ;; esac

fail() {
  printf '\nzerobit install: %s\n' "$1" >&2
  exit 1
}

# ANSI stays on stderr, so `curl ... | sh` still gets progress.
interactive=false
if [ -t 2 ] && [ "${TERM:-}" != dumb ]; then interactive=true; fi
reset= bold= muted= accent= green=
if "$interactive" && [ -z "${NO_COLOR:-}" ]; then
  reset="$(printf '\033[0m')"; bold="$(printf '\033[1m')"
  muted="$(printf '\033[2m')"; accent="$(printf '\033[94m')"; green="$(printf '\033[32m')"
fi
step() {
  if "$interactive"; then printf '\r\033[2K  %s%s%s' "$muted" "$1" "$reset" >&2
  else printf '  %s\n' "$1" >&2; fi
}
if "$interactive"; then
  printf '\n%s  %s%s  %sCLI installer%s\n\n' "$bold" "$product" "$reset" "$muted" "$reset" >&2
fi
step "Finding your release..."

# Sleeps 1, 2, then 4 s before retrying a 408, 429, 5xx, or network error. Not curl
# --retry: older curl waits out any Retry-After, however long.
backoff() {
  case "$1" in 408 | 429) ;; 4??) return 1 ;; esac
  [ "$2" -lt 4 ] && sleep "$((1 << ($2 - 1)))"
}

# Exit 44 on a 404 so callers can tell "no such asset" from a network failure.
fetch() {
  if command -v curl >/dev/null 2>&1; then
    attempt=1
    while :; do
      code=0; status="$(curl -sSL -H "Accept: ${3:-*/*}" -w '%{http_code}' "$1" -o "$2")" || code=$?
      case "$code:$status" in 0:2??) break ;; esac
      backoff "$status" "$attempt" || break
      attempt=$((attempt + 1))
    done
    [ "$code" -eq 0 ] || return 1
    case "$status" in
      2??) return 0 ;;
      404) return 44 ;;
      *) printf 'GET %s returned HTTP %s\n' "$1" "$status" >&2; return 1 ;;
    esac
  elif command -v wget >/dev/null 2>&1; then
    wget -q --server-response --header="Accept: ${3:-*/*}" "$1" -O "$2" 2>"$2.headers" && rm -f "$2.headers" && return 0
    if grep -q ' 404 ' "$2.headers" 2>/dev/null; then rm -f "$2.headers"; return 44; fi
    cat "$2.headers" >&2; rm -f "$2.headers"; return 1
  else
    fail "curl or wget is required"
  fi
}

mb() {
  tenths=$((($1 * 10 + 524288) / 1048576))
  printf '%s.%s' "$((tenths / 10))" "$((tenths % 10))"
}
download_start() {
  if command -v curl >/dev/null 2>&1; then
    curl -fsSL -w '%{http_code}' -D "$2.headers" "$1" -o "$2" >"$2.status" 2>"$2.errors" &
  else
    wget -q --server-response "$1" -O "$2" 2>"$2.headers" &
  fi
  download_pid=$!
}
# Reaps the finished download, then restarts it if curl hit a transient error.
download_retry() {
  result=0; wait "$download_pid" || result=$?
  download_pid=
  [ "$result" -ne 0 ] && [ -f "$2.status" ] && backoff "$(cat "$2.status")" "$attempt" || return 1
  attempt=$((attempt + 1))
  download_start "$1" "$2"
}
# Poll the file written by the downloader; no progress-output parsing or extra request.
download() {
  if ! "$interactive"; then fetch "$1" "$2"; return; fi
  attempt=1
  download_start "$1" "$2"
  previous=-1
  cr="$(printf '\r')"
  while kill -0 "$download_pid" 2>/dev/null || download_retry "$1" "$2"; do
    bytes=0; total=0
    if [ -f "$2" ]; then bytes="$(wc -c < "$2")"; fi
    if [ -f "$2.headers" ]; then
      while read -r key value; do
        case "$key" in
          HTTP/*) total=0 ;;
          [Cc]ontent-[Ll]ength:) total="${value%"$cr"}" ;;
        esac
      done < "$2.headers"
    fi
    case "$total" in ''|*[!0-9]*) total=0 ;; esac
    if [ "$bytes" -ne "$previous" ]; then
      if [ "$total" -gt 0 ]; then
        percent=$((bytes * 100 / total)); [ "$percent" -le 100 ] || percent=100
        filled=$((percent * 32 / 100)); bar=; rest=; n=0
        while [ "$n" -lt 32 ]; do
          if [ "$n" -lt "$filled" ]; then bar="${bar}■"; else rest="${rest}·"; fi
          n=$((n + 1))
        done
        printf '\r\033[2K  %s%s%s%s%s %3d%%  %s%s / %s MB%s' "$accent" "$bar" "$reset$muted" "$rest" "$reset" "$percent" "$muted" "$(mb "$bytes")" "$(mb "$total")" "$reset" >&2
      else
        printf '\r\033[2K  %sDownloading%s  %s MB' "$muted" "$reset" "$(mb "$bytes")" >&2
      fi
      previous="$bytes"
    fi
    sleep 0.1
  done
  if [ "$result" -ne 0 ]; then
    printf '\n' >&2
    if [ -f "$2.errors" ]; then cat "$2.errors" >&2; else cat "$2.headers" >&2; fi
    return "$result"
  fi
  size="$(mb "$(wc -c < "$2")")"
  printf '\r\033[2K  %s■■■■■■■■■■■■■■■■■■■■■■■■■■■■■■■■%s 100%%  %s%s / %s MB%s\n' "$accent" "$reset" "$muted" "$size" "$size" "$reset" >&2
  rm -f "$2.headers" "$2.errors" "$2.status"
}

case "$(uname -s)" in
  Darwin) platform="darwin" ;;
  Linux) platform="linux" ;;
  *) fail "unsupported operating system $(uname -s); use the desktop app or npm" ;;
esac
case "$(uname -m)" in
  arm64 | aarch64) arch="arm64" ;;
  x86_64 | amd64) arch="x64" ;;
  *) fail "unsupported architecture $(uname -m)" ;;
esac
if [ "${platform}-${arch}" = darwin-x64 ]; then
  fail "there is no zerobit CLI for Intel Macs. Install the desktop app from https://github.com/${repo}/releases, or run a server from source: https://github.com/${repo}/blob/main/docs/user/install.md#intel-macs"
fi
command -v tar >/dev/null 2>&1 || fail "tar is required"
if command -v sha256sum >/dev/null 2>&1; then
  checksum() { sha256sum < "$1" | cut -d' ' -f1; }
elif command -v shasum >/dev/null 2>&1; then
  checksum() { shasum -a 256 < "$1" | cut -d' ' -f1; }
else
  fail "sha256sum or shasum is required"
fi

# Stable releases are plain semver and marked latest; nightlies are prereleases tagged
# v<x.y.z>-nightly.<YYYYMMDD>.<n>, found on the releases API (newest first).
if [ -z "$version" ]; then
  if [ "$channel" = stable ]; then
    tag_pattern='v\([0-9][0-9]*\.[0-9][0-9]*\.[0-9][0-9]*\)'
  else
    tag_pattern='v\([0-9][0-9]*\.[0-9][0-9]*\.[0-9][0-9]*-nightly\.[0-9]\{8\}\.[0-9][0-9]*\)'
  fi
  tmp_index="$(mktemp)"
  if [ "$channel" = stable ]; then
    # release.yml marks only plain stable releases latest. This is a github.com
    # page, so it is not cut off by a page of newer nightlies or the API quota.
    fetch "https://github.com/${repo}/releases/latest" "$tmp_index" application/json
    version="$(sed -n "s/.*\"tag_name\": *\"${tag_pattern}\".*/\1/p" "$tmp_index" | head -n 1)"
  else
    page=1
    while [ -z "$version" ] && [ "$page" -le 10 ]; do
      fetch "https://api.github.com/repos/${repo}/releases?per_page=100&page=${page}" "$tmp_index"
      version="$(sed -n "s/.*\"tag_name\": *\"${tag_pattern}\".*/\1/p" "$tmp_index" | head -n 1)"
      grep -q '"tag_name"' "$tmp_index" || break
      page=$((page + 1))
    done
  fi
  rm -f "$tmp_index"
  [ -n "$version" ] || fail "could not find a ${channel} release; set ZEROBIT_VERSION"
fi

stem="t3-${version}-${platform}-${arch}"
archive="${stem}.tar.gz"
versions_dir="${t3_home}/runtime/versions"
target_dir="${versions_dir}/${version}"

if [ -f "${target_dir}/.install-complete" ] && [ "$(cat "${target_dir}/.install-complete")" = "$version" ]; then
  step "Version ${version} is already downloaded."
else
  mkdir -p "$versions_dir"
  staging="$(mktemp -d "${versions_dir}/.staging-XXXXXX")"
  download_pid=
  trap '[ -z "$download_pid" ] || { kill "$download_pid" 2>/dev/null || true; wait "$download_pid" 2>/dev/null || true; }; rm -rf "$staging"' EXIT
  trap 'printf "\n" >&2; exit 130' INT
  trap 'printf "\n" >&2; exit 143' TERM

  if "$interactive"; then printf '\r\033[2K' >&2; fi
  printf '  %sInstalling%s %s %s%s%s\n\n' "$muted" "$reset" "$product" "$bold" "$version" "$reset" >&2
  step "Downloading..."
  fetch_status=0
  fetch "${base_url}/v${version}/SHA256SUMS" "${staging}/SHA256SUMS" || fetch_status=$?
  if [ "$fetch_status" -eq 44 ]; then
    fail "zerobit ${version} has no release archive for ${platform}-${arch}"
  elif [ "$fetch_status" -ne 0 ]; then
    fail "could not download the release checksums"
  fi
  expected="$(grep " \*\{0,1\}${archive}\$" "${staging}/SHA256SUMS" | cut -d' ' -f1)"
  [ -n "$expected" ] || fail "zerobit ${version} has no release archive for ${platform}-${arch}"
  download "${base_url}/v${version}/${archive}" "${staging}/${archive}" || fail "could not download ${archive}"

  step "Verifying the download..."
  actual="$(checksum "${staging}/${archive}")"
  [ "$actual" = "$expected" ] || fail "checksum mismatch for ${archive}"

  step "Extracting Zerobit Code..."
  tar -xzf "${staging}/${archive}" -C "$staging" --strip-components=1
  rm -f "${staging}/${archive}" "${staging}/SHA256SUMS"
  # A Zerobit runtime names itself `zerobit`; anything else is not this release's.
  case "$("${staging}/t3" --version 2>/dev/null || true)" in
    "zerobit v${version}") ;;
    *) fail "the downloaded executable does not run as zerobit ${version}" ;;
  esac
  printf '%s\n' "$version" > "${staging}/.install-complete"

  rm -rf "$target_dir"
  mv "$staging" "$target_dir"
  # When a concurrent install published first, mv moved this copy inside it; keep only theirs.
  rm -rf "${target_dir}/${staging##*/}"
  trap - EXIT
fi

step "Setting up the ${cli_name} and ${cli_alias} commands..."
mkdir -p "$bin_dir"
# Exec by absolute path: through a symlink, argv0 is the link, and the Cursor SDK looks for its
# helpers beside it. zerobit update and zerobit install write the same script.
nl='
'
launcher_head="#!/bin/sh${nl}exec '"
launcher_tail="' \"\$@\"${nl}"
# The x keeps a trailing newline in the path through command substitution.
launcher_script() {
  quoted="$(printf '%sx' "$1" | sed "s/'/'\\\\''/g")"
  printf '%s%s%s' "$launcher_head" "${quoted%x}" "$launcher_tail"
}
# The executable an unedited launcher script at $1 runs; a user's own wrapper prints nothing.
script_t3() {
  [ -f "$1" ] && [ ! -L "$1" ] && [ "$(wc -c < "$1")" -le 4096 ] || return 0
  contents="$(cat "$1"; printf x)"
  contents="${contents%x}"
  case "$contents" in "$launcher_head"*"$launcher_tail") ;; *) return 0 ;; esac
  quoted="${contents#"$launcher_head"}"
  unquoted="$(printf '%sx' "${quoted%"$launcher_tail"}" | sed "s/'\\\\''/'/g")"
  unquoted="${unquoted%x}"
  [ -n "$unquoted" ] && [ "$(launcher_script "$unquoted"; printf x)" = "${contents}x" ] && printf '%s' "$unquoted"
  return 0
}
# Replace only this home's own launchers: into its versions, or the desktop app's launcher.
# Anything else (a user's script, a copied binary, stock T3 Code's t3) belongs to someone else.
# Exactly <versions>/<version>/t3 ($1 under $2), never another program inside a version.
version_t3() {
  case "$1" in "$2"/*) ;; *) return 1 ;; esac
  case "${1#"$2"/}" in */*/*) return 1 ;; */t3) return 0 ;; *) return 1 ;; esac
}
real_versions_dir="$(CDPATH='' cd -P -- "$versions_dir" && pwd)"
launchers="${t3_home}/runtime/launchers"
# install_launcher <name>: writes ${bin_dir}/<name> unless something not ours is there.
install_launcher() {
  slot="${bin_dir}/$1"
  slot_empty=true
  if [ -e "$slot" ] || [ -L "$slot" ]; then
    slot_empty=false
    owned=false
    if [ -L "$slot" ]; then
      existing="$(readlink "$slot" 2>/dev/null || true)"
      case "$existing" in /*) ;; *) existing="${bin_dir}/${existing}" ;; esac
    else
      existing="$(script_t3 "$slot")"
    fi
    if [ -n "$existing" ]; then
      # Through a symlinked home the path names the alias; resolve its folder to compare.
      existing_dir="$(CDPATH='' cd -P -- "$(dirname -- "$existing")" 2>/dev/null && pwd || true)"
      # The text alone counts only without . or .. segments (a pruned version leaves a dangling path).
      case "$existing" in
        */./* | */../* | */. | */..) ;;
        *)
          if version_t3 "$existing" "$versions_dir" || version_t3 "$existing" "$real_versions_dir" ||
            [ "$existing" = "${t3_home}/bin/zerobit" ]; then owned=true; fi
          ;;
      esac
      if [ -n "$existing_dir" ] && version_t3 "${existing_dir}/${existing##*/}" "$real_versions_dir"; then
        owned=true
      fi
    fi
    "$owned" || fail "another $1 is already at ${slot}. Remove it and run this again, or run ${target_dir}/t3 directly."
  fi
  launcher_tmp="$(mktemp "${bin_dir}/.zerobit.XXXXXX")"
  trap 'rm -f "$launcher_tmp"' EXIT
  trap 'exit 130' INT
  trap 'exit 143' TERM
  launcher_script "${target_dir}/t3" > "$launcher_tmp"
  chmod 755 "$launcher_tmp"
  # An empty spot is hard-linked without -f, so a file that appears after the check above is kept.
  if "$slot_empty"; then
    ln "$launcher_tmp" "$slot" || fail "could not write ${slot}; something else was created there."
  else
    # Known race, accepted: a file written here after the ownership check above is overwritten.
    # mv replaces a legacy symlink rather than writing through it.
    mv -f "$launcher_tmp" "$slot"
  fi
  rm -f "$launcher_tmp"
  trap - EXIT
  # Pruning keeps what this launcher points at; a background service cannot see bin_dir otherwise.
  launcher="$(CDPATH='' cd -P -- "$bin_dir" && pwd)/$1"
  grep -qxF "$launcher" "$launchers" 2>/dev/null || printf '%s\n' "$launcher" >> "$launchers"
}
install_launcher "$cli_name"
install_launcher "$cli_alias"
if "$interactive"; then printf '\r\033[2K' >&2; fi
printf '  %sInstalled %s %s%s\n\n' "$green" "$product" "$version" "$reset" >&2
# The folder a shell reads its startup file from: $1 when set and safe to paste, else $2 when
# unset. A set but unsafe folder prints nothing, since the default would never be read.
read_from() {
  case "$1" in
    "") printf '%s' "$2" ;;
    /*) case "$1" in *[!A-Za-z0-9_./-]*) ;; *) printf '%s' "$1" ;; esac ;;
  esac
}
# A command to paste for zsh, Linux bash, or fish, like `zerobit install` prints. macOS bash reads only
# one of several startup files, so no single file is safe to change there.
path_command=
path_rest="$bin_dir"
path_prefix=
case "$bin_dir" in "$HOME"/*) path_rest="${bin_dir#"$HOME"}" path_prefix='$HOME' ;; esac
case "$path_rest" in *[!A-Za-z0-9_./-]*) path_rest= ;; esac
if [ -n "$path_rest" ]; then
  # Last on PATH, so it never shadows another command.
  path_line="export PATH=\"\$PATH:${path_prefix}${path_rest}\""
  shell_name="${SHELL:-}"
  case "${shell_name##*/}" in
    zsh)
      # zsh reads .zshrc from ZDOTDIR when it is set; ~/.zshrc would never be read then.
      zsh_dir="$(read_from "${ZDOTDIR:-}" '~')"
      [ -z "$zsh_dir" ] || path_command="printf '\\n%s\\n' '${path_line}' >> ${zsh_dir}/.zshrc" ;;
    bash) [ "$platform" = darwin ] || path_command="printf '\\n%s\\n' '${path_line}' >> ~/.bashrc" ;;
    fish)
      # --path changes $PATH itself; fish_user_paths would go ahead of the system folders.
      config_dir="$(read_from "${XDG_CONFIG_HOME:-}" '~/.config')"
      fish_dir="${config_dir}/fish"
      [ -z "$config_dir" ] || path_command="mkdir -p ${fish_dir} && printf '\\n%s\\n' 'fish_add_path --append --path ${path_prefix}${path_rest}' >> ${fish_dir}/config.fish" ;;
  esac
fi
# A command of the same name earlier on PATH runs instead; the PATH command adds this folder last.
# A PATH entry with a trailing slash gives `dir//zerobit`.
first_t3="$(command -v "$cli_name" 2>/dev/null | tr -s / || true)"
case "$first_t3" in "" | "${bin_dir}/${cli_name}") first_t3= ;; esac
if [ -n "$first_t3" ]; then
  printf '  Another %s at %s runs first, so run %s%s/%s%s to use this one.\n\n' "$cli_name" "$first_t3" "$bold" "$bin_dir" "$cli_name" "$reset"
else
  case ":${PATH}:" in
    *":${bin_dir}:"* | *":${bin_dir}/:"*) printf '  Run %s%s%s (or %s) to use %s here, or %s%s up%s to use it from your other devices.\n\n' "$bold" "$cli_name" "$reset" "$cli_alias" "$product" "$bold" "$cli_name" "$reset" ;;
    *)
      if [ -n "$path_command" ]; then
        printf '  %s is not on your PATH yet. Add it with:\n\n    %s\n\n  Then open a new terminal and run %s%s%s.\n\n' "$bin_dir" "$path_command" "$bold" "$cli_name" "$reset"
      else
        printf '  Add %s to your PATH, then run %s%s%s.\n\n' "$bin_dir" "$bold" "$cli_name" "$reset"
      fi
      ;;
  esac
fi
