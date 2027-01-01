# Mirra 1.0.0 · iPhone release package

**Status on January 1, 2027 · submission blocked.** Release checks and simulator evidence are separate from a signed archive. No TestFlight build or App Store submission has been made.

| File | Purpose |
| --- | --- |
| [listing.json](listing.json) | English listing fields and proposed category. The support and policy addresses still point to drafts. |
| [review-notes.txt](review-notes.txt) | Reviewer walkthrough. Supply working sign-in credentials privately in App Store Connect. |
| [verification.md](verification.md) | Local checks, code review findings and limits |
| [privacy.md](privacy.md) | Proposed data categories, processor and retention checks |
| [screenshots.md](screenshots.md) | Native iPhone screenshot workflow, six product views and separate browser references |
| [device-checks.md](device-checks.md) | Release verification and iPhone energy measurements |
| [capture-iphone.sh](capture-iphone.sh) | Interactive native screenshot capture on macOS |
| [render-review.yaml](render-review.yaml) | Proposed paid API infrastructure for planning only. No credentials. Review the disk constraint below before provisioning. |

## Hosting review

The proposed environment has one Docker web instance and a private 32 GB volume. It uses the container entry point in `backend/Dockerfile` and leaves automatic deployment off. The Virginia region and 4 GB memory plan are review candidates. Confirm the region against the actual account, deployment permissions, processor locations, budget and service requirements. A Blueprint approval provisions paid resources. Keep auto-sync off and inspect the exact commit and change list.

