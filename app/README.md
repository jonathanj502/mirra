# Mirra — App

React Native (Expo + TypeScript) implementation of the Mirra mobile design.
The screens use native components and fetch live data through the FastAPI
backend. Transcription, debrief coaching, and Reflect use one server-side
`OPENAI_API_KEY`; this key never belongs in the app's public environment.

## Run

```bash
cd app
npm install
npx expo start          # then press i (iOS), a (Android), or scan in Expo Go
```

> Fonts (Instrument Serif + Inter) are bundled from `@expo-google-fonts`.
> The splash waits for font loading; a font error falls back to system fonts.

## Screens

| Route | Screen | Notes |
|---|---|---|
| `/` (tab: Record) | `HomeScreen` | Greeting, record control, durable upload queue, recents, import action |
| `/insights` (tab) | `InsightsIndexScreen` | Week selector, conversations grouped by day and full-history search |
| `/progress` (tab) | `ProgressScreen` | Daily-minutes bars + 6 expandable weekly metric cards + strengths/nudges |
| `/profile` (tab) | `ProfileScreen` | Identity, stats, settings, consent, export and account deletion |
| `/search` | `MemoryScreen` | Search the signed-in account’s saved conversations and jump to a transcript match |
| `/conversation` | `AnalyticsScreen` | Single-conversation deep-dive (Talk/Listen, Questions, Turn-floor offset, Energy, LSM radar, Vocabulary) |
| `/reflect` | `ReflectScreen` | Conversation coaching or aggregate coaching for the selected week, retry, and local chat clearing |
| `/auth` | `AuthCallback` | Native return from email confirmation, Google sign-in or password recovery |

The root layout presents `AuthScreen` during sign-in and password recovery. New accounts require a confirmed email. Legacy usernames still access the same user ID, saved conversations and pending recordings. See [provider setup](../docs/RELEASE.md#verified-email-and-recording-acceptance).

## Layout

```
app/                    expo-router routes (thin wrappers)
  (tabs)/               bottom tabs with safe-area clearance
  auth.tsx
  conversation.tsx
  reflect.tsx
  search.tsx
src/
  theme/tokens.ts       dawn palette, fonts, radii, shadows (from tokens.css)
  data/                 Reflect starter prompts and introductory copy
  components/           Typography, Icon, ui (Card/Pip/Chip), Screen,
                        FloatingTabBar, charts (react-native-svg port),
                        meters (FillerBars/SyncBars/OffsetZoneLegend),
                        ExpandableMetric, WeekPaginator, ReflectCTA
  screens/              sign-in, search and coaching screens
```

## Design and conversation memory

The circular microphone switches to a stop button during recording. Only the focused timer label updates. The bottom tabs reserve their own space. Weekly views have earlier and later controls plus a date picker for weeks with saved data.

Open the magnifying glass on Record or **Search all conversations** in Insights. The search matches words in any order, ignoring case. It searches saved titles, observations, patterns, next steps and available transcripts. Punctuation is literal. Filter by source and date saved. Open a transcript result to see the matching passage, then use **Read in context** for its page. Search needs a connection. Unsynced recordings, deleted conversations and unsaved transcripts have no searchable text.

Install `supabase/migrations/20261227000100_conversation_memory.sql` after the earlier migrations and run the matching FastAPI backend. Search uses `POST /debriefs/search` with a bearer token. The backend derives the account ID and calls a service-role-only function. It returns up to 20 short excerpts at a time. Search terms stay out of URLs, persistent client storage and AI requests. Keep HTTP request and response body logging disabled. No transcript backfill, vector index or new AI key is needed.

## Offline recording and recovery

After the first sign-in for each account on this device, Mirra shows the recording and AI disclosure. Either choice is remembered. An existing recording acknowledgement skips setup. “Continue without AI” leaves recording off. Change this in **You → Voice & privacy**. Record never reopens setup. On the first tap after approval, grant microphone access and, on Android 13+, recording notifications. Subsequent taps start and stop recording offline, even with an expired cached access token. Stopping a recording saves its audio and original timestamp on the device before any upload. Multiple recordings can wait in the queue shown on the Record tab.

`RecordingProvider` lives above the routes. Its queue restores at launch and uploads serially with refreshed credentials for the recording's original account. Native audio lives in the app's documents directory; web audio and metadata are committed together in IndexedDB. Failed uploads keep their audio. A successful server acknowledgement removes the local copy. Each recording has a stable ID, so a repeated request returns its existing debrief without another usage charge.

The compiled iPhone app reserves a private, backup-excluded folder before recording. It writes the M4A there directly and publishes an upload manifest only after saving. A normal lock keeps capture running. A call that interrupts the microphone ends the current session without starting another one. If iOS suspends the app before the save finishes, the recording owner can use **Recover recording** or discard the local draft offline. Recovery checks that the original file can be read before putting it in the upload queue. A force-quit can still leave an unplayable recording.

The queue checks storage on launch. Pending work resumes on return to the foreground, on reconnect in iOS and web, or after a retry delay. Failures back off to five minutes. An empty queue has no scheduled checks. On iPhone, a new native build includes the Expo Network route listener. Unsupported, oversized, or invalid recordings remain visible for the user to discard. A discard request survives restarts and suppresses uploads until the server confirms deletion. Home shows the latest debrief and paginates older recordings without downloading transcripts. Conversation detail fetches a single record and opens saved transcripts in pages. Closing the app preserves completed recordings but pauses uploads until the next launch. An active recording must be stopped and saved before force-quitting. Browser site-data clearing or app uninstall removes local recordings; the web preview does not cache the app shell for offline launches.

Checks:

```sh
npm run typecheck
node --test tests/*.test.mjs
npm run check:browser
node tests/browserStorageCheck.mjs
```

The browser check uses installed Chrome (or set `CHROME_PATH` to a Chromium executable). It exports a separate web bundle with test endpoints and runs the real app against intercepted requests with a synthetic microphone in an isolated profile. It covers signup, account recovery, disclosure, tab changes, offline save and discard, transcript reading and weekly coaching.

The last command serves an isolated IndexedDB check at `http://localhost:8768`: save the synthetic samples, reload, then verify. For physical-device validation, use an installed native build, sign in, enable airplane mode, record and stop two clips, force-quit and reopen, then reconnect. Both clips should upload automatically exactly once. Repeat with an expired access token and with an account switch; another account must not see or upload the original account's clips. Expo Go may need its development server to load the app bundle, so it is not a substitute for the native offline-launch check.

## Release preparation

On macOS, `npm ci` applies `scripts/ios-audio.cjs` to the local, pinned Expo Audio Swift sources. Mirra uses the library’s native recording duration and background capability, and prevents a system interruption or media reset from automatically activating a new recording. The script checks source digests before writing. The iOS Release bundling step in `scripts/check-production-env.cjs` verifies the patched Swift files. On a dependency upgrade, review upstream handling, regenerate or remove the compatibility changes, and run the iOS tests on the updated library. Expo Go uses its bundled recorder and cannot validate these native changes.

While recording, the elapsed time updates once a second only when the app is visible. Locking an iPhone leaves native capture running and pauses the clock, uploads, processing checks and scheduled sign-in refresh. The app releases the iOS audio session after recording stops. Device battery use still needs measurement.

The [release record](../docs/RELEASE.md) tracks required migrations, provider setup, signing and device checks. `npx expo prebuild` regenerates native projects from the committed config plugins; manual edits to generated native folders do not survive. CI compiles Android and an unsigned iOS Release build, then installs and launches the iOS build in Simulator. A signed physical-device build is still required to verify locked-screen recording and recovery.
