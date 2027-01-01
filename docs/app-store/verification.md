# Local verification · January 1, 2027

The reviewed branch is `codex/mirra-preview` against `800dd9f`. It retains the original visual design restored in `370c213`. These checks used fictional fixtures and an isolated database. No live account was created, no recording sent for paid processing and no production deployment performed.

| Verification | Result |
| --- | --- |
| Mobile Node test suite | 95 passed, including first-run choices, native boundary mocks, network loss at reset, failed retry admission, owner isolation, locked recording, consent withdrawal and stale builds |
| Python service suite | 230 passed. Five opt-in database checks ran separately. One Starlette test-client deprecation warning. |
| Isolated PostgreSQL | 5 passed on the real engine. Applied all migrations, policy and long-recording checks. Exercised concurrent billing, rollback, crash replay, cancellation and private search. The Windows runner adapted only the local SQL transport and database fixture. |
| Website and store checks | 10 passed with local public-service fixtures |
| iPhone archive inspector | 6 offline tests passed with synthetic simulator and IPA layouts. The Hermes check also matched a real local export with fictional settings and rejected a stale URL prefix. These checks do not attest a signing identity. |
| TypeScript and browser flow | Passed. Verified signup, reset, one-time setup, repeat launches, full storage, withdrawal and re-enabling, cross-tab recording, offline retry, debrief, transcript, discard, private search, matching passage and weekly coaching using an isolated browser and synthetic microphone. |
| All-platform release-path exports | iOS, Android and web exported using synthetic public build values. The Hermes iOS artifact contained all four expected settings without the old cached key or injected preview data. Type and asset checks do not establish a signed native build. |
| Native configuration | Exercised Expo’s installed template and iOS configuration plugins in a disposable project on Windows. Verified iOS 16.4, iPhone family, microphone disclosure, audio background mode, backup exclusion, Xcode pre/post bundle checks, privacy file, splash and 1024 × 1024 opaque icon. Standard Windows Expo prebuild omits iOS. CocoaPods, Xcode archive validation and hardware tests remain outstanding. |
| Release preflight | Correctly blocked the current identifier, missing public app configuration, missing backend, unapproved operator and policy facts, and stale public documents. |

The listing uses 25 characters for the name, 22 for the subtitle, 124 for promotional text and 87 UTF-8 bytes for keywords. Reviewer notes use 2,253 bytes with LF line endings. All five browser references measure 1320 × 2868. Use the native capture workflow before submission.

## Recording and delivery follow-up

- On iPhone, real audio interruptions finalize the current file. Idle media resets must not prepare a recorder. Recovery tests use temporary files to verify that interrupted drafts are owner-only, never uploaded on sight and recoverable without a second full-file copy. The test suite also checks that an empty draft can be discarded offline. Repeat these scenarios with the signed device app.

- Two local idle measurements with 48 incomplete test uploads showed zero metadata reads after startup over 3.35 seconds each. The previous worker made 144 reads over the same window. The worker sleeps until work, retry, expiry or shutdown. This measures backend file access only.
- Tests cover startup without write access, corrupted metadata, expiry after interrupted removal, account-scoped deletion, worker shutdown, quota rollover and cancellation before SDK retries or follow-up summaries. A request already sent may still finish.
- The server and app release settings must agree on the authentication project and five monthly debriefs. The website starts in prelaunch mode. The proposed hosting file passed the published Render schema. The CLI required a separate login. No paid plan or production migration was applied.
- The iOS simulator fixture compiled independently. The production bundle guard rejected it, and the normal Hermes export contained neither its marker nor its sample conversations. Check the selected CI run for actual simulator images. Replacing the iOS identifier in Expo kept the Android package unchanged.

## Review decisions

Claude reviewed nine groups of sanitized code, diffs and tests first. An independent ChatGPT/Codex review checked the implementation, SQL, installed libraries and generated outputs before fixes. Four focused Claude follow-ups covered queue, backend, distribution and the final changes.

- Claude identified account mixing of unsaved clips, stalled uploads, consent changes during reads, unbounded worker restart attempts, queued audio expiry, broad locks and inconsistent build checks. Fixes are in `useRecordAudio`, `usePendingRecordings`, `RecordingJobs`, the upload handlers and `production-config.cjs`.
- Follow-up review identified recurring failed processing batches, oversize transcription errors, storage cleanup gaps and lost retry intent. Current clients wait for an explicit retry after a terminal transient failure. A lost initial POST retains retry intent. Compatibility for older clients allows a bounded extra attempt batch. The monthly-limit path waits for UTC rollover, even over a 31-day timer boundary, without losing the ability to discard.
- Independent review found stale session and cleanup risks after deletion, the missing readiness probe for search, overbroad summary reads, inconsistent history ordering and a stale Metro environment in an actual test export. Added owner-specific cleanup, search safeguards, stable page ordering, complete summary pagination and public-setting checks in the generated bundle. Short week lists now fit without cropping the first label when there is sufficient space.
- Checked disputed findings in the full implementation. The installed auth library emits PASSWORD_RECOVERY after PKCE exchange. A later same-user SIGNED_IN event was the real risk. UTC normalization already handles naive timestamps. Progress initializes from the server’s current week, Home disables the shared recording control, and database advisory locks plus tombstones prevent a late job from resurrecting a deleted conversation. The PostgreSQL and browser tests independently exercised these paths where applicable.
- The iOS release excludes the unavailable subscription and social login. Existing provider access on other platforms remains. Email recovery for a previously Google-created account must be verified against the intended project before launch. The public app ID conflict, service status and policy decisions are listed in the [release checklist](README.md).

No measured battery percentage, App Review approval, entitlement validation or live production readiness is implied.
