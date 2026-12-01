#!/usr/bin/env bash
# Resolves what .github/workflows/fork-release.yml builds for one Zerobit Code release tag, and
# prints it as key=value lines (the workflow appends them to $GITHUB_OUTPUT).
#
#   scripts/fork-release-meta.sh <tag>
#
# Two channels, told apart by the tag alone:
#
#   stable   v<x.y.z>                            e.g. v0.1.0
#   nightly  v<x.y.z>-nightly.<YYYYMMDD>.<n>     e.g. v0.1.0-nightly.20261201.1
#
# A nightly is a semver prerelease, so it sorts below the stable release of the same version, and
# electron-updater reads "nightly" from it as its channel. Anything else is refused. The previous
# tag (for release notes) is the newest earlier tag of the same channel; run it in a clone that
# has the tags (fetch-depth: 0).
set -euo pipefail

if [[ $# -ne 1 ]]; then
  echo "usage: $0 <tag>" >&2
  exit 64
fi

tag="$1"
version="${tag#v}"
# Keep in sync with RELEASE_VERSION_PATTERN and NIGHTLY_VERSION_PATTERN in packages/brand/src/index.ts.
stable_re='^[0-9]+\.[0-9]+\.[0-9]+$'
nightly_re='^[0-9]+\.[0-9]+\.[0-9]+-nightly\.[0-9]{8}\.[0-9]+$'

if [[ "$tag" != v* ]]; then
  channel=""
elif [[ "$version" =~ $stable_re ]]; then
  channel=stable
elif [[ "$version" =~ $nightly_re ]]; then
  channel=nightly
else
  channel=""
fi
if [[ -z "$channel" ]]; then
  echo "::error::Zerobit Code release tags are v<x.y.z> (stable) or v<x.y.z>-nightly.<YYYYMMDD>.<n> (nightly); got $tag." >&2
  exit 1
fi

if [[ "$channel" == nightly ]]; then
  same_channel_re="^v${nightly_re#^}"
  product="Zerobit Code Nightly"
  # electron-updater's GitHub provider reads prereleases for the nightly channel and
  # releases/latest for stable; a nightly must never become latest.
  prerelease=true
  make_latest=false
  feed=nightly
else
  same_channel_re="^v${stable_re#^}"
  product="Zerobit Code"
  prerelease=false
  make_latest=true
  feed=latest
fi

ref="$(git rev-parse --verify --quiet "refs/tags/$tag^{commit}" || true)"
if [[ -z "$ref" ]]; then
  echo "::error::Tag $tag does not exist in this clone." >&2
  exit 1
fi

# The newest other tag of this channel that sorts below this one.
previous_tag="$(
  { git tag --list 'v[0-9]*'; printf '%s\n' "$tag"; } |
    grep -E "$same_channel_re" | sort -u -V |
    awk -v tag="$tag" '$0 == tag { print prev; exit } { prev = $0 }'
)"

echo "channel=$channel"
echo "version=$version"
echo "tag=$tag"
echo "ref=$ref"
echo "previous_tag=$previous_tag"
echo "release_name=$product $tag"
echo "product=$product"
echo "prerelease=$prerelease"
echo "make_latest=$make_latest"
echo "feed=$feed"
