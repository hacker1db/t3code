#!/usr/bin/env bash
# Builds the hacker1db fork's iOS and iPad app on this Mac, without EAS, and uploads it to
# TestFlight under your own Apple Developer account. The fork identity (bundle ID
# dev.hacker1db.t3code.mobile, no relay, Clerk, traces or OTA updates) comes from
# T3CODE_FORK_MOBILE=1 in apps/mobile/app.config.ts.
#
#   scripts/fork-mobile-testflight.sh [--dry-run] [--export-only] [--version <x.y.z-h1db.n>]
#
# Inputs (environment):
#   APPLE_TEAM_ID   10-character Team ID
#   ASC_KEY_PATH    App Store Connect API key (.p8), role App Manager or Admin
#   ASC_KEY_ID      the key's ID
#   ASC_ISSUER_ID   the key's issuer ID
#   T3CODE_MOBILE_BUILD_NUMBER  optional CFBundleVersion override
#
# The version defaults to the newest `v*-h1db.*` tag. CFBundleShortVersionString is its upstream
# part (0.1.13 for 0.1.13-h1db.2); CFBundleVersion is major*1000000 + minor*10000 + patch*100 + n
# (11302), so it rises with every fork release and is the same when a release is rebuilt.
# Running it again for an uploaded build skips the upload.
set -euo pipefail

repo_root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
mobile_dir="$repo_root/apps/mobile"
build_dir="$mobile_dir/build/fork-testflight"

dry_run=false
export_only=false
fork_version="${T3CODE_FORK_VERSION:-}"
while [[ $# -gt 0 ]]; do
  case "$1" in
    --dry-run) dry_run=true ;;
    --export-only) export_only=true ;;
    --version)
      fork_version="${2:?--version needs a value such as 0.1.13-h1db.1}"
      shift
      ;;
    -h | --help)
      sed -n '2,19p' "${BASH_SOURCE[0]}" | sed 's/^# \{0,1\}//'
      exit 0
      ;;
    *)
      echo "Unknown argument: $1" >&2
      exit 2
      ;;
  esac
  shift
done

run() {
  printf '+'
  printf ' %q' "$@"
  printf '\n'
  $dry_run || "$@"
}

[[ "$(uname -s)" == "Darwin" ]] || {
  echo "iOS builds need macOS with Xcode." >&2
  exit 1
}

missing=()
for name in APPLE_TEAM_ID ASC_KEY_PATH ASC_KEY_ID ASC_ISSUER_ID; do
  [[ -n "${!name:-}" ]] || missing+=("$name")
