#!/bin/bash
# From app/: bash tests/iphone/capture.sh NEW_DIRECTORY
# Run on a Mac after the usual Release Simulator build. No physical-device
# targets, provisioning profiles, private endpoints, live credentials or mics.
set -euo pipefail
[[ "$(uname -s)" == Darwin && $# == 1 && -n "$1" ]] || exit 2
source_app="$PWD/ios/build/Build/Products/Release-iphonesimulator/Mirra.app"
[[ "$(plutil -extract DTPlatformName raw "$source_app/Info.plist")" == iphonesimulator ]]
[[ -f "$source_app/main.jsbundle" ]]
if LC_ALL=C grep -aq 'mirra-simulator-fixture-only' "$source_app/main.jsbundle"; then
  echo 'The original simulator build contains fixtures.' >&2
  exit 1
fi
mkdir "$1"
output="$(cd "$1" && pwd)"
mkdir "$output/Diagnostics"
scratch="$(mktemp -d)"
device=''
cleanup() {
  if [[ -n "$device" ]]; then
    xcrun simctl shutdown "$device" || true
    xcrun simctl delete "$device" || true
  fi
  # mktemp created this directory exclusively for this test.
  rm -rf -- "$scratch"
}
trap cleanup EXIT

# Never reuse a developer's installed simulator or change its settings.
runtime="$(xcrun simctl list runtimes -j | python3 -c '
import json,sys
available = [r for r in json.load(sys.stdin)["runtimes"] if r["isAvailable"] and r["identifier"].startswith("com.apple.CoreSimulator.SimRuntime.iOS-")]
print(max(available, key=lambda r: tuple(map(int, r["version"].split("."))))["identifier"])')"
device="$(xcrun simctl create "Mirra captures" com.apple.CoreSimulator.SimDeviceType.iPhone-16-Pro-Max "$runtime")"
[[ "$device" =~ ^[0-9A-Fa-f-]{36}$ ]]
xcrun simctl boot "$device"
xcrun simctl bootstatus "$device" -b
xcrun simctl ui "$device" appearance light
xcrun simctl status_bar "$device" override --time 9:41 --batteryState discharging --batteryLevel 100 \
  --wifiMode active --wifiBars 3 --cellularMode active --cellularBars 4
# Smoke-test the unmodified product first. Use a distinct bundle ID for
# the isolated test copy so it cannot share the normal app's container.
product_id="$(plutil -extract CFBundleIdentifier raw "$source_app/Info.plist")"
xcrun simctl install "$device" "$source_app"
xcrun simctl launch "$device" "$product_id"
sleep 20
xcrun simctl io "$device" screenshot --type=png "$output/Diagnostics/ios-launch.png"
xcrun simctl terminate "$device" "$product_id" || { echo 'App exited during the smoke launch.' >&2; exit 1; }
if [[ "${MIRRA_SMOKE_ONLY:-0}" == 1 ]]; then exit 0; fi

copy="$scratch/Mirra.app"
ditto "$source_app" "$copy"
plutil -replace CFBundleIdentifier -string org.example.mirra.captures "$copy/Info.plist"

export EXPO_NO_DOTENV=1 EXPO_NO_TELEMETRY=1 NODE_ENV=production
export EXPO_PUBLIC_SUPABASE_URL=https://mirra-screen-auth.invalid
export EXPO_PUBLIC_SUPABASE_ANON_KEY=mirra-simulator-fixture-only
export EXPO_PUBLIC_MIRRA_BACKEND_URL=https://mirra-screen-api.invalid
export EXPO_PUBLIC_WEBSITE_URL=https://mirra-screen-web.invalid
node node_modules/expo/bin/cli export:embed --platform ios --dev false --minify false --reset-cache \
  --entry-file tests/iphone/entry.js --bundle-output "$scratch/fixture.js" --assets-dest "$copy"
node_modules/hermes-compiler/hermesc/osx-bin/hermesc -emit-binary -O -out "$copy/main.jsbundle" "$scratch/fixture.js"
LC_ALL=C grep -aq 'mirra-simulator-fixture-only' "$copy/main.jsbundle"
# The CI build disables signing. Refresh any existing simulator signature on
# a developer Mac without touching the original product or using a certificate.
if codesign -d "$source_app" 2>/dev/null; then
  codesign --force --sign - --timestamp=none "$copy"
fi

cp tests/iphone/Capture.swift tests/iphone/project.rb "$scratch"
cd "$scratch"
if ! ruby -rxcodeproj -e 'exit 0' 2>/dev/null; then
  export PATH="$(brew --prefix ruby)/bin:$PATH"
  export GEM_PATH="$(brew --prefix cocoapods)/libexec:$(gem env gempath)"
fi
ruby project.rb

xcrun simctl install "$device" "$copy"
if ! xcodebuild test -project Capture.xcodeproj -scheme Capture -destination "platform=iOS Simulator,id=$device" \
    -derivedDataPath "$scratch/derived" -resultBundlePath "$scratch/results.xcresult" \
    -parallel-testing-enabled NO CODE_SIGNING_ALLOWED=NO > "$scratch/test.log" 2>&1; then
  tail -80 "$scratch/test.log"
  xcrun simctl io "$device" screenshot --type=png "$output/Diagnostics/FAILED-screen.png" || true
  exit 1
fi
xcrun xcresulttool export attachments --path results.xcresult --output-path "$scratch/attachments"
python3 - "$output" <<'PY'
import json, pathlib, struct, sys
root = pathlib.Path('attachments')
out = pathlib.Path(sys.argv[1])
tests = json.loads((root / 'manifest.json').read_text())
files = [item for test in tests for item in test['attachments']]
(out / 'Product').mkdir()
for label in ['01-Record', '02-Debrief', '03-Search', '04-Passage', '05-Progress', '06-Reflect', 'QA-ExampleReply']:
    matches = [item for item in files if label in item.get('suggestedHumanReadableName', '')]
    if len(matches) != 1:
        raise SystemExit(f'Expected one {label} attachment. Found {[item.get("suggestedHumanReadableName") for item in files]}')
    png = (root / pathlib.Path(matches[0]['exportedFileName']).name).read_bytes()
    if png[:8] != b'\x89PNG\r\n\x1a\n' or struct.unpack('>II', png[16:24]) != (1320, 2868):
        raise SystemExit(f'Unexpected image format or size for {label}')
    group = 'Diagnostics' if label.startswith('QA-') else 'Product'
    (out / group / (label + '.png')).write_bytes(png)
PY
printf 'Six 1320 × 2868 screenshots saved in %s/Product\n' "$output"
