# iPhone screenshots

## Native simulator test

The iOS validation job can also take native screenshots. Include `[ios-screens]` in the head commit message to opt in on an existing push or pull request run. The job first builds and launches the normal app. It then runs `bash tests/iphone/capture.sh ios-screens` from `app` on a Mac with Xcode, the iOS Simulator runtime and CocoaPods. The script expects the ordinary simulator build in `ios/build/Build/Products/Release-iphonesimulator/Mirra.app` and a new output directory.

The resulting `ios-build-log` artifact contains six 1320 × 2868 images in `ios-screens/Product`. Check the run and its commit before selecting images. Keep the regular launch screen and the scripted reply in `ios-screens/Diagnostics` out of the listing.

Only the temporary simulator copy uses the isolated test entry and fictional API responses, including a scripted example for Reflect. XCTest navigates the actual app after first-run setup, relaunches, searches for “team” and opens the matching conversation. No customer account, device, recording, paid model request or signing identity is used. Review all images at native size against the final shipping UI. Use the manual procedure below if the release differs. Store archives must use the normal Expo Router entry. The Xcode bundle check rejects the fixture marker.

## Browser references and manual verification

The five images in **Browser previews** are 1320 × 2868 PNGs rendered from the app’s web build in an isolated 440 × 956 viewport at 3×. They use fictional conversations, no device chrome, no active microphone and no connected accounts. They are art direction and composition references only. They are not native iOS captures. Replace them before submission. Apple accepts this portrait size for its largest iPhone set. [Screenshot specifications](https://developer.apple.com/help/app-store-connect/reference/app-information/screenshot-specifications/)

Use a dedicated iPhone 16 Pro Max simulator in portrait, a Release build of the same revision with real services available to the review account and only fictional sample conversations. A simulator build cannot be submitted as the App Store archive. On a Mac, boot and select that specific simulator and sign in and complete the welcome screen before capturing.

```sh
xcrun simctl list devices booted
bash capture-iphone.sh SIMULATOR_UDID Native-iPhone
```

The script waits for each screen, creates a new folder and refuses a mismatched image size. It changes no system settings. Keep all account names fictional and remove any notifications, personal addresses, log overlays or development menus before capture.

| Order | Show | Check |
| --- | --- | --- |
| 1 | Record | Resting microphone, recording limits, a recent conversation and goal |
| 2 | Debrief | One practical next step, Reflect and speaking share |
| 3 | Search | Search “team”, dismiss the keyboard and show title and transcript matches |
| 4 | Passage | Tap Go to passage and show the highlighted line with context |
| 5 | Progress | Weekly summary and daily chart |
| 6 | Reflect | The conversation context and starter prompts before sending a message |

Use only screens the reviewer can reproduce. Check type, margins, status bar, safe areas and actual sample statistics. Never copy the browser fixture into a release bundle. Apple requires accurate screenshots of the app in use. [Review guideline 2.3.3](https://developer.apple.com/app-store/review/guidelines/#accurate-metadata)
