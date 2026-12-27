# iPhone screenshots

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
| 5 | Progress | Weekly summary, chart and previous week comparison |

Use only screens the reviewer can reproduce. Check type, margins, status bar, safe areas and actual sample statistics. Never copy the browser fixture into a release bundle. Apple requires accurate screenshots of the app in use. [Review guideline 2.3.3](https://developer.apple.com/app-store/review/guidelines/#accurate-metadata)
