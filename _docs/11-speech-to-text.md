# Speech-to-Text

Owns dictation: hold `Option + Space` in any app, release to insert the transcript.
Dictation is off until the user turns on Settings > Dictation > Dictation.
Code is in `yen-terminal/overlays/macos/Sources/Features/Dictation/`; `DictationController` orchestrates, `DictationCaptureSessionCoordinator` owns session lifecycle, and `DictationInsertionCoordinator` owns target capture, validation, and delivery.

## Turning It On

`DictationEnablement` holds the choice in one preference, `com.yenchat.yen.dictationEnabled`; absent or false is off.
While it is off, YEN starts no event tap, timer or menu bar item, asks for no permission, and leaves `Option + Space` to other apps and to the user's own shortcuts.
When Dictation is on, launch starts the hotkey and Settings shows the permission rows.
See [Hotkey, Overlay and Menu](#hotkey-overlay-and-menu) for when the menu appears.
Turn Off Dictation in the menu, the Settings switch and Reset All Settings turn it off again.
Turning it off drops the phrase in progress and any phrase still in translation, ends the recognizer's warm start for the next phrase, and releases the speech models (`DictationRecognizerProtocol.turnOff()`).

## Platform Policy

Dictation has one recognizer: `SpeechAnalyzer` with `DictationTranscriber`, on this Mac after the language assets install.
YEN sets no session limit; Apple can still end a session on an input, asset or resource error.
Dictation never sends audio off the Mac, and YEN runs no speech service and never receives audio or transcripts.
When no on-device model serves the current language, the recognizer reports `recognizerIsUnavailable` and Dictation shows a plain "not available on this Mac" state: the Settings > Dictation caution, the menu detail with an Open Language & Region Settings action, and the recovery toast or notification on a press.

**Public claims.** Say what the public APIs guarantee: Apple frameworks, on this Mac only, no YEN service, no API key, no added binary size, language support that follows macOS and the installed assets.
Never claim an accuracy figure, a private model architecture, a daemon topology, or "unlimited" duration.

**Speech Recognition permission.** The Settings row and the Speech Recognition authorization check stay, because the macOS 27 SDK and Apple's documentation do not say that on-device `SpeechAnalyzer` works without it; drop them only after a running-app test proves it.

## Session Contract

States: `idle -> starting -> listening -> stopping -> inserting -> idle`, with explicit `failed -> idle` branches.

- `onReady` is the only entry to `listening`: locale and model work, `prepareToAnalyze(in:)`, tap installation and `AVAudioEngine.start()` all finish first.
  Releasing the key during startup cancels the pending start, and the overlay never appears.
  The overlay with `Listening…` is the only sign that Dictation hears the user, so words spoken before it are lost.
- A normal stop (key release) inserts only the recognizer's final result.
  Partial text is used only for failure stops (recognizer error, watchdog) or a `SpeechAnalyzer` stop that finalized with an error.
- Recognizers return an explicit stop payload with separate `finalText` and `fallbackText`; the controller never infers "final" from the last preview string.
- Insertions are serialized in completion order so a stop-and-restart cannot cancel a finished transcript; a hard reset bumps the queue epoch and drops stale work.
- A completed task clears the queue only if it still owns the tail, restoring immediate insertion when translation is disabled.
- A stop watchdog force-resets a wedged finalization, and a forced reset inserts nothing.
- Each session logs `session`, `state`, `stop_cause`, `fallback_used` and `key_up_to_insert_ms` to stdout through `print()`.

**`SpeechAnalyzer` finalization.** `finalizeAndFinishThroughEndOfInput()` guarantees results are published, not that `resultsTask` has drained them.
Never call `deliverFinalResult()` from the finalization task: its `reset()` cancels `resultsTask` and drops buffered final segments, which is how transcripts were clipped.
Deliver only from `resultsTask` completion, the short-utterance path (`resultsTaskCompleted`, set when the stream ends before key release), or the 5-second safety timeout.
Snapshot the active analyzer before launching the finalization task, and finish every analyzer session explicitly, or its result stream stays open.

**Startup guards.** Authorization decisions, abort cleanup, and recognizer callbacks have separate controller methods.
A permission reply must still match the active session before it can start capture or abort that session.
Model prepare times out at 20s and install at 180s; when the locale reservation quota is full, YEN releases a reserved locale and retries the install once.
A microphone conversion failure stops the session through the recoverable error path and keeps the last partial.
Result-stream errors surface through recognizer error callbacks, never only the console.
There is no eager init-time warm-up; it front-loads launch latency and shows "listening" before capture is live.
The warm start after a session prepares only the speech model and never opens the microphone.

**The microphone opens off the main thread.** `DictationMicrophone` creates, binds, starts and closes every audio engine on one serial queue.
AVFAudio can hold the first use of an engine's input node for 3 seconds while a Bluetooth headset is already in call mode.
The hotkey event tap runs on the main run loop, so on the main thread that wait makes macOS turn the tap off, cancel the press and send the held keys to the focused app.
A start that was cancelled while it waited opens no microphone.
A microphone that does not start reports `DictationRecognizerError.microphoneFailed`, never a speech service failure.

**Conversion.** Apple's `AnalyzerInputConverter` converts each buffer with `primeMethod = .none` and `channelMap = [0]`.
Dictation hears the first input of a microphone, which the level meter also shows; without the map, macOS converts a microphone with more than 2 inputs to silence.
The converter holds back less than 4 ms of audio, so nothing flushes it at the release.

## Insertion

1. If macOS Secure Input is active, write nothing to the pasteboard, insert nothing, and post a recovery notification.
   This check stays above the pasteboard write.
2. After translation, snapshot the pasteboard only for a valid local target, then put the final text on the clipboard.
3. YEN focused with a terminal surface: `SurfaceView.paste(_:)`, so palette or file-browser fields never receive dictation.
   YEN focused otherwise: `paste:` through the responder chain.
4. Another app focused: `DictationPasteExecutor` posts one Cmd + V pair from a reusable `CGEventSource(.privateState)`; `.combinedSessionState` would leak the held Option key into Option + Cmd + V.

Cross-app delivery is validated against the target captured at stop time:

- A readable focused element must still be the same element.
- A process-only capture (no readable element) is allowed only while the same PID is frontmost and YEN is inactive.
- The frontmost PID is re-checked immediately before the global `.cghidEventTap` post; that narrows the race but cannot bind the post to a PID.
- If the synthetic event cannot be created, the transcript stays on the clipboard with a "press Cmd + V" notification.

Local targets are checked before snapshot capture and again after the clipboard write, immediately before paste.
A failed paste reports manual recovery once and keeps the transcript on the clipboard.
Clipboard restore happens only after successful in-app paste (0.3s, guarded by `changeCount` so a newer copy wins).
A phrase that arrives within those 0.3s keeps the first snapshot, so the clipboard never ends as an earlier transcript.
After cross-app paste the transcript stays on the clipboard, because delivery cannot be proven.

## Hotkey, Overlay and Menu

`DictationHotKey` uses a session-level `CGEventTap`, not Carbon hot keys, so it consumes the event before any app sees it.
It requires exact Option + Space, consumes every Space event from the press to the release of Space (otherwise the terminal bell rings, or spaces reach the app), stops when Option is released first, and re-enables the tap if the system disables it.
macOS delivers no key event to the tap while Secure Input is on, so the hotkey starts nothing when a password field already has focus, and that field receives Option + Space as a character.
It also hides the release of a held hotkey, for example when a password prompt appears or the screen locks, so the 2-second health check ends the press.
The Secure Input rule in Insertion therefore runs only when Secure Input turns on after the session starts.

The overlay is a non-activating, click-through `NSPanel` at `.statusBar` level that joins all spaces, at the top center of the display under the pointer.
It shows `Listening…` with a live waveform (amplitude at most 15 Hz, redraw at most 30 fps, phase frozen under Reduce Motion), then `Processing…` from the moment stop begins until insertion ends.
Optional Live Transcript Preview shows the newest 280 characters, drops whitespace and duplicate frames, coalesces repaints to one per 0.12s, and is never insertion-authoritative.
`DictationLivePreviewController` owns the normalized display cache, throttling, and pending-frame cancellation.
The session controller keeps the raw partial for finalization; each deferred frame rechecks the current preview preference and stopping state.
A partial that returns to the displayed text cancels any superseded queued frame.
VoiceOver sees one updating `Dictation` element.
A generation counter stops a late fade-out from hiding a new session.
Startup and local-speech failures never show the overlay; recovery lives in the menu, the recovery toast and notifications.

The menu bar item blinks `record.circle` while recording.
At idle it shows a template `waveform` only when Open YEN at Login is on or awaiting approval.
Its menu shows the state (`enabled`, `blocked`, pending login approval), the fixed shortcut, Turn Off Dictation, and recovery actions for each permission, sound input, the language, and the local speech service.

## Permissions

Accessibility (hotkey), Microphone and Speech Recognition are required.
`DictationPermissionController` owns authorization, permission snapshots, polling, and background recovery delivery.
`DictationController` retains session teardown and foreground recovery presentation.
Settings > Dictation > Permissions shows live status while Dictation is on; Microphone and Speech trigger the native prompt first, and Accessibility is requested only from an explicit Grant.
A hotkey press raises a native prompt only while YEN is active and macOS has not asked for that permission yet; from another app it raises none, and it never shows an alert.
While YEN is active, a missing or revoked permission and a blocked start show the existing Open Settings toast in the visible terminal window, and its action opens Settings > Dictation; with no visible terminal window nothing shows, and the Settings rows and the menu keep the state.
In the background the same states post a system notification.
The permission monitor runs only during a session, every 4s (0.6s tolerance), and a revocation during capture or finalization tears the session down; at idle nothing watches permissions, the menu refreshes when it opens, and each hotkey start refreshes the permission snapshot and the speech-service readiness check, unthrottled, before its permission check, so a revocation made at idle gets the permission notice and a language change unblocks the start.
Each deep link names `Privacy_Accessibility`, `Privacy_Microphone` or `Privacy_SpeechRecognition` in the Privacy & Security extension first, and in the older `com.apple.preference.security` address second.

## Translate-on-Dictate

Off by default; Apple's `Translation` framework runs on the final transcript.
The source language is the recognizer locale for that session, everywhere: Settings target options, asset preparation and stop-time translation never consult a second detector or `Locale.current`.
Stop-time translation runs only when the pair is already installed.
Missing pairs are prepared only by a Settings-owned `translationTask` while Settings is frontmost; background dictation never shows Translation UI.
Any failure, timeout, missing asset or unsupported pair inserts the original transcript.

## Microphone Selection

`AVAudioInputNode` follows the system default input unless told otherwise.
YEN enumerates Core Audio HAL input devices (aggregate and virtual included, no permission needed) and persists the choice as a device UID in `com.yenchat.yen.dictationSelectedInputDeviceUID`; no value means System Default.
The Microphone row's second line names the microphone System Default means now, because the pop-up button is too narrow for both names.
`AudioObjectID` is never persisted.
`DictationInputDeviceBinder.apply(to:)` sets the device before the engine's format is read and confirms it by reading `deviceID` back; System Default skips the call so macOS keeps tracking the default.
The tap and the converter use `inputNode.inputFormat(forBus: 0)`, the format of the bound hardware.
`outputFormat(forBus: 0)` keeps the sample rate of the engine's own default path after a bind, and AVFAudio refuses a tap with that rate when the hardware has another one.
That happens even when the chosen headset is the system default: the default path runs it at 48000 Hz in call mode, and a direct bind drops it to 24000 Hz a few milliseconds later.
So YEN does not bind a chosen microphone that already is the system default.
A missing or rejected device falls back to the default and records `fallbackReason`, which the recognizer protocol exposes.
A device change mid-session stops with `DictationRecognizerError.audioDeviceChanged` instead of splicing in another microphone; a picker change applies to the next session.
AVFAudio promises to stop the engine only for a new sample rate or channel count, and an engine without a bind moves with the system default.
So one read of the default decides whether to bind and which microphone the session started on, and a session without a bind also listens for a default change and ends when the default is another microphone.
AVFAudio posts `AVAudioEngineConfigurationChange` for the bind as well, about 100 ms later; YEN ignores a notice only while the engine runs, the hardware still has the tap's format, and the followed default is the same.
The same check runs once at the end of the start, and a failed check is `microphoneFailed`.

Settings reads the microphone list and watches it only while the Dictation pane shows.
`SettingsController.readStateDrawnFirst` fills `dictationInputDeviceOptions` before the pane first draws: a list that the row's own `.onAppear` fills leaves the Microphone row without rows.

## Design Decisions

- **`DictationTranscriber`, not `SpeechTranscriber`.** It shares the keyboard-dictation model, formats punctuation and capitalization for field insertion, and covers the broader keyboard-dictation locale set.
  `SpeechTranscriber`'s advantage was measured on far-field long-form audio; switch only for real meeting transcription, and only after a hardware A/B on short hold-to-talk utterances.
- **Assets.** Resolve the locale with `DictationTranscriber.supportedLocale(equivalentTo:)`, request assets through `AssetInventory`, and start capture only when they are ready; setup state goes to status surfaces, never transcript text.
- **No voice activity detection.** Hold-to-talk stays the default for an explicit privacy boundary; `SpeechDetector` would need an opt-in setting, debounce, and false-trigger measurement first.
- **Audio tap API.** `DictationAudioEngineTap` installs the tap with `installAudioTap(onBus:bufferSize:format:tapProvider:)`; `installTap(onBus:bufferSize:format:block:)` is deprecated in macOS 27.
  The tap provider is `@Sendable` and receives a read-only buffer, so the tap hands the recognizer its own copy (`AVAudioPCMBuffer(copying:)`) and keeps its level throttle behind a lock.
  `install` throws when the node rejects the format, and the recognizer reports that as `microphoneFailed`.
  `DictationInputDeviceBinder` reaches the input unit through `withAUAudioUnit`, never the deprecated `auAudioUnit` property.
  The test host has no microphone permission, so the tests that need a live tap are skipped there; a change to the tap needs the live matrix in [09-quality.md](09-quality.md) before it ships.

## Verification

Automated coverage drives the coordinator and controller headlessly: short utterances, re-press during finalization, insertion ordering, final-only versus fallback insertion, the watchdog, revocation at each phase, a language with no on-device model, and the recovery toast.
Real TCC timing and live target apps need the manual matrix: `scripts/native/02-dictation-live-matrix.sh capture`, the runbook `_docs/09-quality.md`, then `... report`.
Run it from Terminal.app or iTerm2 with `/Applications/YEN.app` quit, because two instances with Dictation on fight for the hotkey tap.

## Troubleshooting

| Symptom | Fix |
|---------|-----|
| Option + Space does nothing | Turn on Settings > Dictation > Dictation, grant each permission that its rows show as missing, and look for a conflict in Settings > Shortcuts; with Open YEN at Login on, the menu bar item also names what blocks Dictation |
| No microphone or speech prompt, or YEN missing from the list | Use Grant to trigger the native prompt; in a release build verify entitlements with `codesign -d --entitlements -` |
| "Dictation could not start the microphone" | Hold Option + Space again; if it repeats, choose another microphone in Settings > Dictation |
| Dictation shows a local speech warning | Follow the detail under Settings > Dictation > Permissions; the status refreshes when the pane opens and when YEN becomes active |
| Open YEN at Login stays pending | Approve YEN in System Settings > General > Login Items |
| Says Dictation is not available on this Mac | No on-device model serves the language; choose a supported language in System Settings > General > Language & Region; the next Option + Space checks again, as does Re-check Local Speech Service in the menu bar item, which shows only with Open YEN at Login on |
| Bell rings while holding the key | The hotkey is not running, so the key reaches the pane: grant Accessibility under Settings > Dictation > Permissions |
