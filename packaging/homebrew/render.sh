#!/usr/bin/env bash
# Renders the hacker1db/homebrew-tap cask and formula for one Zerobit Code release.
#
#   packaging/homebrew/render.sh <version> <assets-dir> <output-dir>
#
# <assets-dir> holds that release's macOS DMGs (Zerobit-Code-<version>-{arm64,x64}.dmg)
# and CLI archives (t3-<version>-{darwin-arm64,linux-x64,linux-arm64}.tar.gz). The result is
# <output-dir>/Casks/zerobit-code.rb and <output-dir>/Formula/zerobit.rb, ready to copy into the
# tap. .github/workflows/fork-release.yml runs this after publishing the GitHub Release.
set -euo pipefail

if [[ $# -ne 3 ]]; then
  echo "usage: $0 <version> <assets-dir> <output-dir>" >&2
  exit 64
fi

version="$1"
assets="$2"
output="$3"
here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"

# Plain semver, as RELEASE_VERSION_PATTERN in packages/brand/src/index.ts.
if [[ ! "$version" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]]; then
  echo "Zerobit Code versions are plain semver (0.1.0); got $version." >&2
  exit 1
fi

sha256_of() {
  local file="$assets/$1"
  if [[ ! -f "$file" ]]; then
    echo "Missing release asset: $file" >&2
    exit 1
  fi
  if command -v sha256sum >/dev/null 2>&1; then
    sha256sum "$file" | awk '{print $1}'
  else
    shasum -a 256 "$file" | awk '{print $1}'
  fi
}

dmg_arm64="$(sha256_of "Zerobit-Code-${version}-arm64.dmg")"
dmg_x64="$(sha256_of "Zerobit-Code-${version}-x64.dmg")"
cli_darwin_arm64="$(sha256_of "t3-${version}-darwin-arm64.tar.gz")"
cli_linux_x64="$(sha256_of "t3-${version}-linux-x64.tar.gz")"
cli_linux_arm64="$(sha256_of "t3-${version}-linux-arm64.tar.gz")"

render() {
  sed \
    -e "s|@@VERSION@@|${version}|g" \
    -e "s|@@SHA256_DMG_ARM64@@|${dmg_arm64}|g" \
    -e "s|@@SHA256_DMG_X64@@|${dmg_x64}|g" \
    -e "s|@@SHA256_CLI_DARWIN_ARM64@@|${cli_darwin_arm64}|g" \
    -e "s|@@SHA256_CLI_LINUX_X64@@|${cli_linux_x64}|g" \
    -e "s|@@SHA256_CLI_LINUX_ARM64@@|${cli_linux_arm64}|g" \
    "$1" > "$2"
  if grep -q "@@" "$2"; then
    echo "Unrendered placeholder left in $2." >&2
    exit 1
  fi
}

mkdir -p "$output/Casks" "$output/Formula"
render "$here/zerobit-code.rb.in" "$output/Casks/zerobit-code.rb"
render "$here/zerobit.rb.in" "$output/Formula/zerobit.rb"
echo "Rendered $output/Casks/zerobit-code.rb and $output/Formula/zerobit.rb for $version."