done
if [[ ${#missing[@]} -gt 0 ]]; then
  if $dry_run; then
    echo "note: ${missing[*]} not set; a real run stops here." >&2
    APPLE_TEAM_ID="${APPLE_TEAM_ID:-TEAMID0000}"
    ASC_KEY_PATH="${ASC_KEY_PATH:-/path/to/AuthKey.p8}"
    ASC_KEY_ID="${ASC_KEY_ID:-KEYID}"
    ASC_ISSUER_ID="${ASC_ISSUER_ID:-ISSUER}"
  else
    echo "Set ${missing[*]} (see docs/fork-release.md, \"Mobile app\")." >&2
    exit 1
  fi
fi
if ! $dry_run; then
  [[ -f "$ASC_KEY_PATH" ]] || {
    echo "ASC_KEY_PATH does not point to a file." >&2
    exit 1
  }
  for tool in xcodebuild pod npx; do
    command -v "$tool" >/dev/null 2>&1 || {
      echo "This needs $tool." >&2
      exit 1
    }
  done
fi
# xcodebuild resolves a relative key path against its own working directory.
asc_key_path="$ASC_KEY_PATH"
if key_dir="$(cd "$(dirname "$ASC_KEY_PATH")" 2>/dev/null && pwd)"; then
  asc_key_path="$key_dir/$(basename "$ASC_KEY_PATH")"
fi

if [[ -z "$fork_version" ]]; then
  fork_version="$(git -C "$repo_root" tag --list 'v*-h1db.*' --sort=-v:refname | head -n 1)"
  fork_version="${fork_version#v}"
fi
fork_version="${fork_version#v}"
if [[ ! "$fork_version" =~ ^([0-9]+)\.([0-9]+)\.([0-9]+)-h1db\.([0-9]+)$ ]]; then
  echo "Fork versions look like 0.1.13-h1db.1 (got '${fork_version}'); pass --version or tag a release." >&2
  exit 1
fi
major="${BASH_REMATCH[1]}" minor="${BASH_REMATCH[2]}" patch="${BASH_REMATCH[3]}" n="${BASH_REMATCH[4]}"
marketing_version="$major.$minor.$patch"
if [[ -n "${T3CODE_MOBILE_BUILD_NUMBER:-}" ]]; then
  build_number="$T3CODE_MOBILE_BUILD_NUMBER"
else
  for part in "$minor" "$patch" "$n"; do
    ((10#$part < 100)) || {
      echo "Set T3CODE_MOBILE_BUILD_NUMBER: $fork_version does not fit the default build number." >&2
      exit 1
    }
  done
  build_number=$((10#$major * 1000000 + 10#$minor * 10000 + 10#$patch * 100 + 10#$n))
fi
[[ "$build_number" =~ ^[0-9]+(\.[0-9]+){0,2}$ ]] || {
  echo "T3CODE_MOBILE_BUILD_NUMBER must be up to three dot-separated integers." >&2
  exit 1
}

echo "Fork $fork_version -> CFBundleShortVersionString $marketing_version, CFBundleVersion $build_number"

# app.config.ts reads these during prebuild, and again when the Release build bundles the JS.
export T3CODE_FORK_MOBILE=1
export APP_VARIANT=production
export APPLE_TEAM_ID
export T3CODE_MOBILE_VERSION="$marketing_version"
export T3CODE_MOBILE_BUILD_NUMBER="$build_number"
export EXPO_NO_GIT_STATUS=1
export CI=1
export LANG="${LANG:-en_US.UTF-8}"

cd "$mobile_dir"
# --clean regenerates ios/ from app.config.ts, so every run starts from the same project.
run npx expo prebuild --platform ios --clean

if $dry_run; then
  workspace="ios/T3Codehacker1db.xcworkspace"
else
  workspace="$(find ios -maxdepth 1 -name '*.xcworkspace' | head -n 1)"
  [[ -n "$workspace" ]] || {
    echo "expo prebuild produced no Xcode workspace." >&2
    exit 1
  }
fi
scheme="$(basename "$workspace" .xcworkspace)"
archive_path="$build_dir/$scheme-$fork_version.xcarchive"
export_path="$build_dir/export-$fork_version"
export_options="$build_dir/ExportOptions.plist"
auth=(
  -allowProvisioningUpdates
  -authenticationKeyPath "$asc_key_path"
  -authenticationKeyID "$ASC_KEY_ID"
  -authenticationKeyIssuerID "$ASC_ISSUER_ID"
)

run mkdir -p "$build_dir"
run rm -rf "$archive_path" "$export_path"
# Automatic signing registers the App IDs, App Group and profiles for the app and its widget
# and share extensions on first use.
run xcodebuild archive \
  -workspace "$workspace" \
  -scheme "$scheme" \
  -configuration Release \
  -destination "generic/platform=iOS" \
  -archivePath "$archive_path" \
  DEVELOPMENT_TEAM="$APPLE_TEAM_ID" \
  "${auth[@]}"

destination="upload"
if $export_only; then destination="export"; fi
echo "+ write $export_options (destination $destination)"
if ! $dry_run; then
  cat >"$export_options" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>method</key>
  <string>app-store-connect</string>
  <key>destination</key>
  <string>$destination</string>
  <key>teamID</key>
  <string>$APPLE_TEAM_ID</string>
  <key>signingStyle</key>
  <string>automatic</string>
  <key>uploadSymbols</key>
  <true/>
  <key>manageAppVersionAndBuildNumber</key>
  <false/>
</dict>
</plist>
PLIST
fi

export_log="$build_dir/export-$fork_version.log"
if $dry_run; then
  run xcodebuild -exportArchive -archivePath "$archive_path" -exportPath "$export_path" \
    -exportOptionsPlist "$export_options" "${auth[@]}"
  exit 0
fi

set +e
xcodebuild -exportArchive -archivePath "$archive_path" -exportPath "$export_path" \
  -exportOptionsPlist "$export_options" "${auth[@]}" 2>&1 | tee "$export_log"
status="${PIPESTATUS[0]}"
set -e
if [[ "$status" -ne 0 ]]; then
  # App Store Connect refuses a build number it has seen: this release is already uploaded.
  if grep -Eqi 'bundle version must be higher|has already been (used|uploaded)|Redundant Binary Upload' "$export_log"; then
    echo "Build $marketing_version ($build_number) is already on App Store Connect; nothing to upload."
    exit 0
  fi
  echo "Export failed; see $export_log" >&2
  exit "$status"
fi

if $export_only; then
  echo "Exported $export_path; upload it with Transporter or rerun without --export-only."
else
  echo "Uploaded $marketing_version ($build_number). It appears in TestFlight once App Store Connect finishes processing."
fi