**Hold production traffic.** The default [Render disk behavior](https://render.com/docs/disks#disk-snapshots) takes a snapshot every 24 hours and retains it for seven days. The current queue requires that temporary audio and decoded scratch files stay out of backups. Deployment requires confirmed exclusion or a different storage arrangement meeting that requirement. Encrypting a snapshot does not exclude it. A successful schema check does not resolve this issue.

Use `/health` as the process check. Keep release verification separate with `/ready`, which also detects a missing or unhealthy worker, low space and damaged job metadata in production. The API probes the recording directory as its runtime user on startup. Verify that a fictional partial upload survives a real service restart, can be resumed and deleted, and does not appear in backups. Test deletion with a damaged upload separately. Confirm provider access, logging, expiry and deletion before approving policy text.

## Resolve before submission

1. **Identity and signing.** A read-only [Apple US lookup](https://itunes.apple.com/lookup?bundleId=com.mirra.app&country=us) returned Mirra Support, ID 6755451137, for the configured `com.mirra.app`. Treat this as a collision. Never attach this app to that listing. Confirm paid developer membership, team, App Store Connect role, name availability and a team-owned identifier. Supply the registered identifier as `MIRRA_IOS_BUNDLE_IDENTIFIER` to Expo config, prebuild, store checks and the archive build, or set `expo.ios.bundleIdentifier` in `app/app.json`. Regenerate the native project after changing the ID. The archive check compares the product identifier with the selected ID. Recheck the Expo owner and project ID, entitlements, Apple record, credentials, scheme, redirects and provisioning. Do not change the Android ID by accident. Verify the app name, seller, rights, territories, age rating and export compliance.
2. **Live service.** No production API is selected in `website/release.json`. Confirm the intended Supabase project and its public app key. Apply all migrations through `20261227000100_conversation_memory.sql` to a test database before production, verify owner boundaries, completion/deletion transactions and schema cache. The API requires production configuration, private credentials only on the server, HTTPS, explicit allowed web origins, a single worker and a private persistent recording volume. Keep the configured allowance aligned with the five monthly debriefs in these materials. Verify email confirmation, SMTP delivery, recovery to `mirra://auth`, API health, uploads, AI billing, export and deletion against the selected environment.
3. **Public policy and support.** The configured [support](https://sheanrahman192.github.io/mirra/support.html), [privacy](https://sheanrahman192.github.io/mirra/privacy.html), [terms](https://sheanrahman192.github.io/mirra/terms.html) and [deletion](https://sheanrahman192.github.io/mirra/delete-account.html) pages each returned HTTP 200 on January 1, 2027. Support, privacy and terms still carry pending details and have no mail link. There is no verified private contact, approved operator or complete retention schedule. A successful GET cannot establish working web deletion. Confirm the site is controlled by the release owner, as the site and GitHub repository use different accounts. Fill in the operator, contact, review date, retention, regional privacy, terms, service URLs and approvals in `website/release.json`. The source reflects prelaunch status. Verify the live website and leave each platform unavailable until its release. Rebuild and publish verified pages only with separate authorization. Allow the exact production `/delete-account.html` address including any site subpath in Supabase, in addition to the app redirects. Use the provider’s verification URL in the email template. Verify that the callback runs in the same tab and in a new tab, that the address is cleared, and that deletion happens only after the separate confirmation. Test in-app deletion as well. [Apple account deletion guidance](https://developer.apple.com/support/offering-account-deletion-in-your-app/)
4. **Account continuity.** The release iPhone app offers verified email and existing username/password sign-in. No social login or purchase flow ships on iOS. Google remains available where configured on other platforms. Before rollout, create a disposable Google-based account on a supported client with fictional history. Use its same verified address in Forgot your password on iPhone, open the link on the requesting device, set a password and confirm the exact same user UUID, settings, history and allowance. Verify original login still works. If that fails, block launch and repair the recovery path. Never tell users to sign up again. Test deletion of that account and check provider revocation obligations. Reassess login options under [guideline 4.8](https://developer.apple.com/app-store/review/guidelines/#login-services) before enabling a social login on iOS.
5. **Review access.** Supply a dedicated preverified email/password account with no additional verification prompts, no real data and a working backend throughout review. Seed permitted fictional conversations, at least one saved transcript with “team”, weekly statistics and unused monthly allowance. Test sign-in from a clean device. Supply a separate disposable account for destructive tests and document how to regain access in the private reviewer fields. Provide the actual reviewer contact, phone number and email privately. Update the walkthrough to reflect the prepared data and current quota. No credentials belong in this package.
6. **Device and store evidence.** Finish [device checks](device-checks.md), replace reference screenshots, inspect the signed archive and test the exact version with TestFlight before submission. Verify the version and next unused build number. The configured EAS profile uses remote versioning and auto-increment. Check Xcode 26 or later with the iOS 26 SDK or later in the actual build log. The generated app targets iOS 16.4 and iPhone portrait. [Apple requirements](https://developer.apple.com/support/upcoming-requirements/) and [Expo’s iOS build process](https://docs.expo.dev/build-reference/ios-builds/)

## Reproduce from the repository

Use Node 22.13 or a newer supported Node release. From `app`, install from the lockfile and use matching public values for `EXPO_PUBLIC_MIRRA_BACKEND_URL`, `EXPO_PUBLIC_SUPABASE_URL`, `EXPO_PUBLIC_SUPABASE_ANON_KEY` and `EXPO_PUBLIC_WEBSITE_URL`. Supply only a publishable or legacy anon key. The backend, policy site and iOS build must refer to the same deployment. Do not commit environment files.

```sh
npm ci
npm run typecheck
npx expo install --check
npx expo-doctor
npm audit --omit=dev
node --test tests/*.test.mjs
npm run check:browser
node ../website/build.mjs
node --test ../website/*.test.mjs
npm run check:store
npm run export:ios:production
```

The [Expo Router entry](https://docs.expo.dev/router/installation/#custom-entry-point-to-initialize-and-load-side-effects) in `app/entry.js` removes sensitive callback fields before the web router starts. The web client uses its origin root for redirects. Host it at `/` and authorize the exact redirect origin. The separate static policy site can use a subpath. Native recovery uses `mirra://auth`.

The store check verifies the app’s public signup settings, compares the API’s Supabase project fingerprint with the client configuration and checks the published five-debrief allowance. It fails until release values, service status, public documents and identity are resolved. It performs read-only public requests. A passing export is a JavaScript and asset check only. The production EAS pre-install hook also checks deployment consistency. Use public HTTPS test services for Release simulator builds. After separate authorization, a Mac engineer can generate the native project in a clean checkout using `npx expo prebuild --platform ios`, open `ios/Mirra.xcworkspace`, select the owned signing team, build Release and validate an archive in Organizer. The managed alternative after authorization is `eas build --platform ios --profile production`. This uploads source to Expo and may incur costs. Neither route was submitted here.

## Check the device target without signing

Include `[ios-device]` in the commit message to also build Release for generic iOS hardware in the existing Mac validation job. It can be combined with `[ios-screens]`. The job uses a disposable test identifier, sample public settings and no signing identity. It checks the iPhone platform, arm64 executable, privacy file and bundled settings, then removes the temporary output. No build is installed, uploaded as an app or submitted. Use the signed archive procedure separately.

## Verify the assembled iPhone app

From the repository root, run `python3 app/scripts/check_iphone.py /path/to/Mirra.ipa` on an export or point it at an Xcode archive or a built device app. Supply the selected bundle ID in `MIRRA_IOS_BUNDLE_IDENTIFIER` if it is not already in the app configuration. Install the locked packages in `app` first so the inspector can use the same Hermes compiler as the build. It reads package metadata in place and temporarily copies the compiled JavaScript for string-table inspection. It never runs the app. It checks the build platform, SDK, version, assets, microphone text, callback, background mode, file sharing, privacy declarations and bundled environment. Simulator checks use `--simulator` and accept only an ordinary simulator app. The isolated conversation fixture must fail this check.

The presence of signature resources does not prove who signed the app. Check the team, entitlements, provisioning and final privacy report in Xcode, validate the archive with Apple and test the signed version on a physical device.

The keyword field is capped at 100 UTF-8 bytes. Verify listing fields against [Apple app information](https://developer.apple.com/help/app-store-connect/reference/app-information/app-information/) and [version information](https://developer.apple.com/help/app-store-connect/reference/app-information/platform-version-information/). Leave first-release update notes empty. Keep public listing text free of reviewer credentials and unverified claims.
