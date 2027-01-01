import assert from 'node:assert/strict';
import { test } from 'node:test';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { prepareIOSAudio } from '../scripts/ios-audio.cjs';

function isolatedAudio(t) {
  const dir = mkdtempSync(join(tmpdir(), 'mirra-ios-audio-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  mkdirSync(join(dir, 'ios'));
  for (const file of ['package.json', 'ios/AudioModule.swift', 'ios/AudioRecorder.swift', 'ios/AudioRecords.swift']) {
    copyFileSync(new URL('../node_modules/expo-audio/' + file, import.meta.url), join(dir, file));
  }
  return dir;
}

test('iOS interruptions never auto-start the microphone or drop the duration limit', t => {
  const dir = isolatedAudio(t);
  prepareIOSAudio(dir);
  prepareIOSAudio(dir); // Reinstalling in the same checkout is harmless.
  prepareIOSAudio(dir, true);
  const module = readFileSync(join(dir, 'ios/AudioModule.swift'), 'utf8');
  const recorder = readFileSync(join(dir, 'ios/AudioRecorder.swift'), 'utf8');
  assert.match(module, /guard recorder\.canBeginCapture/);
  assert.match(module, /Property\("mirraCaptureVersion"\)/);
  assert.match(readFileSync(join(dir, 'ios/AudioRecords.swift'), 'utf8'), /@Field var mirraCapture: String\?/);
  assert.match(recorder, /UUID\(uuidString: parts\[0\]\) != nil/);
  assert.match(recorder, /isExcludedFromBackup = true/);
  assert.match(recorder, /!FileManager.default.fileExists\(atPath: output.path\)/);
  assert.match(module, /record\(forDuration: TimeInterval\(forDuration\)\)/);
  assert.match(module, /guard recorder\.ref\.record\(forDuration:/);
  assert.match(recorder, /guard options != nil \|\| currentState == \.idle/);
  assert.match(module, /if !allowsBackgroundRecording \{\s+pauseAllRecorders\(\)/);
  assert.doesNotMatch(module, /resumeAllRecorders/);
  assert.doesNotMatch(module.slice(module.indexOf('private func handleInterruptionBegan')), /recorder\.startRecording/);
  assert.match(module, /guard options\.contains\(\.shouldResume\), !interruptedPlayers\.isEmpty/);
  assert.match(module, /allPlayables.contains\(where: \{ \$0.isPlaying \}\) \{ reconfigureAudioSession/);
  assert.match(module, /\$0\.interruptCapture\(\)/);
  assert.match(recorder, /allowsRecording && currentState == \.prepared/);
  assert.match(recorder, /func stopRecording\(\) \{\s+guard isPrepared else/);
  const reset = recorder.slice(recorder.indexOf('func handleMediaServicesReset'), recorder.indexOf('func didFinish'));
  assert.match(reset, /guard hadCapture \|\| currentState == \.prepared else \{ return \}/);
  assert.doesNotMatch(reset, /prepare\(|setActive|\.record\(/);
  assert.match(reset, /if !reset \{ ref.stop\(\) \}/);
  assert.match(reset, /"url": originalURL/);
  assert.ok(reset.indexOf('ref.stop()') < reset.indexOf('emit('));
  assert.equal((recorder.match(/guard recorder === ref/g) || []).length, 2);
});

test('changed or unsupported iOS libraries fail validation before either file is replaced', t => {
  const dir = isolatedAudio(t);
  const first = join(dir, 'ios/AudioModule.swift');
  const other = join(dir, 'ios/AudioRecorder.swift');
  const before = readFileSync(first);
  writeFileSync(other, '// custom change');
  assert.throws(() => prepareIOSAudio(dir), /AudioRecorder.swift/);
  assert.deepEqual(readFileSync(first), before);
  assert.equal(readFileSync(other, 'utf8'), '// custom change');
  writeFileSync(join(dir, 'package.json'), '{"version":"99.0.0"}');
  assert.throws(() => prepareIOSAudio(dir), /version/);
});
