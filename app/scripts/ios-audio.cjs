// iOS-only compatibility patch for Expo Audio 57.0.5 (MIT). The app already
// carries the package's license in Open-source notices. Remove once upstream
// provides an opt-out from automatic recorder activation after interruptions.
const { createHash } = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

function section(source, start, end, replacement) {
  const first = source.indexOf(start);
  const last = source.indexOf(end, first + start.length);
  if (first < 0 || last < 0) throw new Error('Unexpected Expo Audio source structure');
  return source.slice(0, first) + replacement + source.slice(last);
}

function audioModule(source) {
  // An OS interruption may have already cleared AVAudioRecorder.isRecording.
  // Use the recorder's logical state to finish the original file in that case.
  source = section(source, '    registry.allRecorders.values.forEach { recorder in\n      if recorder.isRecording {',
    '#endif\n  }\n\n  private func handleInterruptionEnded',
    '    registry.allRecorders.values.forEach { $0.interruptCapture() }\n');
  source = section(source, '    do {\n      try AVAudioSession.sharedInstance().setActive(true)\n      if options.contains(.shouldResume)',
    '    } catch {', `    guard options.contains(.shouldResume), !interruptedPlayers.isEmpty else { return }
    do {
      try AVAudioSession.sharedInstance().setActive(true)
      resumeInterruptedPlayers()
`);
  source = section(source, '#if os(iOS)\n    registry.allRecorders.values.forEach { recorder in\n      if recorder.allowsRecording',
    '    interruptedPlayers.removeAll()', '');
  source = section(source, '      #if os(iOS)\n      if !allowsBackgroundRecording {\n        resumeAllRecorders()',
    '    }\n\n    // swiftlint:', '');
  source = section(source, '  private func resumeAllRecorders()', '  private func recordingDirectory(', '');
  source = source.replace('    reconfigureAudioSession()\n',
    '    if registry.allPlayables.contains(where: { $0.isPlaying }) { reconfigureAudioSession() }\n');
  source = source.replace('      Property("isRecording") { recorder in',
    '      Property("mirraCaptureVersion") { (_: AudioRecorder) -> Int in 1 }\n\n      Property("isRecording") { recorder in');
  source = source.replace('          recorder.ref.record(forDuration: TimeInterval(forDuration))',
    `          guard recorder.ref.record(forDuration: TimeInterval(forDuration)) else {
            throw AudioRecordingException("The microphone did not start.")
          }`);
  return source.replace('        switch (options?.atTime, options?.forDuration) {',
    `        guard recorder.canBeginCapture else {
          throw AudioRecordingException("Recording interrupted. Tap Record again.")
        }
        switch (options?.atTime, options?.forDuration) {`);
}

