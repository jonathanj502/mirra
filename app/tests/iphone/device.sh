#!/bin/bash
# Run inside a disposable Mac checkout from app/ after Expo prebuild.
# This test has no signing, distribution, provisioning or device access.
set -euo pipefail
[[ "$(uname -s)" == Darwin && -d ios/Mirra.xcworkspace ]]
[[ "${MIRRA_IOS_BUNDLE_IDENTIFIER:-}" == org.example.mirra.validation ]]
export EXPO_NO_DOTENV=1 EXPO_NO_TELEMETRY=1 MIRRA_RELEASE_BUILD=1
node scripts/check-production-env.cjs
scratch="$(mktemp -d)"
trap 'rm -rf -- "$scratch"' EXIT
xcodebuild -version
xcrun --sdk iphoneos --show-sdk-version
if ! xcodebuild -workspace ios/Mirra.xcworkspace -scheme Mirra -configuration Release \
    -sdk iphoneos -destination 'generic/platform=iOS' -derivedDataPath "$scratch/DerivedData" \
    CODE_SIGNING_ALLOWED=NO CODE_SIGNING_REQUIRED=NO build > "$scratch/device.log" 2>&1; then
  tail -100 "$scratch/device.log"
  exit 1
fi
product="$scratch/DerivedData/Build/Products/Release-iphoneos/Mirra.app"
[[ ! -e "$product/embedded.mobileprovision" ]]
[[ "$(plutil -extract DTPlatformName raw "$product/Info.plist")" == iphoneos ]]
[[ "$(plutil -extract CFBundleIdentifier raw "$product/Info.plist")" == "$MIRRA_IOS_BUNDLE_IDENTIFIER" ]]
xcrun lipo -archs "$product/Mirra" | grep -w arm64
plutil -lint "$product/PrivacyInfo.xcprivacy"
node scripts/check-production-env.cjs "$product/main.jsbundle"
echo "Unsigned arm64 iPhone Release build passed. No distribution archive was produced."
