# Required native and energy checks

Use a signed Release build and dedicated fictional accounts. Log the commit, app and build number, phone, OS, battery health, network, screen brightness, Low Power Mode and test dates. Preserve only scrubbed evidence. This is an acceptance plan. No physical iPhone result or percentage saving is claimed.

## Passive energy

Compare the same phone and iOS version under the same conditions with the earlier app. Use Instruments for CPU, wakeups, networking and disk activity. Run a second uninterrupted session unplugged to reduce measurement interference. Include a current iPhone and a small supported screen. Repeat under Low Power Mode.

| Scenario | Expected behavior |
| --- | --- |
| Record tab idle, empty queue for 15 minutes | No live microphone, one-second elapsed timer, repeating animation, upload scan or network monitor. A session refresh near expiry is expected while active. |
| Lock or background without recording for 30 minutes | No Mirra search or auth timer, upload loop, audio activity or recurring jobs. Verify no unexpected Background Activity in Battery settings. |
| Search while typing, clear, switch tabs and lock | Debounce rapid input. Abort obsolete requests, prevent stale results and conceal the search view while inactive. No polling on a settled screen. |
| Session due to expire while offline | Confirm the saved owner can still use local recording. After the OS reports disconnection there should be no repeated auth retry until reconnection. Check a pending upload and renewal together, then background the app and verify the path listener is released. |
| Pending audio while offline | No active uploading in background. Check reconnect, stop, discard and retry with airplane mode. Confirm the saved bytes remain intact. |
| Monthly limit and terminal job failure | A 402 pauses the owner until the next UTC month while Mirra is running. After restart a single server recheck is possible. A completed batch of failed processing attempts waits for an explicit retry. Confirm no five-minute audio resend. Discard must still work. |
| Active capture, lock for ten minutes, unlock | The user-started native recording continues. The visible clock sleeps and catches up on return. Confirm the microphone indicator, recovered duration, one saved file and one debrief. Stop must release the microphone. |

For each scenario record initial and final battery level, CPU and wakeups, disk writes, request counts, thermal state and failures. Measure recording separately from idle time. Use an instrumented release over a longer interval before claiming any battery-life improvement.

## Release acceptance

- Fresh install, app relaunch, verified email, expired and duplicate links, password recovery on the requesting phone and original username sign-in. Verify recovery for an existing Google identity without a duplicate user ID as described in the README.
- Confirm the welcome disclosure appears once after sign-in for each new account on the device. Approve, relaunch, record twice and check that terms never reopen. Previously acknowledged accounts skip setup. “Continue without AI” must persist across relaunch and prevent microphone requests on Record. Re-enable in You → Voice & privacy. Test low storage and an unavailable saved choice.
- Decline iOS microphone access, reopen Settings and retry. Withdraw consent with a pending recording. Check import, recording, replay of pending work, conversation coaching and weekly coaching. No new AI request should start without permission. Already transmitted requests may finish.
- On a fresh standalone iPhone build, verify the backup exclusion on the recording folder. Start and stop twice, then test a lock while permission or preparation is pending. Confirm a normal lock continues active capture, a phone call finishes the clip and resuming the call or app cannot restart the mic. Repeat in the background. Verify a media reset while idle never prepares a recorder. During capture, a reset or a cold restart before the final save should offer recovery only to the original account. Check an unplayable draft, zero bytes, offline discard, low space and the absence of a second full-size copy. Use disposable recordings only.
- Double-tap start and stop. Test an incoming call, audio route change, lock, Bluetooth disconnection, storage exhaustion, loss of network, token renewal, restart after save, interrupted upload and deletion while processing. Verify long audio within the advertised 24-hour and 2 GiB caps. Do not use real conversations.
- Search older pages with punctuation, emoji and multiple terms. Open the correct passage. Confirm no transcript match when no transcript was saved. Verify deletion removes the result, and switching accounts cannot reveal a prior search or file. Test export, deletion and subsequent cold launch with and without connectivity.
- Run VoiceOver, large accessibility text, Reduce Motion, safe-area and home-indicator checks on small and large phones. Inspect links, alert text, scroll reachability, focus order, color contrast, offline and empty states. Check Info.plist, App Privacy Report, archive validation, TestFlight install, versioning, review account and real-device energy traces before submission.
