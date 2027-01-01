# Quality

The native test suite, web quality baselines, release gates and the standing manual QA matrix for YEN.

## Gates

The required gates before a commit and the vendor-tree preflight are in [AGENTS.md](../AGENTS.md#required-gates).
`tests/00-tests-readme.md` catalogs the test surfaces and lanes.

## Native Test Suite

`TokenUsageIndexTests` uses local provider fixtures for replay, rotation, partial writes, day rollover and OpenCode schema migration.
The provider comparison covers streamed Claude snapshots, Codex session totals and per-model Grok replay.
The OpenCode database tests distinguish empty message history from a day without usage.
The same suite covers records that cross the reader's buffer, the record limit of each tool, a Codex subagent that starts at its parent's total, and a session archived or deleted during the day.
`TokenProjectUsageTests` covers each tool's working folder, today's hours, Grok turns still running (finished requests minus completed turns), the finished-day hours behind the weekday chart, the sidebar's folder match and the `yen usage` report; `TokenLimitAlertsTests` covers the once-per-window alerts.
`TokenPlanUsageTests` switches the menu on and off 12 times and requires each menu to be released, some while their first read runs.
A release build is checked without focus in the verify copy: launch it in the background with a scratch home of fixture records and read the status item's accessibility text, which states the exact total and how many of the four sources were read.
- Concurrent writes: append records the way the tool does, open, write and close for each one; the total rises in whole records and ends exact.
- Locked stores: hold `BEGIN EXCLUSIVE` on the fixture OpenCode database, then on the copy's `today.sqlite`; the locked source drops out, the others stay, and it returns after the lock clears.
- Day rollover: launch the copy with `TZ` set to a zone whose midnight is minutes away; at that midnight the total resets, and only records stamped in the new day count.
Use [key to screen](#key-to-screen) for the delay between posting a key and displaying its numbered response.
A launch argument the engine does not know, such as `-ApplePersistenceIgnoreState`, opens a Configuration Errors window that takes the keys, so pass only `-com.yenchat.yen.*` arguments.
Check the token panel toggle with repeated clicks at the center and both vertical edges of the menu bar item.
On a notched display, macOS sends clicks above and below the drawn button to the item.
With the overview open in a verify copy using fixture data, run `swift scripts/manual/37-check-token-panel-position.swift <pid>` to cycle all four menu bar displays and check that the button stays in place.
Its filesystem test observes and counts a change through a symbolic link.
The history test checks each finished day against its fixture and reads again after the source is gone.
A Debug build beside a scratch home exposes the panel and the Settings switch to Accessibility, so a helper can press them by description without activating the app.
An Accessibility press does not exercise hit testing: after a change to the card flip, click the analytics view’s return button with a real pointer event, because a face left at a half turn takes no clicks.
Capture a frame during the turn without the window shadow and confirm that no opaque pixel touches its top row.
`tests/415-selection-accent-contrast.test.ts` holds `Color.selectionAccentText`, the hovered label's tint, at 4.5:1 on both panels for every system accent; confirm a hovered label in a light and a dark capture as well.
For native acceptance, check that an appended record changes the menu without opening it.
`WallpaperToggleTests` drives the Moving Wallpaper switch with its own preferences and fails when a panel outlives the switch.
For native acceptance, click the switch in a verify copy and count that process's windows one level above `CGWindowLevelForKey(.desktopWindow)`: one per display when on, none when off.
With Wallpaper per Desktop on and a clip showing, start an uncached Demo and press Remove while it downloads.
The panel must close and stay closed, and pressing Demo again must show a new panel.
`WallpaperControlsTests` checks the saved assignments that Remove leaves in both wallpaper modes.
From Photos… opens the “Choose a Video from Photos” panel.
Switching Moving Wallpaper off must close the picker.
With the feature on, closing the picker without a selection must preserve the current assignment.
When the operator selects a video, verify that it becomes the assignment and appears in the copy’s `MovingWallpaper/Photos` folder.
With two displays, assign the videos through launch arguments so the pass needs no clicks: `-com.yenchat.yen.movingWallpaper.enabled YES`, `-com.yenchat.yen.movingWallpaper.wallpaperMode perDesktop` (or `allDesktops`) and `-com.yenchat.yen.movingWallpaper.desktopFiles` with an XML `<array>` of `<dict>` records holding the strings `displayUUID` and `path` and an integer `spaceID`; Space 0 is a display's all-desktops slot.
Each display must then own one wallpaper window with that display's bounds, the windows must stop changing under `sudo pmset -a powermode 1` and change again after `powermode 0`, and an unplugged display's window must go away while the others keep playing.

`FixedShortcutCatalogTests` reads the 2 documents that name the fixed shortcuts from a temporary snapshot.
`scripts/native/source-fixtures.py` verifies file counts and hashes against the current checkout before and after execution.
The host receives that path through Xcode's `TEST_RUNNER_` environment forwarding, so the test does not need access to the Documents folder.
Missing, empty, unreadable, or changed fixture inputs fail the gate.

`xcodebuild test` must report zero failures; the rules below explain every past exception.

**A green exit is not evidence.** `xcodebuild` prints `** TEST EXECUTE SUCCEEDED **` for a run that executed zero cases (empty target, self-skipping suite, or an `-only-testing` filter that matched nothing).
`--fast` fails closed on `RECEIPT gate=native-fast executed=<n>`; quote that number.
That number comes only from Swift Testing's `Test run with <n> tests` line, so XCTest cases are not in it.
`--fast` runs only the suites named in `scripts/native/01-macos-smoke.sh`'s `-only-testing` list, so a new suite compiles there but never runs until its type name joins that list; compare `executed=<n>` before and after adding tests.
Swift Testing single-case filters need the display name with trailing parentheses, such as `-only-testing:'YENTests/TabSidebarBehaviorTests/toggleHotkeyMatchesCommandShiftB()'`, and target suite type names, not file names.
The one or two `Executed 0 tests` lines `test-without-building` prints before Swift Testing output are a preamble, not the result.
`--fast` links the prebuilt `YENKit.xcframework` and never rebuilds the engine, so a patch that changes a `Config.zig` default fails its Swift test until the engine is rebuilt (`--local` or `/update-yen`); compare the framework's modification time with the patch commit before treating that failure as a regression.

**Verify UI in the app you think you are running.** Finding a string in the binary with `strings` proves nothing.
Four stale layers have each produced a confident false result: an old app bundle, a process started before the build (`open -a` only activates it), incremental state in the host build's work folder (`YEN_HOST_WORK`), and identity.
Identity survives every other check: the host app (`YEN_HOST_APP` in `scripts/lib/host-app.sh`) and `/Applications/YEN.app` both declare `com.yenchat.yen` and the same version, so opening the local build while the installed one runs hands you the installed one.
Confirm with `ps -o pid,lstart`, the `txt` mapping from `lsof -p`, and `lsappinfo info -only bundlepath "$(lsappinfo front)"`; more than one `YEN` in `lsappinfo list` means two bundles are live.
A view that does not render is usually its own data dependency (an option list populated only in `.onAppear`), not the build system.
Never `pkill` YEN to relaunch it.

**A native UI finding is verified in a running local build before it is reported.** An audit, review or fix of a native surface ends with a pass through the `com.yenchat.yenverify` copy that `scripts/manual/18-make-verify-copy.sh` builds (`_docs/05-infrastructure.md` → Validating the local build), and the report labels each finding as observed, code-only or not reproduced.
In the signed copy, run `bash scripts/manual/38-check-update-menu.sh <pid>` using its recorded PID.
For this probe, use a build that matches the public feed.
The probe checks the installer guard, runs two manual checks, and verifies that the notice shares the window buttons’ row, preserves keyboard focus and dismisses itself.
With `found` as its second argument and a copy older than the feed, it verifies that the check opens Settings on General and no sheet.
Run it with no windows open to check the macOS menu bar fallback.
Use the [Sparkle verification procedure](05-infrastructure.md#sparkle-updates) for delta application and recovery after an unexpected relaunch.
Quit only the verify copy with the recorded PID and launch identity.
A name pattern can quit another session’s copy.
A code read, a unit test and an offscreen render have each been wrong about the same panel.
An offscreen `NSHostingView` render showed `.tint(.red)` leaving a bordered button unchanged, while the running Settings window draws that button red.
A Settings window can render dark while the system appearance is Light, so confirm the rendered appearance before reporting a contrast finding.
For Spark and Aura, activate the verification app and capture the terminal window by its window number.
An inactive window intentionally holds a plain outline.
Compare pixels along the stroke across frames to exclude cursor motion.
For a resize, compare the spark’s position as a fraction of a clockwise lap before and after the resize.
Synthetic input has limits of its own ([Validating the local build](05-infrastructure.md#validating-the-local-build-without-quitting-your-own-yenapp)).

**Capture tests never request permissions.** A prompt is modal and steals focus from every suite.
- Engine-bound dictation tests use `.enabled(if: DictationTestPermissions.microphoneGranted)`; never `Issue.record`, which marks the test failed.
- `YEN.xctestplan` sets `YEN_CONFIG_PATH=/tmp/YEN/testing_config.yen` with `working-directory = /tmp/YEN`, so terminal startup does not open a working directory under `~/Documents`; create that file before `xcodebuild test`.
- Dictation's switch and the upstream window preferences read `UserDefaults.yen`, which honors `YEN_USER_DEFAULTS_SUITE` in Debug builds only.
  The session, tab sidebar, token, wallpaper and notification preferences read `UserDefaults.standard`; no suite isolates them, in any build.
  Two worktrees that run the native lane at the same time therefore write the same `com.yenchat.yen.debug` values, and a test can read back the other host's write; rerun the lane alone before debugging such a read.
- A `quit` that another session sends by bundle identifier ends the `--fast` test host, which shares `com.yenchat.yen.debug`.
  The run then prints `Restarting after unexpected exit` and fails the tests that were running.
  The unified log of the host shows `RECEIVED:(aevt,quit)`; rerun the gate instead of debugging those tests.
- `AppDelegate` installs the `yen pane` and build-notification observers only outside XCTest; tests drive those receivers directly.
- Source-scanning suites use the prepared fixture snapshot rather than opening the Documents checkout.
  A host blocked on a checkout read indicates a missing fixture conversion; inspect its stack and source path before requesting access.
- The test host is the Debug bundle `com.yenchat.yen.debug` and shares TCC state with a Debug app launched for E2E work.
  Answer its prompts before a native run, and `sample` a silent host before calling it a code hang.
- A standalone Xcode build needs the packaged theme catalog to exercise Match Theme.
  Run `yen-terminal/customizations/bundle-yen-resources.sh` on the local release bundle before making the verification copy.
  Confirm the picker lists the selected theme and the terminal renders its background.
  For a Debug chrome check without the catalog, set an explicit `background` in the scratch config.
- Native UI launch checks can pass app preferences as single-dash pairs such as `-com.yenchat.yen.persistentSessions NO`.
  `-com.yenchat.yen.settings.lastPane general` (or `appearance`, `notifications`, `dictation`, `shortcuts`) opens Settings on that pane, so each pane can be captured in a background copy without a click.
  The engine reads terminal options, while AppKit gets the original arguments for its defaults.
  Run `python3 scripts/manual/33-check-native-launch-defaults.py "$YEN_VERIFY_APP"` to check startup, configuration reload, and arguments passed to a child command.
- To see what the engine resolves without launching the app, run `<YEN.app>/Contents/MacOS/yen +show-config --no-pager` with `YEN_CLI_SUPPORT_ACTIONS=1` and with `CFFIXED_USER_HOME`, `HOME` and `XDG_CONFIG_HOME` pointed at scratch directories, so the real `config.yen` is never read.

**Tests never write the real `config.yen`.** `SettingsController` resolves its file through `resolveConfigPath`, which honors `YEN_CONFIG_PATH`.
With no visible Settings window every mutation persists synchronously, so a suite touching `SettingsController.shared` would rewrite the operator's config on every release.
`SettingsConfigPathTests.testHostNeverTargetsRealUserConfig` guards it; suites that need a specific file still call `_testSetConfigPathOverride`.

**Tests never reach the Keychain, Cursor or the Claude Code CLI.** The token menu's saved Cursor key answers nothing in the test host (`TokenPlanKey`), a connection starts disconnected there whatever the preferences say (`TokenPlanConnection.storedConnection`), and the menu gets no usage runner (`TokenUsageMenu.liveUsage`).
A test passes its own client, saved key, connection state, key remover and runner; `TokenPlanUsageTests.aMenuWithoutACursorKeyAsksNoOne` and `TokenClaudeLimitsTests.theMenuStartsNoFetchWithPlanLimitsOff` guard the defaults.

**Live terminal windows.** Suites that create real `TerminalController` windows spawn login shells.
Close them through the real AppKit close path so `windowWillClose` runs; `orderOut(nil)` leaves `/usr/bin/login` children alive and later runs look frozen.
For docked-sidebar coverage inject plain `NSView` stubs through `TerminalViewContainer(terminalContentView:dockedSidebarHostingViewFactory:)` and keep frame math in `DockedSidebarGeometry` assertions.
XCTest suppresses the first terminal window; host detection accepts `XCTestConfigurationFilePath` or `XCTestBundlePath`.
Async settle paths use `Task.sleep`, `Task.yield` and actor gates, never `RunLoop.main.run(until:)` or semaphores.
An undo test sets `groupsByEvent = false` on its undo manager and restores it: the test host never closes the per-event group that an earlier test opened, so the test's own steps join that group.
Singleton- and `UserDefaults`-backed Settings suites run serially.

**Flaky starts.** For LaunchServices `OSStatus -54`, split the run into `build-for-testing` and `test-without-building` with `-parallel-testing-enabled NO`.
If `build-for-testing` reports a missing file that the checkout has, use a fresh `-derivedDataPath` before suspecting the project.

**Every native test has a lane.** `tests/139-swift-suite-allowlist.test.ts` fails on a suite that no script runs, and `tests/566-native-tests-have-a-lane.test.ts` on a disabled target or a skip condition other than the microphone grant.
The host drops Ghostty's UI test target and its Profile-only benchmark: the first takes the desktop, the second needs a capture file, and neither can gate.
Both lanes pass `-parallel-testing-enabled NO`, which also runs Swift Testing one test at a time, so suites that share `UserDefaults.standard` or the pasteboard need no lane of their own.
`DictationTwoDeviceSwitchTests` opens the input device, so it skips until a person grants `com.yenchat.yen.debug` the microphone; `50-native-lanes.ts` names each skipped case.

**Known-warning baseline: 0.** A clean native run records no test warning, so any warning is a signal.
Build warnings outside `appintentsmetadataprocessor` extraction, the `YENKit` umbrella header, the arm64 `ext.o` ImGui symbols, and upstream's `@Test` macro warning on the non-Sendable `Any?` parameter in `ScriptKeyEventCommandTests` require investigation.
The overlays compile with no deprecation warning at the macOS 27 deployment target; the ones Xcode still reports are in upstream files (`InspectorView.swift`, `SurfaceView.swift`), which the host carries as inherited copies.
`tests/127-overlay-recurrence-gates.test.ts` fails when an overlay view uses the one-parameter `onChange` closure, which runs with the view's values from before the change.
See [11-speech-to-text.md](11-speech-to-text.md) for the audio tap contract.

The native lanes build and test the tracked host, and `scripts/rebuild/50-native-lanes.ts` records what each lane ran ([Native test record](16-rebuild.md#native-test-record)).
Build its test targets with `scripts/rebuild/54-tracked-build.ts --config Debug --action build-for-testing`; running them starts the Debug test host, which opens windows, so a native run needs a dedicated screen session.

Test keyboard focus after reopening a split in a signed verification copy.
Run both backends with sessions and pane headers off.
Use two disposable terminal readers that record only the test letters and keep their own process and terminal identities.

1. Print enough numbered rows for scrollback, verify a test key in the first reader and scroll up one page.
   Press Command-D to split right and verify a key in the new reader.
2. Close the focused right pane with Command-W.
   Confirm that focus returns to the left pane, then press Command-Z within the default five seconds.
   Check that both original readers and their terminals return and the left pane keeps its visible rows.
3. Without clicking or switching panes, read the focused accessibility element and send `d` to the same app window.
   Require focus inside the restored tree and exactly one `d` in the corresponding reader.
   A focused window alone fails this check.
4. As a separate control, focus the other pane with Command-Option-Left or Command-Option-Right and send `e`.
   If neither pane received `d`, target the right pane.
   Require `e` only there and check both transcripts for delayed input.

The controller’s `focusedSurface` alone cannot prove key delivery.
Record the accessibility result and the delivered keys separately.

### Testing on the second Mac

The maintainer grants standing permission to use the designated second Mac at any time for YEN tests.
Use any available app, including Rex and Ghostty, and control the screen for routine test prompts without asking again.
This includes signing a private [verification copy](05-infrastructure.md#validating-the-local-build-without-quitting-your-own-yenapp) when the build changes.
Release signing, installation, publication and the [hands-on checks](16-rebuild.md#one-sitting-at-the-guests-screen) remain separate.
Keep host names and connection details in private operator notes.

Run independent work in parallel across both Macs.
Use one source worktree, separate scratch directories and a separate log for each job.
For the `yen-vt` tests on the second Mac, stage the verified package and the matching `yen-terminal/customizations/fonts` together.
Build the tests there because `TextReference.shipped` searches from the source path compiled into the test binary.
Check the transferred inputs by digest and require the expected suite and case counts.
For example, run builds and headless checks on the development Mac while the second Mac drives a window.
Run one screen test per console and one writer per preference domain.
Before opening windows, check the active account, an unlocked screen, five idle minutes and no competing screen or build job.
Stop on user input, a lock or a change of target.
If a runner stops at a privacy prompt, handle the required access separately before restarting it.
Keep guest-only tests inside a disposable guest.
Reserve the measurement Mac for the [quiet session](16-rebuild.md#quiet-session) and run its comparisons in order.

Rex can host commands and control its own panes.
Target a dedicated session and pane by ID.
Use the [pinned Ghostty reference](16-rebuild.md#text-against-stock-ghostty) for comparisons that require stock rendering.
Check the actual terminal's screen capture, event posting and Automation grants before relying on it.
Follow the [run guards](16-rebuild.md#run-guards) and keep the installed apps and user sessions intact.
If a runner refuses an existing process, use another independent check until that process exits.
Record the launch, target, observed result and cleanup for each test window.
Allow for the installed app’s periodic session check before taking the first state snapshot.
Use `sweepWait` in `scripts/rebuild/lib/runtime-workload.ts` to avoid writes to the session log and preferences during a run.
A changed snapshot still fails the run.
The installed app and verification copy share the YEN selection clipboard.
Test clipboard writes only in the [disposable guest](16-rebuild.md#disposable-macos-guest).

Check each prerequisite separately.
`130` checks idle time and console access for its own run.
`15 --quiet` checks that the watched files stay unchanged.
`147 --check` checks the measurement Mac and capture and event access.
It refuses a running Ghostty or YENVerify by executable name.
Check Automation separately, and run the two-display checks outside the quiet session.

### Key to screen

[`146-key-screen.ts`](16-rebuild.md#acceptance-budgets) does all of this for a YEN app and a stock Ghostty: the windows, the trial IDs, the order, the control and the quit.
The automated target holds its final marker until the observer exits successfully and the runner validates the receipt.
Only then does the runner create a completion file for that trial.
The target must restore the terminal and exit successfully before its samples count.
The steps below are for another terminal or a trial by hand.

Build the tool in an ignored audit folder with `swiftc -O -parse-as-library -o "$AUDIT/key-latency" scripts/manual/34-*.swift`.
Use the same executable for the target and observer.
The observer needs screen recording and event posting access.
Use `access` to read both permissions without a question, `probe` to check capture and `list <pid>` to identify the terminal window.
The legacy `run` command counts unrelated redraws and cannot supply this measurement.

Use a disposable window with one tab, one pane, at least 52 columns and six rows, an English keyboard layout and opaque true color.
The numbered observer checks the process and window IDs before each key and after its response.
Capture can put a second window over the title bar.
Accept it only when it belongs to the same process, stays within the excluded title bar and leaves the original window immediately behind it.
Accessibility must confirm the same focused window in the frontmost app as before capture.
Without that proof, the selected window must be first.
The target waits up to one second for the terminal to reach the minimum grid before drawing its first marker.
The window check cannot tell which split or text field has focus.
Close overlays, leave no other input field open and keep hands off during sampling.
Use a fresh target for each run and leave visible space on all sides of the marker inside the capture crop.
Assign the same unused `TRIAL_ID` to the target and observer, in decimal from 1 through 16777215 with no sign or leading zeros.
Reserve a new ID for each attempt, including retries and concurrent sessions.
For equal marker lengths, allocate distinct serials `n` from 0 through 4095 and set `TRIAL_ID=$(( (n << 12) | (4095 - n) ))`.
Share the allocation record across sessions and never wrap the counter.
The runner reserves the next record exclusively before reading the counter.
If an interrupted reservation leaves a `.part` file, check that no allocator is running and preserve both records before recovery.
The ID distinguishes trials but cannot identify a process that copies or reuses it.

1. Run `exec "$AUDIT/key-latency" target 0 "$TRIAL_ID"` in the disposable pane.
2. From another terminal run `"$AUDIT/key-latency" screen "$PID" "$WINDOW_ID" 150 "$AUDIT/run-1.json" 0 "$TRIAL_ID"` with a new output path.
3. Bring the target window to the front within ten seconds and wait for the observer to finish.
4. After the observer exits, press `q` in the target to restore its terminal settings and exit.
5. Repeat with a fresh ID and the same delay in both commands, rounded to the nearest microsecond from one refresh interval of the fixed-rate display.

The 49 cells encode the 16-bit requested delay, 8-bit key count and 24-bit trial ID.
After the initial blue cell, each red or green bit has a blue or yellow separator carrying one ID bit.
Each yellow separator adds two bytes, so the serial scheme adds 24 bytes per marker.
Capture the numbered marker at the window’s pixel scale so adjacent colors stay separate.
The observer checks the entire crop on each complete frame for a single interior marker band with the original bounds and frame dimensions.
Reject a screen sample if its status is missing or unknown.
Reject a complete frame if its display time or pixels are unreadable.
Repeated frames may share a timestamp but cannot go backward.
A changed marker must appear after the last repeat.
Only post the next key after the latest observed marker, starting with calibration.
A missing response, wrong trial or delay, duplicate, relocation, incorrect order or lost window focus invalidates the run.
The target emits the initial marker immediately and holds each subsequent response for the requested microseconds.
If that wait fails, the target exits without displaying that response.
Keep each process exit and error log with the result.
Require exit zero and 150 consecutive responses.
Require a positive tick difference for every response.
Use integer arithmetic to compare `(displayed - posted) * numer` with both inclusive bounds `delayMicroseconds * 1000 * denom` and `1000000000 * denom`.
For each sample calculate milliseconds as `(displayed - posted) * numer / denom / 1000000`.
This measures a synthetic key through the terminal, PTY, target response and window server presentation.
It excludes physical keyboard and display hardware latency.
The receipt retains the numeric `trialID`, delay, clock scale, timestamps and counts without screenshots or text.

Use the same display, font, dimensions, refresh rate and release settings on a quiet Mac.
Record host load and core count, alternate at least five runs per side and compare the ranges of run means.
First compare zero delay with one added frame on the same app.
Repeat this control whenever the marker, observer or crop changes.
The full scan depends on both crop dimensions and can change observer load.
Overlapping ranges or a control that fails to measure slower leave the result inconclusive.
Use `bun scripts/rebuild/134-key-screen-control.ts < session.json` to compare the alternating runs.
Supply the fixed refresh rate `hz`, logical core count `cores`, host load `load` and a `runs` array in capture order.
Start with zero delay and include each pair of process exit codes as `targetExit` and `observerExit` alongside the unmodified screen JSON as `receipt`.
The comparator requires a distinct positive 24-bit `trialID` in every receipt across both sides.
Keep untagged archives with their original reader and never add IDs after capture.
Exit 0 means the delayed range lies above the baseline, 1 means inconclusive and 2 means invalid evidence.
The reported shift in frames measures sensitivity to the delay.
Keep the earlier changed-frame measurements separate.

## zmx Daemon Shutdown

`scripts/manual/36-check-zmx-shutdown.sh [--runs N] [--binary <zmx>]` checks that zmx session daemons exit cleanly when their session ends (`04-security.md` → Bundled Binary Inventory).
It ends N daemons (default 20), alternating `zmx kill` and an attached command that exits, while a counter session started through `zmx attach` stays up and must return with the same shell pid and a higher count.
Each daemon's exit status comes from kqueue `NOTE_EXITSTATUS`, which macOS reports for the daemon although launchd is its parent, so a clean result is a measured `exit=0`, not a missing crash report.
It also counts the `.ips` reports naming each daemon pid, and runs the binary as a uniquely named copy under `/tmp/yzs.*` so those reports are told apart from any other zmx.
The last line is a `SUMMARY` with the counts; `tests/181-zmx-daemon-shutdown.test.ts` runs the same probe with two runs.

## Loopback SSH Peer

`scripts/manual/35-verify-remote-attach-loopback.sh [--old-cli <yen>] [--control]` stands in for a second Mac when testing remote attach (`01-architecture.md` → Remote attach).
It needs no Tailscale, no `sudo` and no change to `~/.ssh` or the system sshd.
- An unprivileged `/usr/sbin/sshd -f <config>` listens on 127.0.0.1 at a random high port with a temporary host key, `UsePAM no`, `StrictModes no` and a temporary `authorized_keys`.
  `SetEnv HOME=...` gives the login a throwaway home, because sshd otherwise uses the real one, and `PermitUserRC no` keeps it from running `~/.ssh/rc` (`tests/295-loopback-probe.test.ts`).
- The throwaway home holds `Applications/YEN.app/Contents/Resources/bin/yen`, a wrapper that execs this checkout's CLI; a symlink would make the CLI look for its resources beside the link.
  `YEN_REMOTE_APP` points the remote command at it, because `/Applications/YEN.app` on the test Mac is the real install.
- `YEN_SSH_BIN` is a wrapper that adds `-F <config>`, one config per failure class: empty known hosts, a changed host key, an unauthorized key, and a closed port.
  Four more configs carry settings a user may have: `RemoteCommand`, `RequestTTY force`, a `LocalForward` that cannot bind with `ExitOnForwardFailure yes`, and a `ProxyJump` through the same sshd.
  Two controls prove the last two matter: plain ssh fails with that forward, and a jump host that refuses the key breaks the listing.
- The session is created with the vendored zmx under `/tmp/yrl.*`, so socket paths stay under 103 bytes, and every `ZMX_*` variable is dropped first.
- `35-remote-attach-probe.pl` attaches in a pty from `/usr/bin/script`, then cuts the link twice: it kills the sshd connection child, and it stops the grandchild that carries the traffic so only the 30-second keepalive notices.
  It needs only the system perl, so the loopback peer runs on a Mac without the Command Line Tools and without python3.
  Each pass requires the ticks the session prints to keep counting after the reattach.
- An attach to an id with no session must exit 14 and leave no socket on the peer.
- `YEN_LOOPBACK_CLI` and `YEN_LOOPBACK_ZMX` replace this checkout's CLI and vendored zmx, so the guest run tests an installed app's bundled copies (`16-rebuild.md` → Session contracts and faults in the guest).
  `--control` breaks one input of each group of checks: the unknown host gets the trusted key, the jump case uses the refusing jump host, no session is started before the listing, and the missing id gets a live session.
- The script kills only the sshd it started and the sessions it created, and removes its directory on exit.

The script exercises real OpenSSH and zmx on one Mac.
The CLI approval tests in `tests/184-cli-sessions-tailscale-check.test.ts` cover delayed approval, denial, deadline expiry and another check after a dropped link.
The native fast lane covers discovery, Hosts, pane restoration and session state.
[Foundation](00-foundation.md#remote-session-validation) records what ran on two Macs.
Against a real second Mac, stage `Contents/Resources/bin/yen`, `bin/zmx`, `lib` and `commands` from this checkout in a folder there and point `YEN_REMOTE_APP` at it, to exercise that checkout independently of the installed release.
For the exit 13 check, select a peer CLI that predates remote listing; a current install should list its sessions.
Start the session with that bundle's `zmx run <UUID> -d <command>`, which types the command into a session shell, and give the attaching pty a window size, because a pty with no size wraps the replayed screen.

## Web Quality Baselines

These apply to the homepage, Terms, and the separate blog.

**Accessibility (WCAG AA).**

- Contrast at least 4.5:1 for body text and 3:1 for large text; text on brand orange uses high-contrast tokens; no opacity-reduced body copy.
- Every page has `<a href="#main-content" className="skip-link">`, `<main id="main-content">`, an `h1` → `h2` → `h3` hierarchy, and visible focus rings.
- Every control has an accessible name, and inputs have visible or `sr-only` labels.
  Toggle buttons expose `aria-pressed`, switches expose `aria-checked`, and `aria-controls` targets an ID in the current DOM.
- The Terms link, which includes privacy and cookie policy, stays visible at every breakpoint, never behind `hidden md:flex`.
- Reduced motion: CSS sets `animation: none` under `prefers-reduced-motion: reduce` for pings, pulses and custom keyframes; JS checks `matchMedia` before typing, recording or looping animations and jumps to the final state.
  An animation that persists anyway carries an `/* Animation exception: ... */` comment.

**Responsive.** Dense tables scroll horizontally inside wrappers with minimum widths, and header and footer controls keep touch-size targets.
Product-manual tables align text left and body cells to the top; use the existing `min-w-[36rem]` table pattern for dense references.
Mobile footer spacing is part of the layout contract: no `min-h-screen`, desktop section padding or spacer block directly above the footer, and footer groups stack before a link label wraps.
Check every changed public page at about 390x844 for the last-section-to-footer gap, footer height and space after the footer; a zero after-footer gap is not enough if a blank band above it dominates the viewport.

**Embeds.** Every `<iframe>` has `loading="lazy"` and a descriptive `title`.

**SEO and indexing.**

- `https://yen.chat` is canonical; `www` redirects permanently, and every canonical, sitemap, OpenGraph and Twitter URL uses the apex host.
- The main site indexes the homepage and Terms.
  Both carry canonical, Open Graph, Twitter, and robots metadata.
- Noindex: `/download`, `/stable/*`, `/cookies`, and 404, with route-level `X-Robots-Tag` where it applies.
- `robots.txt` comes only from `app/robots.ts`: it disallows `/api` and `/stable`, leaves `/download` and `/cookies` crawlable so crawlers see the header or redirect, and allows the major search and AI crawlers.
- `app/manifest.ts` is the only manifest; a static `public/manifest.webmanifest` collides with the route and returns 500 in development.
- `app/sitemap.ts` is deterministic: exact membership, apex host, unique URLs, no `lastModified`, and no deploy-time `new Date()`; `tests/121-seo-guardrails.test.ts` guards it.
- Each HTML page has one stable server-rendered `h1`; animated text never replaces it.
  Titles and descriptions stay unique and within the lengths `tests/121` enforces.
- `og-image.png` is opaque RGB (`magick og-image.png -alpha off og-image.png`), and its declared size matches the file.
- No `SoftwareApplication` JSON-LD without real review data.
- `public/llms.txt` keeps high-value resources as Markdown links; run the Lighthouse Agentic Browsing audit after editing it.

**CSP.** `bun run build` runs `scripts/44-build-web-csp.ts`: it derives exact per-route hashes from emitted HTML, probes an unknown URL twice for a fresh nonce and authorized error-page scripts, rewrites `lib/csp/generated-inline-script-hashes.ts` when needed, and requires a converged second build.
The wrapper runs both Next build passes and its probe with `node`, so take CSP evidence from a Node-run server and not from one that Bun runs.
The committed manifest is a cache: any app change makes it stale, and the production build then rewrites it and builds twice rather than failing.
A local `bun run build` therefore often leaves it modified; commit it with web work that ships, as the release-notes commit does, and restore it with `git checkout --` before a commit that ships no web change.
Vercel builds set a Next build adapter, so Next 16.3.8+ writes prerendered output to `.next/server/route-cache/` there instead of `.next/server/app/`; the CSP build and `scripts/46-scan-bundle-leaks.ts` read both layouts.
A local build has no adapter, so reproduce the Vercel layout with `NEXT_ADAPTER_PATH=<file exporting { name: "noop" }> bun run build`.
`proxy.ts` serves static routes with hash-only CSP, redirects encoded or case-variant aliases to canonical paths, rejects encoded slash and backslash separators before normalization, and uses request nonces for dynamic and unknown routes.
`connect-src` lists only hosts the browser actually fetches; the release manifest is read server-side and downloads are a 302 navigation, so the GitHub release host stays out.

**Analytics.** Vercel Analytics and Speed Insights only, with these custom events: `download_click`, `header_click`, `footer_click` and `theme_toggle`.
Every event goes through `trackProductEvent` in `lib/analytics/product-analytics.ts`, whose `ProductEventName` union is the list above; `tests/56-product-analytics.test.ts` fails if any other file imports `track` from `@vercel/analytics`.
Traffic is not part of `/growth`; see `_docs/08-growth.md`.

## Dictation Live Manual Matrix — Runbook + Evidence Template

Owner surface for the Dictation live matrix; run it before shipping any change to dictation capture or insertion.
The headless coordinator/controller harness already covers the `SpeechAnalyzer` control path; what remains can only be proven by speaking into a live local `YEN.app` and observing real target apps, TCC timing, and the per-session structured logs.

Source of truth for expected behavior: `_docs/11-speech-to-text.md` (Session Contract, Insertion, Verification).
This file is the operator checklist + fillable evidence record.
Fill in the `Observed` / `Verdict` blanks during a live run and attach the generated report.

---

### Acceptance criteria

1. Run the live matrix against: one non-YEN target app, one in-terminal target,
   one process-only or confirmed-readable cross-app target, one Secure
   Input/password-field pass, and one failure-sensitive path.
2. Capture structured log evidence for each live case: `stop_cause`,
   `fallback_used`, restart behavior, and revocation teardown timing.

Do not record the matrix as run from headless tests.
This run is human-in-the-loop.

---

### Why this is manual-only, and the environment constraints

Non-obvious facts that will otherwise burn operator time (verified from source):

- **Logs are `print()` to STDOUT, not `os_log`.** `DictationController`,
  `DictationHotKey`, and `SpeechAnalyzerRecognizer` all
  log via `print(...)`.
  `log stream` / Console.app will NOT show them.
  The only
  capture path is launching the built binary from a terminal and tee-ing stdout.
  The harness does this for you.
- **The test build must be the SOLE running YEN instance.** With Dictation on, YEN installs a
  session-level Option+Space `CGEventTap` at launch and
  releases it when Dictation goes off or loses Accessibility trust.
  Two instances
  therefore fight for the global hotkey (`.headInsertEventTap`, newest-at-head
  wins, and either can re-steal head on a tap-disable rebuild) — non-deterministic
  and unfit for a rigorous run.
- **The test build's signature depends on what built it.** `--build-only` skips
  Developer ID signing and leaves an ad-hoc build (`Signature=adhoc`); a release
  run leaves the Developer ID signed build.
  Both carry the bundle id of `/Applications/YEN.app` (`com.yenchat.yen`);
  confirm with `codesign -dvv` on the host app (`YEN_HOST_APP` in `scripts/lib/host-app.sh`).
  The signature does not decide the grants here: macOS charges the privacy
  requests of a binary started from a shell to the terminal app that owns the
  shell, so the capture runs on that terminal's Accessibility, Microphone and
  Speech Recognition grants.
  Cases 5 and 6 therefore switch the terminal app's entry in System Settings,
  not YEN's.
  Record each prompt on first capture and which app macOS names.
- **`/Applications/YEN.app` frequently hosts the Claude Code / Codex session.**
  A pane that YEN started directly (`.../MacOS/yen` -> `login` -> `zsh` -> `claude`)
  dies when the app quits.
  A persistent-session pane hangs off YEN's `zmx` (`.../yen/zmx/bin/zmx-<hash>` ->
  `zsh` -> `claude`), whose parent is launchd: the session survives the quit, but
  its window closes.
  The harness warns in both cases.
  Run this matrix from a plain **Terminal.app /
  iTerm2** window instead — a shell NOT hosted by YEN — so quitting the installed
  app is safe.

---

### Environment prep

1. Build (or confirm) the test app:
   `bash scripts/native/01-macos-smoke.sh --build-only`
   -> produces the host app, `YEN_HOST_APP` in `scripts/lib/host-app.sh`.
2. Open **Terminal.app** or **iTerm2** (NOT a YEN split/window).
3. Quit every other YEN instance so the test build is the sole tap owner:
   - Quit `/Applications/YEN.app` (menu bar / Cmd+Q).
     If a Claude/Codex session
     lives inside it, save/close that first — it will terminate.
   - Confirm none remain: `pgrep -fl 'YEN.app/Contents/MacOS/yen'` prints nothing.
4. Confirm platform: `sw_vers -productVersion` -> `27.x` or later.
   Dictation uses only `SpeechAnalyzer`, on this Mac, with no YEN timer.
5. Turn on Settings > Dictation > Dictation; it is off by default.
6. Permissions must already be granted (Accessibility, Microphone, Speech
   Recognition).
   If prompted on first capture, record that as an observation.

---

### Capture + report harness

Capture (launches the sole test instance, streams `Dictation*` events live, saves full stdout under `~/.yen-dictation-matrix/`):

```
bash scripts/native/02-dictation-live-matrix.sh capture
```

Drive the matrix below while it streams.
Press **Ctrl-C** when done (kills the test instance).
The harness starts the test build with `NSUnbufferedIO=YES`, because stdio block-buffers a file: without it a short run shows no live line and leaves an empty log.
Then produce the per-session evidence table:

```
bash scripts/native/02-dictation-live-matrix.sh report      # newest capture log
bash scripts/native/02-dictation-live-matrix.sh report <logfile>
```

The report groups by session UUID and prints `recognizer`, ordered `states`, `stop_cause`, `fallback_used`, `transcript_source`, `insertion_outcome`, `key_up_to_insert_ms`, the `events` seen, and a `VERDICT` of `OK` / `CHECK` / `FAIL`.
It raises `CHECK` (not a hard FAIL) when a normal stop carries fallback text, because that is legitimate when SpeechAnalyzer finalization genuinely fails (`stopMarkedAsFailure`, which is not in the log) — the operator confirms against the spoken phrase whether it was a genuine failure or a real violation.

Structural exit codes (automation-friendly, still not phrase-proof):
- `0` — sessions present, no `FAIL` verdicts, at least one terminal outcome
- `1` — incomplete session(s) or zero terminal insert/stop/block outcomes
- `2` — zero sessions in the log

The harness refuses to launch a second instance when another YEN is running (pass `--force` only if you accept the tap conflict).

---

### Log vocabulary (grounded in source)

Structured line shape: `DictationController: event=<e> session=<uuid> state=<s> [stop_cause=<c>] [fallback_used=<b>] [key_up_to_insert_ms=<n>] [insertion_outcome=<o>] [transcript_source=<t>]`

| Field | Values |
|-------|--------|
| `state` | `idle` `starting` `listening` `stopping` `inserting` `failed` |
| `stop_cause` | `hotkeyRelease` (final-only) · `recognizerError` `watchdog` `forcedReset` (fallback-eligible) |
| `fallback_used` | `true` / `false` |
| `transcript_source` | `final` / `fallback` |
| `insertion_outcome` | `direct-surface-paste` (YEN terminal) · `responder-chain-paste` (YEN non-terminal) · `remote-command-v-paste` (cross-app) · `manual-recovery-required` (Secure Input / synthetic-paste failure) |
| key `event=` names | `start_requested` `start_blocked_permissions` `start_cancelled_on_stop_request` `listening_started` `stop_requested` `stop_completion_ready_for_insert` `stop_completion_without_insert[_finalized]` `stop_completion_ignored` `insert_completed` `insert_manual_recovery_required` `recognizer_error` `force_stop_reset` |

Also emitted: `DictationController: session_state_transition session=<uuid> from=<s> to=<s> reason=<r>`.

Policy invariant the run must confirm: on a **normal** stop (`hotkeyRelease`) insertion binds only to the final recognizer result — `fallback_used=false`, `transcript_source=final`.
Fallback is allowed on failure stops (`recognizerError` / `watchdog` / `forcedReset`) and on the one normal-stop exception where SpeechAnalyzer finalization genuinely fails (`transcriptForInsertion` allows fallback on `stopResult.stopMarkedAsFailure`).
That flag is not logged, so a normal stop showing `fallback_used=true` is only a violation if the utterance actually finalized cleanly — confirm against what you said.

---

### Matrix cases (fill in Observed / Verdict)

#### Case 1 — Short utterance
Steps: hold Option+Space, say a brief phrase, keep holding a beat after speech ends, release.
Expected: the layered rainbow waveform responds to speech and stays optically centered beside `Listening…`; the overlay then changes to `Processing…`; final text inserts once; no 5-second hang; no preview-only text on the normal stop.
Expected log: states `starting -> listening -> stopping -> inserting`; `stop_cause=hotkeyRelease`; `fallback_used=false`; `transcript_source=final`; `event=insert_completed`; `key_up_to_insert_ms` present.
- Observed: `________`  key_up_to_insert_ms: `____`  Verdict: `____`

#### Case 2 — Long utterance (past 60s)
Steps: dictate continuously past 60 seconds, then release.
Expected: no forced timeout, no mid-session auto-paste, menu-bar indicator stays visible, final insert only on release.
- Observed: `________`  auto-stop before release?
  `____`  Verdict: `____`

#### Case 3 — Stop/re-press during finalization
Steps: release, then immediately press+hold again while the first session is still finalizing.
Expected: first session completes once; second session starts cleanly (new session UUID); no stale transcript bleed; no stuck `Processing…`.
Expected log: two distinct `session=` UUIDs; first reaches `insert_completed`; second shows `start_requested` / `listening_started`; may show `stop_completion_ignored` or `start_cancelled_on_stop_request` on the race.
- Observed session UUIDs: `________`  bleed?
  `____`  Verdict: `____`

#### Case 4 — Forced stop failure / watchdog (failure-sensitive)
Steps: instrument or provoke a wedged stop path so the controller watchdog or a recognizer stop-time failure runs.
Expected: UI exits listening; app returns to idle without relaunch; fallback insert allowed only from the last composed transcript when the stop is marked failed.
Expected log: `stop_cause` in `watchdog` / `forcedReset` / `recognizerError`; `fallback_used=true` permissible; `transcript_source=fallback`; `event=force_stop_reset` or `recognizer_error`.
- Observed: `________`  returned to idle w/o relaunch?
  `____`  Verdict: `____`

#### Case 5 — Permission revocation while capture/finalization active
Steps: start dictation, revoke Microphone OR Speech Recognition while capture or finalization is active, wait for the permission-monitor tick (~4s interval, 0.6s tolerance).
Expected: active session tears down; menu state -> blocked; no alert; with YEN frontmost the Open Settings toast names the permission in the visible terminal window and opens Settings > Dictation; in the background a notification.
Expected log: `event=force_stop_reset` with `stop_cause=forcedReset` (reason `permission-revoked`).
Record **teardown timing** = wall-clock from the revocation to the `force_stop_reset` line.
- Observed teardown delay: `____ s`  menu blocked?
  `____`  Verdict: `____`

#### Case 6 — Permission change while idle / during insertion drain
Steps: revoke permissions while no capture is active; then repeat while translation or delayed insertion is still completing after capture ended.
Expected: blocked state updates WITHOUT an unnecessary force reset; a post-capture insertion tail is NOT silently dropped by the unrelated permission change.
Expected log: idle revocation flips menu to blocked with NO `force_stop_reset` (no active session); the in-flight insertion still reaches `insert_completed`.
The next press with YEN frontmost logs `start_blocked_permissions` and shows the Open Settings toast, not an alert.
- Observed: `________`  tail dropped?
  `____`  Verdict: `____`

#### Case 7 — Language with no on-device model
Steps: set the first preferred language in System Settings > General > Language & Region to one that `DictationTranscriber` does not support, relaunch the test build, open Settings > Dictation, then press Option+Space with YEN frontmost and again with another app frontmost.
Expected: Settings > Dictation shows "Dictation is not available on this Mac for your language" with the Language & Region guidance; the menu detail reads "Blocked: Dictation is not available on this Mac for your language" with Open Language & Region Settings; the frontmost press shows the toast, the background press a notification; no capture starts and no audio leaves the Mac.
Restore the language and confirm that the next press dictates; each press checks the speech service again.
- Observed: `________`  Verdict: `____`

---

### Target-app coverage (acceptance criterion 1 — all required)

| # | Target | How | Expected insertion_outcome / behavior | Observed | Verdict |
|---|--------|-----|----------------------------------------|----------|---------|
| A | Non-YEN app | Focus TextEdit / Notes / Safari field, dictate a phrase | `remote-command-v-paste`; text appears at cursor | | |
| B | In-YEN terminal | Focus a YEN terminal surface, dictate | `direct-surface-paste` (not responder-chain into a palette/field) | | |
| C | Cross-app process-only OR readable-focused-element | Dictate into an app that exposes no readable focused element (process-only path) or one that does | process-only allowed on same-PID/frontmost only; readable-field mismatch is fail-closed to recovery | | |
| D | Secure Input / password field | Start in a normal field and let a password field take focus between the key release and the insertion | `insert_manual_recovery_required` / `manual-recovery-required`; NO clipboard write; "Blocked by Secure Input" notification; **clipboard unchanged** | | |
| E | Failure-sensitive | Reuse Case 4 or Case 5 | fallback-eligible stop; clean return to idle | | |

For D, a password field that already has focus proves nothing: Secure Input hides the hotkey from the tap, so no session starts (`11-speech-to-text.md` → Hotkey, Overlay and Menu).
The window between the release and the insertion is about 100 ms, too short for a hand; use a window whose password field takes focus about 20 ms after it posts the key release itself.
Confirm the pre-dictation clipboard is intact afterward (copy a sentinel string first, run the case, verify the sentinel still pastes elsewhere).

---

### Sign-off

- [ ] Criterion 1: cases A–E all run and recorded above (non-YEN, in-terminal,
      cross-app process-only/readable, Secure Input, failure-sensitive).
- [ ] Criterion 2: `stop_cause`, `fallback_used`, restart behavior (Case 3), and
      revocation teardown timing (Case 5) captured via the report, attached below.
- [ ] No unresolved `CHECK` verdicts from `report` (each normal-stop fallback
      confirmed as a genuine finalization failure, not a policy violation).
- [ ] Report artifact path: `________________`
- [ ] Operator / date: `________________`

A change to dictation capture or insertion ships only when all boxes are checked with real evidence.