function audioRecorder(source) {
  // Reserve a private folder before starting. The ordinary Expo code path
  // remains available for callers that have no Mirra recording intent.
  source = source.replace('import ExpoModulesCore', 'import ExpoModulesCore\nimport Foundation');
  source = source.replace('    if currentState == .recording {\n      ref.stop()',
    `    guard options != nil || currentState == .idle else {
      throw AudioRecordingException("Prepare with new recording options")
    }
    if currentState == .recording {
      ref.stop()`);
  source = source.replace('        newRecorder = try AudioUtils.createRecorder(directory: recordingDirectory(for: options), with: options)',
    `        let directory = try recordingDirectory(for: options)
        if let binding = options.mirraCapture {
          let parts = binding.components(separatedBy: "/")
          guard options.directory == .document, parts.count == 2,
                UUID(uuidString: parts[0]) != nil,
                parts[1].range(of: "^[A-Za-z0-9_-]{1,100}$", options: .regularExpression) != nil else {
            throw AudioRecordingException("Invalid recording folder")
          }
          var folder = directory.appendingPathComponent("pending-recordings", isDirectory: true)
            .appendingPathComponent(parts[0], isDirectory: true).appendingPathComponent(parts[1], isDirectory: true)
          let output = folder.appendingPathComponent("recording.m4a")
          guard FileManager.default.fileExists(atPath: folder.appendingPathComponent("capture.json").path),
                !FileManager.default.fileExists(atPath: output.path) else {
            throw AudioRecordingException("Recording folder was not reserved")
          }
          var values = URLResourceValues()
          values.isExcludedFromBackup = true
          try folder.setResourceValues(values)
          newRecorder = try AVAudioRecorder(url: output, settings: AudioUtils.createRecordingOptions(options))
          newRecorder.isMeteringEnabled = false
        } else {
          newRecorder = try AudioUtils.createRecorder(directory: directory, with: options)
        }`);
  source = source.replace('guard currentState == .recording || currentState == .paused else {',
    'guard isPrepared else {');
  source = source.replace('  func pauseRecording() {', `  var canBeginCapture: Bool {
    allowsRecording && currentState == .prepared
  }

  func pauseRecording() {`);
  source = section(source, '  func handleMediaServicesReset() {', '  func didFinish(', `  func handleMediaServicesReset() {
    interruptCapture(reset: true)
  }

  func interruptCapture(reset: Bool = false) {
    let hadCapture = currentState == .recording || currentState == .paused
    guard hadCapture || currentState == .prepared else { return }
    let originalURL = ref.url.absoluteString
    mediaServicesDidReset = reset
    resetDurationTracking()
    currentState = .error
    ref.delegate = nil
    // A call can suspend JS immediately. Finalize M4A while native code is
    // still executing. Never prepare a fresh file on interruption or reset.
    if !reset { ref.stop() }
    guard hadCapture else { return }
    emit(event: recordingStatus, payload: [
      "id": id,
      "isFinished": true,
      "hasError": true,
      "error": "Recording interrupted by the system",
      "url": originalURL,
      "mediaServicesDidReset": reset
    ])
  }

`);
  source = source.replace('      "hasError": false,', '      "hasError": !flag,');
  source = source.replace('      "url": recorder.url.absoluteString',
    '      "url": flag ? recorder.url.absoluteString : nil');
  return source.replace(/  func (?:didFinish|encodeErrorDidOccur)\(.*\) \{\n/g,
    '$&    guard recorder === ref, currentState == .recording || currentState == .paused else { return }\n');
}

function audioRecords(source) {
  return source.replace('struct RecordingOptions: Record {',
    'struct RecordingOptions: Record {\n  @Field var mirraCapture: String?');
}

const files = [
  ['AudioModule.swift', audioModule, '988bad3ed7eadf2b79d0de2a02529862e7e04cf5d52c9e8ddb65b55acb133e52',
    'd5014c05a57b70adec4ea35a9e492fadb999c4f3e9009601537a641e1d482af2'],
  ['AudioRecorder.swift', audioRecorder, '3733bd5cc2a8d90fb6e174f6fd1f95bc742aeee5ed66a2ba312e42fbe9c0c402',
    '5aea85336f6470d14e76d1b2067e31798f747fbf8c27b2d88ad4e6f711d0cd70'],
  ['AudioRecords.swift', audioRecords, '83148eaa0ef6bdea91a3e2e28ea85fd08f92b16570a4dfafa7fe194fef1ce1e4',
    'e1e775120d0e484d0f4c1a790d806c2ca859b301690dbf75d6d08ac2f5e1a3ce'],
];
const digest = source => createHash('sha256').update(source).digest('hex');
const installed = path.resolve(__dirname, '../node_modules/expo-audio');

function prepareIOSAudio(root = installed, verifyOnly = false) {
  if (JSON.parse(fs.readFileSync(path.join(root, 'package.json'))).version !== '57.0.5') {
    throw new Error('Review iOS interruption handling for the new Expo Audio version.');
  }
  // Validate the complete input first. Never replace customized dependencies.
  const work = files.map(([name, transform, original, patched]) => {
    const file = path.join(root, 'ios', name);
    const current = fs.readFileSync(file, 'utf8').replaceAll('\r\n', '\n');
    if (digest(current) === patched) return null;
    if (verifyOnly || digest(current) !== original) throw new Error('Review the iOS audio policy for ' + name);
    const updated = transform(current);
    if (digest(updated) !== patched) throw new Error('Unexpected iOS audio patch output for ' + name);
    return { file, updated };
  });
  for (const change of work) {
    if (change) fs.writeFileSync(change.file, change.updated);
  }
}

if (require.main === module && process.platform === 'darwin') prepareIOSAudio();
module.exports = { prepareIOSAudio };
