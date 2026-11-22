#!/usr/bin/env bash
set -euo pipefail

VERSION="${1:?Usage: build-ios-unsigned.sh VERSION}"
ROOT="$(pwd)"
node scripts/sync-ios-icons.mjs
LOG="$ROOT/ios-build-session.log"
ADDR_FILE="$(node -p "require('os').tmpdir() + '/' + require('./src-tauri/tauri.conf.json').identifier + '-server-addr'")"
mkdir -p artifacts
rm -f "$ADDR_FILE"

# Tauri 2.10.1 has no ios --no-sign flag. Keep its release options server
# alive for the generated Xcode 'Build Rust Code' phase instead.
# Opening Xcode on a headless runner is unnecessary and can contend with the
# xcodebuild below; a no-op `open` keeps the options server alive without the GUI.
CI_BIN="$ROOT/.ci-bin"
mkdir -p "$CI_BIN"
printf '#!/bin/sh\nexit 0\n' > "$CI_BIN/open"
chmod +x "$CI_BIN/open"
PATH="$CI_BIN:$PATH" pnpm tauri ios build --open --ci --features custom-protocol >"$LOG" 2>&1 &
SESSION_PID=$!
cleanup() {
  status=$?
  kill "$SESSION_PID" 2>/dev/null || true
  if [[ "$status" -ne 0 ]]; then
    echo '=== Tauri build session log ==='
    cat "$LOG" || true
    if [[ -f "$ROOT/xcodebuild.log" ]]; then
      echo '=== xcodebuild log tail ==='
      tail -120 "$ROOT/xcodebuild.log" || true
    fi
  fi
  trap - EXIT
  exit "$status"
}
trap cleanup EXIT
for ((attempt = 0; attempt < 180; attempt++)); do
  if ! kill -0 "$SESSION_PID" 2>/dev/null; then
    echo 'Tauri build session exited before becoming ready' >&2
    exit 1
  fi
  if [[ -s "$ADDR_FILE" ]]; then
    break
  fi
  sleep 1
done
if [[ ! -s "$ADDR_FILE" ]]; then
  echo 'Timed out waiting for the Tauri build options server' >&2
  exit 1
fi

# Remove any prebuilt/static lib left by ios init or a previous derived build.
rm -rf src-tauri/gen/apple/Externals

# Tauri generates lowercase debug/release configurations. Using Release
# silently selected debug in the original workflow.
XCODE_TOOLCHAIN="$(xcode-select -p)/Toolchains/XcodeDefault.xctoolchain"
test -d "$XCODE_TOOLCHAIN/usr/lib/swift/iphoneos"
echo '=== xcodebuild start ==='
xcodebuild build \
  -toolchain com.apple.dt.toolchain.XcodeDefault \
  -project src-tauri/gen/apple/huangguo-client.xcodeproj \
  -scheme huangguo-client_iOS \
  -configuration release \
  -sdk iphoneos \
  -destination 'generic/platform=iOS' \
  -derivedDataPath "$ROOT/build_output" \
  TOOLCHAIN_DIR="$XCODE_TOOLCHAIN" \
  CODE_SIGNING_ALLOWED=NO CODE_SIGNING_REQUIRED=NO CODE_SIGN_IDENTITY="" 2>&1 | tee "$ROOT/xcodebuild.log"
echo '=== xcodebuild finished ==='

APP=$(find "$ROOT/build_output/Build/Products/release-iphoneos" -maxdepth 1 -name "*.app" -print -quit)
EXECUTABLE=$(/usr/libexec/PlistBuddy -c 'Print :CFBundleExecutable' "$APP/Info.plist")
test -s "$APP/$EXECUTABLE"
file "$APP/$EXECUTABLE" | grep 'Mach-O.*arm64'
# Avoid grep -q with pipefail: early pipe closure can hide a match.
strings "$APP/$EXECUTABLE" > "$ROOT/ios-binary-strings.txt"
if grep -F 'localhost:1420' "$ROOT/ios-binary-strings.txt"; then
  echo 'Refusing to package a development build' >&2
  exit 1
fi
# Diagnostic: the iOS static library has been observed carrying an older
# hpp action table than the checked-out source. Keep packaging for a testable
# build, but leave a loud marker in the log and artifact checks.
for command in app_boot 'host.media.configure' 'assets.prepare'; do
  if ! grep -F "$command" "$ROOT/ios-binary-strings.txt" >/dev/null; then
    echo "WARNING: host command '$command' is missing from the packaged binary" >&2
  fi
done

PACKAGE_DIR=$(mktemp -d)
mkdir -p "$PACKAGE_DIR/Payload"
cp -R "$APP" "$PACKAGE_DIR/Payload/"
IPA="$ROOT/artifacts/GuofenPlayer_${VERSION}_ios.ipa"
(cd "$PACKAGE_DIR" && zip -qr "$IPA" Payload)
unzip -tq "$IPA"
ls -lh "$IPA"
