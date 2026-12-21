# Rebuild Acceptance Data

Owns the machine-readable reference and acceptance matrix for the libghostty rebuild: the `rebuild/` layout, the row schema, the ID scheme, the labels, and how to regenerate and validate each file.
The plan and its phase order live in [todos.md](todos.md) under "Build YEN directly on libghostty"; this doc never restates them.

## Sources of truth

- `scripts/lib/rebuild-data.ts`: canonical JSON, the row-set registry reader and the validator.
- `scripts/lib/rebuild-reference.ts`: the offline drift check of the reference record and the upstream coverage check.
- `scripts/rebuild/`: the generators, numbered in the order they run, and `validate.ts`.
- `tests/190-rebuild-acceptance-data.test.ts`: proves the validator passes and fails as this doc says, and runs both offline checks on the committed data.
- `scripts/rebuild/lib/inventory-checks.ts` and `tests/191-rebuild-source-inventory.test.ts`: the source and bundle inventory reconciliation, with a negative control per check.

## Layout

| Path | Content | Written by |
|------|---------|------------|
| `rebuild/sets.json` | The registry: one entry per row set | Hand, reviewed |
| `rebuild/rows/<set>.jsonl` | One row set, one row per line | Hand or a generator, per set |
| `rebuild/reference.json` | The pinned reference: release, app and engine commits, vendor pins, engine dependency hashes, Sparkle, the latest `libghostty-vt` release, compiler, SDK and test machine | `scripts/rebuild/02-reference-record.ts` |
| `rebuild/upstream-vt-commits.json` | Every upstream commit between the latest `libghostty-vt` tag and the engine pin that touches the VT paths, with its endpoints and count | `scripts/rebuild/03-upstream-vt-commits.ts` |
| `rebuild/captures/reference-artifact.json` | Facts of the released DMG: `Info.plist`, entitlements, designated requirement, nested signatures, Mach-O facts and linked libraries | `scripts/rebuild/01-capture-artifact.ts` |
| `rebuild/captures/reference-artifact-files.jsonl` | One line per bundle path, with type, mode, size and SHA-256 | `scripts/rebuild/01-capture-artifact.ts` |
| `rebuild/source-inventory.json` | Counts, build-graph receipts, the generated-tree listing digest, unused inputs, unattributed files and the digest of each source-inventory set | `scripts/rebuild/05-source-inventory.ts` |
| `rebuild/rows/source-files.jsonl`, `source-dependencies.jsonl`, `change-inputs.jsonl` | The source inventory sets | `scripts/rebuild/05-source-inventory.ts` |
| `rebuild/rows/bundle-paths.jsonl`, `bundle-info-plist.jsonl`, `bundle-entitlements.jsonl` | The bundle inventory sets | `scripts/rebuild/06-bundle-inventory.ts` |
| `rebuild/bundle-inventory.json` | Counts and the digest of each bundle-inventory set | `scripts/rebuild/06-bundle-inventory.ts` |
| `rebuild/captures/reference-runtime.json` | What the signed verify copy of the release did against a synthetic fixture, with a digest manifest of the raw output | `scripts/rebuild/04-capture-runtime.ts` |
| `rebuild/captures/candidate-runtime.json` | The same harness against a verify copy of the candidate's signed copy (`--tar`), with `copy.source` naming the tar and manifest digests and the bundle's `YENCommit` | `scripts/rebuild/04-capture-runtime.ts` |
| `rebuild/captures/candidate-runtime-sessions-on.json` | The same `--app` harness with `--sessions on` (verify copy preference `com.yenchat.yen.persistentSessions` true before launch) | `scripts/rebuild/04-capture-runtime.ts` |
| `rebuild/rows/native-tests-executed.jsonl`, `native-tests-not-executed.jsonl` | The native test record: each executed identifier per lane with its result; each identifier of a lane that did not run, and each declared test no executed lane ran | `scripts/rebuild/51-native-test-record.ts` |
| `rebuild/native-tests.json` | The native lanes with their script arguments, status, counts and receipts, and the digest of the set | `scripts/rebuild/51-native-test-record.ts` |

Every file is canonical: a single record is JSON with keys sorted at every level, tab indent and a final newline; a row set is JSON Lines with sorted keys, no spaces, and rows sorted by `id`.
The site build does not read `rebuild/`: `app/globals.css` excludes it from the Tailwind source scan, because its rows hold engine action names that are also utility class names.
The scan still reads `_docs/`, so write such a name here in prose and not as the bare token; a new class changes the stylesheet name, and `bun run build` then rewrites `lib/csp/generated-inline-script-hashes.ts`.
An `id_prefix` is unique across the registry; the validator fails on a second set that claims one.
Equal data therefore always has equal bytes, so a later phase can count, diff and hash any file.
The bundle path list sorts by `path` instead, because it holds no rows.

## Row sets

`rebuild/sets.json` lists each set with `name`, `file`, `kind`, `id_prefix`, `fields` (required set-specific fields) and optional `enums` (allowed values per field).
A row set file that the registry does not list fails validation, and so does a registered set whose file is missing or empty.

| Kind | Adds to the common fields |
|------|---------------------------|
| `acceptance` | `fixture`, `expected`, `reference_evidence`, `candidate_evidence`, `status`, `check` |
| `inventory` | A required `disposition` |
| `record` | Nothing; the set declares its own fields |

Common fields on every row: `id`, `owner` (an existing `_docs/NN-*.md` owner doc) and `evidence`.
`disposition` is optional on every kind except `inventory`, and `notes` is free text.

An acceptance row's `status` is `pending`, `pass`, `fail`, `blocked` or `not-applicable`.
A `not-applicable` row carries a `reason` and sets `fixture`, `expected` and `check` to `null`.
Any other row needs a non-empty `fixture` and `expected` and a `check`.
A `pass` or `fail` needs `candidate_evidence`.
`reference_evidence` and `candidate_evidence` are a path or receipt, or `null` while nothing has run.

The later Phase 1 checkboxes fit as new sets with no validator change: the source and bundle facts as `record` sets with their dispositions in a later `inventory` set, the Ghostty comparison and the entry-point matrix as `acceptance` with their own `enums` (for example an adopt or opt-out decision), the engine-surface classification as `record` with a provider enum, and the budgets as `record` with numeric fields.

## IDs

An ID is `<PREFIX>-<key>`, where the prefix is the set's `id_prefix` in capitals and the key is stable for the life of the thing it names.
Derive the key from content that does not move, such as a commit's first 12 hex digits (`VTC-1cc29db489e0`) or a bundle path; never from a position in a list.
Never reuse a retired ID for another thing.

## Labels

| Label | Values |
|-------|--------|
| `evidence` | `executed` (a command ran and its output is the receipt), `source-inspected` (read from source or a diff, not run), `unverified` (neither) |
| `disposition` | `keep`, `replace` (with the documented library pattern), `retire` |
| `check` | `automated`, `signed-app` (the signed verify copy), `hardware`, `human` |

## Validation

`bun scripts/rebuild/validate.ts` prints `RAN|rebuild-data|sets=<n> rows=<n> findings=0` or one `FAIL` line per finding, and `bun run test` runs the same checks through `tests/190`.
It fails on a missing registry, a missing or empty set, a non-canonical or out-of-order line, a duplicate ID, an unknown kind, label or enum value, a missing field, an owner that is not an existing owner doc, and any file under `rebuild/` that holds a home path, a temporary-folder path or an email address.
It also fails on the machine's user or host name in a line the checkout adds to `origin/main`.
A line the default branch already holds is exempt, so a clean checkout passes for any login name; a generator checks its whole output for those names before it writes a file.
The user names are the login, the `USER` and `LOGNAME` variables and the home folder's name, so a generator started from an empty environment still checks the real login.
An image scale file name (`icon_16@2x.png`) and a gettext catalog name (`sr@latin.po`) are not email addresses.
A checkout with no `origin/main` has every line checked.

## The reference record

`reference.json` is a pin: regenerating it is a deliberate change, never part of a vendor bump.
The secret scan reads the Sparkle public key and the vendor digests in it as keys, and `.gitleaksignore` names them by commit and line, so a regeneration needs new entries.
`tests/190` reads the release record at `release.record_commit` and every vendor baseline at `app.commit` with `git show`, so a routine bump of the working tree never moves it, and a hand edit of a release, engine, zmx or vendor pin fails.
The app commit must start with the `YENCommit` the released `Info.plist` reports.
The engine dependency hashes come from the verified upstream source archive; while the mirror is at the pinned commit, the test also requires its manifests to match byte for byte.

The release tag points at the commit the app was built from, and the release record commit that stages `version.json` is its child; the record keeps both.

## Upstream VT commits

`03-upstream-vt-commits.ts` lists the non-merge commits in `<merge-base>..<pin>` that touch `include/ghostty/vt`, `src/input`, `src/simd`, `src/terminal` or `src/unicode`, with `--full-history` so no side branch is dropped.
When the release tag is not an ancestor of the pin, it also lists `<merge-base>..<tag>` as `release-only`.
A merge whose `--cc` diff touches those paths is listed separately, because its change is in no single-parent commit.
Each listed commit needs exactly one row in `rows/upstream-vt.jsonl` whose subject, paths, side and landing match the list; `tests/190` fails otherwise.

## Captures

A capture taken before the Phase 2 isolation proof is `provisional`; repeat it after that proof.
Only sanitized, path-free facts and a digest manifest of the raw output are committed; screenshots, logs and transcripts stay in the scratch directory.

The runtime harness builds the verify copy with `scripts/manual/18-make-verify-copy.sh` in its own `YEN_VERIFY_DIR`, so a later build cannot replace it mid-run ([05-infrastructure.md](05-infrastructure.md) owns the verify copy).
The copy is made of the verified release DMG, of the candidate's [signed copy](#signed-copy) with `--tar`, or of a local app with `--app`, each staged in the zig-out layout with the bundle's own signed entitlements (`scripts/rebuild/lib/capture-input.ts`).
`--tar` takes only the tar that `rebuild/build/candidate/signed.json` names, built from this tree's host inputs, whose unpacked bundle and `YENCommit` are the receipt's, and the record's `copy.source` names the tar and manifest digests and the commit.
It launches only a bundle whose identifier is `com.yenchat.yenverify` with the `yenverify` executable, checked before `open` runs, because a bundle with the release identifier shares the installed app's preference domain and would run on unseen by `pgrep -x yenverify` (`tests/277-capture-input.test.ts`).
It refuses a `--work` folder that is an operator or shared folder (`/`, `/Applications`, the home folder, the temporary folders) or that holds anything from before the run, and at the end of every run it unregisters from LaunchServices only the bundles under the folders it made there (`scripts/rebuild/lib/capture-safety.ts`).
The harness runs as the child of a supervisor and writes each cleanup step to a plan in the work folder when it takes the resource (`scripts/rebuild/lib/capture-cleanup.ts`): end the owned hand-offs, stop the copy, end the front sampler, restore the domain, remove the fixture home, unregister.
The copy stops before the domain is restored, because a running copy can write its domain back.
The harness runs each step itself, also when the run guard refuses to start; on SIGINT, SIGTERM or SIGHUP, or when the child ends without finishing, the supervisor ends the child, runs every step not yet done in the same order and exits non-zero.
Each step runs on its own, so one step's error is recorded, the later steps still run and the run's first failure is kept, and a step signals a pid only while its start time and executable match the recorded ones.
A run that fails prints the operator roots that changed and the run guard's problems.
It refuses to start while any `yenverify` runs or the screen is locked.
It starts the copy with `open -n -a`, without `-g`, from an empty environment, because `open` passes its caller's environment to the app and an agent shell holds credentials and another YEN's `TERMINFO` and `ZMX_DIR`; a canary variable set only in the harness must not reach the fixture shell.
It opens the copy to the front because the probe's `yen web open --split` needs a key or main terminal window on both builds and macOS 27 ignores an activation request from a background process.
Before the probe window it waits up to 5 seconds for `lsappinfo front` to name the copy and fails without a probe when it does not; the record keeps `launch.copy_launched_to_front` and `launch.copy_front_ms`, the time a 250 ms front sampler (`scripts/rebuild/lib/front-sampler.ts`) saw the copy in front.
The front app before and after is recorded as a YEN bundle identifier or `other`, never by another app's name.
The record carries `facts_sha256`, the digest of every other field (`scripts/rebuild/lib/capture-digest.ts`), and `tests/257-runtime-capture-rows.test.ts` fails when the sessions-off record is not the generator's canonical text or its digest does not match.
The launch environment is the shared-Mac list of the isolation record with the fixture home filled in, and the launch is refused unless every variable points inside that home ([State isolation](#state-isolation)).
The fixture is a short home under `/tmp`, a scratch `config.yen`, and a `ZDOTDIR` whose `.zshrc` records the shell's view at the first prompt, asks for XTVERSION, DA1 and DA2, and then replaces the shell with `sleep` so a stray keystroke runs nothing.
The fixture config sets `initial-window = false`, because a launch to the front otherwise opens the app's initial window and the probe then ran in two windows at once.
Right after `new window` the harness counts the copy's terminal windows through its own dictionary (`count windows` to the copy's path) and writes `probe-go` only when the count is 1; the probe shell waits up to 30 seconds for it and otherwise runs nothing, so two probes never run together, and the record keeps `launch.window_count`.
`--diagnose P1|P2|P3|D1|D3` runs a declared diagnostic through the same guarded path, writes no capture record and no rows, makes no hand-off click and prints `DIAG|` lines: P1 runs `yen web open --split` and `yen web status` from the one window's shell, P2 relaunches as the link phase does and makes the capture-on click on each point, and P3 runs the probe's own `web open`, `web close --automatic` and `web open --split` order.
P1 also prints the copy's windows before its go, and D1 prints them before each of two `yen web open --split` steps, with the dictionary's `activate` and focus of terminal 1 before the second; D3 runs the old order (open, status, `close --automatic`, then `open --split` and status) after one focus, focuses again for a second `open --split` and status, then closes both surfaces, focuses, runs the probe's own web sequence and prints each answer and every difference from the contract; the list comes from `CGWindowListCopyWindowInfo` for the copy's pid and holds only layer, bounds and the on-screen flag (`scripts/rebuild/lib/window-list.ts`).
Right before the quiet window the harness compares the operator roots with its before snapshot and refuses, launching nothing, when they changed while the copy was prepared (`scripts/rebuild/lib/pre-quiet.ts`); the quiet window covers only its own seconds, and the operator's own YEN writes timer values such as its session reaper's last sweep into its preferences.
Every `yen web` command of a capture, from the fixture shell and from the harness, carries `YEN_WEB_ALLOW_TARGET_EXECUTABLE_PATH=1` and the copy's own executable as `YEN_WEB_TARGET_EXECUTABLE_PATH`, read from the `web-target` file the harness writes before the launch; the probe runs no web command without it, and the harness trusts a browser status only when it names the copy as `acknowledged_executable`.
The 1.313 CLI honors that explicit override, which every capture call sets; without it the CLI names a target only for `YEN.app` and a development checkout, and the app acts on a command with no target, so an untargeted command from a 1.313 verify copy reaches every running YEN, the operator's own app included.
The CLI posts its commands through `osascript` by design, and the probe matches `yen pane cwd` to its own pane by surface id.
Before a web command that changes state (open, close, reload, back, forward), the fixture shell and the harness each send `yen web status` and go on only when it names the copy's executable as `acknowledged_executable`; after any other answer no web command is sent and the run fails.
Before the quiet window the harness runs the copy's own target resolver from `commands/core/web` without posting (`scripts/rebuild/lib/web-target.ts`) and refuses, launching nothing, a copy whose CLI would not name the copy while any other YEN process runs; a 1.313 copy is such a copy, so it runs on the guest, where no operator app runs.
The probe starts only after the dictionary's `activate` and `focus terminal 1`: in a fresh home the CLI split is refused until the terminal is focused, and the record's method says the web commands are judged after that focus.
After that one focus the probe runs the split sequence first (reload and back on the absent split, `open --split`, status, reload, back and forward on the split, `close --target split`, `back --automatic` with no surface), then the window sequence (open, status, `close --automatic`, back on the closed window): the CLI split resolves the key window, so after the browser window closes it is refused, which the backlog records as a product defect.
The web rows judge only what `_docs/15-browser.md` → `yen web` documents, and the acknowledged executable must equal the copy's own executable, which the record keeps as `launch.copy_executable`; the exit value of a refusal, the message texts and the answer on an empty history stay facts in the record that no row judges until a reference value exists.
The split's parity with 1.313 is cited, not observed: `BrowserCommandService.swift`, `BrowserSplitController.swift` and `WebPreviewCommands.swift` are byte-identical in both builds.
`--dmg <path>` stages the reference from a local copy of the recorded release DMG and refuses it unless its sha256 equals the one in `rebuild/reference.json`.
Before that replacement the zsh probe waits up to 10 seconds for the harness to write `tree-snapshot`, so the process tree the harness reads still holds `login` and `zsh`; with no answer it goes on, and the shell becomes `sleep` in every case (`tests/278-capture-harness-fixes.test.ts`).
The probe records `yen_osc133_ps1_has_a` from PS1 after the integration's last precmd call, where the integration keeps the OSC 133 A mark; the replay stream gets A only from a call that is not last in `precmd_functions`, which ran before the replay.
The fixture shell sends no Apple Event: macOS 27 does not honor an activation request from a background process (the guest automation records show `activate window` done and the copy not frontmost on both builds), and the harness addresses only the copy's own path.
The sudo stub logs one line per call with each argument hex-encoded (`scripts/rebuild/lib/sudo-stub.ts`), and the judge compares the argument arrays with what the zsh integration's `sudo` function passes: `--preserve-env=TERMINFO ls`, `-e f` and `--edit g` as separate arguments.
It sends Apple Events only to the copy and posts no global key or mouse events: `activate`, `new window`, `focus terminal 1`, `count windows` and the link phase's `send mouse position` and `send mouse button` go to the copy's path, and the quit goes to the recorded pid through JXA `Application(<pid>)`.
Before each Apple Event it requires that exactly one `yenverify` runs and that it is the recorded pid, and otherwise refuses.
The probe opens one window; the link phase relaunches the copy and opens three more.
When the quit does not end the copy it falls back to `SIGTERM` on the recorded pid only.
It exports the `com.yenchat.yenverify` domain first and refuses to start when the export fails; the domain counts as absent only when the export exits 0 with an empty dictionary.
It restores the domain with delete and import.
It hashes every root in `OPERATOR_ROOTS` (`lib/operator-state.ts`) before and after: the operator's config, Application Support, preferences, saved state, crash records, sessions and terminfo cache, the Debug preference domain, the shell startup files and the ssh config.
It fails on any difference, on an unrestored domain, on a `yenverify` left running, or on a descendant of any launch of the run that still runs as recorded (`cleanup.descendants_left`).
The record's `fixture.config` is the setting lines of the config file as written.
`--control <seconds>` hashes that state twice and launches nothing, which measures background change before a run.

The verify copy keeps sessions only when its preference is set, so the runtime capture records ephemeral panes; a persistent-session capture needs that preference and the short fixture home together.

Each timed wait of the harness prints its label, limit and elapsed time as a `RAN|runtime-wait|` line (`scripts/rebuild/lib/timed-wait.ts`), and so do the probe's completion and the window count, so a run on a loaded Mac shows which wait came near its limit.
Only the sessions-off zsh candidate capture runs the terminal-link phase and its hand-off clicks, because only its rows judge them; the reference, sessions-on and bash captures open no browser tab and start no mail handler.
The terminal-link phase prints one link kind on the top four rows of a new window, an OSC 8 `https` link or a plain `mailto` link, both under the reserved `.invalid` name, and replaces the window's shell with `sleep`.
It cmd-clicks with the dictionary's `send mouse position` and `send mouse button` on terminal 1 and reads `yen web status`, which reports whether the browser window and split exist, not whether a page loaded.
A click that misses the link also opens nothing, so each click that expects nothing to open has a positive control on the same point in the same launch (`scripts/rebuild/lib/terminal-link-facts.ts`, `tests/257-runtime-capture-rows.test.ts`):
1. With capture on and split off it tries each point and keeps the first that opens the window.
2. With both preference keys deleted it clicks that point; the app reads both keys at each click, so the default comes from its behavior.
3. With capture on again it clicks that point and must open the window.
4. With capture and split on it clicks that point and must open the split.
5. With split off it opens a new window with the `https` link and clicks that point, which must open the window.
6. It opens another new window, of the same kind and grid, with the `mailto` link and clicks that point.

The capture-off and `mailto` clicks hand the link to the default browser and the mail handler, and the harness owns what they start (`scripts/rebuild/lib/handoff-processes.ts`).
It lists every pid before the first click, and after each hand-off click and once more before it quits the copy it finds each new process outside the copy's tree that holds a file under the fixture home.
It leaves out the copy's own processes, and a new holder is the run's own only when its environment, read by pid, holds this run's fixture home as `CFFIXED_USER_HOME`; macOS shows no environment for a platform binary, and an environment that cannot be read is not proof.
It ends only the processes it owns, by `SIGTERM` on each pid while its start time and executable match the ones recorded when it was found, waits up to 30 seconds, and fails the run when one still runs, signaled or not; a pid that exited reads as ended.
It never signals any other new holder: it records it as unowned, and when one still runs at the end the run fails, names its pids and keeps the fixture home.
`handoff.txt` records only counts, the click each process followed, whether its app is the scheme's default handler, and whether that handler ran before the clicks; a handler that ran before receives the click in the operator's own session, so that scheme reads `not observed`, and a click that never ran reads `not clicked`.
The terminal-links row passes only when both hand-off clicks ran, the hand-off record exists with no stuck process and no unowned holder, and each scheme reads `started the default handler`; `not observed`, `not clicked` and `started no process` keep it pending.

### Captures in the guest

`scripts/rebuild/102-guest-runtime-capture.ts --run` runs `04-capture-runtime.ts --guest` in a disposable clone of the guest baseline that holds no other YEN, one clone per run, deleted after it ([Disposable macOS guest](#disposable-macos-guest)).
It pushes bun, the committed capture sources (`GUEST_TOOL_PATHS`) and a verify copy made on the host by `18-make-verify-copy.sh`, and writes the record to `rebuild/captures/guest/`: `reference-runtime.json` for 1.313, and `candidate-runtime.json`, `candidate-runtime-sessions-on.json` and `candidate-runtime-bash.json` for the candidate.
In guest mode the fixture keeps the app's first window, the probe pane runs the copy's own dictionary script for the window count (the fixture's `relay` program), the harness sends no Apple Event, and the copy stops by `SIGTERM` to its recorded pid.
A guest run reads no front app, sends no `yen web` command and makes no split or link click, so its record holds no web or link facts; the probe also runs `yen reload` from its pane (`shell.yen_reload_own_*`).
The runner keeps the TCC log's Accessibility requests, the copy's reload log lines and any Command Line Tools installer as raw lines in the evidence.
It reads the stand-in release domain `com.yenchat.yen` with `defaults read` before the launch and after the run, and the record keeps each reading's state, plist size and top-level keys (`guest.release_domain`) and the changed paths (`operator_state.changed`).
`--check` fails on a record whose digest, `host: guest`, provisional mark or privacy is wrong (`tests/289-guest-runtime-capture.test.ts`, `tests/290-dock-tile-release-domain.test.ts`).

The copy's Dock tile plug-in writes the release domain, which a guest cannot isolate, so a guest run has one changed operator root and two run problems for it.
The named cause `dock-tile-release-domain` (`scripts/rebuild/lib/runtime-capture-judges.ts`) explains them only when the record shows all four:
1. The changed paths are exactly `Library/Preferences/com.yenchat.yen.plist`.
2. Before the launch the domain did not exist, or held only the keys it holds after plus `CustomYENIcon`.
3. After the run it holds no key that it lacked before, read with `defaults read`, with the plist's size recorded.
4. `rebuild/guest/isolation/<app>.json` judges the domain `not-isolated` for that app.

Any other changed path, a gained key or a missing fact keeps the finding, and a host record never meets the cause.
The run guard's lines stay in `capture.run_problems`, and `capture.explained_by` names the cause that explains them.
A guest record drops `capture.provisional` only when its clone was deleted and the cause explains every run problem (`withGuestMark`); `--mark` derives the mark again from each record's own facts without a run.

The 34 non-web rows of `entry-identity`, `entry-sessions` and `entry-shell-cli` read the guest records and cite `rebuild/captures/guest/reference-runtime.json` as their reference, except a row that names a test as its reference (`13-runtime-capture-rows.ts`, `tests/291-guest-row-move.test.ts`).
The web, split-focus and link rows (`ECA-web-status`, `ECA-web-open`, `ECA-web-open-split`, `ECA-web-stateful-targets` and `ECA-terminal-links`) stay on the host record, which stays provisional; they wait for a build with the `yen web` fix and a front window.
In the 1.313 copy, `yen reload` from a pane exits 1 with "Could not find YEN process", because its CLI looks for the release executable name; the candidate's reload reaches the copy.
At the first prompt the 1.313 copy runs `ide detect`, which starts `python3` and, in a guest without the developer tools, the Command Line Tools installer; the candidate starts neither.
Both apps request Accessibility at each launch, because the default global Quick Terminal keybind makes `GlobalEventTap.enable` ask.

```bash
bun scripts/rebuild/102-guest-runtime-capture.ts --run --app reference|candidate [--sessions on] [--entry-shell bash] --ssh <target> --work <scratch dir> --forbid <ssh-user>,<host> --verify <YENVerify.app>
bun scripts/rebuild/102-guest-runtime-capture.ts --mark --forbid <ssh-user>,<host>
bun scripts/rebuild/102-guest-runtime-capture.ts --check --forbid <ssh-user>,<host>
```

### The yen web fix in the guest

`scripts/rebuild/113-guest-web-fix.ts --run` proves the `yen web` fix in a disposable clone of the guest baseline, which has no Command Line Tools, so `/usr/bin/python3` there is the developer-tools stub.
`wf-candidate` pushes a verify copy of the signed candidate made by `18-make-verify-copy.sh`.
`wf-control` installs the pinned 1.313 DMG of `rebuild/reference.json`; its CLI posts with no target and reaches every YEN, which is safe only because the clone holds no other YEN and is deleted after the run.
Both runs write the same config, with `shell-integration = none` so that the 1.313 first-prompt detect cannot start `python3`, and with sessions off.
The tools step reads the stub without running it: `xcode-select -p` fails, no Command Line Tools or Xcode `python3` exists, `/usr/bin/python3` has the digest of `/usr/bin/git`, and `plutil` and `osascript` do not.
The app starts by `open -a`, and at its first prompt the pane's zsh runs one job: a 10 s quiet window, then the bundled CLI's `web status`, `web open http://127.0.0.1:9/yen-web-fix`, `web status` and `web back --split`, which the app rejects because no split is open.
After each command the job counts the `yen-web-command.*` files in `/tmp`.
The SSH side polls the process table every 0.1 s from before the launch to 10 s after the job, then reads the libxcselect install requests from the unified log.
Nothing answers a prompt, sends an Apple event, clicks or types, and the app ends by `SIGTERM` to its recorded pid.

The record `rebuild/guest/web-fix/<run>.json` holds five facts (`scripts/rebuild/lib/guest-web-fix.ts`):
1. `status-answers`: the first status exits 0 and prints `window=closed split=closed`, then the CLI's target as `acknowledged_executable=<path>`, or no second line when the CLI names no target.
2. `open-answers`: the open exits 0 with `Browser window opened.`, and the next status prints `window=open split=closed`.
3. `rejected-answers`: the back exits 2 with `yen web: No browser split is open for back.` on standard error.
4. `no-answer-file-left`: no answer file is in `/tmp` after any command or at the end.
5. `no-install-window`: a poll of at least 100 samples that covers every command sights no developer-tools shim, `xcode-select`, `xcrun` or `Install Command Line Developer Tools`, and the log holds no install request.

The candidate must hold every fact and the control must fail every fact, because its CLI reads the answer with `python3` under `set -e`: the stub opens the install window, and the CLI exits 1 before it deletes the answer file.
`--check` fails on a candidate fact that fails, on a control fact that holds, and on a control whose `python3` did not start under the app after its first command.
It also fails on a shim or install window before the first command, a guest with the developer tools, another YEN, an unfinished job, an app that did not end, or a clone that was not deleted (`tests/316-guest-web-fix.test.ts`).
No row judges the record yet.
`yen web open` opens the browser window without a front window, so the run needs no person; page rendering and splits stay with the five web and link rows, which need a front window.

```bash
bun scripts/rebuild/113-guest-web-fix.ts --run wf-candidate --ssh <target> --work <scratch dir> --forbid <ssh-user>,<host> --verify <YENVerify.app>
bun scripts/rebuild/113-guest-web-fix.ts --run wf-control --ssh <target> --work <scratch dir> --forbid <ssh-user>,<host>
bun scripts/rebuild/113-guest-web-fix.ts --check
```

## Source inventory

`05-source-inventory.ts` explains every file of the generated tree (`yen-terminal/ghostty`) by replaying the overlay pipeline, not by reading a directory.
It extracts the verified engine archive twice, once as the pristine upstream tree and once into a scratch copy of the pipeline at `app.commit` with `version.json` from `release.record_commit`.
`scripts/rebuild/lib/trace-overlays.sh` then runs the vendor step that removes upstream agent files, `apply-overlays.sh` and `02-sync-versions.sh` from an empty environment, with a bash `DEBUG` trap that snapshots the tree after each top-level line of a phase file.
The replay must equal the generated tree byte for byte outside its build outputs (`.zig-cache`, `.yen-zig-global-cache`, `macos/build`, `macos/YENKit.xcframework`, `zig-out`, `zig-pkg`), or the generator fails.

The generated tree follows the overlays: `apply-overlays.sh` copies each YEN-owned file into it, so a shipping fix after `app.commit` changes the tree's copy of that file.
A fact about the reference is read from the reference tree, never from the generated tree, which follows later patches.
`scripts/rebuild/lib/reference-replay.ts` holds the replay `05` runs and a copy of its result outside the repository, keyed by `app.commit` and the engine archive digest.
Before each use the copy is checked against the digest of its whole tree and of `trace-overlays.sh`, and each file a reader takes must carry its `source-files` digest (`tests/268-reference-replay.test.ts`).
`37-admission-order.ts`, `60-persisted-state.ts`, `61-below-floor.ts`, `72-baseline-defects.ts` and `14-state-isolation.ts` read the reference's generated-tree files only from that copy; without it they fail with `reference replay unavailable`, and nothing falls back to the live tree.
One command makes the copy from the verified engine archive, without a network:

```bash
bun scripts/rebuild/lib/reference-replay.ts --engine-archive <verified engine archive>
```

It stages the replay in a folder of its own and renames it into place, so two runs at once leave one whole copy.
A `checkout` citation under `yen-terminal/ghostty/` in `72` reads the live tree on purpose: it proves what a later patch made there, not a fact of 1.313.

What the build read comes from the build's own records:

- Xcode: the build description `macos/build/XCBuildData/<id>.xcbuilddata/manifest.json`, each target's `SwiftFileList` and the compilers' `.d` files; an engine header copied into `macos/build/ReleaseLocal/include` maps to the `include/` file it is a byte copy of.
- Zig: every manifest in `.zig-cache/h` and `.yen-zig-global-cache/h`; each input's content digest (SipHash-128-1-3, `scripts/rebuild/lib/zig-cache.ts`) is recomputed from the file on disk and must match.
- Xcode records the build root as it was given, while Zig and clang record it with symbolic links resolved (`/var` is `/private/var`), so both spellings name the tree (`buildRootSpellings`, `tests/270-zig-graph-root-spelling.test.ts`).

`source-files` (`SRC`) has a row for each compiled or project-input file, each file whose bytes or path differ from upstream, each upstream file the pipeline removed, each thumbnailer source (`root` `repo`) and each zmx source file the vendor patch changes (`root` `zmx`).
`origin` is `inherited` (same bytes as the pristine upstream file it descends from, possibly renamed), `patched`, `yen-owned` (no upstream ancestor) or `removed`.
`mechanisms` names the change inputs that touched the file: `overlay:<path>`, `patch:<plan key>`, `step:<phase file>:<line>` for an inline edit, `vendor:neutralize-agent-files`, `vendor:version-sync`, `helper:<tool>` or `zmx-patch:<file>#<n>`.
A row for a test-target file the release build does not compile is `source-inspected`, from the target's synchronized folder.

`change-inputs` (`CHG`) has a row for each overlay file, replacement pair, patch-plan key, overlay phase, changing inline edit, vendor step, Xcode target, CLI file, customization file, bundle-resource phase, thumbnailer, vendored binary and zmx patch anchor, counted from the source at `app.commit`.
`files` on a row is the number of source rows that name it, so an input with `files` 0 did nothing at the reference pin; `source-inventory.json` lists those under `unused`.
The zmx anchors are applied, from the tracked `patch_zmx_source`, to the pinned zmx archive in scratch; a file changed without an anchor, or an anchor file left unchanged, fails the generator.
`source-dependencies` (`DEP`) has a row per fetched Zig package the build read.
A package counts when the build read any file of it, so six packages no engine code uses have rows for what the Zig build runner compiles: `build.zig` of the lazy `gobject`, `wayland` and `zig_js`, and the build files of the second `vaxis`, `zigimg` and `uucode` versions that `zf` and `vaxis` declare.
They belong to `INV-engine-build-graph` and `INV-engine-cli`.

## Bundle inventory

`06-bundle-inventory.ts` first requires `zig-out/YEN.app` in the generated tree to hold the captured release files byte for byte.
A path the Xcode product (`macos/build/ReleaseLocal/YEN.app`) holds unchanged is produced by the Xcode task that lists it as an output.
A path Xcode did not produce, or one that changed after Xcode, is produced by the bundle-resource phase whose destination covers it, else by signing; those rows are `source-inspected`.
`bundle-paths` (`BND`) also records each Mach-O file's architectures and whether the release arm64-only gate (`scripts/lib/required-app-bins.sh`) covers it.
`bundle-info-plist` (`PLK`) and `bundle-entitlements` (`ENT`) hold a value digest per key, never the value, compared with the source plist, the Xcode build settings and the pristine upstream file; a key upstream has and the release lacks is `removed`.

`tests/191` checks the committed sets offline against git objects at `app.commit` and the captures.
Each summary holds the digest of the sets its generator wrote, so a row edited by hand fails even where no offline source can recompute it.
When `yen-terminal/ghostty` exists, `.ghostty-baseline` names the engine pin, the pipeline inputs at `HEAD` equal `app.commit` and the release record equals `release.record_commit`, it also requires the tree to match every source row and the listing digest, so a drifted tree fails instead of skipping.
The pipeline inputs are `yen-terminal/`, the two release scripts the replay runs and all of `scripts/lib/` except the rebuild's own `rebuild-*.ts`, because the overlay pipeline loads its helpers from that folder.

## Regenerate

```bash
W=<scratch directory outside the repository>
bun scripts/rebuild/01-capture-artifact.ts --work "$W"
bun scripts/rebuild/02-reference-record.ts --work "$W" --ghostty-repo <blobless clone of ghostty-org/ghostty>
bun scripts/rebuild/03-upstream-vt-commits.ts --ghostty-repo <the same clone>
bun scripts/rebuild/04-capture-runtime.ts --work "$W"
bun scripts/rebuild/05-source-inventory.ts --work "$W" [--engine-archive <verified archive>]
bun scripts/rebuild/06-bundle-inventory.ts --work "$W" [--engine-archive <verified archive>]
bun scripts/rebuild/validate.ts
```

`05` and `06` need the generated tree as the reference build left it, with its build outputs; `06` reads the rows `05` writes.
After the checkout's generated tree has moved on, `--mirror` takes the generated tree of a reference root (`24-clean-root.ts --vendor <the reference's vendored files>`).

`02` needs `zig` on `PATH` and verifies the `SHA256SUMS` signature with `minisign` when it is installed; without it the record says `unverified`, never verified.
Every download goes into its own new folder under the work directory, and each pinned digest is required before use.

## Engine surface

The Phase 1 engine-surface classification: what the app uses of the embedder API, what the released `libghostty-vt` declares, and who provides each used item.

| Path | Content | Written by |
|------|---------|------------|
| `rebuild/rows/engine-used.jsonl` (`ESU`) | Every embedder function, action tag and runtime callback of the mirror's `include/yen.h`, every binding action of `Binding.Action` and of YEN's key table, every config key the app reads with `yen_config_get`, and every engine `+action`, with `used` and Swift sites by file owner | `scripts/rebuild/30-engine-used-surface.ts` |
| `rebuild/engine-surface/upstream-swift.json` | The digest of each upstream `macos/Sources` Swift file at the engine pin after the branding substitutions | `30` |
| `rebuild/engine-surface/used.json` | Per-kind totals, Swift file counts by owner, the header digests and the row-set digest | `30` |
| `rebuild/rows/vt-release.jsonl` (`ESR`) | Every function, type, callback, option, data key and enum constant of the pinned XCFramework headers, with its header, and every optional feature of `features.html` | `scripts/rebuild/31-vt-release-surface.ts` |
| `rebuild/engine-surface/release.json` | The XCFramework digest, the header-tree digest, per-kind counts, the effect count and the row-set digest | `31` |
| `rebuild/engine-surface/build-info.json` | The output of a C probe that links the pinned XCFramework and prints every `ghostty_build_info()` key, with the header version it compiled against | `scripts/rebuild/32-vt-build-info.ts` |
| `rebuild/rows/engine-classification.jsonl` (`ESC`) | One row per used item: `provider`, `replacement`, `capability`, `uses`, `features` and a `basis` sentence citing the release header or guide | `scripts/rebuild/33-engine-classification.ts` |
| `rebuild/engine-surface/classification.json` | Totals by provider and kind, host-owned capabilities largest first, and each optional feature with the rows that need it and its build-info presence | `33` |

A Swift file's owner is `inherited` when its mirror copy equals the branded upstream file, `patched` when an upstream file exists under a renamed or original path and differs, and `yen` when no upstream file exists.
Only regular `.swift` files under `macos/Sources` count; symlinks and tests do not.
A call site is an occurrence of the function's name in code, after the lexer in `scripts/rebuild/lib/swift-lex.ts` blanks comments and string contents.
A binding action counts where a string literal starting with its name is handed to the engine or the key table: a `let action`, an `action:` argument, a `keybind(` entry, `binding_action`, `keybindTrigger`, `performAction` or `syncMenuShortcut`.
A config key is the nearest `let key = "..."` above each `yen_config_get` call; a call without one stops the generator.
An engine `+action` counts as used unless its tier is `internal`, because the app binary exposes it through `yen_cli_try_action`; the bundled shell CLI calls none.

`provider` is one of three values.
`library` names the released functions or constants that replace the item.
`host-callback` names the released effect options, `GHOSTTY_TERMINAL_OPT_*` values whose type is a callback, that the host registers.
`host-owned` names one capability from `scripts/rebuild/lib/engine-classes.ts`, and `uses` lists released symbols that host code would build on without replacing the item.
An item whose whole contract the released headers do not clearly cover is `host-owned`.

`tests/193-rebuild-engine-surface.test.ts` runs in `bun run test` and checks the following.

- Each committed set hashes to the digest its record holds, and the release record names the XCFramework digest pinned in `reference.json`.
- When the mirror is present, re-extracting it with the committed upstream digests yields the committed `ESU` bytes; a different mirror fails, and a missing one needs `YEN_ALLOW_MISSING_VENDOR_TREE=1`.
- The `ESC` rows and the classification record are the bytes `33` derives from the committed sets.
- Each used item, every called embedder function included, has exactly one `ESC` row, and no row classifies an unused item.
- Each `library` row names released symbols, each `host-callback` row names a released effect, and each `host-owned` row names a capability.
- Negative controls drop a classified function, name a symbol the release lacks, and add a call to a declared but unclassified function.

Regenerate in order; `30` needs the pristine engine source tree named `ghostty-<engine commit>` and the mirror at that pin, and `31` and `32` download into a scratch folder.

```bash
bun scripts/rebuild/30-engine-used-surface.ts --upstream <ghostty-<engine commit> source tree>
bun scripts/rebuild/31-vt-release-surface.ts --work "$W"
bun scripts/rebuild/32-vt-build-info.ts --work "$W"
bun scripts/rebuild/33-engine-classification.ts
```

The probe runs only the host architecture's slice, so the `x86_64` slice is unverified.
Engine behavior that no embedder symbol carries, such as the engine's own session and shell-integration patches, is outside these sets.

## Ghostty feature baseline

The Phase 1 comparison of YEN with a pristine Ghostty build at the engine pin; the baseline rule and the opt-out table live in [04-security.md](04-security.md#ghostty-feature-baseline).

| Path | Content | Written by |
|------|---------|------------|
| `rebuild/rows/baseline-ghostty.jsonl` (`GHB`) | Every user-facing item of pristine Ghostty: config keys with default and docs presence, config values the app reads, keybind actions, default keybinds, menu and palette items, App Intents, AppleScript, CLI actions and themes | `scripts/rebuild/20-baseline-capture.ts` |
| `rebuild/rows/baseline-yen.jsonl` (`YNB`) | The same surfaces of YEN 1.313, with `reachable: false` for an item YEN hides | `scripts/rebuild/20-baseline-capture.ts` |
| `rebuild/captures/baseline-capture.json` | Per-app row counts, the CLI receipts (exit status, line count, SHA-256), the tier probes and the digest of each captured list | `scripts/rebuild/20-baseline-capture.ts` |
| `rebuild/rows/ghostty-baseline.jsonl` (`GFB`) | One acceptance row per Ghostty item YEN lacks, hides or changes, with the user effect, a recommendation and the decision | `scripts/rebuild/22-baseline-compare.ts` |
| `rebuild/ghostty-baseline-summary.json` | Identical, branded, lacks, hides, changes and YEN-only counts per surface | `scripts/rebuild/22-baseline-compare.ts` |

The capture prefers what a built bundle reports: CLI listing actions run from an empty environment with a temporary home, the compiled `MainMenu.nib`, `Metadata.appintents` and the scripting dictionary, each labeled `executed`.
It never launches either app's window.
Swift-built menus and palette items, the YEN fixed shortcuts in `KeybindRegistry.swift`, config properties no Swift outside the config bridge reads, and Swift guards that narrow an item are `source-inspected`.
The YEN side comes from the verified release DMG and this checkout's generated mirror and overlays, and the capture fails when the overlays changed since the reference app commit.

A row's key is its surface and its name with the product name replaced, so `Make Ghostty the Default Terminal` and a YEN rename of it compare as one item; the same key follows `GFB-`, `GHB-` and `YNB-`.
A name that is not already a valid key gets a slug and the first eight hex digits of its SHA-256.
An item is identical when both sides reach it with equal values, and branded when only the product name differs; `term` is the exception, because a terminal name is an identity.
A menu item with the same action selector under a new title is a change, not a loss.
A YEN default keybind on a key Ghostty leaves unbound is a change, because the key no longer reaches the terminal program.

`scripts/rebuild/23-baseline-judgments.ts` holds the reviewed user effect and recommendation for each gap, by ID or by surface family; a gap without one, or a judgment that matches no gap, fails the comparison.
A row's `decision` is the operator's answer and starts `open`.
`/update-yen` asks about each open row; write the answer in the judgment and run `22` in the same change as the backlog edit.

| `decision` | Meaning | Line under "Ghostty feature baseline decisions" in [todos.md](todos.md) |
|------------|---------|------|
| `open` | No answer yet | One, marked `Decision: open` |
| `adopt` | The operator chose to adopt, and the port is pending | One, marked `Decision: adopt` |
| `adopted` | The port shipped | None |
| `opted-out` | The baseline table in [04-security.md](04-security.md#ghostty-feature-baseline) records the opt-out | None |
| `not-applicable` | The item cannot run in YEN | None |

A line names a row by its ID, or names every row of one surface that has the line's decision as `GFB-<surface>.*`.
`tests/192-rebuild-ghostty-baseline.test.ts` reruns the comparison on the committed rows and fails on a missing or extra row, a stale summary, a captured list whose digest, counts or listing sizes differ from `baseline-capture.json`, or a backlog line and a row that disagree.
Its negative controls remove a YEN keybind action, a YEN config key and a comparison row, and answer a decision in the backlog alone.

```bash
W=<scratch directory outside the repository>
bun scripts/rebuild/20-baseline-capture.ts --work "$W" --ghostty-app <pristine Ghostty.app> --ghostty-source <verified source tree> --yen-app <YEN.app from the release DMG>
bun scripts/rebuild/22-baseline-compare.ts
```

### Baseline judges

`scripts/rebuild/122-baseline-judges.ts` gives the status of each `opted-out` comparison row, each `REC` parity row and three entry rows (`EWS-config-launch-no-write`, `IAC-engine-cli-actions`, `IAC-config-default-overrides`) from committed records only.
`22` and `71` write the outcome into the sets they own, and `122` writes the entry rows into their authored sets, as `104` writes its ECA rows.
A row passes only when every clause of its contract holds; an uncovered or broken clause keeps it pending, and its `notes` name the clause.
An opted-out row passes when the signed candidate keeps 1.313's item, or lacks the item when YEN lacks it; a parity row passes when every member item holds.
Each item is judged by the source it was captured from:

- A command output counts only from both `98` records, when `98 --check` has no finding, the record ran the signed archive of `signed.json` and the release the capture ran, and all four agreement rows of the command say `agrees: yes` with no cause.
- A candidate output byte-equal to 1.313's receipt in `baseline-capture.json` holds every item parsed from it, also where the record omits the text, because the capture holds the digest of `baseline-yen.jsonl`. A default keybind, a keybind action and a `+help` action must also be in both apps' committed output text, and a key YEN lacks must be absent from both.
- A theme holds when the candidate's `+list-themes --plain` digest is the list of its bundle's themes, which the cause `engine-themes` allows, and the signed bundle's theme file equals the release's.
- The scripting dictionary, the App Intents metadata and `MainMenu.nib` hold only when the signed bundle's file equals the published release's.
- A hidden action holds when `+help` does not list it, the candidate refuses it with 1.313's probe message, and the candidate runs it with its tier variable.

A `source-inspected` item never holds, so the Swift-built menu, palette and fixed-shortcut items stay pending until a record of the signed bundle shows them.
An adopted theme row takes its status from `117-theme-set.ts` (Session contracts and faults in the guest).

`22 --check`, `71 --check` and `122 --check` fail when a committed status differs from its judge (`tests/336-rebuild-baseline-judges.test.ts`).
Its controls break one fact of a copy of the evidence each: an agreement, a cause, a keybind line, a receipt, the set digest, a bundle file, a theme, a probe message, the `98` check and the archive.

```bash
bun scripts/rebuild/22-baseline-compare.ts --check
bun scripts/rebuild/71-reconciliation.ts --check
bun scripts/rebuild/122-baseline-judges.ts --check
```

Build the pristine app from the verified engine source archive with the pinned Zig: `zig build -Doptimize=ReleaseFast -Dxcframework-target=native` writes `macos/build/ReleaseLocal/Ghostty.app`.

The docs dump prints a key only when its formatter writes a line, so a key whose default formats to nothing has no dump line on either side.
The capture therefore joins each tree's `src/config/Config.zig` fields with the dumped keys and adds a `source-inspected` row for each field the dump lacks: name and `documented` from the field and its doc comment, `reachable: false` when the doc comment says the key cannot be set, `value: null`, and a note with the source default and the Swift files that name the key.
At the engine pin these are `quick-terminal-size`, which both apps read through their config bridge, and `link`, whose doc comment says "TODO: This can't currently be set!"; both sides match, so neither has a comparison row.
`scripts/rebuild/38-baseline-source-keys.ts --ghostty-repo <clone>` applies the same join to the committed capture without the app binaries: the Ghostty side reads `Config.zig` and `macos/Sources` at the pin from the clone and requires the digest in `rebuild/host/surface.json`, and the YEN side reads the mirror and requires each file's `source-files` digest.
A re-capture would give the same rows, because `20-baseline-capture.ts` runs the same join; the dump itself would give none of them.
`tests/192-rebuild-ghostty-baseline.test.ts` fails when a config key of `rebuild/rows/host-surface.jsonl` has no row on either side.
The dump still cannot show a non-default value of such a key, and a key's behavior is read from source, not observed.
The default palette rows also come from the dump, through the `command-palette-entry` lines it prints; no other set reads the dump, and the engine-used surface reads config keys from Swift sources.

```bash
bun scripts/rebuild/38-baseline-source-keys.ts --ghostty-repo <clone> --check
```

## Entry points

The entry-point sets list every public and supported entry point and the acceptance rows that cover them.
`scripts/rebuild/40-entry-universe.ts` writes six generated `record` sets from tracked files only, so the untracked engine mirror never enters them:

| Set | Prefix | One row per |
|-----|--------|-------------|
| `entry-cli` | `ECL` | `yen` command, subcommand, alias, `init` shell, `init` wrapper and flag in `yen-cli/bin/yen`, `yen-cli/commands/core/*` and `yen-cli/lib/ide/*` |
| `entry-shell` | `ESH` | Shell-integration function, alias, `YEN_SHELL_FEATURES` feature, hook and `YEN_*` variable |
| `entry-preferences` | `EPR` | `UserDefaults` key, distributed notification, Settings-managed config key, Settings control label and Settings pane |
| `entry-native-suites` | `ENS` | Native test suite (file and suite name) under `yen-terminal/overlays/macos/Tests` |
| `entry-manual-checks` | `EMC` | Check script under `scripts/manual` and `scripts/native` |
| `entry-doc-headings` | `EDH` | Owner-doc heading and bold lead, public manual section (`app/docs/docs-client.tsx`) and `public/llms.txt` heading |

Each generated row names its source file.
A command's subcommands and flags come from its `case` arm labels and from the words an if-test compares its first argument with, as `yengit` does `review` (`ifTestTokens`, `tests/194-rebuild-entry-points.test.ts`).
The engine-facing surfaces (config keys, keybind actions, menu items, command-palette items, App Intents, AppleScript commands and engine CLI `+action`) are in the Ghostty feature baseline sets and are not part of this universe.

Five authored `acceptance` sets hold one row per contract, grouped by the Phase 5 areas: `entry-sessions` (`ESS`), `entry-workspace` (`EWS`), `entry-shell-cli` (`ECA`), `entry-privacy` (`EPV`) and `entry-identity` (`EID`).
A sixth, `entry-ide-flags` (`EIF`), covers the flags and enum words of `yen ide`, one row per subcommand or flag family and reference test.
Each row adds `contract` and `cites`, the universe IDs it covers, to the acceptance fields, and `notes` where the code and an owner doc disagree or a fixture is still owed.
Rows start `pending` with `source-inspected` evidence; `reference_evidence` names a tracked test, check script or capture, or is `null`.
The `entry-identity` rows come from the guest records, with `rebuild/captures/guest/reference-runtime.json` as their reference ([Captures in the guest](#captures-in-the-guest)).

An `EIF` row's `reference_evidence` names the test file under `tests/` that passes or asserts every cited flag or word as a literal token.
A token ends at whitespace, a double quote, a backtick or the punctuation of usage text, so a word inside a shell stub, a path or an escape does not count; comments, regular expressions and `test` and `describe` titles never count.
Where no related test names an item, the row's `reference_evidence` is `null` and `notes` says so; a literal that holds the same word for another contract is not counted.

`entry-exemptions` (`EXM`, a `record` set) holds one row per universe item no acceptance row cites, with `item`, `exemption` and `reason`.
The only `exemption` is `no-contract`: the item states no runtime contract of its own, such as an index heading or a surface another slice enumerates.
An item that has a contract needs an acceptance row, even when no test pins it yet.

`scripts/rebuild/41-entry-coverage.ts` fails closed unless:

- every universe item is cited by an acceptance row or named by exactly one exemption;
- every citation and every exemption names an item that exists, and no exemption names a cited item;
- every exemption is `no-contract` and has a reason;
- every `reference_evidence` path exists;
- every `EIF` row's reference test names each item it cites, and an `EIF` row with no reference test gives the reason in `notes`.

`tests/194-rebuild-entry-points.test.ts` runs both checks and their negative controls.
Its receipt line reports `uncovered` (items neither cited nor exempt) and how many `EIF` items have a reference test.
After a source change, run `bun scripts/rebuild/40-entry-universe.ts`, then cite or exempt each new item; after a hand edit of an authored set, run `bun scripts/rebuild/41-entry-coverage.ts --format`.

## Authored inventory

The authored half of the Phase 1 source and bundle inventory: each generated fact row gets a behavior, a caller, an owner, a disposition and an acceptance case through the group it belongs to.

| Path | Content | Written by |
|------|---------|------------|
| `rebuild/rows/inventory-groups.jsonl` (`INV`, kind `inventory`) | One row per group of fact rows, with its membership rules and the fields below | Hand, reviewed |
| `rebuild/rows/inventory-acceptance.jsonl` (`IAC`, kind `acceptance`) | Acceptance rows for keep groups that no entry-point, baseline or upstream row covers, each with one `contract`; all start `pending` with `source-inspected` evidence | Hand, reviewed |
| `rebuild/inventory-summary.json` | Members per group, per fact set and per origin, and totals by disposition | `scripts/rebuild/70-inventory-coverage.ts --write` |

The fact sets are the six the source and bundle generators write: `source-files`, `source-dependencies`, `change-inputs`, `bundle-paths`, `bundle-info-plist` and `bundle-entitlements`.
Origin stays on each fact row, so a group never restates it; the summary counts it per group.

### Group fields

- `rules`: a list of membership rules; a fact row belongs to the group when any rule matches it.
- `behavior`: what a user or the build gets from the members.
- `caller`: the YEN code, script or bundle consumer that needs them, or `none`.
- `owner`: the owner doc of that behavior.
- `disposition`: `keep`, `replace` or `retire`.
- `acceptance`: IDs of acceptance rows that prove the behavior, from `entry-sessions`, `entry-workspace`, `entry-shell-cli`, `entry-privacy`, `entry-identity`, `ghostty-baseline`, `upstream-vt` or `inventory-acceptance`.
- `drop`: the recorded decision to drop the members and its reason; required when `acceptance` is empty.
- `pattern`: on a `replace` group only, the documented library pattern as `ESR-` release IDs or `ESC-` classification IDs whose provider is `library` or `host-callback`.
- `retire_reason`: on a `retire` group only, one of `build-workaround`, `brand-rewrite`, `below-upgrade-floor`, `archived-code`, `duplicate-path` or `not-in-product`.
  `not-in-product` is source the compiler reads but the shipped macOS app never runs: another platform's code or a development harness.
- `notes`: free text, used for a review finding the group records.

An inherited group with no caller still gets a disposition: `replace` when the released library provides it, `keep` when the host must own it, or `retire` with a `drop` when the rebuild does not build it.

### Rule syntax

A rule is `{"set": <fact set>, "where": <clause>, "except": [<clause>, ...]}`, and it matches a row of that set when `where` matches and no `except` clause does.
A clause maps field names to patterns, and every field must match.
A list of patterns matches when any one does.
A string with `*` is a glob: `**` matches any characters and `*` matches any characters except a slash; a string without `*` must be equal.
`null` and `true` or `false` match those values, and `{"empty": true}` matches an empty list.
On a list field, such as `mechanisms` or `archs`, a pattern matches when any element matches.
Match source rows by `root` and `path`, change inputs by `key`, bundle paths by `path`, plist keys and entitlements by `key`, and dependencies by `package`.

### Coverage check

`scripts/rebuild/70-inventory-coverage.ts` prints `RAN|inventory-coverage|groups=<n> rows=<n> keep=<n> replace=<n> retire=<n> findings=0`, or one `FAIL` line per finding and a non-zero exit.
It fails closed unless:

- every fact set and the group set hold rows;
- every fact row belongs to exactly one group, and every group matches at least one row;
- every rule names a fact set and has well-formed clauses;
- every group has a behavior, a caller, and acceptance IDs that exist or a `drop`;
- every `retire` names an allowed reason and every `replace` names a library pattern that exists;
- every `inventory-acceptance` row is cited by a group and its `reference_evidence`, when set, is a file in the checkout;
- `inventory-summary.json` equals the counts the rules give.

`tests/197-rebuild-inventory.test.ts` runs the check on the committed data, requires a group of its own for each pipeline input `source-inventory.json` lists as unused, and has a negative control for an unmatched row, a row two groups match, a group that matches nothing, a retire without an allowed reason, a cited ID that does not exist, a replace without a library pattern, a missing drop, an empty set, a stale summary and missing reference evidence.

### Regenerate and check

After `05` or `06` regenerates a fact set, run the check; a new row that no group matches is a finding, so give it a group or widen a rule, then rewrite the summary.

```bash
bun scripts/rebuild/70-inventory-coverage.ts --format --write
bun scripts/rebuild/validate.ts
```

`--format` rewrites both authored sets in canonical form after a hand edit, and `--write` rewrites the summary from the rules; without either flag the script only checks.

## Native test record

`scripts/rebuild/lib/native-lanes.ts` names each native lane and the script that defines it; the `xcodebuild` arguments, including each `-only-testing` allowlist, are read from that script at `app.commit`, and the record fails to generate when the working-tree script differs.
The lanes are `native-fast` (`01-macos-smoke.sh --fast`), `native-browser` (`--browser`), `native-component-slice` (`03-verify-components.sh --native-slice-only`, which `/update-yen` runs) and `native-ui` (YENUITests, retired).
No Zig, Go or CLI test lane runs native tests; the CLI and zmx probes run inside `bun run test`.

`50-native-lanes.ts --lane` runs each invocation of a lane with `test-without-building` against a prebuilt `-derivedDataPath`, from an empty environment plus the `TEST_RUNNER_*` variables the lane sets, and writes a result bundle per invocation.
It reads the identifiers with `xcresulttool get test-results tests`, never from the log or a source grep, and also records the count the lane's own receipt reads, so the two can be compared.
It hashes the operator's state (`lib/operator-state.ts`) before and after and fails on any difference outside its own Debug preference domain, whose change it records as `own_state` ([State isolation](#state-isolation)).
The lane's own receipt counts only the Swift Testing line (`Test run with N tests`), so it reads two fewer than the result bundle while the XCTest suite runs; the record keeps both counts.
`host_windows` in the summary comes from a window sampler that ran beside each lane: seconds with an on-screen host window, the most at once, and whether the host was ever frontmost.
YENTests runs inside the Debug app host, and its suites open windows and panels and make some key, so the three YENTests lanes run only with `--dedicated-session`, which accepts those windows; the summary records how long each lane showed them.
`native-ui` never runs here, because it posts input to the real desktop.
`--listing` launches nothing: it reads the `@Test` generator symbols compiled into the YENTests bundle with `nm` and `swift-demangle`, as build-only proof of what the bundle holds.

`native-tests-executed` (`NTV`) has a row per identifier and lane whose test body ran, with the run's result, parameterized case count and the reason the output gives for a failure.
A test the reference run skipped did not run its body, so its lane row is in `native-tests-not-executed` with the skip reason, and a later lane must run it or keep that reason.
`native-tests-not-executed` (`NTD`) has a `source-inspected` row with result `not-run` per identifier of a lane that did not run, which names why.
It also has a row with `lane` null per declared test that no executed lane ran, which names the lanes that select it or says that none does; this is the gap a later phase closes or accepts.
Declarations come from the compiled mirror file, read by `lib/swift-tests.ts`; `source_kind` is `tracked` when the overlay file at `app.commit` declares the same test, `tracked-branded` when the generated tree renamed it, and `upstream-mirror` for an upstream file, whose source-inventory row is the recorded reason.
A failed or skipped reference test is a baseline defect and stays in the record as it ran.

`52-compare-native-lane.ts` is the Phase 3 lane gate: given a later capture of one lane, it prints one `FAIL` line per recorded `executed` identifier that is missing, skipped, failed or ran fewer parameterized cases, and fails on an empty capture or one of another lane.
It also fails when a test the record does not hold fails or skips, and when a test the reference run skipped is missing or skips for another reason, so a lane passes with no skip the reference did not have.
`tests/195` checks the set against its digest, the lane arguments against the scripts at `app.commit`, each `tracked` row against its overlay file at `app.commit`, and the comparison's negative controls.

```bash
W=<scratch directory outside the repository>
(cd yen-terminal/ghostty/macos && xcodebuild -project YEN.xcodeproj -scheme YEN -configuration Debug -sdk macosx -parallel-testing-enabled NO -derivedDataPath "$W/dd" build-for-testing)
bun scripts/rebuild/50-native-lanes.ts --work "$W" --derived-data "$W/dd" --listing
bun scripts/rebuild/50-native-lanes.ts --work "$W" --derived-data "$W/dd" --lane native-fast --dedicated-session
bun scripts/rebuild/51-native-test-record.ts --work "$W"
bun scripts/rebuild/52-compare-native-lane.ts --lane native-fast --result "$W/lanes/native-fast/capture.json"
```

### Dispositions of the tests no lane ran

`native-test-dispositions` (`NTP`) is authored: one row per suite of the 106 declared tests with a `lane` null row in `native-tests-not-executed`, with the reason read from the test source.
Its `route` is `lane` (a lane that runs it with no real desktop input, microphone or network), `prerequisite` (what a lane cannot give, and `run_at`: `signed-verify-copy`, `by-hand` or `hardware-check`) or `retired` (`retired_by` names the evidence that it left the rebuilt app).
74 go to a lane: 68 upstream unit tests to `native-fast`, and the 6 `WebPreviewRepresentableTests` cases to `native-browser`, whose isolated invocation was added after the reference commit.
32 need a prerequisite: the 22 YENUITests cases and `BenchmarkTests` by hand, and the 9 microphone cases as a hardware check with the test host's microphone grant.
None is retired, because every source is still compiled into the rebuilt app.
`52-compare-native-lane.ts --dispositions` fails when a not-executed identifier has no disposition or two, when a lane route names a lane that does not exist or cannot run unattended, when a route lacks its fields, and when a row names an identifier the record does not hold.
After `51` regenerates the record, rerun the check and add or move the named identifiers by hand; rows stay canonical (`canonicalJsonl`) and `tests/195` runs the same check with its negative controls.

```bash
bun scripts/rebuild/52-compare-native-lane.ts --dispositions
```

## Upgrade from 1.313

The floor: an upgrade accepts the state, config and live sessions of 1.313 and every later release, and nothing older.

| Path | Content | Written by |
|------|---------|------------|
| `rebuild/rows/upgrade-state.jsonl` | `upgrade-state` (`UPS`): one row per persisted location or preference key of the reference release | `scripts/rebuild/60-persisted-state.ts` |
| `rebuild/upgrade/state-tokens.json` | Every extracted state token with the files that name it, the readers and writers of each preference key, corpus counts and the `UPS` digest | `60` |
| `rebuild/rows/upgrade-below-floor.jsonl` | `upgrade-below-floor` (`UPF`): one row per migration, compatibility reader or legacy path | `scripts/rebuild/61-below-floor.ts` |
| `rebuild/upgrade/below-floor.json` | `UPF` counts and digest | `61` |
| `rebuild/upgrade/fixture-manifest.json` | The synthetic home's digest manifest and the fixture coverage of each must-carry and must-not-touch `UPS` row | `scripts/rebuild/62-fixture-home.ts` |
| `rebuild/rows/upgrade-acceptance.jsonl` | `upgrade-acceptance` (`UPG`): the upgrade acceptance rows | `scripts/rebuild/63-upgrade-acceptance.ts` |
| `rebuild/upgrade/acceptance.json` | `UPG` counts and digest | `63` |
| `rebuild/upgrade/shipping-commits.json` | Every product commit after `app.commit` with its upgrade decision | `scripts/rebuild/64-shipping-commits.ts` |

### Persisted state

`60` reads the tracked files at `app.commit` (`git show`, so main moving on does not change the inventory) and the generated mirror's Swift and Zig files the reference build compiled, each checked against its `source-files` digest.
The extraction (`scripts/rebuild/lib/upgrade-extract.ts`) turns each preference key, preference domain, keychain service, AppKit autosave name, namespaced literal and path fragment into a token such as `pref:<key>` or `path:<fragment>`; a Swift interpolation becomes `*`.
A key argument that resolves to no literal becomes `pref-dynamic:<file>#<expression>`, so it needs a decision instead of vanishing.
Paths have no such guard: a path component that resolves to no literal gives no token, so the path side is a reading of the sources, not a proof.
The proof is the Phase 2 run on a disposable user, which reconciles every file, preference key and keychain item the reference app writes with a `UPS` row.
`scripts/rebuild/lib/upgrade-inventory.ts` holds the reviewed classification: one entry per location, one decision per preference key, and one reason per excluded token.
The generator fails when a token has no row or exclusion, when two entries claim one token, when an entry claims a token the sources no longer name, and when an `entry-preferences` defaults key has no row.
A preference row that an `entry-preferences` row names cites that `EPR` ID and leaves `key` null instead of repeating it.
`provenance` is `extracted` when the row covers extracted tokens and `authored` for a location no token names, such as saved application state or a system grant.

`carry` has three values:

- `must-carry`: the candidate reads it as 1.313 did and changes it only where 1.313 would.
- `may-rebuild`: a cache or derived value; losing it costs time or one repeated notice, never user data.
- `must-not-touch`: the user's or another tool's data, or a system record; the upgrade writes nothing there.

`identity` says whether the name depends on the bundle identifier.
Preferences follow the running copy's identifier.
In 1.313 the engine's Application Support and Caches folders do not: `build_config.bundle_id` is the constant `com.yenchat.yen`, and Settings, the Scratchpad and the CLI hard-code the same name, so a Debug or verify copy reads and writes the release copy's `config.yen` and `scratchpad.txt` (`BDF-app.copies-share-release-folder`).
The candidate fixes that in every part of a copy, with one behavior in every build.
The Scratchpad, the Settings config path and the background-image folder follow the running copy's identifier, and a copy other than `com.yenchat.yen` hands the engine its own config file, which the engine then loads alone.
The bundled CLI reads `CFBundleIdentifier` from its own bundle's `Info.plist` (`yen_app_support_dir` in `yen-cli/lib/common.sh`), and the engine joins the main bundle's identifier instead of `build_config.bundle_id` for its whole Application Support and Caches folder (`scripts/lib/patches/app-support-main-bundle.new`).
Both take the identifier only when it is a plain one (`[A-Za-z0-9.-]+`, not `.` or `..`) and `com.yenchat.yen` otherwise (`usableBundleId`), so they name the same folder for any `Info.plist`.
For a copy with another identifier, these paths move from the `com.yenchat.yen` folder to the copy's own:

- `update-seen-version` of `yen update`, unless `YEN_UPDATE_STATE_FILE` names another file;
- the `config.yen` that `yen config reset` deletes and names, which never follows `YEN_CONFIG_PATH`;
- the engine's default `config.yen` and the legacy `config` beside it, which `+edit-config` opens and an engine with no explicit config path loads;
- `auto/theme.yen` beside that config, which `+list-themes` writes;
- the engine's Caches folder, which holds `sentry/`, the crash database, when an `XDG_CACHE_HOME` is set.

### Below the floor

`UPF` rows are authored in `61`; each names the files and one anchor string per file that must still hold at `app.commit` or in the mirror.
`reach: below-floor` needs two facts: no release from v1.271 (the oldest public tag) to 1.313 writes the state, and 1.313 rewrites or removes an older copy when the owning code runs.
`reaches-floor` means a 1.313 install can still hold the state the code reads, because 1.313 writes it or leaves an older form in place; the rebuild keeps the behavior, and `63` gives it an acceptance row.
The notification sound migrations run when the sound manager first loads, which is the first bell, notification or Settings window of a run, not every launch.
Nothing listed here is removed by the inventory.

### Synthetic home

```bash
bun scripts/rebuild/62-fixture-home.ts --work <empty scratch directory outside the home folder>
```

`62` builds two homes, each twice, fails unless both builds of a home give the same manifest, prints one line per file and folder, and writes the record.
The `current` home holds the forms 1.313 itself writes; its manifest and digest stay at the top level of the record.
The `older-forms` home is the same home with the older forms a 1.313 install can still hold, and its manifest, digest and preference keys sit under `variants`.
It differs only in three places: the App Support `config.yen` adds an `unfocused-split-opacity` line and a `global:`-prefixed unbind with its paired bind line, the XDG folder holds only a legacy-named `config` with keys the engine renames, and the preference domain has General notification keys without Build ones, a non-segment border width, schema 1 and 2 wallpaper records and a `CustomYENIcon` name.
Every value is invented; trusted roots use `/Users/dev/...`, hosts use the documentation range `192.0.2.0/24`, and the statusline block is copied from `TokenClaudeLimits.swift` at `app.commit`.
A file that holds the fixture's absolute home path is digested with that path written as `$HOME`.
Preferences are an XML property list to load with `defaults import`, because CFPreferences ignores `$HOME`.
Each guarded `UPS` row has a coverage status: `written`, `partial` (files plus Phase 2 steps) or `phase2` (exact capture steps only); saved application state, sockets and live sessions, the zmx copies, the keychain item, system grants, delivered notifications and `TerminalDefaultLevel` need a Phase 2 capture.
Each `reaches-floor` `UPF` row has a `floor_coverage` entry, from `FLOOR_COVERAGE` in `scripts/rebuild/lib/upgrade-fixture.ts`: `written` names the homes and the files and preference keys that hold the older form, and the ones that must be absent; `phase2` gives the reason only a capture can produce it.
`62` fails when a `reaches-floor` row has no entry, an entry names another row, or a named file or key is missing from its home.
Three rows stay capture-only: a delivered notification and a saved Shortcuts entity exist only in system stores a running app fills, and the sources prove only the inner fields of a colorized icon record, not the stored `AppIcon` JSON around them.

### Acceptance rows

`63` writes one `UPG` row per must-carry and per must-not-touch `UPS` row, plus `UPG-live-session` (a session started under 1.313 reattaches after the Sparkle update), `UPG-downgrade` (1.313 reinstalled over the candidate), `UPG-kept-shell-cli` (the kept 1.313 shell calls the candidate CLI at its next prompt) and `UPG-release-config-path` (a release launch with `YEN_CONFIG_PATH`).
It also writes one `UPG-floor.<key>` row per `reaches-floor` `UPF` row, so a later phase cannot drop a compatibility path without a failing row.
That row compares the candidate with 1.313 on the same fixture; where 1.313 itself looks wrong, the row says so and waits for the operator to rule.
A ruling is the action of the `BDF` row that links the `UPF` row: when it is `fix`, `RULED_FLOOR` in `63` gives the fixed result the candidate must show, and the row names the `BDF` row in `expected` and `reference_evidence`.
`63` fails when a ruling names a `BDF` row that is not a `fix` linking its `UPF` row, when it names a row below the floor, and when a `fix` links a reaching `UPF` row with no ruling.
Three floor rows carry a ruling: `UPG-floor.config.split-opacity-drop` expects the candidate to keep a hand-written `unfocused-split-opacity` line, `UPG-floor.pref.custom-icon-v1` expects it not to apply a custom icon to the bundle again after the Dock tile plug-in has run, and `UPG-floor.icon.colorized-v0` expects it to replace an older `CustomYENIcon2` record with the record of the configured icon.
Its `fixture` comes from the row's `floor_coverage` entry: a synthetic row names the form, the homes and their files and keys, and a capture-only row keeps its Phase 2 steps and the reason.
`check` is `automated` for CLI-owned state the candidate's `yen` can read from a copy of the fixture, `human` for system grants and a saved shortcut, `hardware` for the remote terminfo, and `signed-app` otherwise.
Each row starts `pending`, and the judge step then writes its outcome from the committed guest upgrade records (Upgrade runs in the guest).

### Upgrade runs in the guest

`scripts/rebuild/103-guest-upgrade.ts --run <run>` judges the `UPG` rows on the signed candidate in a disposable guest clone (`lib/guest-upgrade.ts`, `lib/guest-upgrade-facts.ts`, `lib/guest-upgrade-judge.ts`).
Each run writes `rebuild/guest/upgrade/<run>.json`, and the offline mode judges every row from those records and writes no row; `63` writes the outcomes.

| Run | Home | What it does |
| --- | --- | --- |
| `up-u1` | current | 1.313 with one persistent pane, a handled quit, the candidate put in place, a launch, typing into the kept 1.313 shell, a quit, then 1.313 put back for the downgrade |
| `up-u4` | current | the same with three faults after 1.313 quits: one byte added to `~/.ssh/config`, one preference key deleted, and the recorded session daemon ended |
| `up-u2a` | older-forms | 1.313 launched twice with a Dock tile read between, then once with `YEN_CONFIG_PATH` |
| `up-u2b` | older-forms | the same with the candidate in place before the first launch |
| `up-u1b` | current | `up-u1` again; the offline judge reads this record, and `up-u1` stays as evidence outside the repository |
| `up-c0` | current | the control clone: no YEN installed or launched, the home read where `up-u1` read it after its first launch |
| `up-c1` | current | the control clone with TextEdit launched and quit where `up-u1b` launched and quit YEN |
| `up-u4b` | current | `up-u4` again with the named causes in place; the offline judge checks its controls, and `up-u4` stays as evidence |

The transition is a quit the app handles, `ditto` of the staged signed bundle over `/Applications/YEN.app`, and a launch by path.
It puts a plain copy in place of Sparkle's download, signature check, install and relaunch, so it proves what the candidate does with the state 1.313 left, not how an update reaches the Mac.
The record names it in `transition.method`, and each passing row names that field in `transition`, so Phase 6 repeats the same rows through Sparkle with the same runner and only the method changes.
A row whose contract is the update transport itself, such as `UPG-home.install-location`, stays pending until that rehearsal.

Text reaches the kept 1.313 shell through `zmx send` from the session's own 1.313 copy, so the next prompt is a real prompt of that shell.
The `chpwd` hook of 1.313's zsh integration starts `yen ide detect` in the background; `bin/yen` execs `commands/core/ide`, so a process watcher records each call of either path with its full path in the installed bundle, whether it runs under the kept shell, and its time after the `cd`.
`UPG-kept-shell-cli` passes when the call runs under the kept shell, `$YEN_BIN_DIR` is the bundle's `Resources/bin`, a watched call ran from the installed bundle, the digest of `lib/ide/common.sh` there at the prompt equals the candidate's staged copy and differs from 1.313's (`bin/yen` itself is the same file in both), and the next prompt exports `YEN_PROJECT_ROOT`.

A row is judged only on its own transition: preference and file rows from the 1.313 snapshot to the candidate snapshot, and the downgrade from the candidate snapshot to the 1.313 snapshot after it.
A preference or Application Support row whose stored value held stays `pending` with the reason `display owed`, and its verdict on the stored state is in `state`.
`--checklist` writes `rebuild/upgrade/display-checklist.md`, one line per owed setting with its fixture value and where it shows, for one manual pass.
The session rows judge only a session alive at the candidate launch; with none they stay pending.
Each record times the home media folders against the launches, and the control clone `up-c0` shows whether macOS makes `~/Movies/TV` without YEN.
Two named causes pass a row only with a no-YEN control that shows the same thing, and each covers an exact list:

- `macos-media-library` covers a new `Movies` folder that holds only `TV`, and nothing else; both control clones make both folders with no YEN installed.
- `macos-maintained-preferences` covers only the keys in `MAINTAINED_KEYS`: `com.apple.gms.availability.unifiedReasons`, `com.apple.gms.availability.useCaseReadiness`, `com.apple.gms.enhancedSiri.lastUpdated` and `com.apple.gms.enhancedSiri.reasons` in `NSGlobalDomain`, which change in `up-c0` with no app launched, and `recent-apps` and `mod-count` in `com.apple.dock`, which need a control that launched another app and change in `up-c1` when TextEdit launches.

The verdict names the cause and the control records it rests on in `cause`.
In `up-u4b` each fault must fail its own rows for its stated reason, and no other row judged from that run fails (`controlResults`); a floor row is judged from the floor runs, so it is never a control's stray.

`UPG-floor.wallpaper.schema-1-2` compares `desktopFiles` as an unordered set.
The writer maps a Swift Dictionary, whose order differs from one process to the next, and the reader looks each entry up by display with no positional read, so the order is no contract.
Entries match by display number and space fields, and every other field must be equal.
`displayUUID` counts only by whether each matching entry has one, because the live display UUID is random in each clone.
The entries come from the run's preferences export (`wallpaperEntriesOf`), and a record without them leaves the row pending.

Each record keeps the entries in `wallpaper`, read from the run's exported preferences with `plutil`, and pins the sha256 of its collection archive `up.tgz` in `collection`.
`--regenerate <run> --archive <up.tgz>` adds both to a record written before they existed, and only from that run's own archive.
The tie is the four fields the record derived from its collection: `entries`, `dirs`, `domain_changes` and `home_media` derived again from the archive must equal the record key by key.
The digests of files that every launch rewrites, the folder birth and launch seconds, and the changed preference values make a collection its own run's, so another run's archive is refused with the keys it does not reproduce.
A derived key the record lacks is allowed only when `REGENERATION_ADDED_KEYS` names it with the commit that added it to the derivation, which today is `dirs.Movies` (b52813cd); any other extra or missing key refuses.
A regenerated record adds only `wallpaper` and the pin, and `collection.pinned` says the pin was added at regeneration after the tie, so it reads apart from a pin a run made.
U2a and U2b are regenerated this way; a new run keeps the strict tie and pins its archive itself.

The records hold three facts about both apps, each a difference that the code explains:

- A release build of 1.313 ignores `YEN_CONFIG_PATH`, so its shell gets `TERM=xterm-yen`; the candidate honors it in every build, so the fixture config's `term = xterm-256color` applies (`UPG-release-config-path`).
- After the Dock tile plug-in reads the icon and removes `CustomYENIcon`, 1.313 writes the key again and applies the icon again at its next launch; the candidate moves `CustomYENIcon` to `CustomYENIcon2` at its first launch (the upstream `AppIconUpdater`) and does not apply the icon again after the plug-in read (`UPG-floor.pref.custom-icon-v1`).
- After the session daemon is killed, the candidate rebuilds the session under the same name with a new socket and a new shell, and that shell answers the kept-shell prompt, so in the `daemon-kill` control `UPG-kept-shell-cli` fails with `another shell answered`.

`63` writes each outcome through `lib/upgrade-outcomes.ts`.
A pass names its record in `candidate_evidence`, every record it rests on in `records`, the transition method field in `transition`, and a named cause in `cause`; a floor pass cites the candidate's floor record.
A pending row keeps its reason in `notes`, and a `display owed` row also cites its record and carries the stored-state verdict in `state`.
A pass or fail whose record is missing stops `63`, so no row closes by inference.
`UPG-floor.notification.legacy-userinfo` waits on a person, by the operator's decision.
`103 --check` fails on a failed row, on a control that is missing or not as fixed in advance, and on a stale checklist.

### Shipping branch

A product commit is a commit in `app.commit..HEAD` that touches `yen-terminal/`, `yen-cli/`, `scripts/lib/` (except `rebuild-*.ts`) or the three replay scripts.
Each one needs a decision: add its full SHA to `DECISIONS` in `scripts/rebuild/lib/upgrade-shipping.ts` with the `UPG` rows it changes or the reason it changes no upgrade contract, then run `64`.
A decision names a row when the commit changes code or a binary that reads or writes that row's state, so evidence from an earlier build no longer holds for the row.
The record holds the decided commits with the surfaces each one touches, the range, the paths and the count, even when no commit qualifies.

An upgrade surface is a `UPS` or `UPF` row that a `UPG` row cites.
`surfaceMap` builds the map from the committed rows: each `UPS` reader and writer, each file in a `UPS` row's `runs`, and each `UPF` source file maps to its row.
`runs` is what `60` derives from the CLI's own lines for a row's `yen-cli/` readers and writers (`cliRuns` in `scripts/rebuild/lib/upgrade-state.ts`): a path under `$YEN_LIB`, `yen_require`, the IDE router's `ide_require_module` names, a helper an IDE module prints beside itself, and a command under `$YEN_CMD_DIR/core`, followed to the end (`tests/285-upgrade-surface-reach.test.ts`).
A name built from a variable is not followed, so the dispatch of `bin/yen` adds no command to `UPS-home.install-location`.
A commit reaches a file through its own paths, through the mirror copy of an overlay file (`06-copy.sh` copies `overlays/*` over `ghostty/`), through a patch file whose plan entry targets it, through a plan entry that changed, and through a `python3 "$REPO_ROOT/scripts/lib/<name>.py" "$VAR"` patcher line in `07-patches.sh`.
Each surface a commit touches must be cited by a row the decision names or listed in the decision's `unchanged` field with the reason its contract does not move.
`64` fails on an uncovered surface, on an `unchanged` id that is no surface or that the commit does not touch, and on an `unchanged` id with no reason.
The map sees only the files the rows name and run.
A patcher that is not called on one named file, such as the branding pass, maps to no file.

A decision is keyed by a SHA, so it can only be written after its commit exists.
The newest product commits may therefore stand without one, and the declared gates still pass on them.
Two rules keep such a commit from being lost:

- a decision may not skip an earlier product commit, which `tests/196` checks on every run;
- `64-shipping-commits.ts --check` fails on any product commit without a decision, and each phase exit runs it.

### Checks

`tests/196-rebuild-upgrade-fixtures.test.ts` runs offline:

- each committed set hashes to the digest its record holds, and `UPS`, `UPF` and `UPG` regenerate byte for byte;
- with the mirror present, re-extraction gives exactly the committed tokens, and a missing mirror needs `YEN_ALLOW_MISSING_VENDOR_TREE=1`;
- a key and a path added to a copy of a source file each fail as a token without a row;
- each fixture home builds twice to its committed manifest, and the `older-forms` home holds each older form its `UPF` row describes;
- every synthetic `UPG-floor` row names files and keys its home holds, and every other `reaches-floor` row carries capture steps;
- no upgrade file or fixture file holds a home path, user or host name, email address or credential shape;
- each `reaches-floor` row has one `UPG-floor` row and a `below-floor` row has none;
- in a temporary repository, a product commit without a decision fails the phase-exit form, and a decision that skips an earlier product commit fails the every-run form;
- in a temporary repository, a decision that neither names a row citing a touched surface nor gives an `unchanged` reason fails, for a surface reached through each route the map follows, and each committed decision covers every surface its commit touches;
- each ruled `UPG-floor` row names its `BDF` row and drops the "may be wrong" text, and `63` stops on a ruling taken back, on a ruling below the floor and on an unruled `fix` of a floor row;
- a decision reason names only `BDF` rows that exist, and says "ruling pending" only while the row's action is `operator`.

After a source change, run `72` when a `BDF` row changed, then `60` to `64` in order, then `bun scripts/rebuild/validate.ts`.

## Throwaway pane

`rebuild/pane` is a throwaway Swift package that builds one terminal pane on the released `libghostty-vt` 1.0.2 XCFramework, pinned by digest in the release record.
It answers whether the documented approach runs one pane, what the library provides and what a host must own; it is not the start of the rebuilt app.
`rebuild/pane/README.md` gives the build and run commands.

The pane starts `zsh -f` on a PTY it owns (a C `forkpty` shim), feeds the output to the terminal and answers all 19 effect callbacks.
It draws the render state per cell with CoreGraphics and CoreText, encodes keys, mouse and focus with the library encoders, and pastes through `ghostty_terminal_paste`.
Its headless script types commands, prints 10,000 lines, scrolls, resizes, selects, searches and pastes, then writes `evidence/report.json` and three PNG frames.
The script exits non-zero when a check fails; the shell runs from a scratch home with a fixed environment, so the committed screen text is synthetic.
Clipboard reads and writes are always denied, and no window is shown.

`pane-capabilities` (`PAN`) has a row per capability a pane needs: the provider (library functions by `ESR-` ID, a host callback or host code with its line count), the state, the proof in the committed report, the guide it follows and what the full app still owns.
A row is `executed` only when each proof (`check:`, `field:` or `frame:`) holds in the committed report; a row with no proof is `source-inspected`.
`rebuild/pane.json` records the build info read at run time, the header version against the linked version, owned code lines by file, the digests of the report, frames and set, counts by state, the time spent and the measurements.
Every measurement is provisional, because it was taken on a machine loaded by other work.
`tests/199` checks the set against its digest, each proof against the report, each `ESR-` ID against the release surface and the line counts against the source, each with a negative control.

What the pane does not answer: a GPU renderer, the IO and render threads, the input method, windows and splits, configuration, keybindings, images and selection gestures are missing or not attempted, and their rows say so.
In 1.0.2, after a full reset (`ESC c`) followed by OSC 133, growing the terminal loses a scrollback search match that the same output without the reset keeps; `measurements.finding_reset_osc133_resize` in the report reproduces it on a terminal with no PTY.
The reference host Ghostling, at its commit `63842bf`, pins engine commit `f64f4ac`, an ancestor of the 1.0.2 release commit and 1,879 commits behind it.
It calls `ghostty_mouse_encoder_setopt`, `ghostty_mouse_encoder_setopt_from_terminal`, `ghostty_key_encoder_setopt_from_terminal` and `ghostty_render_state_colors_get`, which the 1.0.2 headers do not declare, and it passes key text as a pointer and a length where 1.0.2 takes a `GhosttyString`.
So it is not a 1.0.2 example.

```bash
W=<scratch directory outside the repository>
bun scripts/rebuild/91-pane-run.ts --work "$W"
bun scripts/rebuild/92-pane-capabilities.ts
bun scripts/rebuild/90-pane-record.ts
```

## Phase 1 exit records

Three generators write the records the Phase 1 exit of the plan in `_docs/todos.md` asks for; each writes a row set and a record under `rebuild/exit/`, and each fails closed.
`tests/202` regenerates all three byte for byte and runs a negative control for every failure below.

`71-reconciliation.ts` writes `rebuild/exit/reconciliation.json`, whose `definitions` say what reconciled means and what it does not prove.
A source is reconciled when its fact row belongs to exactly one covered or exempt inventory group, and a tracked file at `app.commit` under the product paths is named by such a fact row or matched by exactly one attribution rule.
A group is reconciled when it cites an acceptance row that is not `not-applicable`, or records a drop.
A feature is reconciled when its baseline item has a gap row or the `REC` parity row of its surface, or when its documented heading has an entry row or an exemption.
Coverage is derived from the existing links; the attribution rules and the exemptions (`archived-code`, `not-in-product`) are the only authored exceptions, and each has a reason.
Reconciled means listed, not tested; a `REC` row's status comes from [the baseline judges](#baseline-judges).

`72-baseline-defects.ts` writes the `BDF` rows: a wrong behavior of 1.313, of `libghostty-vt` or of the reference test record, with the rows it touches and the action (`keep`, `fix` or `operator`).
Each row's `shown_by` proofs are re-checked on every run: a line of a file at `app.commit`, of the reference's generated tree (read from the reference replay with its `SRC` digest, as [the source inventory](#source-inventory) states) or of the checkout; a search of the reference's generated tree or of the checkout's Swift files under a folder, where a checkout folder with no Swift file fails; a row count; a field of a committed record; or a rule over committed run records (`kept-latest-pane`, `icon-record`).
A row with no proof fails, and an `executed` row needs a row count, field, rule or command among its proofs.
A `fix` row the operator ruled carries a proof that reads the candidate, a checkout citation or search or a rule, so it fails when the candidate stops showing the fix (`tests/202-rebuild-phase1-exit.test.ts`).
The rule `icon-record` holds when every candidate launch of the guest CLI records stored `CustomYENIcon2` and the cause `icon-record` holds in both records.

`73-manual-prerequisites.ts` writes one `MPR` row per distinct prerequisite: who can provide it, whether an agent ever can, and `needed_for`, derived from acceptance rows by ID, check kind or a phrase in the fixture or expected text, and from the tests the reference run skipped.
It fails when a `human` or `hardware` acceptance row or a skipped test names no prerequisite, and when a prerequisite is needed by no row.

```bash
bun scripts/rebuild/71-reconciliation.ts --check
bun scripts/rebuild/72-baseline-defects.ts --check
bun scripts/rebuild/73-manual-prerequisites.ts --check
```

### Phase 1 exit decision

Two generators compare the throwaway pane with the acceptance budgets and record the plan's stop rule as data; `tests/214-rebuild-phase1-decision.test.ts` regenerates both byte for byte and holds their negative controls.

| Path | Content | Written by |
|------|---------|------------|
| `rebuild/rows/pane-budget-comparison.jsonl` (`PXD`) | One row per pane measurement in `rebuild/pane.json` and per `BUD` row: whether the two measure the same workload in the same unit by the same method, the pane value, the reference value, the stop threshold and the verdict | `scripts/rebuild/74-pane-budget-comparison.ts` |
| `rebuild/exit/decision/comparison.json` | The counts by verdict, the input digests and the command the operator runs | `74` |
| `rebuild/exit/decision/decision.json` | The rule, every row it reads, the pane time box, the adapter tradeoff as context, and the outcome with the rows that stop or hold it | `scripts/rebuild/75-phase1-decision.ts` |

Comparability is a reviewed judgment in `scripts/rebuild/lib/exit-decision.ts`; a pane measurement or budget row without one fails the generator.
A pane number taken by another method than the budget's is `not-comparable`, and the generator never converts it.
`within` and `fails` compare the pane value with the stop threshold and need a measured reference row and 5 pane runs; a comparable pair without them is `inconclusive` and names the missing fact.
A pending reference row is `pending-operator` and names the command that measures it.

The outcome is `stop` when a comparable threshold fails and `continue` when at least one pair decides and none fails.
It is `undecided` while a row is `pending-operator` or `inconclusive`, while a pane capability that does not work has no `CAP` row that names it, or when no pair is comparable; `undecided_by` lists each such row.
The generator refuses a record that says `continue` while a comparable threshold fails, or `stop` or `continue` while a row it needs is pending.
The adapter tradeoff counts code size, not a budget, so the rule reads it as context only.
The record states evidence; the operator's decision to ship on the extracted host answers the threshold question, because the pane budgets served only the direct backend ([Phase 4 exit decision](#phase-4-exit-decision)).

No pane measurement uses a budget's method, so no pair is comparable.
The pane times `swift build` of its own package, not the engine and app built from source, prints 59,088 bytes headless, not 32 MiB through a window, and reports a peak resident set, not `phys_footprint`.
`PAN-effect-program-status` and `PAN-effect-render-hold` work only in part; `CAP-app-lifecycle` and `CAP-renderer` name them, so they do not hold the decision.

```bash
bun scripts/rebuild/74-pane-budget-comparison.ts --check
bun scripts/rebuild/75-phase1-decision.ts --check
```

After `89-budget-record.ts` rewrites the budget set, run `74` and then `75` without `--check`.

## Official distribution and generated-tree predicates

`10-official-artifact.ts` verifies the pinned `libghostty-vt` release that the direct build will use, and writes `rebuild/artifact/official-distribution.json` and the `OFD` rows.
It downloads every file of `https://release.files.ghostty.org/libghostty-vt/<version>/` into an empty folder outside the repository and the home folder.
It fetches the three official pages that publish the minisign key and requires the pinned key in each; `scripts/rebuild/lib/official-release.ts` holds the key and the page addresses.
Then it verifies `SHA256SUMS` and each file's own signature with minisign, and each file against `SHA256SUMS`.
It requires the release source tarball (its top folder and `LIB_VERSION`), the dependency tarball (exactly the packages `deps/libghostty-vt.txt` names), and the XCFramework (each slice's `lipo` architectures and header version).
It fails on a missing minisign, a missing or extra file, a wrong digest, a signature by another key, the archive GitHub generates for a tag, and a version other than the pin.
The record lists each file's name, size, digest, role and signature, the license files and their kinds, and the slice architectures.
The XCFramework and the documentation zip carry no license file; the record lists them in `archives_without_license`, and the licenses come from the source tarball.
The version probe compiles `32-vt-build-info.ts`'s C probe against the macOS slice and fails when `GHOSTTY_VT_VERSION` in the header differs from the version the linked library reports.
The same comparison at app start waits for the candidate app; its `OFD` row is pending.
The offline rebuild from the dependency tarball passes with the network denied ([Clean-root builds and maps](#clean-root-builds-and-maps)).
`tests/203` repeats every negative control on a fixture release signed with throwaway keys, with no network.

`11-gate-predicates.ts` writes one `GTP` row per gate predicate that tests a path in `yen-terminal/ghostty/` or `yen-terminal/customizations/vendor/`, and `rebuild/artifact/gate-predicates.json`.
`47-path-gates.ts` runs the predicates that are one test of one path, `tests/203` runs the required-path manifest and the shared helper, and `tests/255-generated-path-absence.test.ts` runs the others with their path gone.
The two that check the products of a budget build in `82-budget-build.ts` run only inside such a build.
`scripts/rebuild/lib/gate-predicates.ts` re-finds the predicates on every run, in tracked `.ts`, `.tsx`, `.sh` and `.py` files under `scripts/`, `tests/`, `.agents/skills/update-yen/scripts/` and `yen-terminal/customizations/`, and in `yen-terminal/apply-overlays.sh`.
A predicate is an existence test (`existsSync`, `skipIf`, `[ -d ... ]`, `test -f`, `os.path.exists`, `requireGeneratedPath` and similar) on a statement that names a tree path or a variable assigned from one, in the same file or through an exported constant.
In a shell file, a call to a function whose body tests one of its arguments, such as `subject_present f "ghostty/..."` in `04-verify-branding.sh`, is a predicate on that argument.
A shell path may be relative to the working folder: `ghostty/...` from `yen-terminal/`, or `macos/...` after `cd ghostty`.
`scripts/rebuild/lib/shell-cwd.ts` knows a line's working folder from three sources only.
- A top-level `cd` line whose target resolves, such as `cd "$REPO_ROOT/yen-terminal"` in `04-verify-branding.sh`.
- A phase driver: `apply-overlays.sh`, `build-release.sh`, `finalize-build.sh` and `bundle-yen-resources.sh` source their phases in order in one shell, so each phase starts in the folder where the driver's source line runs, or where the previous phase ended.
- A function body runs in the folder of its call sites, when every call site with a known folder agrees, as `verify_overlay_renames` does from `02-renames.sh`.

A relative tree path on a line whose working folder is unknown fails the generator, instead of being resolved or dropped.
A path built any other way, such as a string assembled at run time, a path passed to a function in another file, or a relative path in a `.ts` or `.py` file, is not found.
Each site must match exactly one authored rule, and every rule must match a site, so a new predicate without a rule fails the generator.
A rule's behavior is what the gate does when the path is absent: `fails`, `fails-unless-opt-out`, `absence-required`, `guarded`, `records`, `skips-recorded`, `not-a-gate` or `not-tree`.
A `guarded` rule names the check that fails in its place, and the generator requires that check to exist.
The check is either a cited text in a named file, or an entry of `GHOSTTY_REQUIRED_PATHS` in `scripts/lib/ghostty-paths.sh`, which `04-verify-branding.sh` resolves after the build, so a listed path that is absent fails the release.
An overlay step that renames, rewrites or patches a file only when it exists is `guarded` by the manifest entry for the file it produces, so an upstream file that moved fails the release instead of leaving the step silently undone.
A rule that `skips` or `passes` fails the generator.
`YEN_ALLOW_MISSING_VENDOR_TREE=1` is the only opt-out, and a gate honors it only by printing a `SKIP|generated-tree|<check>|<path>` line; tests do this through `requireGeneratedPath` in `scripts/rebuild/lib/generated-tree.ts`.
`component-xcode-regression.sh` is the one `skips-recorded` site: in its default `auto` mode a missing YENKit.xcframework writes `SKIP|xcode-regression` to the gate receipt, because the release build makes the framework later.
`.agents/skills/update-yen/scripts/run-native-slice-if-needed.sh` then reruns the slice with `YEN_COMPONENT_XCODE_REGRESSION_MODE=always` unless the earlier run printed a passing `RAN|xcode-regression` receipt, and `always` fails on a missing framework.
Row keys hash the predicate text, so `tests/203` compares the committed rows with line numbers ignored, and `--check` compares them exactly.

```bash
bun scripts/rebuild/10-official-artifact.ts --work <empty folder> --check
bun scripts/rebuild/11-gate-predicates.ts --check
```

## State isolation

The Phase 2 plan asks for a disposable macOS user or guest with separate fixture state for each run.
`14-state-isolation.ts` records, as checked data and before any host is chosen, how each candidate host keeps a run away from the operator's real state.

| Path | Content |
|------|---------|
| `rebuild/rows/state-isolation.jsonl` | `state-isolation` (`ISO`): one row per `UPS` row, one `ISO-class.*` row per state class the plan names that has no `UPS` row, and one `ISO-rule.*` row per harness rule |
| `rebuild/isolation/state-isolation.json` | Cell counts per host, each cited access to the fixed config folder and the engine's HOME paths, the shared-Mac hash list, the state only a guest isolates, the unsafe rows and classes per host, the overrides per host, the guest baseline and requirements, and the set digest |
| `scripts/rebuild/lib/isolation-data.ts` | The reviewed profiles, accesses, citations, overrides and rules the generator reads |
| `scripts/rebuild/lib/isolated-launch.ts` | The shared-Mac launch environment built from the record, refused unless every variable points inside the fixture home and the config file exists |

Each state row has one cell per host: `vm` (a macOS guest), `second_user` (another account on the same Mac) and `shared_mac` (the operator's own account).
A cell's `mode` is one of:

- `host`: the host itself keeps the state apart, such as the guest's own disk or another account's own home;
- `override`: a named environment variable, bundle identifier, config key or fixture rule moves it, and `cites` gives the line that reads the override;
- `not-isolated`: the run reaches the operator's state, and `reason` says how;
- `unverified`: neither the sources nor a run settle it, and `reason` says what is missing.

A row's evidence is `unverified` when any cell is, `executed` only when every proof is a run's output, and `source-inspected` otherwise.
`shared_mac_hash` lists the `$HOME`-relative roots the before-and-after check hashes, and each location a digest cannot judge with the reason.
Every state row is a `pending` acceptance row; it passes when a run on the chosen host leaves the location unchanged outside the run's fixture.

The generator fails when:

- a `UPS` row has no `ISO` row, or a profile names a `UPS` row that does not exist;
- a cell is missing or empty, an override names no override or cites no source, or a not-isolated or unverified cell has no reason;
- a cited line at `app.commit`, in the mirror (whose digest must equal its `SRC` row) or in the checkout no longer holds the quoted text, or a cited record field changed;
- a shared-Mac hash root is not covered by `OPERATOR_ROOTS` in `scripts/rebuild/lib/operator-state.ts`;
- a folder named with the fixed `com.yenchat.yen` is isolated on a shared Mac by the bundle identifier alone;
- a state class the plan names has no row, a rule has no negative control, or one override name gets two values;
- an access cites no source or names a variable the shared-Mac harness does not set.

`tests/204` regenerates the set byte for byte and runs a negative control for each failure, and proves the snapshot detects one changed byte under each root added for these rows.
It also refuses a launch environment without the config redirect, with it aimed outside the fixture, or naming no file, and checks that `04-capture-runtime.ts` builds its `open` environment only through that check.

What the rows show:

- The engine's config load can be redirected: `AppDelegate` passes `YEN_CONFIG_PATH` to the app, which then loads that one file instead of the default files, and Settings reads and writes the same file.
  1.313 passes it to the engine only in a Debug build, while its Settings honor it in every build; the shipping build passes it in every build.
  `_docs/05-infrastructure.md` records that a `theme` line in such a file did not change the appearance where the same line under `CFFIXED_USER_HOME` did, so a harness sets both.
- `YEN_CONFIG_PATH` does not cover the Scratchpad, the background images or the update notice file in the same folder, and the Scratchpad rewrites `scratchpad.txt` at every quit with the text it loaded at launch.
- The engine reads `HOME` and the XDG variables of the app process for its XDG config, themes, `~/` config paths, crash records, the terminfo cache and the bash history file, so the app also gets `HOME` and each XDG variable.
- Foundation's home, Application Support and Caches folders follow `CFFIXED_USER_HOME`, and its temporary folder follows neither that nor `TMPDIR`; a recorded command shows both.
- The engine starts the shell through `login(1)`, which sets `HOME` from the account's entry and keeps `CFFIXED_USER_HOME` (an executed probe in the rows), so a CLI or tool in the fixture shell sees the account's real home; each CLI state folder needs its own variable (`YEN_UPDATE_STATE_FILE`, `YEN_SESSIONS_DIR`, `YEN_AGENTS_STATE_DIR`, `YEN_IDE_STATE_DIR`, `YEN_IDE_LSP_SOCKET_DIR`, `YEN_TOKEN_USAGE_REPORT`), and zsh needs `ZDOTDIR`.
- Shell startup is isolated only for zsh: the fixture config sets no `command`, so the engine runs the account's passwd shell, and the record lists that as a `shell` fixture requirement; bash startup files stay unredirected and appear in `shared_mac_unredirected`.
- A native lane's test host is the Debug bundle, so on a shared Mac a lane writes `com.yenchat.yen.debug`, which the operator's own Debug runs share, and no override isolates it.
  `50-native-lanes.ts` therefore fails only on the other operator roots (`NATIVE_LANE_ROOTS`) and records its own domain's change in the receipt's `own_state`; a capture still fails on it.
- Only a guest isolates the install location, system privacy grants and the clipboard; no host isolates the terminfo written on a remote Mac.
- A shared Mac is unsafe for the reference capture of the keychain item, grants, clipboard, pasted-image files, ssh configuration, the file browser's tools, system settings, Launch Services, the install location and the release preference domain the Dock tile plug-in opens by name.
- A second user is unsafe for the install location, the remote terminfo, and, until a run observes them, grants, the clipboard and an absolute config include.
- The update feed URL is fixed in the app, so every host needs `auto-update = off`, and a guest update test must point the feed host at its own feed.

`guest_baseline` and `guest_requirements` in the record state what a guest must provide, so a guest's own record can be joined with these rows.
`harness` lists the overrides each host's harness must set; the `ISO-rule.*` rows list the harness rules of the plan, each with the negative control a later run must make fail.

```bash
bun scripts/rebuild/14-state-isolation.ts --check
```

### State isolation in the guest

`101-guest-isolation.ts` proves in a disposable clone of the guest baseline the cases a shared Mac cannot: whether a verify copy reaches the release preference domain through the Dock tile plug-in, whether a fixture config can load an include outside its fixture, and whether the guest's pasteboard is its own.
The guest user's home stands in for the operator's home, so the run guard (`15-run-guard.ts`, pushed with bun and the committed guard sources) hashes it as on a shared Mac.
One run is one app: its verify copy from `scripts/manual/18-make-verify-copy.sh`, made on the host from the signed copy or the release DMG, and the same app with the release identifier.

The run plants decoys in the stand-in home: the release domain with `CustomYENIcon` and `CustomYENIcon2`, a saved-state canary, a keychain item under the release token-usage service, a config include in `/Users/Shared` and a pasteboard token.
It runs the verify copy through the guards twice, once only running and once kept in the Dock.
Before each guarded phase it plants both icon keys again and reads each with `defaults read` before and after, and it names each process other than the copy that holds a tile plug-in, from `lsof` and `ps -p <pid> -o comm=`.
The keychain check counts only when `security add-generic-password` added the decoy; over SSH it cannot (`User interaction is not allowed.`), so the record says `not-tested`.
The negative controls, each with the reason it must fail for:

- the release copy launched under a guest plan: its plug-in deletes `CustomYENIcon` from the release domain, so the key reads absent after and the write guard names `Library/Preferences/com.yenchat.yen.plist`; when no other process holds its plug-in, the guard passes or the key stays, the domain and `CustomYENIcon` are `not-settled`;
- a fixture config naming the decoy include: the plan guard refuses the `config-file`, and the engine's `+show-config` shows the decoy's value;
- one byte in the control copy and one in a canary: the write guard names both;
- the Dock's pid and the release copy as targets: the target guard refuses the pid and the release identifier;
- two backends on one session folder: the plan guard refuses them;
- a harness copy to the pasteboard: the digest changes.

`judgeIsolation` reads only the record's facts: the domain is `isolated` when both verify phases passed and the release copy's control failed on the release domain, and `not-isolated` when a verify phase failed on it; each icon key is judged from its own reading.
The Dock's tile extension loads the verify copy's plug-in, which removes `CustomYENIcon` from the release domain, so the release domain and that key are not isolated on a shared Mac, while `CustomYENIcon2` is isolated for writes.
That result is accepted as it is: the plug-in names the release domain as upstream's plug-in names its own, its only write is the removal of a legacy key that the release app removes itself, and no code changes for it.

```bash
bun scripts/rebuild/101-guest-isolation.ts --run --app reference|candidate --ssh <target> --work <scratch dir> --forbid <ssh-user>,<host> --verify <YENVerify.app> --release <YEN.app>
bun scripts/rebuild/101-guest-isolation.ts --check --forbid <ssh-user>,<host>
```

## Disposable macOS guest

`rebuild/guest/evaluation.json` records what a Lima macOS guest on the operator's second Mac can do as the disposable system of Phase 2: the template defaults, the image size, the host's disk, memory, swap and load before, during, idle and after, the time and run count of each stage, each capability as worked, partly, failed or not tried, and a `baseline` block that says for each thing the isolation plan asks of a guest whether it is met, not met or not tested.
Every time and size comes from one evaluation on one host, recorded as `runs`; no threshold is derived from one run.
The record names hosts only as `second-mac` and `main-mac`, and holds no host name, user name, home path, IP address or password.
`17-guest-evaluation.ts` validates it and writes one `GST` row per capability; `tests/205` runs a negative control for each failure.
It fails on a missing capability, baseline item or run count, on a result that contradicts its evidence label, on any private token, and on a verdict the results do not give.
The verdict rule: `cannot` when `shell-access`, `macos-version` or `yen-install` did not work, `can` when every capability worked, `can-partly` otherwise.
Pass the SSH user and host names with `--forbid`, so the check refuses them without storing them.

```bash
bun scripts/rebuild/17-guest-evaluation.ts --check --forbid <ssh-user>,<host>
```

### Create, start, stop and delete

Run each command on the guest's host; a non-interactive SSH shell has no Homebrew `PATH`, so call `/opt/homebrew/bin/limactl`.
`create` downloads the 25.6 GB restore image named by the `macos-27` template into Lima's cache and runs the macOS installer: about 12 minutes on the second Mac, or about 4 minutes when the image is already cached.

```bash
limactl create --name yen-rebuild --cpus 3 --memory 4 --disk 64 --mount-none --tty=false template:macos-27
limactl start --tty=false --timeout 2m yen-rebuild
limactl shell --workdir / yen-rebuild <command>
limactl screenshot yen-rebuild -o shot.png
limactl stop --tty=false yen-rebuild
limactl delete --tty=false yen-rebuild
```

`--mount-none` keeps every host folder out of the guest; the template otherwise mounts the host home read-only.
`delete` removes the instance and its disk; the image stays in Lima's cache until `limactl prune`.
Keep the template display: with `video.display: none` the guest never logs in, so no app launches and there is nothing to capture.

### Log in without a person

Lima creates the guest user with a generated password in a file in the guest home and no auto-login, so a fresh guest stops at the login window.
Before the first login, one script run inside the guest through `limactl shell` prepares the session.

1. Write the `com.apple.SetupAssistant` `DidSee` keys for the guest user.
2. Install a `RunAtLoad` LaunchAgent that runs `caffeinate -dimsu`, so the display never sleeps.
3. Read the password file inside the guest, validate `sudo` with it on standard input, and write the encoded `/etc/kcpassword` (root, mode 600) and `autoLoginUser`.

`sysadminctl -autologin set` takes the password only as an argument and fails with `SACSetAutoLoginPassword error:22`, so the script writes the file itself.
The password never leaves the guest: no command prints it, copies it to the host or logs it, and a check inside the guest counts zero matches of it in every log kept.
Write the LaunchAgent before the first login: one display sleep locks the session, and loginwindow then starts every later auto-login locked until a person types the password.
With auto-login on, `limactl start` often times out waiting for the boot scripts, because Lima's boot daemon runs before the user session has mounted its `cidata` disk; the guest still works, and `sudo launchctl kickstart -k system/io.lima-vm.lima-macos-init` inside the guest finishes the boot.

### Before a run

- The guest window stays on the second Mac's screen for the whole run and comes to the front when the guest starts; no headless mode works, because with `video.display: none` auto-login never happens.
- `limactl start` can time out waiting for Lima's boot scripts while the VM is fine; finish the boot with `bun scripts/rebuild/18-guest-setup.ts --ssh <target> --instance <name> --kickstart`.
- The baseline stays on Setup Assistant.
  A run that needs the desktop uses a disposable clone, clicks through Setup Assistant there, and deletes the clone.
  The baseline is unchanged until a run of the baseline shows Setup Assistant is gone.

`18-guest-setup.ts` accepts only an instance name of letters, digits, `_` and `-`, and an SSH target that does not start with `-`, because both reach the remote command line.

### Reset between runs

Keep one stopped baseline instance and run each capture in a clone of it, one guest at a time on an 8 GiB host.
`limactl clone` of the stopped instance takes about 1 second and no host disk, because the disk is an APFS clone; the clone gets its own machine identifier and boots to the same logged-in state.
A run grows the clone by about 250 MiB, and `limactl delete` of the clone gives the space back in under a second.
The other path is `delete` and `create` from the cached image, about 4 minutes plus the login setup.

```bash
limactl clone --tty=false yen-rebuild yen-rebuild-run
limactl start --tty=false --timeout 1m yen-rebuild-run
limactl stop --tty=false yen-rebuild-run
limactl delete --tty=false yen-rebuild-run
```

Make the baseline before any YEN install; the evaluated instance had YEN installed and removed, and the removed bundle is still in the guest user's Trash.

### What works

- `limactl shell` reaches macOS 27.2 about 30 seconds after `start`, with network access and about 35 GiB free in a 64 GiB disk.
- Nothing from the host is mounted at or under the guest home, `/tmp` or `/Applications`: `mount` lists only the guest's own volumes, Lima's read-only `cidata` disk and an empty `My Shared Files` volume.
- Auto-login set inside the guest gives a GUI session in which `open` launches TextEdit and YEN 1.313, and the guest's own window list shows each window on screen.
- The released DMG downloads in the guest, matches the SHA-256 in `public/stable/version.json`, passes Gatekeeper as notarized Developer ID, and installs into `/Applications` without `sudo`.
- YEN writes its preferences domain, `config.yen` in Application Support and its state folder, which the guest can list.
- `limactl screenshot` captures the guest display from the host, and a clone resets the guest in seconds.

### What does not

- At every login Setup Assistant asks the user to sign in to an Apple Account and covers every app window; the `DidSee` keys do not stop it, quitting it ends the session, and clearing it needs a click.
- YEN's first launch shows the Accessibility permission prompt, and on a guest without the developer tools an Install Command Line Developer Tools dialog; no script answers either.
  The developer-tools dialog comes from the shell integration's first prompt, which runs the bundled `yen ide detect` and through it the `python3` shim ([Reference runs in the guest](#reference-runs-in-the-guest)).
- `screencapture` inside the guest fails without a Screen Recording grant, so a capture comes only from the host.
- The run shows a window on the host screen, and the hostagent comes to the front when it starts; with `video.display: none` the guest never logs in.
- Clipboard sharing with the host is not tested: the guest has no SPICE agent port, but `limactl` can attach one.
- With 4 GiB for the guest, the 8 GiB host stays at the warning memory-pressure level with about 28 percent of memory free while the guest idles logged in; it stays usable over SSH.

## Acceptance budgets

The Phase 1 budgets: what the reference release costs to build, update, ship and run, so a later phase can say with a number whether the rebuild made YEN worse.

| Path | Content | Written by |
|------|---------|------------|
| `scripts/rebuild/lib/budget-model.ts` | The budget definitions (metric, unit, scope, workload, tolerated regression, owner), the statistics, the stop-threshold rule and the row checks | Hand, reviewed |
| `rebuild/budget-runs/<family>.json` | Every run of one family: its values, the 1, 5 and 15 minute load before and after, the core count, the receipt, and the limiter named from the probe run | `80` to `83` |
| `rebuild/budget-runs/build-user-cache.json` | The per-user tool-cache files the build family changed: count and bytes per developer-tool folder, other folders only counted, and any compiled file | `84` |
| `rebuild/rows/budgets.jsonl` (`BUD`, kind `record`) | One row per budget, with every reported value, the median, the range, the host load, the limiter and the stop threshold | `scripts/rebuild/89-budget-record.ts` |
| `rebuild/budgets.json` | The stage, the counts by status, the cold definition, the per-user cache scan, the reference pins, the machine, the digest of each harness file, run file and the set, the threshold rule and the rollback decision | `89` |

### Families

- `sizes` (`80`): logical bytes of the DMG, the app, the app without `Contents/Resources/bin`, the executable, the frameworks, the plug-ins, the other resources, each bundled tool, the vendored tools and the YEN helpers as two sums, zmx, the pinned zmx source archive and the Zig toolchain.
  The engine is statically linked into `Contents/MacOS/yen`, so no size separates it from the app.
  The harness fails when `Contents/Resources/bin` holds a tool the definitions lack, or lacks one they name.
- `history` (`81`): owned non-product lines at `app.commit` by group (overlay pipeline, build and release, vendor, the zmx recipe, total), and per engine bump the upstream commits, the VT-path commits and the patch-pipeline files the bump commit changed, over the latest 20 bumps; per zmx pin bump, the upstream zmx commits.
  The repository's history starts at the open-source import, so only the bumps since then are countable.
- `build` (`82`): cold, warm and one-file-edit builds of the engine and app, cold and warm zmx builds, the YEN-owned compiled helpers, and the engine steps of one bump, in a clone of `app.commit`.
  The totals add zmx to the app (`build-cold-total`, `build-warm-total`) and to the engine steps (`bump-total`); the vendored tools have no build step, because they enter as digest-pinned release assets.
- `runtime` (`83`): launch to the first window, a key-latency proxy, scrolling throughput, memory after the workload and idle CPU of the signed verify copy.

### How the build family stays isolated

The clone lives under `<work>/DerivedData/budget-build` with its own `HOME`, `TMPDIR`, both Zig caches and Xcode DerivedData.
`zig build` starts `xcodebuild` with `PATH` alone, so a shim first on `PATH` sets `HOME` and `CFFIXED_USER_HOME` for it; without the shim Xcode would use the account's shared module cache, and a cold build would not be cold.
The scratch `HOME` has no keychain, so the clone's `generate_keys -p` prints the `SUPublicEDKey` the released `Info.plist` carries (`rebuild/captures/reference-artifact.json`), and the build's key checks still compare the app against it.
The build runs with `YEN_ZIP_NOTIFY=off`, because a build milestone otherwise posts a notification that the operator's running YEN shows.
A cold run first rebuilds the generated tree from the verified archive, untimed, keeps only `zig-pkg`, and runs `zig build --fetch=all`, so no reported run times a download.
Cold is defined as data in `rebuild/budgets.json` (`cold_definition`, from `lib/budget-user-cache.ts`).
Fresh in each cold run: the engine tree, the Zig local and global caches, Xcode DerivedData with its module cache, and the zmx caches.
Shared and warm: Xcode's per-user plug-in caches and SDK stat cache in the per-user cache folder (`getconf DARWIN_USER_CACHE_DIR`, which follows neither `HOME` nor `TMPDIR`), clang's module-validation session file there, the file-system cache, and the installed toolchains.
`84-budget-user-cache.ts` checks this after the family: it lists the files in that folder changed inside the family's window and records file count and bytes per developer-tool folder, and only counts other folders (`rebuild/budget-runs/build-user-cache.json`).
A compiled module, precompiled header or object file there, or no scan at all, makes the cold rows `inconclusive`.
This shared state is equal for the reference and the candidate only when both run in one session on the same host, alternating, which the comparison rule below requires.
Plain `--fetch` skips lazy dependencies, and Zig 0.17.0 crashed at address `0xaaaaaaaaaaaaaaaa` when the build's own on-demand fetch of one failed.
The one-file edit appends a comment line to `SettingsStudioPanes.swift`, requires it in the generated tree after the build, and restores the file.
On the reference the edit row costs the same as the warm row: a local build compiles the Swift module whole with and without the edit, and `swift-frontend` does about the same work in both steps.
So the warm row is not a no-op build, the cost of the edit alone cannot be separated on the reference, and each of the two rows carries this as its `note`; the record also adds a `swift_compiler` field from the probe run's sampled processes.
Other agents share the disk, so a run starts only when its measured peak (about 4 GiB) fits above a 10 GiB free floor.
Each timed step runs under `DISK_WATCHDOG` (`lib/budget-host.ts`), which ends that step's own process group below the floor; the family then fails and deletes the clone, as it does on any failure.
The clone, the zmx check and the runs go through `measure`, which then removes the LaunchServices records under the clone on every exit path before the clone is deleted, fails naming a path that stays, and prints `unregistered=<n> remaining=0` (`lib/build-unregister.ts`, proven by `tests/220-rebuild-app-registration.test.ts`).
A run that is killed skips that cleanup, so the next run removes the records under the root it finds before it deletes that root.

### How the runtime family stays isolated

It builds the verify copy from the verified DMG in its own `YEN_VERIFY_DIR`, launches it with `open -g` from an empty environment against the short fixture home of `04-capture-runtime.ts`, and replaces that fixture's `.zshrc`.
An `open -g` launch leaves the copy with no window, so once the target guard has recorded the pid the family sends the same guarded `new window` event that `04-capture-runtime.ts` sends.
The shell prints a 32 MiB file 8 times, reads 40 keys, and then sleeps.
One print lasts about 0.14 s, so a single scheduling gap is wider than the 20% regression the scroll row may treat as noise.
Printing the file 8 times measures the same rate over about a second.
Its `open --env` arguments come from `runtimeOpenEnv` in `83-budget-runtime.ts`, which passes the 14 shared-Mac variables of the isolation record through `isolatedOpenEnv` (`lib/isolated-launch.ts`, [State isolation](#state-isolation)) and adds only the workload's `BUD_*` variables and `YEN_P1_RUN`.
It refuses the launch when the home is not a fixture folder made by `makeFixture`, when any listed variable points outside that home, when the config file `YEN_CONFIG_PATH` names is missing, and when that config does not set `auto-update = off`; `tests/198-rebuild-budgets.test.ts` holds a negative control for each.
A compiled `NSAppleScript` sends `send key "a"` to the copy's path, so no key or mouse event reaches the desktop; the latency runs from the send to the shell's `$EPOCHREALTIME` after `read -k 1`.
The copy's path lies in the run's own work folder, and the family checks before and after the keys that the recorded pid is the only `yenverify` process, so the path cannot resolve to another session's copy; any other `yenverify` process fails the run.
The family quits the copy by its pid (`osascript -l JavaScript -e 'Application(<pid>).quit()'`) and sends SIGTERM to that pid when it has not quit after 20 s.
That proxy covers Apple Event dispatch, the engine's key encoder and the PTY, and leaves out the HID path, the window server, the `NSEvent` route and drawing the echo.
`lib/budget-probe.swift` takes the launch time from the kernel's process start to the first on-screen window of that pid, polled every 2 ms.
It refuses to start while the screen is locked or any `yenverify` runs, signals only the recorded pid, restores the `com.yenchat.yenverify` domain after each run, and hashes the operator's state (`lib/operator-state.ts`) before and after each run and the family; a difference fails.
The one exception is a difference made only of the paths the IDE tests once wrote under `~/.config/yen/ide/` (`onlyTestWrittenPaths`): `tests/01-preload.ts` now gives the suite its own home, so the rule is a cheap guard against an old checkout or another tool, and such a run is kept as inconclusive with the paths listed, not counted, and run again, at most three times per family.
Persistent sessions are off in the copy, so no zmx daemon runs and the runtime rows cover the engine and app only.

### Rules for a number

- A measured family refuses to start above `--max-load` (default 2 for the 1-minute load) and waits for the load to fall again before each reported run.
- Run 0 is a probe run: a sampler records CPU per command and disk throughput each second, the run is never reported, and a fixed rule in `lib/budget-host.ts` turns its summary into the limiter sentence.
- At least 5 reported runs; the row keeps every value, the median and the range, and a difference inside the range is no difference.
- The build family (`82`) gates on other work instead of the load: a run starts when the processes outside the script's own process tree average at most 300% of one core over 15 s.
  During a run, other work is recorded as its mean and peak and drops no run; noise is judged only by the range rule below, and each row's `host_load` carries the other-work mean and peak range of its runs.
  The 1-minute load is recorded at the start and end of each run but not gated, because the build alone drives it past 12 and light work by others keeps it near 4.
  A run that cannot start within 10 minutes stops the family; rows short of 5 valid runs then stay `pending` with the stop reason.
- The committed build run file was taken under an earlier rule that dropped a run when other work passed 400% at any 3 s poll, and that rule dropped all 9 runs: on this Mac system storage and indexing services, media and on-device inference services and one operator process pass 400% in every run, much of it in reaction to the build's own file churn, and nothing may stop them.
  The record counts those runs under the current rule, named `other-work-recorded` (`lib/budget-recount.ts`), without editing the run file: run 0 stays the probe; every later run is reported, none selected out; only the peak-rule drop is forgiven, and a run with any other error still does not count.
  `85-budget-build-recount.ts` derives the per-run other-work mean and peak from the step logs and the probe's limiters from its sampler files, and writes `rebuild/budget-runs/build-recount.json`, which names the run file's digest and the digest of the `82` that took it.
- Build steps that do not depend on each other swap order on odd runs, and the family starts no new run 75 minutes after its first run starts (`TIME_BOX_MS`); a run in progress then finishes.
- A row with fewer than 5 runs, no limiter or no load is `inconclusive` and gets no stop threshold; so is a timing row whose range is wider than its tolerated regression; a `blocked` row names what blocked it.
- Stop threshold: for lower-is-better metrics, the worst run plus the larger of the relative and the absolute tolerated regression; for higher-is-better metrics, the worst run minus it.
- With a 10 s absolute tolerance, the stop thresholds of the short build rows (`BUD-build-warm-zmx`, `BUD-build-cold-tools`, `BUD-bump-engine-steps`) lie far above their medians, so a regression in those steps is caught by the total rows that contain them (`BUD-build-warm-total`, `BUD-build-cold-total`, `BUD-bump-total`).
  Whether to tighten those tolerances is an operator decision; the harness changes no tolerance.
- A run with an error is not counted, and a step that produced no app, no zmx, no window or no output fails the whole family.
- `--smoke` proves a harness with one sampled run, writes only to the work directory, and never counts as a result.

The record's `stage` is `harness` before any build or runtime row has run, and `partial` while some rows still are `pending`.
It is `incomplete` when nothing is pending but a row does not close.
It is `measured` when every row closes, and only `measured` closes the Phase 1 checkbox.
A `measured` row has an owner and a numeric stop.
A `waived` row has an owner and no numeric stop.
Its reason is `operator: no limit` when history cannot supply the runs.
Its reason is `operator: no stop; the measured range is wider than the tolerated regression` when five runs are wider than the tolerance.
A row whose data cannot give a threshold, such as one with fewer than 5 runs that history cannot supply, needs an operator decision; the harness never invents one.
`BUD-bump-zmx-upstream-commits` is `waived`: history has one zmx pin bump, and the operator set no numeric limit.
`BUD-key-latency-send-key`, `BUD-scroll-throughput` and `BUD-idle-cpu` are `waived` on the recorded runtime file.
Key latency runs from 5.879 to 9.775 milliseconds, scrolling from 225.789 to 300.302 MiB/s, and idle CPU from 0.167 to 0.967 percent of one core.
Each range is wider than that row's tolerated regression, so those rows have no numeric stop.
The values, the median and the range stay on the row.
A later run whose range fits the tolerance is measured and keeps its stop.
The same workload was not sampled again.
The slow scrolling runs took about 0.28 s longer than the others on a one-second sample, and key latency split on both samples of the 8-print method.
Each pending row's `status_reason` says what it waits for.
`tests/198-rebuild-budgets.test.ts` derives the set and the record again from the run files and compares bytes, requires each run file to come from its own unchanged script, checks every plan budget, the bundled-tool and zmx rows and each measured row, and holds a negative control for each check.
A harness change therefore needs the families it affects measured again.

### Rollback

There is no observation window.
Update everyone when the release is ready.
The previous signed artifact stays available so a bad release can be replaced.
Restorable-state versions are not held for a window, and the old pipeline is retired when the release is ready.
Data loss, a failed reattach, permission drift, a crash record for the new release or a missed acceptance budget blocks the release.
The operator will ship when the remaining acceptance is done.
This record is not a release, and `/update-yen` has not been started.
`rebuild/budgets.json` carries the same decision as `rollback_window`.

### Rerun

```bash
W=<scratch directory outside the repository>
bun scripts/rebuild/80-budget-sizes.ts --work "$W" --dmg <yen-1313.dmg>
bun scripts/rebuild/81-budget-history.ts --work "$W" --ghostty-repo <blobless ghostty clone> --zmx-repo <blobless zmx clone>
since=$(date +%s)
bun scripts/rebuild/82-budget-build.ts --work "$W" --engine-archive <verified engine archive> --disk-floor-gib 8
bun scripts/rebuild/84-budget-user-cache.ts --since "$since" --until "$(date +%s)"
bun scripts/rebuild/83-budget-runtime.ts --work "$W" --dmg <yen-1313.dmg>
bun scripts/rebuild/89-budget-record.ts
bun scripts/rebuild/validate.ts
```

The timing families need a quiet host, the pinned Zig on `PATH` and an unlocked screen; `82` holds a disk floor of 8 GiB (`--disk-floor-gib 8`; it refuses less, and the default is 10).
A run starts only when free disk plus the clone's own size is at least the floor, the 4 GiB peak (measured from before the clone) and 0.5 GiB; the watchdog stops a step that reaches the floor, the family keeps its runs, marks short rows `pending` with the reason `host disk`, and deletes its clone unless `--keep` is given.
Each run records the floor, free disk at its start and at its lowest point.

The runtime rows need the operator at the Mac, signed in with the screen unlocked.
The default `--max-load` is 2.
The recorded runtime file was taken with `--max-load 6`, and the 1-minute load on its reported runs stayed between 1.85 and 3.61.
The operator agreed to run them, and then the native lanes and the on-screen verify copy.
Both need the screen, so they do not run together.
From the repository root, this one line downloads and verifies the release DMG, measures, and rewrites the record; it takes about 15 minutes, and the Mac should stay idle meanwhile:

```bash
bun scripts/rebuild/83-budget-runtime.ts --work "$(mktemp -d)" && bun scripts/rebuild/89-budget-record.ts && bun scripts/rebuild/validate.ts
```
A later phase measures the candidate with the same workloads and compares each median with the row's stop threshold; the candidate's harness must keep the workload text of each row, or the comparison is not like for like.
That phase runs the candidate and the reference in the same session on the same host, alternating, and compares them with each other.
Today's absolute numbers are thresholds and context for that comparison, not the comparison itself.

## Upstream tracking for the tracked host

The generated tree receives every upstream file again at each bump; the tracked host copies them once, so an inherited file ages unless a check compares it with upstream at every bump.
Four generators hold this, and `tests/209-rebuild-upstream-tracking.test.ts` keeps their committed output equal to the generators and runs every negative control offline.
Each one needs a blobless upstream clone outside the repository: `git clone --filter=blob:none https://github.com/ghostty-org/ghostty <scratch>/ghostty`.

### Inherited-file manifest

`scripts/rebuild/34-inherited-manifest.ts --ghostty-repo <clone>` writes `rebuild/rows/host-inherited.jsonl` (`UIF`), `rebuild/host/inherited-files.tsv` for shell gates, and the summary `rebuild/host/inherited.json`.
It has one row per upstream file the 1.313 app compiles, bundles or ships, at the engine pin in `rebuild/reference.json`, with the blob, SHA-256, license, use and inventory label.
Use is `unchanged`, `patched` (with the branding, rename or patch step that edits it) or `replaced` (an overlay or YEN customization, cited by its pair-manifest row).
The scope is the host side of the upstream tree: `macos/`, `include/ghostty.h`, `include/module.modulemap`, `images/Ghostty.icon/`, `po/`, `src/extra/`, `src/renderer/shaders/`, `src/shell-integration/` and `src/terminfo/`.
Engine Zig reaches the host only through the pinned engine artifact, so the manifest leaves it out and the summary counts it (`engine_scope_files`).
The run fails when a used file is missing upstream, when its digest disagrees with the source inventory, when an overlay has no pair row or a pair row pins another digest, when the bundle ships a file neither manifest covers, and when no inventory group labels a row.
The summary lists the directories inherited wholesale and in part, and the in-scope upstream files the app does not use.

### Bump check

`scripts/rebuild/35-inherited-bump.ts --ghostty-repo <clone> --to <rev>` diffs the manifest's revision against `--to`.
It lists each changed, renamed and removed manifest file and each new file in the scope, and fails unless `rebuild/host/inherited-dispositions.tsv` has a line for it, keyed by path and new blob: `kind`, `path`, `blob`, `take`, `adapt` or `skip`, the reviewer role and a reason.
A disposition for an older blob of the same path is stale and does not count.
A file labeled retire needs no disposition, because the host never admits it.
`--template` prints the missing lines; `--record` rewrites `rebuild/host/inherited-bump-proof.json`, the real-pair proof from the pin to a later upstream commit.

### Surface list and surface gate

`scripts/rebuild/36-upstream-surface.ts --ghostty-repo <clone>` writes `rebuild/rows/host-surface.jsonl` (`USF`) and `rebuild/host/surface.json` from upstream source at the pin: config keys with type and default, keybind actions, action tags, CLI actions, and the `GHOSTTY_API` functions of `include/ghostty.h` and `include/ghostty/vt`.
Each extractor fails when its anchor is gone or its list is implausibly short.
A default is the Zig source expression, not its evaluated value, so a target-dependent default reads as its `switch`.
The record compares the list with the Ghostty feature baseline and the engine-used surface and reports each side's extra items without editing either set.
With `--to <rev>` the script diffs the two revisions and fails unless each addition has a line in `rebuild/host/surface-dispositions.tsv`: kind, name, `adopt`, `opt-out`, `not-applicable` or `pending`, and a reason.
`pending` records that the operator was asked and deferred the decision; the item stays visible in the file until a later decision replaces it.

### Who reviews

The maintainer running `/update-yen` fills both disposition files during the Layer 4 vendor audit and asks the operator about each surface addition.
A `take` or `adapt` may be the maintainer's decision; a `skip` is the operator's, and the check refuses a skip whose reviewer is not `operator`.
`verify-audit-layers.sh` fails a Ghostty audit unless the audit log carries both `RAN|upstream-inherited-bump|` and `RAN|upstream-surface-bump|`, each from the revision the manifest pins to the new baseline pin, with `findings=0` and as many dispositions as changes.
A receipt that starts at a later revision fails, because it reports fewer changes than the host has to absorb.
Both checks start at the engine pin of `rebuild/reference.json`, which `34` and `36` read, so dispositions accumulate: a later bump needs a new line only for what upstream changed again.

### Admission order

`scripts/rebuild/37-admission-order.ts` writes `rebuild/rows/host-admission.jsonl` (`ADM`) and `rebuild/host/admission.json`: the order in which Phase 3 admits each non-retired Xcode file of the source inventory into the empty tracked project.
A step holds files of one target, level and inventory group, with the tests that exercise them, the resources, the target memberships, the acceptance rows of its groups, and the target or product module it needs first.
Dependencies are type-level: a Swift file depends on the files of its module that declare a type it names or extends, and a name declared in several files links to all of them, which can only add order.
Members added in extensions, free functions and globals are not resolved, so a step can still miss one of those; the build of each step is the final check.
A dependency cycle shares one step, and the record lists each cycle, the ambiguous names and the files left unresolved.
The check fails when a file is in no step or in two, when a retired file is in a step, and when a file's dependency sits in a later step.

## Run guards

Every harness run that starts the reference or the candidate goes through the run guards, so a comparison cannot pass because both backends share a writer and cannot write the operator's state unnoticed.
The app under test is a parameter: the guards take a bundle path and a pid, and the tests prove each guard with a stand-in stub.

| Path | Content |
|------|---------|
| `scripts/rebuild/15-run-guard.ts` | The entry point: `check-plan`, `before`, `after`, and `mutate` for a run-level negative control |
| `scripts/rebuild/lib/run-guard.ts` | `checkPlan`, `beforeRun`, `recordStarted` and `afterRun`, which a harness calls in process |
| `scripts/rebuild/lib/run-guard-target.ts`, `run-guard-script.ts`, `run-guard-writes.ts`, `run-guard-leftover.ts`, `run-guard-plan.ts` | One guard each |
| `scripts/rebuild/lib/run-guard-proc.ts` | The executable, parent, start time and working folder of a pid, read through libproc |
| `scripts/rebuild/lib/run-guard-stub.ts` | The stand-in app the tests start: a C stub in a `.app` folder, signed ad hoc |
| `scripts/rebuild/lib/run-guard-rules.ts` | One entry per guard rule, with its mistake and the test that is its negative control |
| `rebuild/rows/run-guards.jsonl` | `run-guards` (`RGD`): one row per rule, `executed` when its test passed in the recorded run |
| `rebuild/isolation/run-guards.json` | Counts per guard, the result of every test in `tests/207`, and the set digest |

```bash
bun scripts/rebuild/15-run-guard.ts check-plan --plan <plan.json>
bun scripts/rebuild/15-run-guard.ts before --plan <plan.json> --state <file outside the repository> [--quiet <seconds>] [--class-dirs <fixed>,<temp>]
bun scripts/rebuild/15-run-guard.ts after --state <file> [--harness-pid <pid>] [--started <pid,...>]
```

Each command prints `RAN|run-guard|<command>` with counts, or one `FAIL|run-guard|<command>|<problem>` line per problem with the failing path or field, and exits 1.
The state file holds paths, sizes and digests, never content, and stays in scratch.
`04-capture-runtime.ts` calls the same functions: it cannot launch without the session `beforeRun` returns, it passes the target guard before every Apple Event and signal, and its only write of the capture refuses unless `afterRun` passed.
It quits the copy with `jxaQuitScript` (`Application(<pid>).quit()`) and falls back to `SIGTERM` on the recorded pid; only its window step still names the guarded bundle path.
Its fixture config carries `auto-update = off`, which the plan guard requires.
`83-budget-runtime.ts` does the same for each budget run: `beforeRun` before the launch, `recordTarget` once the copy's pid is known, the target guard before its keys, its quit and its signal, and `afterRun` before the run counts, so no run file is written from a run the guard failed.
Its key sender runs AppleScript text that `83` builds with `appCommandScript` and passes to the probe, so the probe sends only linted text.
`singleBackendPlan` in `lib/run-guard.ts` builds the shared-Mac plan of both scripts.

### Target guard

`recordTarget` takes the pid the harness launched and the intended bundle, and `guardTarget` runs before every automation step.
It refuses `/Applications/YEN.app` and `~/Applications/YEN.app` before it looks at a process, and on a shared Mac any bundle whose identifier is `com.yenchat.yen`.
It resolves the pid's running image with `proc_pidpath`, because `ps -o comm=` reports argv[0] after an exec, and requires it to be the main executable of the intended bundle.
It records the bundle identifier, the code-signing identifier and team, the executable's inode and the start time to the microsecond, and refuses when any of them changes, which catches a reused pid, an exec into another program and a bundle replaced or re-signed during the run.

### Script addressing

`systemEventsScript` builds System Events text in which every expression names `(first process whose unix id is <pid>)` itself, and `appCommandScript` sends `activate`, `new window`, `quit` or the budget key sender only to the exact bundle path the target guard checked, as `tell application "<path>" to if it is running then <command>`.
The running check keeps a path tell from starting the copy again after it quit; it is not yet proven against a real app.
`lintScript` is an allow-list.
Every `app` or `application` token must be followed by the literal `"System Events"`, the guarded bundle path or `process`; a name, an identifier, a variable, an expression, `current application` and `me` are refused.
A `tell` must name an application by a literal, and a tell of the guarded path must use the running-check form.
It refuses the verbs that act on the frontmost app or leave the target: `keystroke`, `key code`, `key down`, `key up`, `click at`, `do shell script`, `run script`, `load script`, `open location`, `launch`, and raw `«event»` codes.
It also refuses a process addressed by name or by any other filter, a pid other than the target, a process reference stored with `set`, `copy` or `a reference to`, and a `tell` block on the process reference.
`lintJxa` requires every `Application` token to be exactly `Application(<pid>)`, which refuses an alias such as `const A = Application`, and refuses `currentApplication`, `doShellScript`, `ObjC`, `eval` and `Function`.
Comments and string literals do not trigger a refusal, so a button titled "process" is fine.

### Write guard

`before` copies each fixture home to an untouched control copy beside it, places a canary folder in each location class outside the fixture that the isolation record names, and on a shared Mac snapshots every root of `operator_roots` through `operator-state.ts`.
The canary classes are `fixed-paths` (the fixture's parent, `/tmp` for a capture) and `temporary-files` (the per-user temporary folder, which neither `CFFIXED_USER_HOME` nor `TMPDIR` moves for Foundation).
The operator-home classes are hashed, not canaried, because placing a file there is itself a write to the operator's state.
`before` also lists the paths outside the home that the record's `hash_skipped` entries name for those two classes: `/tmp/yen-lsp-<uid>` (`ISO-class.fixed-tmp`) and `com.yenchat.yen.clipboard-images` in the folder `getconf DARWIN_USER_TEMP_DIR` names (`ISO-temp.clipboard-images`).
It records names, types and sizes only, never content, and fails when the record names no path for a class.
`after` fails on any difference in a control copy, a canary, a class path or an operator root and names each path, then removes the control copies and canaries.
It removes or writes a folder only when it is provably its own: not a symlink, named `<fixture>-control-<session token>` or `yen-run-guard-canary-<session token>`, and for a canary holding a `canary` file whose first line ends in the token.
Writes inside the run's own fixture are allowed.

The operator's live app writes two roots while the operator works: `.local/state/yen/zmx` (its session logs and sockets) and `Library/Preferences/com.yenchat.yen.plist`.
The operator's own `yen ide` uses `/tmp/yen-lsp-<uid>`, and pasting an image into it writes the clipboard-image folder.
The guard does not attribute a change to a writer.
`--quiet <seconds>` refuses to start until every operator root and class path stays unchanged for that long, and any change during the run fails it.
So a pass proves no hashed root changed at all, and a failure in a live root may be the live app; repeat the run in a quiet window or move it to a guest.
`04-capture-runtime.ts --control <seconds>` measures the background change before a run.

What a shared Mac cannot prove:

- a write followed by a restore to the same bytes, such as the verify copy's own preference domain, which `04` exports and restores;
- a read, so the provider-log rule is enforced by the plan guard on paths, not by digests;
- whether a change in a live root or a class path came from the harness or from the operator's app;
- writes to stores no digest covers: the login keychain, system privacy grants, Launch Services, the clipboard and delivered notifications (`hash_skipped` and `shared_mac_unredirected` in the isolation record).

### Leftover guard

After a run no process of this user may run an executable inside a bundle under test or a fixture, work in a fixture, carry the run's token, descend from the harness, or be a pid the run recorded with the same start time.
No socket may remain under a fixture, and no lock file under it may be held; `lsof` names the holder.
A session daemon double-forks and is reparented to launchd, so the parent tree misses it: the token (`YEN_RUN_GUARD_TOKEN`, passed to everything the run launches) and the working folder catch it.
`ps` shows no environment for Apple platform binaries such as `/bin/zsh` and `/bin/sleep`, so the token reaches only the app's own executables, and a reparented shell is caught by its working folder alone.

### Plan guard

A plan names, per backend, the bundle, the fixture home and config, the session folder, the PTYs and session sockets it writes, the provider logs its token readers read, and its launch environment.
It is refused when two backends write one PTY, session socket, fixture home or bundle, or the same or nested session folders; when a path resolves outside its fixture home after symlinks; when a provider or token-reader path resolves into the operator's home, or the fixture home lies inside it; when the config's last value of a key in the record's `harness.<host>.config-key` differs, such as `auto-update`; when `YEN_CONFIG_PATH` names another file than the plan's config; when the config, directly or through an included file, loads a `config-file` that resolves outside the fixture home (`~/` counts as the plan's `HOME`, or the operator's home when the plan sets none); or, on a shared Mac, when a variable of the shared-Mac list is missing or points outside the fixture home.

### Checks

`tests/207-rebuild-run-guards.test.ts` makes each mistake for real: stub processes in `.app` folders compiled with `cc` and signed ad hoc, started by path with no window, one with the release identifier, one that execs `/bin/sleep` on `SIGUSR1`, one that holds a Unix socket, and one that double-forks; bytes written to a control copy and a canary; a file added under a stand-in operator home; and plans that share writers or link into a stand-in home.
Each stub ends itself after two minutes, and every test ends its stubs by recorded pid.
No test launches an app, sends an Apple Event or reads the operator's home.

```bash
bun test tests/207-rebuild-run-guards.test.ts --reporter=junit --reporter-outfile=<scratch>/207.xml
bun scripts/rebuild/16-run-guard-rows.ts --junit <scratch>/207.xml
bun scripts/rebuild/16-run-guard-rows.ts --check
```

`16` fails when a rule names a test the file does not hold, when its test did not pass in the recorded run, when the report's test names differ from the file's, or when a rule names an ISO row that does not exist.
`--check` reuses the results in the committed record, so a renamed or added test needs a new junit run.
`14-state-isolation.ts` then gives each `ISO-rule` row the evidence of the `RGD` rows that cite it, lists them in its notes, and says what they do not prove yet; a rule no guard proves, or one whose guard did not run, is a finding.
Run `16 --junit` before `14`.
Two rules are fully proven: `control-fixture` and `processes-sockets`.
The other five say what remains: real-app automation for `target-bundle-pid`, an undeclared writer for `single-pty-writer`, provider-log reads for `no-real-provider-logs`, live-app attribution for `operator-state-hash`, and the fixture shell's view for `clean-launch-environment`, which only a real `04` run checks.

## Terminal adapter and capability assignment

The terminal adapter is defined by what product code calls, not by the engine's embedder API.
`scripts/rebuild/42-adapter-operations.ts` places each used engine item (`ESU`, `used: true`) in exactly one adapter operation (`ADP`) under one of the areas the plan names: surface creation, lifecycle, events, rendering, input, configuration, callbacks and process state.
Each operation row carries its items, the calling files by owner with counts and the top three, the call thread and the callback thread with source lines, what crosses the boundary and who owns it, the ordering it relies on, and the library symbols or the host capability that replaces it.
`inherited_only` marks an operation only inherited code calls, and `outside_wrappers` lists product files that call the engine outside `macos/Sources/YEN/`; an adapter must absorb those calls, and until then each engine update has to check them.
Each unused item gets an excluded row with its reason, and the adapter recreates none of them.
Unused binding actions are the exception the reason names: a config keybind or the palette can still reach each one, so the keybinding capability keeps them.

`scripts/rebuild/43-capability-assignments.ts` writes one `CAP` row per host-owned capability of the engine classification, one per configuration facet (parsing, defaults, aliases, keybindings, reload and errors), and one for accessibility, which the plan names and the classification does not.
Each row lists its options with license and update path, the recommended direct VT implementation, the extracted-host fallback, the pane rows and budgets that bear on it, the workloads quoted from the direct backend plan, and an owner role; every row is `proposed`.
An option is `extracted-host` when its upstream files import the VT core, as measured from `@import` chains at the engine pin in `rebuild/adapter/upstream.json`; a `direct-vt` option whose files do fails the generator.

`scripts/rebuild/44-adapter-tradeoff.ts` compares the lines YEN owns for the extracted host with the upstream lines direct VT must replace per capability, and states which way the numbers point.
The count is the size of the code replaced, not of the code YEN would write; the record splits it by whether the recommended option is YEN-owned code or a maintained component, and a group counted for two capabilities fails the generator.
Its `limits` say what the count cannot show, and its `pane_facts` list what only a real pane can settle: the renderer, font shaping, accessibility, the IO and render threads, and input methods.

`scripts/rebuild/45-adapter-contract.ts` records the thread and ordering contract the adapter keeps with several panes.
Each invariant cites the source lines or library guide sections that show it and names the test that would catch a violation; an `unverified` invariant names the run that settles it.

### Rerun

The first two generators read the generated mirror, the library guides and a blobless upstream clone at the engine pin; with `--derive-only` they rebuild the rows from the committed records alone.
The guide pages are not versioned with the library, so `sources.json` keeps each page's digest and headings, and a changed page shows up as a stale record.

```bash
bun scripts/rebuild/42-adapter-operations.ts --guides <folder of lib.ghostty.org/vt/<page>.html files>
bun scripts/rebuild/43-capability-assignments.ts --ghostty-repo <blobless ghostty clone>
bun scripts/rebuild/44-adapter-tradeoff.ts
bun scripts/rebuild/45-adapter-contract.ts
bun scripts/rebuild/validate.ts
```

`tests/210-rebuild-adapter.test.ts` regenerates every committed adapter file offline and holds the negative controls.

## Reference runs in the guest

`19-guest-baseline.ts` makes the stopped baseline `yen-ref-base` from the cached `macos-27` image with the login setup of `18-guest-setup.ts`, before any YEN install.
It records in `rebuild/guest/baseline.json` that no YEN bundle, preference domain, Application Support folder, state folder or keychain item exists, and refuses to record an instance that is not stopped.
Every run starts from a clone of that baseline; the baseline itself never launches YEN.

`28-guest-run.ts` runs one configuration of the app under test in a clone, one guest at a time:

1. Clone and start the baseline, with the kickstart recovery when the boot script races, and wait for the unlocked GUI session.
2. Push the fixture home (`fresh`, `current` or `older-forms`) and prove each pushed file equals the committed `fixture-manifest.json` digest; a mismatch fails the run.
3. Install the verified 1.313 DMG, set `com.yenchat.yen.persistentSessions` as a Boolean, and record a control window of the same length before launch.
4. Launch the app by path, read its pid, bundle path and version back, sample at 10 seconds, mid-run and end, then end it with SIGTERM to that pid.
5. Collect, stop and delete the clone, and write `rebuild/guest/runs/<run-id>.json`; the guest's user and host names become placeholders, and a record with a private token is refused.

A run records names, sizes, modes and digests of every changed path, each changed preference key with its type, added keychain items as class and service with the account as a shape, plist shapes of the release domain and any saved state, the app's process tree with parent links, the Unix sockets its processes hold, the window list, crash records and the app's unified-log lines.
It never records file contents, preference values or pixels.
A fixture run needs `command = /bin/zsh` and `auto-update = off`, which the harness appends to the fixture configuration.
`--probe <control|ide-detect|python3>` runs one fixed command in a clone with the app installed but never launched, and records whether the developer-tools dialog appears; `--recollect` re-parses a run's saved raw output after a parser fix.
`--probe ide-detect-project` runs the installed CLI's detect in a folder with a project marker.
`--probe ide-detect-fixed` and `ide-detect-fixed-project` run the same detect with the committed `yen-cli`, unpacked beside the installed app after each file is proved by digest and the installed bundle by `codesign`, and require it to finish with a workspace identity.
The installed bundle stays untouched, because a CLI copied over the bundle's copy never started within the probe's limit.
Before a fixed probe, a `system-tools` step records, without running them, every `/usr/bin` file with the digest of `/usr/bin/git`, which is the shim, and the digest of `/usr/bin/find`; the probe fails when `find` is missing or is the shim.
A probe command ends after 120 seconds, and `--trace` makes each bash script it starts trace itself.
`--probe git` runs the `/usr/bin/git` shim alone, and `--probe git-file-test` runs only the `/bin/test` file tests of the app's `DeveloperToolAvailability` check.
`--probe app-home`, `app-repo`, `app-home-sidebar` and `app-repo-sidebar` launch the installed app with one pane and watch for 90 seconds (`tests/221-app-developer-tool-shims.test.ts`).
The pane's zsh starts in the home folder or in a folder that holds a `.git` directory, and the `-sidebar` probes write the docked tab sidebar (`tabSidebarPresentationMode = persistent`) to the app's preference domain before launch.
Its `.zshrc` points `YEN_BIN_DIR` at a recording wrapper around the committed CLI, so the first-prompt detect cannot open the dialog and the installed bundle stays untouched; the probe fails unless the pane's prompt ran in the expected folder and called that CLI.
An app probe polls the process table every 0.1 seconds and reads each `libxcselect` install request from the unified log, recording the requester and whether its parent is the app.
`--probe app-shell-off` and `app-shell-on` launch the release the same way in the home folder with the default tab sidebar, after writing `com.yenchat.yen.persistentSessions` as a Boolean and reading it back (`tests/229-guest-shell-facts.test.ts`).
Their `.zshrc` adds a first-prompt function (`scripts/rebuild/lib/guest-shell.ts`) that writes the names of the pane shell's environment variables, never their values, and its terminal identity.
`TERM`, `TERM_PROGRAM`, `TERM_PROGRAM_VERSION` and `COLORTERM` are recorded as text only when the value is a short plain token, and `TERMINFO` only as a class: `<bundle>`, `<home>`, `<tmp>`, `<other>` or `<unset>`.
A shell probe fails on no names, a token that is not a variable name, a value outside those forms, a login, interactive or precmd flag other than 0 or 1, and a sessions read-back other than the probe's.
Every app watch also samples, read-only, the front app before the launch and before the app ends, through `lsappinfo` and through NSWorkspace, the Accessibility prompt's windows and the app's titled windows in the window list, and, after the app ends, a `screencapture` and a read of both privacy databases (`scripts/rebuild/lib/guest-ui.ts`).
The record's `ui` block keeps bundle identifiers, counts, exit codes and error classes, never an error's text.
`--built <work folder>` makes an app probe install the ReleaseLocal bundle of a `54-tracked-build.ts` work folder in place of the release (`scripts/rebuild/lib/guest-built.ts`).
Every other mode, and each shell probe, installs the release, so the script refuses the flag there.
The harness refuses a folder whose stamp is not this tree's host inputs or whose executable lacks the three developer-tools paths of `DeveloperToolAvailability`, packs the bundle without extended attributes once per scratch folder, and sends it only through the SSH target into the clone.
The record's `built` block names the bundle's `YENCommit`, its host-input digest and the archive digest, and the install step records Gatekeeper, `codesign`, the ad hoc signature and any quarantine attribute.
A built app's watch records a failed start, a dead app, the app's process tree, its windows and the crash records instead of failing the step; `tests/228-built-app-guest-proof.test.ts` judges the records.
The judge (`fixProofFindings`) accepts a fix proof only when each built probe lived to the end with a pane shell, a prompt in the probe's folder and the sidebar preference the probe names, and showed no dialog and no install request.
It also requires a `/usr/bin/true` control with no dialog, a git shim control with the dialog, and the release's docked-sidebar probe with the dialog and install requests from the app.
Every record must name one macOS build and the app probes one `/usr/bin/git`, and each built watch must outlast the time the release took to show the dialog.
No step of an app probe tests whether the developer tools are installed in its clone: that they are absent rests on the two controls and the release probe, which run in clones of the same baseline.

```bash
bun scripts/rebuild/28-guest-run.ts --ssh <target> --run-id ref-fresh-on --fixture fresh --sessions on --work <scratch> --forbid <ssh-user>,<host>
bun scripts/rebuild/29-guest-reconcile.ts --check --forbid <ssh-user>,<host>
```

`29-guest-reconcile.ts` matches every written file, preference key and keychain item to exactly one `upgrade-state` row, one `guest-written-state` (`RWS`) row or one exemption in `scripts/rebuild/lib/guest-rules.ts`, and fails on an unmatched or doubly matched item.
It writes one `guest-runs` (`GRN`) row per run, `rebuild/guest/reconciliation.json` with the matches, the exemptions and their reasons, the probes, the run-to-run variance of repeated configurations and the fill of each `phase2` or `partial` fixture coverage entry, and `rebuild/guest/runtime-backing.json`.
The shell facts are backed only when shell probes with sessions off and on are committed; it fails on a shell probe record without them, an identity other than the capture's, and a name in one list and not the other without a cause in `NAME_CAUSES` (`scripts/rebuild/lib/guest-backing.ts`), and on a cause that explains no difference.
Exemptions are state macOS services write under Apple names or per-user system folders, the global domain keys AppKit's text services write, and the two system prompts the launch raises.

What the runs show:

- A run takes about 2.5 minutes in the guest after a boot of about 2 minutes; the host kept 79 GiB free and never passed the warning memory-pressure level.
- 1.313 writes its preference domain, `config.yen` (fresh home), the crash reporter's `$HOME/.cache/yen/sentry`, a Metal shader cache under the per-user `/var/folders` cache folder, and `yen-detect-<uid>.env` in `$TMPDIR`; on a fresh home it creates `$HOME/.cache` and `$HOME/.local/state` with mode 0700.
- With persistent sessions on it copies zmx to `.local/state/yen/zmx/bin/zmx-<16 lowercase hex>` and writes `.owner` and `.zmx` (0644), `.tty` (0600), logs and one socket per pane; the zmx daemon and the shell keep running after the app ends.
- The AppKit status item key is `NSStatusItem VisibleCC Item-<n>`, not a key under the `YENTokenUsage` autosave name, and `UPS-prefs.appkit` records it.
- No run writes saved application state, because SIGTERM is not a quit; saved windows still need a person.
- 1.313 opens the Install Command Line Developer Tools dialog in every run with the shell integration, within about 7 seconds: the integration runs the bundled `yen ide detect` at the first prompt, which runs the `python3` shim for the workspace identity in every folder and for the descendant scan in a folder with no project marker ([BDF-app.first-prompt-developer-tools-dialog](#phase-1-exit-records)).
  The current CLI does not: its detect opened no dialog in the home folder or in a folder with a marker (`rebuild/guest/probes/fix-ide-detect-fixed.json`, `fix-ide-detect-fixed-proj.json`), while 1.313's opened it in both (`fix-ide-detect-unfixed.json`, `fix-ide-detect-project.json`).
  The `/usr/bin/strings` requester in the evaluation log did not recur.
- 1.313 with the committed CLI and the default transient tab sidebar opens no dialog and logs no install request in 90 seconds, with the pane in the home folder or in a `.git` folder (`rebuild/guest/probes/gs-app-home.json`, `gs-app-repo.json`): the hidden panel runs no git.
  With the docked tab sidebar it opens the dialog within about 6 seconds in either folder, and the log names six install requests from `git` whose parent is the app, one per sidebar refresh of 15 seconds (`gs-app-home-sidebar.json`, `gs-app-repo-sidebar.json`) ([BDF-app.sidebar-git-developer-tools-dialog](#phase-1-exit-records)).
  The `/usr/bin/git` shim alone opens it in 0.1 seconds (`gs-git.json`), and `/usr/bin/true` never (`gs-control.json`).
  The file tests of `DeveloperToolAvailability`, which `GitDrawerShellClient.run` makes before it starts git, answer no git in the guest and open no dialog (`gs-git-file-test.json`).
- The tracked host build of `main` (ReleaseLocal, ad hoc signed, with the git check) installs in the guest from an archive copied over SSH with no quarantine attribute; Gatekeeper rejects it, `codesign --verify --deep --strict` accepts it, and it launches by path.
  With one pane it lives through each 90-second watch with a window, a login shell and zsh under the app, and the pane's first prompt; it opens no dialog and the log names no install request, in the home folder, in a `.git` folder and there with the docked tab sidebar (`rebuild/guest/probes/sg-built-home.json`, `sg-built-repo.json`, `sg-built-repo-sidebar.json`).
  In the same sitting `/usr/bin/true` opens no dialog (`sg-control.json`), the git shim alone opens it (`sg-git.json`), and 1.313 with the docked sidebar opens it within about 7 seconds with six install requests from git whose parent is the app (`sg-release-repo-sidebar.json`).
  No crash record exists in the guest after any of these runs.
- The release's pane shell has the capture's terminal identity with sessions off and on: `TERM=xterm-yen`, `TERM_PROGRAM=yen`, `TERM_PROGRAM_VERSION=1.313`, `COLORTERM=truecolor` and a `TERMINFO` inside the bundle, in a login, interactive zsh with `_yen_precmd` loaded (`rebuild/guest/probes/sh-shell-off.json`, `sh-shell-on.json`).
  Its variable names equal the capture's except for the four the capture harness passes to `open --env` (`CFFIXED_USER_HOME`, `P1_OUT`, `YEN_P1_RUN`, `ZDOTDIR`), the `SSH_CLIENT` and `SSH_CONNECTION` that `open` passes on from the `limactl shell` session, and, with sessions on, `ZMX_DIR`, `ZMX_DIR_MODE` and `ZMX_SESSION` from the zmx daemon.
- Read-only, the guest shows the front app only through NSWorkspace: Setup Assistant before the launch and UserNotificationCenter at the end, while `lsappinfo front` answers nothing over SSH although `lsappinfo` lists 44 apps.
  The window list shows the Accessibility prompt's window and no title for the app's window, `screencapture` fails with no image, the system privacy database refuses a read and the user one cannot be opened, so window contents need a Screen Recording grant or host pixels and the prompt's answer needs a person.
- A background image PNG that fails to decode leaves the window with no pane ([BDF-app.bad-background-no-pane](#phase-1-exit-records)); the fixture image now has valid checksums.
- The detect result file's mktemp template in 1.313 ends in `.env`, so macOS keeps `XXXXXX` literally and a pane whose shell outlives the app leaves it in `$TMPDIR`.

`runtime-backing.json` lists which facts of the provisional Phase 1 runtime capture the runs back: launch and window, the process tree and sockets with sessions off and on, the empty tree after a sessions-off run, the written state, and the pane shell's variable names and identity.
The capture record keeps `provisional: true`, because it is `04-capture-runtime.ts` output from the main Mac; the front app before and after the launch, window contents and the Accessibility prompt answer stay unbacked.
The capture's front-app fact is an `open -g` launch of the verify copy that leaves the front app unchanged and opens no window.
A disposable clone of the baseline, with Setup Assistant clicked through and the baseline left unchanged, shows a different launch: `open -g` of the signed release app brings `com.yenchat.yen` to the front and shows its welcome window.
That window asks for Accessibility, Microphone and Speech Recognition, and none of those was answered.
That launch is not the verify copy from an empty environment, so it does not back the capture fact.
The guest probes launch with `open -a` while Setup Assistant is in front.

## Build responsibilities

The reference pipeline does its work inside the generated tree; the tracked host must take each duty over on purpose, or a duty is lost without a failing gate.
Three generators record the transfer, and `tests/213-rebuild-build-duties.test.ts` keeps their committed output equal to the generators and runs every negative control offline.
The test ignores line numbers, because a cited line is found by its text; each `--check` compares the files exactly, so run the three generators without `--check` after an edit to a cited script.
None of them builds anything, and only `48-two-pipelines.ts --lock` reads the generated tree.

### Responsibility ledger

`scripts/rebuild/46-build-duties.ts` writes `rebuild/rows/build-duties.jsonl` (`BRS`) and `rebuild/duties/build-duties.json` from the authored entries in `scripts/rebuild/lib/duty-ledger.ts`.
Each row names a responsibility, the step that produces it as a cited file line, its inputs by class (tracked, generated, vendored, or a keychain item by name only), the checks with what each does when its input is absent, whether the step runs inside the generated tree, and a proposal: keep, repoint or replace, with a reason.
Every `BND` bundle path with a producer is claimed by exactly one row; an unclaimed path, a path claimed twice, a claim that matches nothing and a required responsibility with no row fail the run.
A row that writes no bundle path gives a reason, such as an engine-embedded shader or a signature.
A row with no check, and a check that passes or only reports when its input is absent, carry a finding in the row.
A bundle path attributed to a bundle phase that never names the path's folder is reported as a misattribution of the inventory.

### Path-dependent gates

`scripts/rebuild/47-path-gates.ts` writes `rebuild/rows/path-gates.jsonl` (`PDG`) and `rebuild/duties/path-gates.json`.
It lists each `GTP` predicate except `not-tree`, each predicate on an overlay source path (`scripts/rebuild/lib/duty-scan.ts`, matched one to one with the rules in `scripts/rebuild/lib/duty-gate-rules.ts`), each authored site whose path arrives as a function argument, and one `reader` row per file that names an overlay source path without a predicate.
Each predicate row gives the path, what the gate does when it is absent, the guard that fails in its place, a candidate negative test found by name, and what must change when the input moves to the tracked host.
Every shell predicate with one operand and one resolved path runs in one bash process against a scratch copy, once with the path present and once removed.
The run fails when a predicate answers the same both times, and when a row recorded as `fails` takes a branch with no failure once the path is removed (`scripts/rebuild/lib/duty-branch.ts`).
A row that passes when its input is gone with no guard is a finding in the row.

### Negative tests of moving gates

A predicate row moves when its `on_move` asks for a change once the input moves to the tracked host, and every moving row carries one negative test (`scripts/rebuild/lib/duty-negative.ts`):
- an executed run of the gate's own lines, the statement or the `if` block the predicate belongs to (`scripts/rebuild/lib/duty-unit.ts`), with the input present and absent, whose outcomes differ as the row's behavior says;
- a citation of an existing test by file and test name, which the generator finds and which must still name the gate file;
- or a reason why no test can run before the input moves, with what proves the gate at cutover.

A test that only names the gate file and the path's last segment (a name match) does not prove that it removes that path, so it stands for no moving row; the record keeps it for rows that do not move.
Citations and reasons live in `scripts/rebuild/lib/duty-negative-rules.ts`, and each must match exactly one moving row.
The run executes a unit's conditions as written and a branch body only when every command in it is safe: tests, `fail`, `add_issue`, `echo`, `printf`, `exit`, `grep`, and `sed` with one quoted substitution and no flag but `-n` and `-E`.
A line that is only part of a command gets no run: `bash -n` reads each text first.
The safety check reads the text with bash's quoting rules (quotes, escapes, comments, `$( … )` and `${ … }`), so it judges a command where bash would start one.
A backtick, a here-document, arithmetic, a redirect to a file, a lone `&` before an unsafe command and text the check cannot read make the text unsafe.
Any other body is replaced by a marker and counts as not run, so a signer, a copy or a function the file defines elsewhere never runs; `fail` and `add_issue` are counted, not the file's own accumulator.
The harness also bounds what a unit can reach if the check is ever wrong.
A unit finds only `grep` and `sed`, through a folder of links that is its whole `PATH`.
A fixture path that leaves the unit's scratch folder is not made.
Each subshell has a processor limit, and a unit the system ends fails the run.
A `guarded` row also runs its guard, the line or `if` block the `guard` field names, with the input absent, and the guard must fail.
That run shows the guard fails without its own input; that the guard stands for the row's path is the authored `guard` field, which the generator finds in the gate file.
A run that contradicts the row's behavior, a citation that no longer resolves, a rule that matches no row or more than one, and a moving row with no test and no reason each fail the run, and so `--check`.
`47-path-gates.ts` runs gate text on every run, `--check` included, and so do `tests/213` and `tests/222`.

### Two pipelines

`scripts/rebuild/48-two-pipelines.ts` writes `rebuild/duties/two-pipelines.json` from `scripts/rebuild/lib/duty-pipelines.ts`.
The reference pipeline produces every public release until the Phase 6 release decision; the tracked host builds candidates only.
For each input class (YEN-owned source, inherited upstream file, patched file, resource, vendored tool, version and identity values) the record names the path both pipelines read, or the check that must fail when two copies differ, and whether that check exists today.
It lists the steps by which a vendor bump and a shipping fix reach both pipelines in one commit.
Both lists hold the step that records the tracked host again when the commit changes a host input ([Recorded builds](#recorded-builds)).
Two classes hold on checks that run on every 48 run, in `scripts/rebuild/lib/duty-holds.ts`.
- Patched files: `rebuild/duties/patch-lock.json` holds the digest of each patch pipeline input (the overlay driver, every file in the phase, overlay-data, patch and customization icon folders, each `scripts/lib` file those name, followed through the files they add, and the engine pin) and of each `inherited-patched` copy.
  The run fails when an input or a copy differs from the lock, so a patch that changes without the host's copy, or a copy edited without its patch, fails until the lock is written again.
  `--lock` writes the lock only when every copy equals the file the reference pipeline generated, and a lock whose text is not what `--lock` writes fails the run.
  `--lock` compares the copies with the generated tree and cannot tell a tree generated before an input changed, so the vendor bump and shipping fix steps generate the tree again first.
- Version and identity: the run derives the version and build number from `public/stable/version.json` with the repository's `version-utils.sh`, as `02-sync-versions.sh` does, and fails when a `MARKETING_VERSION`, `CURRENT_PROJECT_VERSION` or `INFOPLIST_KEY_` version setting of the host project differs.
  It also fails when the host's `YEN-Info.plist` holds a literal version, or when the host's bundle phase does not link `public/stable/version.json` and `.git` at the paths the reference driver reads, from which both bundles get the version, build and commit stamped into `Info.plist`.
Every citation must resolve to one line of a tracked file, and a statement about the tracked project is marked `depends_on_tracked_host` and states what the ledger requires rather than a layout.

```bash
bun scripts/rebuild/46-build-duties.ts --check
bun scripts/rebuild/47-path-gates.ts --check
bun scripts/rebuild/48-two-pipelines.ts --check
bun scripts/rebuild/48-two-pipelines.ts --lock    # with the generated tree, after 53-tracked-host.ts --write
```

## Clean-root builds and maps

`24-clean-root.ts` builds the 1.313 reference app and zmx in one new root from the inputs that `rebuild/build/declared-inputs.json` declares.
The manifest names the engine archive, the zmx archive, the release record, every vendored binary with the digest `rebuild/reference.json` pins, and the Sparkle public key; any other input, a missing one or another digest fails the build.
The vendored files come from the checkout's vendor folder, or from the folder `--vendor <dir>` names, so a reference root can be built after a vendor update with the reference's own vendored files; `--manifest` takes the same option, and the pin check is the same either way (`tests/269-clean-root-vendor.test.ts`).
A root is `<work>/root-<letter>` with a marker file, its own `HOME`, `CFFIXED_USER_HOME`, `TMPDIR`, Zig caches and output folder, and an `xcodebuild` shim that pins `HOME`, so DerivedData, the Swift package cache and Xcode's caches stay inside it.
The source is a shallow fetch of the app commit; the mirror comes from the engine archive through the same overlay and version-sync steps a vendor update runs; `build-release.sh --build-only --skip-vendor` builds the app, and zmx builds the way `48-vendor-zmx.sh` does, inside the root.
The record lists each step's marker and product digest, the toolchain versions, and environment names only.
Before the app builds, the builder asks the tools where they keep their files under the root's environment, and fails when one answers outside the root.
- `xcodebuild -showBuildSettings` must name `HOME` and every build, object, temporary and sandbox folder inside the root.
- Xcode's own caches (`CACHE_ROOT`, the SDK stat cache and the compilation-cache store) must be inside the per-user cache folder, the one folder `HOME` and `TMPDIR` do not move (`getconf DARWIN_USER_CACHE_DIR`).
- The compilation cache must be off, explicit modules on (so the module cache is in the build folder), and `DEPLOYMENT_LOCATION` off (so `DSTROOT`, a fixed `/tmp` path, is never written).
- `zig env` must name a global cache inside the root under the release build's `ZIG_GLOBAL_CACHE_DIR`, under the root's home, and under the zmx build's setting.
- The Swift package manager's links in the root's home must point inside the root.
The record keeps these answers with the root and the per-user folder replaced by labels.
The operator's DerivedData, Zig cache, Swift package cache and configuration, Xcode caches, the canonical mirror and vendored tools, and the worktree mirror are also listed before and after, as counts.
On a shared Mac other sessions write those caches, so a changed entry is judged by content, not by time: a file written there during the build that holds the root's path fails the run.
Rerunning the engine fetch under the root's environment left the operator's Zig cache unchanged, while another session's test run changed it during the same build.
The per-user cache folder receives Xcode's changes to its `com.apple.DeveloperTools`, `com.apple.dt.AssetCatalogAgent-AssetRuntime` and `org.llvm.clang` folders, and none of the files written there holds the root's path.
Homebrew is not on the root's `PATH`.
A trace build (`--trace-tools`) puts a logging wrapper for every Homebrew tool and for `curl`, `git`, `make`, `perl`, `python3`, `rsync` and `ruby` where Homebrew stood, and writes `rebuild/build/host-tools-trace.json`: each tool the build ran, with its file, its version line and its digest.
`--manifest` copies that list into the declared inputs.
The trace found five tools: `git` from the system, and `msgfmt` and `msgunfmt` from Homebrew's gettext, `node` and `python3` from Homebrew.
Every other build puts only the declared tools on `PATH`, through wrappers in the root that run the declared file after its digest matches, probes that no other Homebrew tool resolves, and checks the digests again after the build.
A call by absolute path bypasses the wrappers, and `/usr/bin` stays on `PATH`, so a declared system tool is checked by digest but not removed.
`--remove` deletes a root only when it is a folder directly in `--work` that holds its marker, because the Trash does not return disk.
The root's steps (`buildInRoot`), the offline rebuild's build (`27-offline-rebuild.ts`, `buildOffline`) and `--remove` remove the LaunchServices records under their root on every exit path the script takes and fail naming a path that stays; each receipt carries `unregistered=<n> remaining=0` (`lib/build-unregister.ts`, proven by `tests/220-rebuild-app-registration.test.ts`).
A run that is killed leaves its records with its root, and `--remove` removes them before it deletes the root.
One root needs about 5.7 GB at its largest, and the builder requires the 10 GiB floor plus 6 GiB free before it starts.

`25-build-audit.ts` audits a built root against the other root and writes `rebuild/build/audit-<letter>.json` and the `DLM` rows.
It fails on these:
- the worktree, the canonical checkout, the home folder or the other root in the bundle, build logs, dependency files, module maps, generated headers, the Xcode build description or Zig cache manifests;
- a symlink that leaves the root;
- a path argument outside its allowed folders (`search-path`), read from `manifest.json`, from the tool command lines of `task-store.msgpack`, from the dependency-scan files (`*.scan`) and from response files (`*.resp`), with `-Xcc`-style wrappers removed;
- a path flag the audit has not classified (`unclassified-path-flag`), and a relative search path in a task that names no working folder (`unresolved-relative-path`);
- a Zig cache manifest input outside the root, the Zig folder and the developer folder (`zig-input`);
- a Mach-O file or linked library that the release's link map lacks, and a copied binary whose set of (architecture, UUID) pairs is not exactly the declared set;
- a bundle path the release's file list lacks or misses;
- a task output older than an input no task rewrites in place, a compiled source the fresh source list lacks, and an engine header copy that is not a byte copy of `include/`.
Each path flag of the reference build is decided in `lib/build-audit.ts` as an input or an output.
An input may be in the root or under the developer folder, the Zig folder, the command-line tools, `/usr/lib/swift` or the system's read-only mounts, where Xcode's Metal toolchain lives; an output, a cache or a working folder must be in the root.
Only the SDK stat cache and the clang build-session stamp may name the per-user cache folder.
A relative search path is resolved against the task's `-working-directory`.
The audit fails closed when it reads no tool command line, scan file, path argument or Zig input, and records the counts: 4,573 path arguments and 53,561 Zig inputs in each root.
Without `--declare-fresh` the committed fresh source list must exist and match its digest.
The build description records `PATH`, so the Zig and Bun folders under the home folder are allowed there.
`CodeSign` rewrites each Mach-O file of a bundle without declaring it, so a signed file's time says nothing about another output.
The version check runs on a root that links `libghostty-vt`; the reference links the engine through YENKit, so it does not apply there.

`26-root-compare.ts --controls` changes one built root at a time and requires the whole audit to fail for the stated reason.
- Another Sparkle binary in the bundle fails as `link-map-uuid`.
- The `libghostty-vt` header in place of the engine header fails as `foreign-header`.
- A file the release lacks fails as `undeclared-resource`, and a symlink to the other root as `symlink-leaves-root`.
- An overlay Swift file added, built, removed and built again with `build-release.sh --local` fails as `stale-source`.
- `HEADER_SEARCH_PATHS` naming the other root in an incremental `xcodebuild` fails as `search-path`, and its path stays in `XCBuildData/build.db` after the build.
After an incremental build, outputs Xcode kept are older than their inputs, so `stale-product` is a check on a clean build only.
A removed overlay file stays in the generated mirror and the next incremental build still compiles it; only a clean root drops it.

Two roots of the reference, each built from nothing and audited against the other, give the same 484 bundle paths, and 266 of the 270 files compared without signatures are equal.
The app executable and the Dock tile plug-in executable differ because each holds its own root's path in debug symbol entries (1,067 in the app); whether the signed release keeps them is not checked.
`Assets.car` differs by the build time `actool` writes into it.
`Metadata.appintents/extract.actionsdata` differs only in element order: in the parameters of `InputTextIntent` and `NewTerminalIntent`, the key-value pairs of `typeSpecificMetadata` and the entries of `resolvableInputTypes` come in another order, and the two files are equal once both lists are sorted.
The compare records an order-free digest of each JSON file and names such a file as equal except for order.
zmx differs between the roots although neither copy holds its root's path; `48-vendor-zmx.sh` builds from one fixed path so its pin reproduces, and which input changes the bytes is not identified.
`rebuild/build/root-compare.json` and the `CRB` rows list each difference and each control.

`27-offline-rebuild.ts` rebuilds `libghostty-vt` from the signed source and dependency tarballs under `sandbox-exec` with the network denied, after `curl` and `zig fetch` inside the same profile fail.
It compares the headers, the exported `_ghostty_` symbols per architecture and the version check with the official macOS slice, and its record closes `OFD-deps.offline-rebuild` through `10-official-artifact.ts`.
The headers and the 215 public symbols per architecture match; the official slice also exports compiler-rt CPU-feature symbols the rebuild does not.
The library bytes differ from the official slice and from one rebuild to the next, at the same root path too, so the record leaves the rebuilt digest out.
The version check passes on the rebuilt slice and fails when the header says another version.

```bash
bun scripts/rebuild/24-clean-root.ts --work <dir> --inputs <dir> --name t --trace-tools
bun scripts/rebuild/24-clean-root.ts --manifest
bun scripts/rebuild/24-clean-root.ts --work <dir> --inputs <dir> --name a
bun scripts/rebuild/25-build-audit.ts --root <dir>/root-a --other <dir>/root-b --name a --declare-fresh --rows
bun scripts/rebuild/26-root-compare.ts --work <dir> --name a --record
bun scripts/rebuild/24-clean-root.ts --work <dir> --name a --remove
bun scripts/rebuild/26-root-compare.ts --work <dir> --compare
bun scripts/rebuild/26-root-compare.ts --rows --check
bun scripts/rebuild/27-offline-rebuild.ts --root <empty dir> --release <dir> --check
```

### Candidate root

`86-candidate-root.ts` builds the candidate in a clean root: the engine from the declared inputs, then the tracked host (`yen-app/`, ReleaseLocal) with `54-tracked-build.ts`, both from one shallow fetch of the app commit.
A clean candidate root holds the fetched commit, the declared inputs with the roles `engine-archive` and `vendored`, and what the build writes, and nothing else.
It has the reference root's own home, temp folder, caches, `xcodebuild` shim, declared host tools and before-and-after listing of the operator's folders (`24-clean-root.ts`).
`86` refuses a root whose path the release scanner's home-folder pattern matches, so no candidate root goes under `/Users`, `/Users/Shared` included: the executables as built carry the root path, and 08's as-built controls would then fail on a home-folder path that is not theirs.
It reads the pattern, `HOME_FOLDER_REGEX` in `scripts/lib/build-paths.sh`, from that library and judges the path with `grep -E` as the scanner does (`scripts/rebuild/lib/scanner-home.ts`, `tests/299-candidate-root-scanner-home.test.ts`).
A root under `/private/var/tmp` stays across a restart, which clears `/private/tmp`.
Its toolchain is the candidate's own pin, `CANDIDATE_TOOLCHAIN` in `scripts/rebuild/lib/candidate-root-build.ts` (Xcode 27C47, SDK 26C57, Zig 0.17.0), and `86` builds nothing on another Zig, Xcode or SDK build (`tests/231-rebuild-candidate-root.test.ts`).
The toolchain in `declared-inputs.json` stays the reference's: `24` and the 1.313 rollback records bind it.
The host tools are the candidate's own pin too, `rebuild/build/candidate/host-tools-trace.json`, and only builds of the candidate tree read it: `86`, the root's own `54`, `54`'s host builds in the checkout and `87`'s control build (`candidateHostTools` in `scripts/rebuild/lib/candidate-root-build.ts`).
The 1.313 builds (`24` and the rollback build) keep the list in `declared-inputs.json`.
`86 --trace-tools` writes the pin: it builds the candidate with 24's logging wrappers where Homebrew stood, passes the same folder to the root's `54` with `--trace-tools`, and records each tool the build ran with its path, version line and digest; it writes no receipt, and its `54` build is never recorded and is stamped as a scratch build.
The root's `54` comes from the commit the root builds, so a trace builds a commit that holds this `54`, and a candidate build needs a commit that holds the pin.
A build fails when a pinned tool's file is missing or has another digest (`tests/231-rebuild-candidate-root.test.ts`).
The two lists name the same five tools and differ because the macOS 27.3 update changed the bytes of `/usr/bin/git` under the same version line, and Homebrew replaced the node version (26.14.0 by 26.15.1, the same launcher bytes at a new path) and the python3 that `/opt/homebrew/bin/python3` resolves to (3.15.2 by 3.15.3).
The node and python3 paths carry their versions (`/opt/homebrew/Cellar/node/<version>/bin/node`), so a Homebrew upgrade invalidates the pin, and the trace must run again before the next build; the check compares the exact path and digest, never a version range.
The mirror comes from the engine archive through the same overlay and version-sync steps, and the engine builds with the `zig build` line of `04-build.sh` plus `-Demit-macos-app=false`, under `set -eo pipefail` as `build-release.sh` runs it.
The built engine artifact must equal `yen-app/engine.json` by size and SHA-256 in every file except `macos-arm64/libyen-internal.a`.
That library embeds the absolute paths of the tree and the Zig installation it was built in, so a library built in another root cannot have the declared digest.
`54 --admit-rebuilt-engine` admits it when its archive members and its `nm -A -P` lines equal those of the declared library in `rebuild/build/candidate/engine-structure.json` (`lib/candidate-root.ts`); without the flag, 54 refuses any other digest.
The lines are compared without values and sizes, and without the numbers of anonymous local labels (`l___anon_<n>`), which Zig assigns per build.
`86` also compares every section outside the debug information byte for byte, with the relocations by symbol name, member by member (`scripts/rebuild/lib/engine-code.ts`), and `88 --check` fails on a difference (`tests/257-engine-code-bytes.test.ts`).
The receipt compares 18,890,535 code bytes in 277 object members and finds none that differ.
The candidate's library has the declared 278 members and 71,778 symbol lines; it differs in 89 members' `__DWARF,__debug_line` and 268 members' `__DWARF,__debug_str` sizes, and names its Zig cache 1,756 times where the declared library names its own 707 times.
The receipt also records the other differences from a release build: no release record or Sparkle key, the vendored zmx in place of a zmx build, and a start margin of 3 GiB above the 10 GiB floor (`54 --disk-margin-gib`).
A reference root checks its vendored binaries against `rebuild/reference.json`; a candidate root checks them against the `yen-terminal/.<tool>-baseline` files of the commit it builds, read from git objects, through the same `pinnedVendorDigests` mapping, before any build.
The receipt holds `vendored_pins_sha256`, and `88` fails a receipt whose pins are not its commit's (`tests/271-candidate-vendored-pins.test.ts`).
`87` judges a vendored binary's UUIDs against the root's input copy once that copy's digest is the commit's pin, and lists the root's own vendored digests; `88` judges each vendored path against the same pin and copy (`tests/272-candidate-vendored-uuids.test.ts`, `tests/273-candidate-map-pins.test.ts`).
Every other prebuilt copy, Sparkle among them, is judged against the reference release.
`rebuild/build/candidate/root.json` holds the commit, the declared-inputs digest, the toolchain and host tool versions, each step's marker and free disk, the engine files and their admission, the host inputs digest 54 stamped, the bundle's file manifest, and `unregistered=<n> remaining=0`.
Xcode writes a root under `/private/tmp` into its file lists as `/tmp/...`, so 54 compares compiled sources through the `/private` spelling.

`87-candidate-audit.ts` runs 25's checks on the candidate root with the worktree, the canonical checkout, the reference roots and the home folder as forbidden paths, and adds three checks.
- A header copy under `Build/Products/<config>/include` must be a byte copy of the engine's `include/` file.
- Every source the Swift compiler read must be one the admission plan admits to the YEN or Dock tile target, or a file Xcode derives inside the root; a source from outside the root is a finding.
- The app executable's debug map is recorded: its object-file entries and how many name the root.
The tracked host's Swift driver names `-clang-scanner-module-cache-path` and `-sdk-module-cache-path`, which the reference build does not; both are outputs and must be in the root.
The link map compares install names without their versions, a weak link with its `, weak` marker, so a weak link that changes to strong, or the reverse, is a finding (`installName`).
The release link map was captured from a 27B52 build and the candidate builds with 27C47 and SDK 26C57, so the three thumbnail tools under `Contents/Resources/bin/` take new UUIDs.
One cause covers exactly those paths (`rebuild/build/candidate/toolchain-uuids.json`, `lib/toolchain-uuids.ts`): it names both toolchains, the release's UUIDs and the UUIDs the candidate root and the tracked host build gave, and it holds only for that toolchain pair while the two builds agree.
`87 --toolchain-uuids --host-app <tracked host YEN.app>` writes it and refuses when the two builds, made in different folders, give other UUIDs; any other path whose UUID must match and does not stays a finding (`tests/297-candidate-toolchain-links.test.ts`).
`88` reads the same cause for those paths, and compares linked libraries by install name and weak flag only when the candidate's recorded toolchain is not the reference root's (`root-a.json`); on one toolchain pair the versions must match, and the moved versions stay in each `CLM` row as `linked_versions_moved` (`tests/298-candidate-maps-toolchain.test.ts`).
The engine embeds its compiled Metal shader library in `yen_zcu.o`'s `__TEXT,__const`, and the candidate's Metal compiler writes other bytecode and function hashes for the same shader source.
One cause covers that member and section only (`rebuild/build/candidate/engine-shader.json`, `lib/engine-shader-cause.ts`).
`86 --work <dir> --shader-cause --second <dir 2>` finds the container from its own header (the `MTLB` magic and the length field at offset 0x10) and refuses a differing byte outside it, a section of another size, and any other member or section that differs.
The proof is a second engine build on the candidate toolchain in another folder (`86 --build 2`) whose code and shader bytes equal the first build's; the generator reads both libraries and both receipts, and the record carries the second build, because the committed tree keeps one build (`tests/243-candidate-second-build.test.ts`).
Bytes do not prove that the two compilers' shaders draw the same picture; that needs a rendering comparison of the two builds in a running app, and the record says so.
A build log is read without the disk watchdog's `BUDGET_OTHER` lines, which list busy programs outside the build and can name one in the home folder; a line of any other form counts.
The candidate root has no finding over 4,585 path arguments, 52,892 Zig inputs, 18 Mach-O files, 1,710 bundle paths and 403 compiled sources (`rebuild/build/candidate/audit.json`).
The app executable has 533 debug map entries, all in the candidate root, and names the root 1,067 times, as each reference root's executable names its own; the audit allows a root's own path, and whether a signed release keeps these entries is not checked.
`--controls` changes the built root one way at a time and requires the whole audit to fail for exactly the stated reasons, then to pass again once the change is undone (`rebuild/build/candidate/controls.json`).
- The `libghostty-vt` header in place of the engine header in the products, with the engine header's time, fails as `foreign-header`.
- A file the release lacks in the bundle fails as `undeclared-resource`.
- A symlink to the worktree's mirror under the products fails as `symlink-leaves-root`.
- An incremental host build with `HEADER_SEARCH_PATHS` naming a reference root fails as `absolute-path` and `search-path`: Xcode writes the path into the new build description and `build.db`, and passes it to the tasks as `-I`.
The last control restores an APFS clone of the whole DerivedData folder, because `build.db` and the tasks keep the setting, and writes its log outside the root.

`88-candidate-maps.ts` writes a `CLM` row for each candidate map entry and each reference `DLM` row with no candidate entry, with the differing fields and their cause (`rebuild/rows/candidate-link-map.jsonl`, `rebuild/build/candidate/map-compare.json`).
The vendored binaries equal the pins of the candidate's commit, and the Sparkle pin, the engine archive and every Mach-O file's architectures, linked libraries and run paths equal the reference's.
Two of the 44 differences are the UUIDs of the app and Dock tile executables, which follow their content and so each root's path; the other 42 are the zmx Zig packages, which the candidate does not fetch.
The bundle has the same 1,710 paths as the checkout-built host bundle in `rebuild/tracked/bundle-snapshot.json`, and 1,470 of its 1,502 files are byte-equal.
Of these paths, 484 are the release's and 1,226 are the engine themes outside the curated set, which the audit and `57` accept only at a path and with the bytes that `yen-app/engine-share.json` declares (`lib/bundled-themes.ts`).
`Assets.car` and the App Intents action data differ by digest.
The other 30 files (18 Mach-O files, 6 `Info.plist` files and 6 signature records) are not compared: the snapshot holds them without signatures or by key, and the receipt holds their raw digests.
`88 --check` fails when a record is no evidence for this tree: other host inputs than the tree holds, a receipt whose commit, source step and bundle stamp disagree, an engine not admitted, a library admitted by structure whose section sizes differ outside `__DWARF` or whose members differ, a LaunchServices record left, an isolation failure, an audit finding, a control that did not fail for exactly its reasons, or a difference without a cause.
The host inputs digest binds the receipt to the tree; the receipt's commit is the commit the root fetched, which a later rebase can leave outside `main`.
The admission and the section rule compare names, kinds and sizes, so they do not prove that the rebuilt library holds the declared library's code bytes.

```bash
bun scripts/rebuild/86-candidate-root.ts --engine-structure --check
bun scripts/rebuild/86-candidate-root.ts --work <dir> --inputs <dir> --commit <sha> --trace-tools
bun scripts/rebuild/86-candidate-root.ts --work <dir> --inputs <dir> --commit <sha>
bun scripts/rebuild/87-candidate-audit.ts --root <dir>/root-c --other <reference root> --toolchain-uuids --host-app <tracked host YEN.app>
bun scripts/rebuild/87-candidate-audit.ts --root <dir>/root-c --other <reference root>
bun scripts/rebuild/87-candidate-audit.ts --root <dir>/root-c --other <reference root> --controls --vt-header <vt.h>
bun scripts/rebuild/86-candidate-root.ts --work <dir 2> --inputs <dir> --commit <sha> --build 2
bun scripts/rebuild/86-candidate-root.ts --work <dir> --shader-cause --second <dir 2>
bun scripts/rebuild/88-candidate-maps.ts --check
bun scripts/rebuild/86-candidate-root.ts --work <dir> --pack <dir>
bun scripts/rebuild/86-candidate-root.ts --work <dir> --remove
```

#### Second build

The archive that `86 --pack` writes is what the guest's [signed copy](#signed-copy) is made of, and a rebuild of its commit does not give the same bytes.
Keep the archive and its text file outside temporary storage; `--pack` prints this.
`--pack` also writes `rebuild/build/candidate/pack.json` (`pack-<n>.json` for a later build): the receipt's commit, host inputs, bundle digest and file count, and the tar's digest, with no path (`tests/243-candidate-second-build.test.ts`).
The candidate has one build (`root.json`, `parity-bundle.json`), and every guest run installs the signed copy of its archive.
When that archive is lost, a second build of the same commit can stand beside it: `--build 2` makes `86` and `49 --bundle` read and write `root-2.json`, `parity-bundle-2.json` and `seals-2.json`.
The rules below are tested on two real builds of an earlier candidate in `tests/fixtures/candidate-pair`, and the facts about a second build are of that pair.

A later build is the candidate only when `sameBuildFindings` (`scripts/rebuild/lib/candidate-builds.ts`) has no finding.
The two receipts must name the same commit, host inputs, declared inputs and toolchain, and the same paths with the same types and link targets.
Each file whose raw digest differs must be of one of these kinds; any other difference, a digest that one or both records lack, and a comparison of no file fail.

| Kind | Proof | File that differs in the pair |
|------|-------|--------------------------|
| Mach-O file | The same `unsigned_sha256`, or the same link form without the signature (below), and a signature record that differs explains the signature | `Contents/MacOS/yen` |
| Asset catalog | The same `catalog_sha256` | `Contents/Resources/Assets.car` |
| JSON file | The same `order_free_sha256` | `Metadata.appintents/extract.actionsdata` |
| Signature record | Its content and its executable, as below | `Contents/_CodeSignature/CodeResources` |

The other 272 of the pair's 276 files are byte-equal.
The pair was built on Xcode 27B52 (its receipts record the toolchain), and its fixture holds records only: the five candidate records of the tree in which both builds were made, that tree snapshot's `built_at`, `host` and `host_inputs`, and `signed.json` as `standIn` gives it for the first build.
Both builds of a pair must be built at one path, one after the other with `86 --remove` between them, because the as-built executables hold the root path: built in two folders, the app executable holds the path 1,071 times and the Dock tile executable 17 times, so their bytes differ.

`seals-2.json` holds the second build's signature record line by line, and the check requires the digest the receipt names.
The record is XML, so a sealed name or link target is read with its five named entities and numeric references decoded (the theme `Moss & Ember` is sealed as `Moss &amp; Ember`); any other reference makes the list unreadable (`tests/302-sealed-file-names.test.ts`).
Every file the record seals by SHA-256 must have the receipt's digest, every other file of its bundle that differs must be among them, and at least one must differ.
The app executable holds the SHA-256 of the signature record once, in its own signature.
With the first build's record digest in that place, the second executable has exactly the first executable's SHA-256, so the two executables differ in those 32 bytes only and their entitlements are equal.

On Xcode 27.3 (27C47) two builds of one commit at one path differ in 1,071 bytes of `Contents/MacOS/yen` with signatures removed: the 16 bytes of `LC_UUID`, and one byte in each of 1,054 `__objc_stubs` stubs and one `__stubs` stub, which load one or the other of two GOT slots that both bind `_objc_msgSend`.
Everything else is byte-equal.
The two Xcode 27.2 builds of the pair fixture have equal unsigned bytes.
The comparison used `codesign --remove-signature`, `cmp`, `otool -v -s __TEXT __objc_stubs` and `dyld_info -fixups` on the two archives' executables, and of the other files only the app's signature record and `Assets.car`, whose `catalog_sha256` is equal, differ.
The plain stub is the one the engine's direct calls of `_objc_msgSend` use, and the selector stubs are the ones the linker makes for the app's `objc_msgSend$<selector>` calls.
Both slots bind import 0x3DC of the chained fixups, `_objc_msgSend` of `libobjc` (library ordinal 5).
Which of the two slots each kind of stub loads changes from build to build, and the app's link command already passes `-reproducible`.

A later executable whose bytes without a signature differ is admitted only as a link variant (`scripts/rebuild/lib/link-variant.ts`).
`linkVariantProof` judges two executables byte by byte: every differing byte must be inside `LC_UUID`, or in the `adrp` and `ldr` of a stub that loads a GOT slot, where the slots both builds' stubs load are binds of one symbol of one library ordinal, by the chained fixups of each file.
Any other byte, a stub that is not a GOT load and a branch, a stub section of a layout it does not read, a slot that is a rebase or no GOT slot, files of two sizes and a file it cannot read are findings (`tests/308-link-variant.test.ts`).
`linkForm` is the same rule for one file alone: the digest of the file with those bytes zeroed, and each such stub's binding listed.
Of a signed file it also zeroes the code hash of each page that holds a zeroed byte, so the entitlements, the requirements and every other signature byte are still compared.
`49 --bundle` records both link forms of each thin arm64 Mach-O file as `links` in the build's bundle record, and `sealOf` records the resealed executable's link form.
The equality rule then admits a Mach-O file whose `unsigned_sha256` differs only when both records hold one link form without the signature, and the seal holds when the resealed later executable has the first build's signed link form (`resealedIsFirst`, `tests/309-link-variant-builds.test.ts`).
A record made before the rule holds no link forms, so the pinned candidate admits no second build until its own bundle record is made again with `49 --bundle`.
`107-link-variant.ts --first-tar <tar> --later-tar <tar> --dir <empty dir>` applies the rule to two archives and admits the 27.3 pair: 1,071 differing bytes, 16 in `LC_UUID` and 1,055 stub loads (`tests/310-link-variant-script.test.ts`).

`admittedBuilds` gives the digests of each build together and throws when a build's records disagree or a later build is not equal.
A guest record names its archive by the tar, and its manifest, commit and executable digests must be of that same archive (`pinsOfBuild` in `scripts/rebuild/lib/guest-survival-check.ts`); digests of two archives in one record fail.
The signed copy can be made of either build, and it is the only archive a guest record may name.
An app probe states no executable digest of its own; its manifest digest covers the executable.
`49 --check` judges a second build by the first build's own rules and by the equality rule, and `88 --check` judges its receipt (`tests/243-candidate-second-build.test.ts`).

The equality does not prove these points:
- The first build's signature record is known by its digest only; its SHA-1 list and its rules are not read.
- `catalog_sha256` leaves out the build time and the names and digests of the 7 exported app-icon renditions, so the bytes of those images are not compared.
- `order_free_sha256` leaves out list order, so an effect of the order of App Intents parameters is not excluded.
- The manifests hold no file modes and no extended attributes.
- The audit, its controls and the maps are of the first build's root; a second root has a receipt and no audit.
- `49 --bundle` reads the resealed digest, the link forms and the tar digest from the archive; the offline checks cannot compute them again, because the archive is not in the repository.
- A link variant's set-aside code hashes are not compared; the bytes of their pages are, through the link form.

```bash
bun scripts/rebuild/86-candidate-root.ts --work <dir> --inputs <dir> --commit <sha> --build 2
bun scripts/rebuild/86-candidate-root.ts --work <dir> --pack <dir> --build 2
bun scripts/rebuild/49-candidate-parity.ts --bundle <empty scratch dir> --tar <dir>/YEN-candidate.tar --build 2
bun scripts/rebuild/49-candidate-parity.ts --check
```

#### Signed copy

The candidate of every guest run is one copy of the candidate archive that the release identity signs, because the archive itself is ad hoc signed.
In the guest, macOS asks before a program in a pane of an ad hoc signed YEN may send it an Apple event, no one answers, and the event fails with -1743; 1.313 has a team identifier and is not asked about.
The copy stays outside the repository, is uploaded nowhere and is not sent to Apple.

`09-signed-candidate.ts --sign` makes it on a Mac that holds the release identity:

1. It unpacks the archive of an admitted build of this tree's host inputs into an empty scratch folder.
2. It strips the two executables that a release strips, with the release's `strip_build_paths`, and leaves the symbol archive of real releases alone.
3. It runs `03-sign.sh` from its path-name check to its fingerprint scan, so what is signed, in which order, with which entitlements and how it is judged have one owner.
4. It packs the app, unpacks it again, and verifies it there, on an HFS+ image and after a copy from the image.
5. It writes `YEN-signed.tar`, `YEN-signed.txt` and `SHA256SUMS` into a new private folder, and the receipt `rebuild/build/candidate/signed.json`.

The run differs from a release in these points, and it stops when the phase holds something it does not expect (`scripts/rebuild/lib/signed-candidate-phase.ts`):

- `sign_with_retry` has `--timestamp=none`, because a secure timestamp contacts Apple.
- `codesign` is a wrapper that refuses every other time option, logs the call without the identity, and ends a call after 60 seconds, so a keychain dialog cannot hold the run.
- The sandbox refuses the network, a write outside the scratch folder, the execution of a file of the app, and `notarytool`, `stapler`, `altool`, `spctl` and `curl`.
- The copy has no notarization ticket, and the guest installs it with no quarantine attribute.

The sandbox does not reach the system's own services: `codesign` asks `securityd` for the key and `trustd` about the certificate.

The receipt proves the copy from the records of the archive it was made of (`scripts/rebuild/lib/signed-candidate.ts`):

| Fact | Proof |
|------|-------|
| Every other path is byte-equal | The archive's manifest with the receipt's changed files in their places has the copy's manifest digest |
| A changed file is a Mach-O file or a signature record | The type that `parity-bundle.json` gives the path |
| Each Mach-O file holds the built code | Equal digests without the signatures; for the two stripped files, after the same strip |
| The strip is the one the gates judged | The stripped digests of `candidate-gates.json` |
| Entitlements, identifiers, hardened runtime, team and requirement are 1.313's | No difference from the signatures of the published release in `host-exit-runs.json` |

The guest asks `spctl -a -t exec` about the copy, and the record keeps only whether the command exited 0: `accepted` or `rejected`.
In the privacy run and the seven app probes it answered `accepted` for the copy, as it does for 1.313, and it answers `rejected` for an ad hoc signed YEN.
The record holds no rule and no `source=`, and `spctl(8)` does not say which rule accepts such a copy, so the reason is open.
The answer is no proof of notarization, and the copy is not notarized.

It names no value of the certificate: it says `Developer ID`, and whose the team and the requirement are, which the run compares in memory.

`signedCandidate` gives the copy's digests to `28`, `39`, `49`, `98`, `99`, `12` and `13`, and throws when the receipt is missing or does not prove the copy.
A record of the ad hoc archive therefore does not count, and a record of a run that installs no candidate does not depend on the copy.

`--rehearse` does the same run with no certificate.
The phase must refuse that copy, its last checks then run on signatures that are shown as the team's, and only the differences that a certificate makes are allowed.
Its receipt goes to the output folder, and no guest run accepts the copy.

`tests/253-signed-candidate.test.ts` breaks one fact of the receipt at a time, signs a fixture app ad hoc in the sandbox, and puts each refused command into the phase.

```bash
bun scripts/rebuild/09-signed-candidate.ts --rehearse --tar <dir>/YEN-candidate.tar --work <empty scratch dir> --out <new dir>
bun scripts/rebuild/09-signed-candidate.ts --sign --tar <dir>/YEN-candidate.tar --work <empty scratch dir> --out <new dir>
bun scripts/rebuild/09-signed-candidate.ts --check
```

#### Candidate parity

`49-candidate-parity.ts --bundle <empty dir> --tar <tar>` unpacks the candidate tar that `86 --pack` keeps, without extended attributes, into scratch.
It requires the tar's digest that the text file beside it names and the manifest digest `root.json` names, then records every bundle path as `57-host-bundle.ts` records the host bundle (`rebuild/build/candidate/parity-bundle.json`).
It reads the bundle with `codesign -d`, `nm`, `otool`, `assetutil` and `plutil` only, executes and opens no file in it, and prints `unregistered=<n> remaining=0` before it removes the unpacked copy.
The default mode compares the candidate path by path with the host list of `rebuild/tracked/bundle-snapshot.json` under 57's rules and writes `rebuild/build/candidate/parity.json` and one `candidate-parity` (`CPR`) row per path kind and per guest probe.
Every path whose raw bytes are not compared equal is a difference and needs exactly one cause of `PARITY_CAUSES` (`scripts/rebuild/lib/candidate-parity.ts`) whose fact holds in the record:

| Cause | Paths | Shown by |
|-------|-------|----------|
| `signature-record` | 6 `_CodeSignature/CodeResources` | Both bundles hold the file; the snapshot keeps no digest of it |
| `ad-hoc-signature` | 16 Mach-O files | `codesign -d` reads `Signature=adhoc`, and the copies without signatures and with `__LINKEDIT`'s vmsize zeroed are byte-equal |
| `debug-map-root` | The app and Dock tile executables | Every debug map entry (533 and 8) lies under one root folder, which the files name 1,067 and 17 times, and the structures are equal |
| `catalog-build-time` | `Assets.car` | One Timestamp and 7 icon-export renditions; `assetutil --info` without them is equal |
| `intents-order` | `Metadata.appintents/extract.actionsdata`, only for a build whose receipt records Xcode 27B52 | The raw digests differ and the digests with keys and lists sorted are equal |
| `build-commit` | `YENCommit` in `Contents/Info.plist` | The candidate's key digest is the digest of the commit its root fetched, and the snapshot's the digest of the commit it was built at |

The 1,710 paths split into 202 folders, 6 links and 1,471 files that are equal, 5 property lists equal in every key, and the 26 differences above.
The snapshot holds no bytes of the host's `Assets.car`, so the comparison shows that difference only to the precision of the normalized digest: the candidate's file differs from the host's at most in the build time and icon renditions.
On Xcode 27.3 the App Intents action data has one order: the candidate root, the tracked host build and the second builds, in 4 folders, give byte-equal `extract.actionsdata`, so the candidate and the host have no difference there, and one in a later build is a finding.
On Xcode 27B52 two builds of one commit list it in different orders (the pair in `tests/fixtures/candidate-pair`), so `intents-order` is declared only for a receipt whose `toolchain.xcode_build` is 27B52; for any other receipt, or one that records no toolchain, it explains nothing and is not required to (`applies` in `scripts/rebuild/lib/candidate-parity.ts`, `tests/237-candidate-parity.test.ts`).
Against the release the order still differs, and 57's `app-intents-order` rule with the build-toolchain cause settles that comparison.
The archive's bundle carries an ad hoc signature with the hardened runtime and no team identifier; `codesign --verify --deep --strict` accepts it.
The guest probes run the [signed copy](#signed-copy) of that archive.

`28-guest-run.ts --built <tar>` installs the candidate through the built-app path (`builtFromTar` in `scripts/rebuild/lib/guest-built.ts`): it requires the tar digest of the [signed copy](#signed-copy) and this tree's host inputs before it unpacks anything, then `YEN.app` alone and the copy's manifest, packs the bundle, and names the tar, the manifest and the commit in the record's `built.candidate`.
The app, shell and reply probes accept such a tar; the shell and reply probes still refuse a work folder, `readShellProbes` skips a built record, and 96's reader skips a record that names a candidate, so the release's records keep their counts.
The candidate's records are `rebuild/guest/probes/cp-*.json`, one clone of `yen-ref-base` each:

| Probe | References | Differences and causes |
|-------|------------|------------------------|
| `app-home`, `app-repo` | `gs-app-home`, `gs-app-repo` (release); `sg-built-home`, `sg-built-repo` (checkout-built host) | Gatekeeper, against the checkout-built host only (`gatekeeper-signed-copy`); in the home folder that host's first-prompt search still runs at the end (`first-prompt-folders`) |
| `app-repo-sidebar` | `sg-release-repo-sidebar`, `sg-built-repo-sidebar` | The release opens the developer-tools dialog with six install requests and one shim sighting, the candidate none (`developer-tools-check`); Gatekeeper, against the checkout-built host only |
| `app-shell-off`, `app-shell-on` | `sh-shell-off`, `sh-shell-on` | The first-prompt search and the front app at the end (`first-prompt-folders`); the identity, the login, interactive and precmd flags and every variable name are equal |
| `app-replies-off`, `app-replies-on` | `ar-replies-off`, `ar-replies-on` | The same two facts (`first-prompt-folders`); each of the 27 replies is equal |

The seven probes compare 198 facts with their references: 183 are equal, and each of the 15 others has the cause in the table.
`first-prompt-folders` is the fix of `BDF-app.first-prompt-folder-access`: 1.313's probes, which ran this repository's CLI before the fix, end with the search of the home folder running and UserNotificationCenter in front, and the candidate's end with no such process and Setup Assistant in front.
The probes do not name the question that UserNotificationCenter shows; the guest runs in the defect row do.
The cause holds only when the candidate's bundled `lib/ide/common.sh` is the file at the commit in `root.json`, read from git objects, and that file holds the fix (`FOLDER_FIX_LINES`).
No digest of the file is typed into the source, so an unrelated edit of the file does not stale the cause.

Each candidate watch lives 90 seconds with a window, a pane shell and a prompt in the probe's folder, and leaves no crash record.
The sessions-on records name the zmx daemon in the app's process tree and the sessions-off records name none.
In the guest the candidate installs with no quarantine attribute, `codesign --verify --deep --strict` and `spctl` accept it, and it launches by path.
The guest shows Setup Assistant in front, no window title and no screen image, so no person and no picture has seen the candidate's window.

`49 --check` reads the committed records offline.
The default mode writes `parity.json` and the rows only when the judgment has no finding, because a record written with a finding would leave out the unexplained differences and its rows would read `equal`.
On the bundle side it fails on a parity record of another tar or manifest than `root.json` names, an entry whose raw digest is not the receipt's, a candidate built from other host inputs than the tree's, a bundle or Mach-O file whose recorded signature is not ad hoc, a difference with no cause or two, and a cause whose fact does not hold or that explains no difference.
On the guest side it fails on a probe of `GUEST_REFERENCES` with no candidate record or with two, a record that is not a finished probe of the signed copy, a fact the reference record holds and the candidate's record does not, a sessions record whose process tree contradicts its preference, a record from another macOS build or `/usr/bin/git`, and a private token, decoded replies included (`tests/237-candidate-parity.test.ts`).
A fact only the candidate's record holds is counted as not recorded: the release's home and repo records hold no window, pane shell, crash or process-tree fact, so those facts compare with the checkout-built host's records alone.
`VRO-app-stream-handler` names `parity.json` as candidate evidence and stays `pending`, because the candidate still links the engine through YENKit, not `yen-vt`.

```bash
bun scripts/rebuild/49-candidate-parity.ts --bundle <empty scratch dir> --tar <dir>/YEN-candidate.tar
bun scripts/rebuild/28-guest-run.ts --ssh <target> --probe app-replies-on --run-id cp-replies-on --work <scratch> --forbid <ssh-user>,<host> --built <dir>/YEN-signed.tar
bun scripts/rebuild/49-candidate-parity.ts --check --forbid <ssh-user>,<host>
```

#### Session survival in the guest

`39-guest-survival.ts --run <name>` puts one live persistent session of 1.313 under an in-place replacement of the app, in one clone of the guest baseline, and writes `rebuild/guest/probes/<name>.json` with `kind: session-survival`.
The pane shell's `.zshrc` fragment keeps an unexported random nonce, appends a line to a counter file about once a second, and answers `SIGUSR1` with the nonce's SHA-256 and its own PID; the nonce never leaves the guest.
A trap in a pane fragment adds one to a number and writes one byte, with one `write(2)`, into a FIFO that the shell itself holds open (`scripts/rebuild/lib/guest-pane-wake.ts`); the line editor's `zle -F` handler on that FIFO, and a beat that `sched` runs once a second from the line editor's wait, write the counter, the answers and each command's result, so nothing goes through stdio and nothing forks inside a signal handler.
The shell is its own writer, so the wake adds no process to any census, and the FIFO is close-on-exec, so no child holds it.
In plain zsh with no app, a fragment that writes and forks in its traps wedged at the 151st look that landed inside the counter tick's write, with the forked child stuck as in the restart diagnostics below.
With the wake, the fragment answered 67,602 looks from 130 shells, sent within a few milliseconds of their ticks (63,839 within 5 ms), with no wedge, no lost or late answer, no number written twice and every shell ending through its exit command; the survival fragment answered 58,931 such looks from 120 shells the same way.
A pane counts, answers and runs a command only while it waits at its prompt; a signal sent during a foreground command is answered once the prompt returns, as zsh already ran the old traps only then (`tests/281-guest-pane-traps.test.ts`).
Every signal restarts the line editor's one-second wait, so signals faster than once a second, such as `SIGWINCH` during a resize, hold the beat back for as long as they last; with the beat alone, looks sent during a 10 s burst every 0.3 s to 0.9 s went unanswered past the harness's 5 s wait.
The FIFO wakes the line editor during such a burst too, so each look and command is answered within the wait, and only the counter waits for the burst to end (`tests/281-guest-pane-traps.test.ts`).
Each transition samples the app, the zmx daemon, the pane shell, the zmx client and the counter, asks the trap, ends the app by a handled quit (`NSRunningApplication.terminate`) or by `SIGKILL` of the recorded PID, replaces the bundle with `ditto`, launches it by path and waits for a client.
Each launch runs 40 s before the next transition, past the orphan reaper's first sweep.
The client is a process named `zmx` or `zmx-<16 hex>` whose arguments attach the session; the `/usr/bin/login` wrapper that also names the session is not a client.

A transition holds when the daemon and the shell keep their PID and start, the trap answers the same digest from the same PID before the app ends and again after the relaunch, the counter never restarts and never pauses more than 5 s, the relaunched app runs the pinned executable, and a client runs under it that was absent while no app ran.
A start is the `lstart` of `ps` in whole seconds after the run's first launch.
The executable digest is of the file at the app's path while the sampled PID runs from that path, and the bundle is replaced only while no YEN process runs.
The negative control `sv-killed` ends the recorded daemon before the relaunch and must fail by the daemon, shell, trap and counter facts.
`39 --check` also fails on a record of another release or candidate than the pins in `rebuild/captures/reference-artifact-files.jsonl` and the signed copy, an app that did not end by the planned method, a daemon ended outside the plan, samples out of order, a launch with no restore decision, a record that is not an executed run, a missing fact, an unfinished run, a clone left behind and a private token (`tests/238-guest-session-survival.test.ts`).
A transition whose proof lacks a fact gets a finding and no rows.
The restore decision and the client wait of a record are raw observations that no offline rule recomputes.
A run needs `--forbid` with the guest host's user and host names, and the offline modes take it as an option.
The `29` probe readers skip a record by its `kind`, and `96` and `49` select records by their own fields and file names.

The four runs hold every transition: `sv-same` (1.313 to 1.313 by quit and by kill), `sv-upgrade` (to the candidate and back, by quit), `sv-upgrade-kill` (the same, by kill), and `sv-killed` fails as declared.
In its four relaunches 1.313 holds a client at the first or second one-second poll, and AppKit logs `hasPersistentStateToRestore=1` each time.
In its two launches over a live session the signed copy does the same: a client at the second poll and `hasPersistentStateToRestore=1`, after a quit and after a kill.
So the saved window state of 1.313 reaches the candidate, and the session attaches with the window and does not wait for the orphan reaper's first sweep, 30 s after launch (`PersistentSessionReaper.launchSettle`).
An ad hoc signed candidate restored no state and held a client only after 31 polls, at that sweep; it was not the same build as the signed copy, so the two sets do not isolate the signature as the cause.
The candidate attaches through the session's own `zmx` copy, not its own.
Each wait is one run per transition at a one-second poll, so these are observations of this guest and not a latency budget.

In `sv-killed` the signed copy also restores the window, and a new shell starts under the old session name, so a client is found and only the daemon, shell, trap and counter facts fail.
Two processes match the client pattern there; the sample leaves out only the daemon it knew, and the record does not say whether the second is the new session's daemon.

The candidate adds its own `zmx-<hex>` copy to `~/.local/state/yen/zmx/bin` and the `NSWindowLastPosition` key, and changes the owner record, the zmx logs and `persistentSessionReaperLastSweep`; 1.313 reattaches after the rollback with these files in place.
The key is not a difference between the apps: 1.313 and the candidate save the same position in the same number of launches of `98`, and the first launch in a clone saves none ([Config and CLI parity in the guest](#config-and-cli-parity-in-the-guest)).
`sv-same` is older than the runs of the signed copy, and its two relaunches of 1.313 save no position.

The candidate of these runs is the signed copy; no run uses a macOS grant or Sparkle.
Each run uses one window with one pane, Setup Assistant stays in front, no person sees a window and no screen content is read.

```bash
bun scripts/rebuild/39-guest-survival.ts --run sv-same --ssh <target> --work <scratch> --forbid <ssh-user>,<host>
bun scripts/rebuild/39-guest-survival.ts --run sv-upgrade --ssh <target> --work <scratch> --forbid <ssh-user>,<host> --tar <dir>/YEN-signed.tar
bun scripts/rebuild/39-guest-survival.ts
bun scripts/rebuild/39-guest-survival.ts --check
```

#### Config and CLI parity in the guest

`98-guest-cli.ts --run` installs 1.313 and then the candidate in one clone of the guest baseline, gives each the same commands, config files and preferences, and writes `rebuild/guest/cli/cli-parity.json`.
`--run --reverse` does the same with the candidate first and writes `cli-reverse.json`.
The plan is data in `lib/guest-cli.ts`: 52 commands, 22 config fixtures and 23 launches per app, and `LEFT_OUT`, which names each command that is not run and why.
`rebuild/guest/cli/fixtures/` holds the text fixtures, and its manifest holds the digest of every fixture file.

`--run --compat` runs a plan of its own (`COMPAT_PLAN`), with the release first, and writes `cli-compat.json`.
That plan has no command and one fixture, `settings-1313`, with its validate, show and launch steps.
The fixture is a config.yen in the 1.313 format: it sets every key of the Settings table that reads and writes the file (`managedConfigSettings`, the same table in 1.313 and in the candidate), and it has a theme, a keybind table, an include of a present file and one unknown key.
The include and two bindings come after the unknown key, so a reader that stops at the error loses them.
`fixtures/compat-manifest.json` holds its digests, so the parity plan and its records stay as they are (`tests/333-guest-cli-compat.test.ts`).
The default mode of `98` writes the outcome fields of `IAC-config-file-compat` from that record.
The row passes only when the record is a sound run of the compat plan and four facts hold:
- `+show-config` gives the same output on both apps and prints the font, the theme, the fixture's own binding and the value that only the include sets.
- `+validate-config` exits 1 on both apps.
- Its only error names the unknown key.
- Both launches live.

Until the record is committed, the row is pending and its notes name the run.
`--check` fails when the committed row is not what the record gives.

A command runs through `env -i` with a fixed environment, its own home and a 30 s limit, and its record holds the exit status and the size and SHA-256 of both streams.
The two apps are compared by the digest of each stream after the run's folders and the guest's home become `$HOME` and `$RUN`.
A text is kept only when it is short, is UTF-8 and holds no private token.
A config fixture goes through `+validate-config`, `+show-config` and a launch.
A launch must live 20 s, then the recorded PID gets `SIGTERM`.
The record holds the new crash records, the preference keys with value digests and the state files before and after, the config file's digest afterwards, and the app's own new files outside the roots that `39` snapshots.
Other new files are system services' and only counted, the Metal shader cache included.

In both runs every command and every fixture gives the same exit status and output from both apps, except for the theme facts below.
All 92 launches live, and none leaves a crash record.
Both apps reject the same 12 fixtures with exit 1, and 1.313 also rejects `theme = Adventure`; both accept invalid UTF-8, a NUL, a 1 MiB line and a `nan` font size with exit 0, which is 1.313's behavior and not a judgment that it is right.
The older preference keys, the value of a wrong type and the unknown key end with the same keys and values in both apps.

A cause explains a whole difference, or one item that only one app lists in a list-valued fact (the files left outside the roots, the preference keys and values, the state files and the command home's files).
A list difference stands only when each of its items has exactly one cause, so a first launch that differs by the saved position and by the icon record names both causes, and an item no cause claims stays a finding.
A cause can also state a fact of the whole record that `--check` reads in every run, whether or not the cause explains a difference there.

- `detect-file-left`: 1.313's first prompt's `yen-ide-detect` file stays in the temporary folder after 11 of 46 launches (`BDF-app.detect-file-left-at-hang-up`).
  The candidate has the fix (`tests/254-detect-file-hang-up.test.ts`), left no such file in any of its 46 launches, and one such file in any launch of either run is a finding.
- `first-launch-position`: the first launch in a clone saves no `NSWindowLastPosition`, whichever app it is, and the same launch of the second app saves one.
  Each other launch saves the same position in both apps or none in both, so each app saves it in 29 of 46 launches.
  Why the first launch saves none is not established.
- `crash-reporter-run-left`: either app's command home can keep the crash reporter's session file of one run beside that run's lock, in either run.
  Each app-executable command starts a reporter run with its own folder and lock, and the file is the session of the last start that removed the earlier run folders, so it needs earlier app-executable commands in the same home.
  In a diagnostic guest run it stays in 8 of 20 full plan passes (1.313 5 of 10, the candidate 3 of 10, in both orders) and in none of 160 single commands in a fresh home.
  Duration and load do not separate the starts that keep it, and why only part of the starts do is not established.
  Every launch of both apps, each ended with `SIGTERM`, lists such a file outside the roots (92 of 92), and none wrote a crash record, so the file marks a run the engine's reporter did not close in either app, not a difference between the apps.
  The cause claims that exact path beside its run's lock and no other file of the run folder.
  Because the file stays in about 4 of 10 homes, a pair of records in which no home or every home keeps it is expected, so the cause carries `intermittent` and `--check` does not report it as unused.

Three more causes name what the candidate does on purpose, and each holds only for the exact values that both apps must give (`tests/240-guest-cli-parity.test.ts`):
- `icon-record`: the candidate stores the Dock tile icon record `CustomYENIcon2` when its icon update runs, which is when the icon name or the build differs from the last one applied, and only after `NSWorkspace.setIcon` succeeds; 1.313 never stores it (`BDF-app.dock-tile-record-never-written`).
  The update ran in every candidate launch of both committed records, because no clone held `CustomYENIconBuild` before its launch and every launch stored it after.
  No fixture sets `macos-icon`, so the record is the JSON `null` of the official icon (`ICON_RECORD_READ`), and the cause fails when 1.313 stores the key, when a candidate launch that ran its icon update lacks it, or when the value differs.
  1.313's Dock tile plug-in decodes `null` as no icon and shows the bundle's icon, as it does with no record.
- `engine-themes`: `+list-themes` prints each bundle's own names, and `theme = Adventure`, which 1.313 does not bundle, gives its colors in the candidate, where 1.313 reports a missing file and writes `theme = YEN` at launch.
- `renamed-theme`: a launch points `theme = Ghostty Default Style Dark` at `YEN Default Style Dark`, where 1.313 writes `theme = YEN`.

The static part compares the bundled CLI, the shell integration, terminfo, the scripting definition, the intents metadata and the helper executables by the committed manifests, and cites the `CLM` or `CRB` row that already judges a file.
Twelve files differ without such a row, and each has exactly one cause in `STATIC_CAUSES`, whose fact names the change and the test that runs it.
The Dock tile plug-in's `Info.plist`, `Assets.car` and `CodeResources` and `Metadata.appintents/version.json` differ by the build toolchain alone, and the one build-toolchain cause covers them ([Build toolchain](#build-toolchain)).
`lib/ide/common.sh` and `lib/ide/workspace-identity.sh` hold the two detect fixes that landed after 1.313 (`BDF-app.first-prompt-folder-access`, `BDF-app.first-prompt-developer-tools-dialog`), and the zsh and bash integrations give the detect file a random name that only its owner can read (`detect-file-private`).
The others are the LSP initialize limit (`lsp-init-timeout`), the debugger's process ID in the launching state (`debug-start-pid`), the changed-files plan (`changed-files-scope`), the missing-python reason (`missing-python-named`), the target and source pane of `yen web` taken from the CLI's own bundle (`web-own-bundle`), and the copy's own folder for `yen update` and `yen config reset` (`copy-own-folder`).
`--check` fails on a differing file with no cause, on a cause that names a file that does not differ, and on a file that two causes name.

`98 --check` fails on each of these (`tests/240-guest-cli-parity.test.ts`):
- another release or candidate than the pins, another plan, a run in the wrong order, an unfinished run or a clone left behind;
- a planned result that is missing, or that came while the app's pinned bundle was not in place or before the guest verified every fixture file;
- a difference with no named cause, one the record does not state or states with other values than the facts, and a cause that explains none;
- a command that did not start, a launch that lived less than 20 s, and a crash, a death or a timeout the record does not state as such;
- a kept text that its digest does not name, a private token, a stale fixture folder and stale rows.

`98` without a mode writes the `GCL` rows and reads each difference's cause again from the table; it changes no observed fact.

The candidate is the signed copy; no run exercises a macOS grant, a Shortcuts grant or an Apple event.
Setup Assistant stays in front, no person sees a window and no screen content is read.
The pane's `.zshrc` points `YEN_BIN_DIR` at the checkout's CLI, as in the survival runs, so a pane does not prove the bundled CLI.
Persistent sessions and update checks are off in every launch.
AppKit keeps saved window state behind its own service, so no fixture seeds it.
Bash panes, the clipboard, AppleScript and Shortcuts at run time, and the `ide` commands that need a project or a pane are not covered.

```bash
bun scripts/rebuild/98-guest-cli.ts --fixtures
bun scripts/rebuild/98-guest-cli.ts --run --ssh <target> --work <scratch> --forbid <ssh-user>,<host> --tar <dir>/YEN-signed.tar
bun scripts/rebuild/98-guest-cli.ts --run --reverse --ssh <target> --work <scratch> --forbid <ssh-user>,<host> --tar <dir>/YEN-signed.tar
bun scripts/rebuild/98-guest-cli.ts
bun scripts/rebuild/98-guest-cli.ts --check
```

#### Session contracts and faults in the guest

`99-guest-sessions.ts --run <name>` runs one plan of `lib/guest-sessions-plan.ts` in one clone of the guest baseline and writes `rebuild/guest/sessions/<name>.json`.
`AWAITING` maps each declared run that has no record yet to the reason; `--check` fails a listed run with no reason, a listed name the plan does not declare, and a missing record of any run not listed, and the list is empty when the slice that added the runs closes.
All 31 records are committed, and their facts are the `SCF` rows; the candidate of each run is the signed copy.
Each family has a run of 1.313, a run of the candidate and a control, and every family but the contracts also runs 1.313 with the candidate in its place:

- `contracts`: login shell, inherited environment, own session, folder, pane UUID, records, an explicit command with no session, and an intentional end.
- `relaunch`: two windows with splits across a quit; `se-upgrade` goes to the candidate and back.
- `faults`: a missing, an unreadable and a malformed client record, and a stale socket, each in its own session.
- `interrupt`: the app is killed after the first and before the last of seven sessions is back; the session of the interrupted launch's own window is the eighth.
- `limit`: eleven sessions in two windows with splits, with a sweep each 10 s and a grace of 40 s.

`se-ops-release`, `se-ops-candidate` and `se-ops-control` are the `ops` family: the operations a person does in a running app, each with one control break (`ops` in `lib/guest-sessions-plan.ts`, `opsFlow` in `lib/guest-sessions-flow.ts`).
Each run keeps one app through four launches, the first three ended by a quit and the last by `SIGKILL`; the control runs 1.313, the release and candidate runs must agree (`PAIRS`), and the ESS rows read the candidate and the control.
The first launch opens pane `a`, makes a split and a tab from it through the app's actions, opens four more panes, undoes the close of `u` within the 5 s undo window, closes `k` and waits past the window and a sweep at the 10 s interval, and closes `q` just before the quit.
While no app runs the run kills the daemon of `d`; the second launch opens `p`, turns persistent sessions off and makes a tab `n` from it.
The third launch keeps sessions off with the reaper at 5 s and an orphan `o` that another copy owns, and the last launch turns sessions on in a home whose socket path passes 103 bytes and opens pane `l`.
The facts are `own-session` (the split and the tab each have a session of their own), `undo-keeps`, `close-ends` (the session ends and a sweep removes its records), `quit-ends` (`q` ends at the quit and gets no window back), `fresh-shell` (`d` gets a new shell in its folder), `owner-rewritten` (the owner record names each launch's process), `new-tab-ephemeral`, the survival facts and the client of `p` in the third launch, `reaper-off` (no sweep runs and the orphan outlives three intervals) and `long-path-ephemeral` (pane `l` runs with no session and no socket).
The control breaks each fact once (`CONTROL_FAILS.ops`): it makes the split and the tab with sessions off, undoes after 8 s, closes neither `k` nor `q`, leaves `d` alive, locks the owner record of `a`, opens `p` with sessions off and turns them on for the tab and the reaper, and uses a home whose socket path fits.

`se-upgrade-killone` is the `relaunch` plan of `se-upgrade` with one relaunch, to the candidate by a quit, and the daemon of pane `a` ended while no app runs (`killed` in the plan).
The restore gives that pane a new session under the same UUID, so the run asks the old shell nothing after the relaunch and finds the pane's fresh shell in its folder instead.
The killed session's daemon, shell, trap and counter facts must fail, and its row names the cause `killed-before-relaunch`; a survival fact of it that holds is a finding, because the check then cannot tell it from the session the restore built.
Its `fresh-shell` fact needs a new shell in `work/a` under the pane's UUID with a daemon and a socket, and every fact of the other three panes and the layout must hold.

`se-cli-loopback` and its control are the `loopback` family: no pane and no launch, only the installed candidate's bundled `yen` and `zmx`.
The run writes the loopback script and its probe into the clone and runs the script with `YEN_LOOPBACK_CLI` and `YEN_LOOPBACK_ZMX` set to those two files (`09-quality.md` → Loopback SSH Peer), so the sshd is the guest user's own on 127.0.0.1, with no `sudo` and no Remote Login.
Each `PASS` or `FAIL` line of a planned check comes back with its actual and expected value, and `LOOPBACK_FACTS` fixes the value each check must give: the five failure classes, the user's ssh config cases and their two controls, the listing, the reattach after both cuts with the first listing's start time, and an attach to a missing session that exits 14 and leaves no socket.
A second step starts a session with each app's own `zmx` in a home of its own, writes its build record as the app does, kills its daemon, and lists it with that app's CLI under a 10 s limit: `stale-not-live` needs neither listing to show it live, and `stale-parity` needs the same exit status, the same listing with the UUID and start time replaced, and the same socket left behind.
The control (`--control`) gives the unknown host the trusted key, the jump case the refusing jump host, starts no session before the listing, starts one under the id the attach asks for, and keeps the candidate's stale daemon alive, so every loopback fact must fail.

`se-reaper-restart` and its control are the `reaper` family: the candidate with the reaper interval and grace at 20 s and 60 s, which scale the row's 5 s and 20 s, because at 5 s the control's quit would have to end within about 4 s of the last watch, below the overhead of one ssh step.
Two orphans start with zmx while no app runs: `o` has no owner record, and `x` has one that names another copy.
The first launch is watched past its first sweep, the app quits for 45 s, so the relaunch's first sweep comes more than three intervals after the last one, and the relaunch is watched for 140 s.
`restarted` needs `o` alive through the first launch and ended a grace after the relaunch's first sweep, within two intervals and the timer's tolerance; `long-quit` needs the planned quit; `not-adopted` needs `x` alive with no client.
The control quits for 5 s, so observation goes on and `o` ends sooner, and gives `x` this copy's owner record (`own-owner`), so the first sweep reopens it; all three facts must fail.

`se-zmx-build` and its control are the `build` family: two panes under 1.313, an app kill, then the candidate installed over 1.313.
With no app running, the candidate's CLI lists session `a`, attaches to it in a terminal that `script` gives, and ends it; bash traces the kill, so the trace names the zmx it ran.
`listed` needs a detached row; `attached` and `killed` need the attached client and the kill to run the copy `a`'s record names.
A copy no record names (`unnamed-copy`) is planted beside the sessions' copy, and the relaunch is watched past two sweeps before `bin/` is read.
`copy-kept` needs the copy of `a` and `k` still there under a name that is not the candidate's own, and `unnamed-deleted` needs the planted copy gone.
The control removes that copy (`missing-copy`), so the listing cannot reach `a` and the CLI falls back to the bundled zmx, and names the planted copy in `k`'s record (`named-copy`), so the reaper keeps it; all five facts must fail.

`se-cli-contracts` and its control are the `cli` family: no pane and no launch, the installed candidate's `bin/yen` and shell integration run from a synthetic home with `NODE_ENV=test`, stand-ins on PATH, and `/usr/bin/defaults` for the reset check (`lib/guest-sessions-cli.ts`).
Each fact is one pending ECA row of `rebuild/rows/entry-shell-cli.jsonl`, and `CLI_FACTS` lists the checks it reads and the value each must give, quoted from the row or the reference test it cites (tests/258, 51 and 150).
The facts are `init-zsh`, `init-bash`, `init-fish`, `init-wrapper-set`, `wrapper-browse`, `wrapper-btop`, `wrapper-fastfetch`, `wrapper-yengit`, `btop-fastfetch-run`, `macos-floor`, `bios-logo`, `bios-logo-passthrough`, `yengit-launch`, `browse-without-integration`, `unknown-command`, `help-per-command`, `help-and-usage`, `usage-report`, `web-fail-closed`, `privacy-ssh-options`, `privacy-remote-password`, `privacy-listing-digest`, `session-dir-modes`, `config-guidance`, `config-reset`, `suggest-hidden-builtin`, `suggest-list-baseline`, `pane-cwd` and `pane-clear-and-usage`.
The bios and lazygit checks run the candidate's `lib` and `commands` from a copy (`YEN_LIB`) whose `bin` holds recording stand-ins, as tests/258 does; `browse` runs from the installed app.
The help listing must name each public command of the Terminal Commands table of `_docs/12-commands.md`; the usage checks read the synthetic report of tests/258, dated by the guest's clock.
The web checks run with no YEN process under a listener of the web command's notification, which a sentinel it hears proves live; a desk run gives the listener a name no app hears.
The privacy facts send every `--host` call to an ssh stand-in (`YEN_SSH_BIN`), so nothing connects and no host key is touched: the fixed options of tests/176, a peer that offers only a password (the listing exits 16 without a prompt, the attach lets ssh read the answer, and no file in the home holds it), and the bundle's listing helper refusing a digest-named zmx copy changed after naming.
The `session-dir-modes` fact gives a synthetic session a record naming a digest-named zmx stand-in that writes the `ZMX_DIR_MODE` it was given; the CLI's list, attach and kill each run it, and each must pass `0700`.
Each wrapper passes its own name to the CLI, as 1.313 does, and the CLI routes the alias: the wrapper facts read the stand-in's calls, and the real CLI's trace or the lazygit stand-in for the route.
A stand-in `yen` records each call in one write, because the bash integration starts its own `yen ide detect` beside a wrapper's call; bash traces the system tools, so the trace names the binary `exec` ran.
The control changes one input of each check (`CONTROL_FAILS.cli`), so every fact must fail.
`lib/guest-sessions-eca.ts` is the judge table of the 25 ECA rows of the other facts, and `lib/guest-sessions-epv.ts` of the three EPV rows of the privacy facts (`CLI_PRIVACY_ROWS`); `99-guest-sessions.ts` writes both with the ESS rows.
The `session-dir-modes` fact judges half of `EPV-session-dir-modes` (`CLI_JOINT_ROWS`), which `106-guest-session-dir.ts` writes.
Each row passes only when its fact holds and both records stand; a failing fact keeps the row pending and goes to the lead.

`se-names-probe` is the `names` family, a probe that judges no fact: it records what a pane can read of the app's windows.
It has four states, each one launch with persistent sessions off and no window restore: the candidate with a normal config, the candidate with the bad line `no-such-key = 1`, 1.313 with that line, and 1.313 with the line removed.
Both apps reject that line as an unknown field (`rebuild/guest/cli/fixtures/unknown-key`), so each shows its Configuration Errors window.
The line is added and removed only while no app runs, and each step reports how many copies of it the config holds.
Each state's pane reads the names twice: the app's dictionary through `names-ae.applescript`, and the window server's list for the recorded app PID through `names-wl.applescript`, which runs `names.js` (`CGWindowListCopyWindowInfo`) with no Apple event.
The list gives each window's level, whether it is on screen, its size, and a title only where macOS lets the pane's app see it; `CGPreflightScreenCaptureAccess` and `AXIsProcessTrusted` only report the pane's grants and ask no one.
A refused, timed-out or failed Apple event is kept as the reading's status (`refused`, `timeout`, `error-<n>`), never as a stop, and a title that could hold a home folder is kept only as its length.
`se-rollback-names` and its control are the `rollback` family: the `se-upgrade` plan, 1.313 then the candidate then 1.313 by a quit, with the names read from each relaunch's probe pane before it exits.
Its one fact, `no-config-errors` at `t2`, needs a window list that was read and no Configuration Errors window by its title in either list or by an on-screen window of the app at the pop-up menu level (101), which `ConfigurationErrorsController` sets.
The control adds the bad line before the rollback's launch, so that window must show and the fact must fail.
The probe shows which of those three signs a pane sees: no title in either list, and an on-screen window at level 101 in both apps only while the bad line is in the config.
So the level judges `ESS-rollback-after-candidate-state`, with `se-upgrade`, its relaunch control and both rollback runs.

`104-guest-pane-contracts.ts` runs `pc-candidate` and its control `pc-control` for the ECA rows that need a pane of a running app, modeled on `102-guest-runtime-capture.ts`: one clone, a pushed verify copy, persistent sessions off, three launches that differ only in `shell-integration-features`, a fourth privacy launch, and a fifth resources launch (`lib/guest-pane-contracts.ts`).
Each pane opens through LaunchServices in its own folder, and its `.zshrc` feeds the folder's lines to the line editor from `zle-line-init`, so each line runs as a typed command with a real prompt between lines; no key, mouse or clipboard event is sent.
It judges the 9 pane rows, version, pane-hook and resources-missing: the version comes from the copy's Info.plist, and the hook's directory must be `/tmp` or `/private/tmp`, which a listener reads from the posted report.
The version fact compares the first line that `yen version`, `--version` and `-v` each print with `yen <version>`, because the CLI prints three more lines; the control's version is `0.0.0`.
The ide pane reads `YEN_PROJECT_ROOT` inside `proj` and in `none`, a folder with no project in or under it, where the CLI names the folder itself; the control turns context off before its first `cd`.
The resources launch exists because the bundled `.zshenv` sources the welcome before the user's `.zshenv`: its config `env` entries, which the engine applies after its own variables, set `YEN_RESOURCES_DIR` to the synthetic copy and put the other copy first on `PATH`, and the control omits the `YEN_RESOURCES_DIR` entry, so the bundle's welcome runs.
The exit pane exits while the stand-in CLI's detect still waits on a mark that only that pane writes; the end step counts the stand-in's detects left, ends each by its pid, and the control removes the two cleanup hooks before it exits.
Before the first launch, the copy's `bin/yen` runs alone from a new folder with no `YEN_LIB` and a home without an Applications folder; the step also checks that this clone has no `/Applications/YEN.app`, because the pane run never installs one.
The privacy launch turns Show Token Usage on with a synthetic Claude Code record, samples the copy's internet sockets with `lsof` while it waits for the token report, and reads the report's total, its modes and whether it holds the record's text; that fact judges `EPV-token-sources`.
Its clip pane asks for the clipboard by OSC 52 with `clipboard-read = deny`, and the fact is that no reply carries clipboard data; the allow control puts the run's own fixture on the clipboard with `pbcopy`, so it proves a reply can be seen. That fact has no row, and the `ask` case waits for a person.
The generator writes those 12 ECA rows and the EPV row through its own table (`PANE_JUDGES`) and leaves every other row alone.
tests/304 runs the same checks against the checkout's CLI in the app's folder shape, where the contract holds every fact and the control fails every fact.

`117-theme-set.ts` judges the 1,226 adopted `GFB-theme.*` rows, and `22` writes that outcome into each row (`lib/theme-set.ts`); the REC theme rows are judged in Baseline judges.
The offline half reads committed records only: the signed candidate's manifest must hold each row's theme under its shipped name, decomposed, with the digest of the upstream file at the engine pin, which `yen-app/engine-share.json` must also declare.
`116-upstream-themes.ts` writes those upstream digests to `rebuild/upstream-themes.json` from the engine mirror's pinned theme package, and its `--check` fails without the mirror.
The one row whose name the bundle lacks is `Ghostty Default Style Dark`, which ships as `YEN Default Style Dark` with Ghostty's bytes (`_docs/02-design-system.md` → Bundling).
The live half is one guest launch of a pushed verify copy, modeled on `104-guest-pane-contracts.ts` (`lib/guest-themes.ts`).
`th-app` records the engine's own `+list-themes --plain`, which must name exactly the bundled themes.
In the pane, one program writes `theme = <name>` for every bundled theme, runs `yen reload`, waits for a sentinel palette entry, and compares the OSC 10, 11 and 4 replies for 0 to 15 with the shipped file.
A name with a colon goes on both sides of a `light:,dark:` pair, because the engine reads a colon as a pair.
`th-candidate` sweeps every theme and checks the renamed theme, a pair, an unbundled name and a user theme; `th-control` swaps the pair, names an unbundled theme, and plants user themes with one changed byte, so each control fact must fail for its own reason.
A row passes only when its offline fact and its live fact hold and both records stand; otherwise it stays pending with the reason, and no run has a record yet.

`lib/guest-sessions-ess.ts` is the judge table of the ESS rows that the runtime captures do not judge.
Each row names the runs and facts that judge it, with the control of each family, or what it waits for: a person, the tools base, the second Mac, another signed identity, the candidate build that carries 2.000, or a guest run that is not coded.
Writing the rows (`99-guest-sessions.ts` without `--check`) gives each named ESS row its status, evidence and notes.
A row passes only when every named fact holds and every named record stands; otherwise it stays pending with the reason, and a failing fact keeps it pending, because a fail goes to the lead before it reaches a row file.
A row that waits names the half a run observes, and its notes say how that half stands.
`--check` fails when the ESS rows differ from what the table gives.

Each pane shell keeps the nonce, counter and `SIGUSR1` answer of the survival runs, and `SIGUSR2` asks it to run one command of a fixed list inside it.
Panes open through LaunchServices with a folder, and splits, the pane list and the window names come from `osascript` in a pane of the running app, so no key, mouse or clipboard event is sent and no privacy setting changes.
The `faults`, `interrupt` and `limit` runs set `window-save-state = never`, so only the orphan reaper brings sessions back.
The scrollback and wrapped rows are digests of a known text that the zmx daemon holds, compared with that text at the pane's width; no screen content is read.
XTVERSION is asked by a full-screen program in the old session, and both apps give the same reply, so the reply does not tell which app answered.

Every fact of the nine runs that hold the candidate holds, and every fact of 1.313's five runs holds but one:
- `contracts`: a pane with an explicit command runs in the session that the launch planted in 1.313's environment and outlives the app (`inherited-marker`); the candidate keeps the contract.
- `relaunch`: both apps restore the two windows with their splits, and all four sessions have a client within 2.1 s of the launch; `se-upgrade` does the same within 5.1 s in both directions, with the scrollback, the wrapped rows and the XTVERSION reply.
- `faults`: the session with a missing client record reattaches at once, those with an unreadable or a malformed record live on detached and reattach after the record is put back, and the stale socket is cleared.
  In the upgrade run, the candidate reaches the session with no record through its own `zmx` and the others through the copy that their record names; a run with two protocol versions does not exist.

Old and new zmx protocol versions are closed by a decision made under the operator's delegation, not by a run.
1.313 and the candidate ship the same zmx, v1.0.2 (`04-security.md` → `zmx_version`).
v1.0.1 shipped only in 1.274 to 1.292, below the supported upgrade floor that [Upgrade from 1.313](#upgrade-from-1313) defines: an upgrade accepts the state, config and live sessions of 1.313 and every later release, and nothing older.
So no supported upgrade source holds a session of the older protocol, and no older DMG is pinned for a run.
- `interrupt`: a launch killed with one of seven sessions back loses none, and the next launch brings all seven back.
- `limit`: the first sweep reopens the eight sessions with the lowest UUIDs, and the three past the limit wait for the grace and then end.

An earlier `limit` run of the candidate broke one fact: the counter of pane `s10` wrote one number three times within 0.03 s of its last look's `SIGUSR1`, and the cause `counter-tick-at-look` named that run's pane fragment, which wrote in its traps and did the same once in 1,983 signals in plain zsh with no app.
The signal-safe fragment replaced it, the renewed run held every fact, and the cause was retired.

Each family is one run per app, so the times are observations and not a budget.
No run has a crash record or a privacy prompt.

The expected values come from [Persistent sessions](01-architecture.md) or from 1.313, never from the candidate.
The reaper brings sessions back in the order of their random UUIDs, so the interrupted runs compare the sessions by that order and not by label: in each of the four runs the lowest UUID comes back first.
A control breaks each fact of its family on purpose, and each must fail.
`CAUSES` in `lib/guest-sessions-plan.ts` names one result of 1.313 that breaks the contract: a pane with an explicit command runs in the session that the launch planted in the app's environment and outlives the app; the candidate must keep that fact.
`99 --check` replays each plan's steps, judges the facts again from the observations and fails on each of these (`tests/241-guest-session-cases.test.ts`):

- a run with no record, an unfinished run, a clone left behind, another plan or another app than the pins;
- a look, watch or command that is missing, or that was taken beside another bundle or process than the plan's;
- a command that never started, a watch shorter than declared, or a privacy prompt;
- a failing fact, a lost app, a crash record or a difference between the apps that no cause states with its values, and a cause that states none;
- a control fact that holds, a private token, and rows that differ from the records.

The tests judge records of a model that keeps the contract (`tests/fixtures/session-case-sim.ts`), which is evidence for the rules and not for an app.
Remote attach, password detection and undo-close are outside these runs.

```bash
bun scripts/rebuild/99-guest-sessions.ts --run se-contracts-release --ssh <target> --work <scratch> --forbid <ssh-user>,<host>
bun scripts/rebuild/99-guest-sessions.ts --run se-upgrade --ssh <target> --work <scratch> --forbid <ssh-user>,<host> --tar <dir>/YEN-signed.tar
bun scripts/rebuild/99-guest-sessions.ts
bun scripts/rebuild/99-guest-sessions.ts --check
```

#### Reference tests in the guest

A row leaves the tools base only when its reference test runs in the guest against the installed signed candidate's own files, with a pushed `bun` and no developer tool.
A run of the reference tests on host product files is not candidate evidence.
`119-guest-tests.ts` runs 8 CLI reference test files that way, `gt-candidate` and its control `gt-control`, each in its own clone (`lib/guest-tests.ts`).
The files are tests/172, 176, 177, 180, 182, 183, 184 and 258; none of them, their imports or the CLI paths they run uses python3, git, a compiler, the network or a folder outside a temporary one.
The run pushes the `bun` the generator runs under, the test files and their support files from HEAD, the product map and a manifest of every pushed file's digest.
The guest checks the archive and the manifest by digest, each file against the manifest, and that no file is unlisted.
The candidate is the signed tar that the session runs stage, unpacked in the run folder and never launched.
The tests read product files by repository path, so the run copies each product file of the bundle to its path in a tree: `yen-cli/` from `Contents/Resources/`, the notices, the menu mark and `version.json`.
Before the tests, the run proves that no developer folder exists, that `DEVELOPER_DIR` is unset, and that neither the install window nor its in-progress file is present; a sampler reads the process table once a second during the tests, and the after step reads it again.
Each file runs alone under `bun test` with a JUnit report and a 300 s limit, with `HOME` and `TMPDIR` in the run folder and the pushed `bun` first on `PATH`.
The record holds each product file's digest, the digest of the product files each test file reads as it stood after that file ran, and each test's name and result.
The contract stands only when those digests equal the candidate manifest in `rebuild/build/candidate/root.json`.
The control removes `-o ForwardX11=no` from `lib/sessions-remote.sh` in a copy of the staged bundle; it stands only when its product differs in that file alone and the two fixed-option tests of tests/176 fail.
A control whose tests all pass is a finding of `--check`.
The generator writes 11 rows through its table (`GT_JUDGES`) and leaves every other row alone: ESS-attach-exit-status, ESS-reconnecting-mark-cli, ESS-remote-attach-failure-under-login, ESS-remote-command-fixed-text, ESS-remote-kill-stays-local, ESS-remote-reconnect-backoff, ESS-remote-signals-clean-up, ESS-remote-status-in-band, ESS-retry-unreachable-flag, ESS-tailscale-check-approval and ECA-web-removal-boundary.
Each row names its test files, and passes only when every test of them passed in `gt-candidate` and both records stand.
The other tools-base rows keep that wait: tests/165 and tests/181 run python3, tests/47 needs curl and an OpenSSL with `-rawin`, and the native suites need `xcodebuild`.
The IDE, agents and review-workspace rows get no guest check, because 2.000 ships without those features.
ESS-remote-exit-1, -2, -13 and -17 also name the app's mapping, which only native tests check; the local halves of ESS-cli-kill-local and ESS-cli-porcelain are in tests/165; and tests/179 does not attach, which ESS-inherited-zmx-session-dropped asks for.
No run has a record yet.

```bash
bun scripts/rebuild/119-guest-tests.ts --run gt-candidate --ssh <target> --work <scratch> --forbid <ssh-user>,<host> --tar <dir>/YEN-signed.tar
bun scripts/rebuild/119-guest-tests.ts --run gt-control --ssh <target> --work <scratch> --forbid <ssh-user>,<host> --tar <dir>/YEN-signed.tar
bun scripts/rebuild/119-guest-tests.ts
bun scripts/rebuild/119-guest-tests.ts --check
```

#### Privacy and reliability in the guest

`12-guest-privacy.ts --run` installs 1.313 and then the candidate in one clone of the guest baseline, takes each through the same launches, restarts and host-key cases, and writes `rebuild/guest/privacy/privacy.json`.
`--run --reverse` does the same with the candidate first and writes `privacy-reverse.json`.
The plan is data in `lib/guest-privacy.ts`, and `LEFT_OPEN` there names each clause of the Phase 5 box that a run cannot exercise and why.

Both orders are committed.
`privacy.json` installs 1.313 first, and `privacy-reverse.json` installs the candidate first.
`12 --check` reports `records=2 launches=12 cycles=80 ssh=20 breaks=0 differences=36 rows=44 stale=0 findings=0`.
Every watched launch lives 60 s.
Its samples record no listener, no remote end and no new crash record, and each launch leaves the one zmx daemon and its shell.
The offline probe works before the route is removed and after it returns, and it fails while the route is gone.
All 80 restarts live, none leaves a process behind and none adds a crash record.
A trusted host lists with exit 0, an unknown host exits 11 and a changed host exits 15.
`known_hosts` stays unchanged in both apps.
No file in the sessions snapshot is readable by another user.
The 36 differences are the detect file's name (`detect-file-private`) and a detect file left after a restart (`detect-file-left`).
Both runs show each cause, and no other cause appears.
The `GPV` rows are `rebuild/rows/guest-privacy.jsonl`.

`105-guest-telemetry-watch.ts` watches a pushed verify copy for the hour that `EPV-no-account-no-telemetry` asks for, in its own clone, so it can run unattended (`lib/guest-telemetry-watch.ts`).
One pane types a shell line every 5 s through the pane run's feeder, and the privacy tracker follows the copy in one-minute chunks.
After each chunk the watch prints a reading with the guest clock: listeners, remote ends of a class the privacy run does not allow, whether the copy lives, and the sample count.
The hour fails when the watch is shorter than 3,600 s or two readings are more than 90 s apart; the control is a 5-minute watch, which stands only when it fails the hour by its length.
`EPV-no-account-no-telemetry` passes only when both facts hold in `tw-candidate` and both records stand.
The same hour judges `EPV-discovery-on-request`.
The only process start of the Tailscale CLI is `TailscaleDiscovery.status`, through `RemoteHostsStore` refreshes: a Hosts surface that appears, its 30-second timer, and an explicit refresh.
The bundled CLI never runs Tailscale, and a restored remote pane runs only ssh.
The launch passes `YEN_TAILSCALE_BIN` with `open --env`, as the `99` launches pass theirs, so `TailscaleDiscovery.cliPath` takes a stand-in in the run folder before `candidatePaths`; each candidate path lies in a system folder that the guest user may not write without `sudo`.
The stand-in logs each run with its arguments and its parent and reports a running Tailscale with no peers.
The pane's first line records whether the copy's environment carries the stand-in; the control's pane then runs it once, as the copy would.
After the copy ends, `no-discovery` holds when the stand-in reached the copy and ran 0 times.
A record without a count or without the stand-in does not stand, and neither does a control whose stand-in counted no run.
The row waits for a person: the control proves that the stand-in counts and that the variable reached the copy, not that the copy's own discovery reaches it, and no run opens Hosts.
Opening Hosts once in a copy launched this way closes both, when the count rises by one per refresh with the copy as parent.

`106-guest-session-dir.ts` runs `sd-candidate` and its control `sd-control` in their own clones with a pushed verify copy (`lib/guest-session-dir.ts`).
Before the launch, the run plants the fixture of `EPV-session-dir-private` in `~/.local/state/yen/zmx`: the folder 0755, `logs/` 0775, a `bin/` that links to a folder 0755, and one file in each.
The candidate starts with persistent sessions on, so its pane runs under zmx; the pane's `.zshrc` writes the `ZMX_DIR_MODE` its shell inherited and its pid, then a marker 20 s later.
The facts are `repaired` (the folder and `logs/` lose group and other access), `link-skipped` (`bin/` stays a link and its target keeps its mode), `nothing-added`, `session-kept` (the shell runs under zmx and still lives) and `app-modes` (the session has `ZMX_DIR_MODE=0700` and no socket has a group or other write bit).
The control runs with sessions off, and stands only when it reads the planted modes unchanged with no session.
`EPV-session-dir-private` waits for a person, because its foreign-owned file takes root or a second account; the run judges its other clauses.
`EPV-session-dir-modes` takes the CLI half from `se-cli-contracts` and the app half from `sd-candidate`, and stays pending while either record is absent or the two name different candidates.
All four records are committed and name the candidate `89092a06`, and the row passes.

What each app may open on the network, read from source (`source-inspected`; paths are under `yen-terminal/overlays/macos/Sources/` unless they name another folder):

| When | Remote end | Where |
|------|------------|-------|
| By default | The update feed on `yen.chat`, after Sparkle's permission question or with `auto-update` set | `UpdateDelegate.feedURLString`, `AppDelegate.applicationDidFinishLaunching` |
| Token menu | `api2.cursor.sh` with the user's key; Claude's own program for its plan limits | `TokenPlanConnection.swift`, `TokenClaudeUsage.candidatePaths` |
| Moving wallpaper | `yen.chat/videos/` for the demo, the pinned downloader from GitHub, then the video's site | `DemoWallpapers.swift`, `YTDLPInstaller.swift`, `YouTubeDownloader.swift` |
| Browser preview | The page the user opens | `WebPreviewRepresentable.swift` |
| Remote sessions | The user's other Macs through `/usr/bin/ssh`, and the local Tailscale program | `yen-cli/lib/sessions-remote.sh`, `TailscalePeers.swift` |
| Dictation | Apple's asset and recognition services | `SpeechAnalyzerRecognizer.swift`, `DictationRecognizer.swift` |
| `yen update` | `version.json` and its signature on `yen.chat` | `yen-cli/commands/core/update` |

The engine's crash reporter writes reports to disk and has no network transport (`yen-terminal/ghostty/src/crash/sentry.zig`, `Transport`).
No tracked Swift file creates a listener; the `ide` helpers listen only on Unix sockets (`yen-cli/lib/ide/lsp.sh`, `debug-session-helper.py`).

A watched launch lives 60 s.
Every 0.2 s a tracker in the guest follows the recorded app PID, every process whose parent it already follows, and every process that runs from the app's bundle or session folder.
About once a second it reads their sockets with `lsof` and records each listener, each Unix socket path and the class of each remote end: Apple, the update host, loopback, a private address or other.
No address, port or host name leaves the guest.
Before each app, the same tracker must find a TCP listener, a bound UDP socket in a child process, a Unix socket and one connection to Apple that the run opens itself.

- The default launch starts with no preferences and the sessions launch with persistent sessions on.
- The offline launch runs detached in the guest after the default route is gone; the same request for Apple's connectivity page must work before, fail at both ends of the launch and work after.
- The file snapshot, taken while the sessions launch runs, records type, mode and owner class of each entry the app made, and whether another local user can open it through every folder above it; a readable file the run puts in `/private/tmp` must show as readable.
- The 20 restarts per app keep sessions off and fill the pane with output for 8 s; the recorded PID then gets `SIGTERM` or `SIGKILL` in turn, and the processes of its recorded tree that still run 5 s later are left behind.
- The host-key cases run the installed app's `yen sessions list --host` and `attach --host` against an `sshd` that the guest's user starts on loopback, with a trusted, an unknown and a changed key in `known_hosts`.

A broken rule is a listener, a remote end that is not Apple's, loopback or the update host, a crash record, a missing prompt, an end by another method, a process left behind, a stalled load, a file another user can open, or a host key taken, asked about or written.
It stands only when `KNOWN_BREAKS` names it, and never when the candidate breaks a rule that 1.313 keeps.
A launch with persistent sessions on keeps exactly one zmx daemon and its one shell; the release identity has sessions on with no preference set, so each watched launch may keep them, and a cycle, which turns sessions off, may keep nothing.
The processes at the end of a watch are compared without those that had already ended, whose names `ps` writes in parentheses.
A second zsh counts as the first prompt's detect only when the same sample shows its bash ended and nothing stayed after the app.

Both apps can leave the first prompt's detect file in a cycle (`detect-file-left`): a second hang-up can end zsh before its exit hook removes the file.
Measured without YEN, with a stand-in for `login` as the session leader and an idle prompt, 1.313's integration left 73 of 3,200 files and the candidate's 115.
The candidate left more in each of those four sets, no set alone shows a difference, and why the two differ is not established.
With the hang-up ignored during the hook, each left 10 of 600.
A later interleaved set did not repeat the difference: 1.313 left 70 of 1,600 and the candidate 60.
The source has the fix for zsh and bash, and the candidate of the guest runs does not (`tests/254-detect-file-hang-up.test.ts`).
bash still leaves the file in about 5% of closes, when the hang-up comes before its exit hook ignores it: 42 of 800 interleaved ends with the source's detect fix as well, and 37 of 800 without it.
The cause names only each app's own first detect file, only in a cycle, and at most one for each cycle so far.
A fact where the two apps differ stands only when `PRIVACY_CAUSES` names its cause.

`12 --check` also fails on each of these (`tests/242-guest-privacy.test.ts`):
- another release or candidate than the pins, another plan or order, an unfinished run, a missing result, a private token and stale rows;
- a result that came while its app's pinned bundle was not in place, or with a process of the app already running;
- a control the tracker or the snapshot did not find, too few samples, and a process of the user with no sample;
- a launch that lived less than the declared time, a load that did not run, and a command that did not start or never reached the server;
- a break or difference the record does not state with the values of its facts, and a table entry that names nothing.

The zsh and bash integrations of 1.313 ask `mktemp` for `yen-ide-detect-<pid>-<n>.XXXXXX.env`, and macOS fills only a trailing run of X, so the name is literal.
When that name is taken, `mktemp` fails and the fallback creates `yen-ide-detect-<pid>-<n>.env` with the umask's mode.
With `TMPDIR` set the folder is the user's own; without it the prefix is in the shared `/tmp`, where another user can take the name first.
The candidate's integrations end the template in its run of X and give the fallback 15 random digits, with mode 0600 in both; `tests/242` runs both shells' own function, and the cause `detect-file-private` names the difference and nothing else.

The sampler sees what is open at its samples, so a connection shorter than about a second can be missed.
`login` runs as root, and the guest's user cannot read its sockets.
Memory is recorded as a fact and supports no claim about leaks or speed.
The candidate is ad hoc signed, Setup Assistant stays in front, no person sees a window and no screen content is read.
The pane's `.zshrc` points `YEN_BIN_DIR` at the checkout's CLI, as in the parity runs; the host-key cases use the bundled CLI.
Sleep, wake, window resize, lost input, the clipboard and the opt-in features at run time are not covered.

```bash
bun scripts/rebuild/12-guest-privacy.ts --run --ssh <target> --work <scratch> --forbid <ssh-user>,<host> --tar <dir>/YEN-signed.tar
bun scripts/rebuild/12-guest-privacy.ts --run --reverse --ssh <target> --work <scratch> --forbid <ssh-user>,<host> --tar <dir>/YEN-signed.tar
bun scripts/rebuild/12-guest-privacy.ts
bun scripts/rebuild/12-guest-privacy.ts --check
```

#### Shells, AppleScript and cycles in the guest

`13-guest-automation.ts --run <name>` puts one app into one clone of the guest baseline, runs a fixed list of steps (`STEPS` in `lib/guest-auto.ts`) and writes `rebuild/guest/automation/<record>.json`.
1.313 and the candidate get the same list, in two families of runs.
Each shell run has three records, `<name>-1` to `<name>-3` from `--repeat <n>`, and each AppleScript run has one record named as the run (`RECORDS` in `lib/guest-auto.ts`).
`13 --check` fails until each of the 8 records exists, and on a record that is not declared or holds another run.

All 8 records are committed, and the `GAU` row set holds one row per record and fact (`executed`):

- `au-script-release` holds 34 of 36 facts: `undo.answer.late` and `undo.layout` fail, and their causes name them.
- `au-script-candidate` holds 35 of 36: `saved.restored` reads `changed`, and the cause `launch-window-first-tab` names it.
- The four candidate records pin the signed build of `89092a06`.
  The four release records pin 1.313 and carry no candidate identity.
  Each app has three shell runs and one script run.
- In the renewed shell records a count before or after the cycles can hold a closed pane's terminal beside one set per pane.
  It stands as one set per pane when the settled count names each kept terminal as a closed pane's, held by the app process and used by none, and the last four looks hold the same terminals in use and differ only by terminals of panes that had closed by then (`judgedValues` in `lib/guest-auto-check.ts`); a kept terminal of an open pane, or one with a user, is a finding, and the count in the middle of the cycles takes no such terminal.
- A quit after the cycles that times out stands only in a 1.313 run, and the cause `unbounded-zmx-queue` names it: 1.313's zmx lets each output queue grow without a limit while App Nap slows the app, until the guest's memory compressor takes a whole CPU.
  The candidate bounds the queues (1aeb122c), so its quit after the cycles that times out is a finding.
- Each renewed shell record kept every session across its restarts (`restarts.kept`).

A pane whose folder has a job runs it in the foreground at its first prompt, so a program gets the pane's terminal and no key, mouse or clipboard event is sent.

The `au-shell` runs send no Apple event:

- Shells: a bare `/bin/bash`, one that sources the bundled integration, one that evaluates `yen init bash`, an external zsh with `yen init zsh`, and the default zsh; each says which wrappers, hooks and tools it has, and the app's CLI says which folder the session reported. The bundled tools print their version with the same stand-ins first on `PATH`, because lazygit starts git.
- `yen ide` in a project: 15 commands of the bundled CLI that need no developer tool in the candidate, with `python3`, `git` and `swift` replaced by programs that fail as the system's shims do, and `yen pane cwd --dry-run` inside and outside a pane.
- Window size: a program asks for 12 sizes with `CSI 8 t` while `vt-window-resize-allowed` is on, and for two while it has its default.
- Remote attach: a pane runs `yen sessions attach --host` against the loopback server of the privacy runs, the session's shell answers with a digest that only it has, and the connection is cut five times; a second session ends during its cut.
- Cycles: 20 panes opened and ended, with a count before them, after ten and after all, and six restarts by quit and by `SIGKILL` with persistent sessions on, while another pane prints without a pause.

`YEN_REMOTE_APP` names a second copy of the app under test, outside `/Applications`.
The run removes the served session's client record, so the peer's CLI attaches with the zmx of its own bundle, and the record holds whether that process runs from the peer copy, from the installed app or from the session folder, with its digest.

The `au-script` runs send Apple events from a pane of the app under test:

- Every command of the dictionary once, by its event code; `send key` and the mouse commands are sent only in forms the app refuses before it makes an event.
- 2,000 numbered lines through `input text` to a program that reads them, while another pane prints.
- An undo when none is due, a split, a tab and a window closed and undone within the 5 s of `undo-timeout`, a split with two undos after that time, and a split closed just before the app's own `quit` command.
- The windows, tabs, splits, tab name and selected tab after that quit and a relaunch, and after a relaunch with `window-save-state = never`.
- The same event script with `macos-applescript = false`.

macOS lets a pane of 1.313 script its own app with no grant, because both sides have the same team identifier: the privacy daemon logs `Policy allows by virtue of matching team id`.
The candidate of both families is the [signed copy](#signed-copy), so the same rule holds for it, and the runner refuses any other archive.
The guest compares the installed app's team identifier with that of the release it downloaded, and the record says only whether they are equal.
A run whose first event does not get through stops and writes no record.
It also stops at a job that gives no result or cannot open a pane, and names the step, the job's last lines and its last error; a step that ends early names the command.

The record names each program that asked macOS for the developer tools, with its parent: the app by its PID, another program by its own log, or `unknown`.
The panes turn off the first prompt's project detection (`YEN_IDE_AUTO_CONTEXT=0`), so these runs say nothing about a dialog from the first prompt; the [guest probes](#reference-runs-in-the-guest) do.
The splits of the `au-script` runs do exercise the window's own git client.
Only 1.313 may have such a request, and only when `CAUSES` names it; any request in a run of the candidate fails.

`valuesOf` in `lib/guest-auto-check.ts` turns the markers into values with no PID, UUID or time, and `13` without a mode reads them again from the recorded markers.
A late undo is judged by what it does, that the pane stays closed and its session ends, and its answer is a fact of its own.
Before the cycles, after ten and after all of them the app must hold one terminal, one `login`, one socket, one daemon and one client for each open pane.
The app keeps a closed pane until its undo time ends, so each count starts 12 s after the last close and looks 13 times, 5 s apart; the last four looks must show the same terminals, and a count that never settles fails.
The record has the terminals at each look and after each cycle by device number, and the terminal, the session and the times of each pane the cycles opened; `au-panes` records the terminal and the session of the panes that were open before.
For a terminal that no child of the app runs on, it names the pane it belonged to, the user's processes that hold it and the processes on its other end; it cannot name the object inside the app that keeps it.
`13 --check` prints `KEPT|<record>|before=<n> middle=<n> after=<n>` for each shell record: the terminals kept in each settled count, or `never` for a count that did not settle.
`CAUSES` names six causes.
Five describe defects of 1.313 that the candidate fixes.

- The detect, which `workflow list` also runs, starts python3 for the workspace identity and asks for the developer tools when they are missing (`BDF-app.first-prompt-developer-tools-dialog`).
- An undone window comes back as a tab without its name (`BDF-app.undone-window-joins-tabs`).
- Undo answers true with nothing to undo (`BDF-app.undo-answers-with-none-due`).
- With `macos-applescript = false` the app ignores a request to quit from another program (`BDF-app.quit-request-without-applescript`).
- A missed quit after the pane cycles can follow an unbounded output queue in 1.313 under App Nap (`unbounded-zmx-queue`).
  The candidate limits the queues of attached terminal clients.
  A missed candidate quit fails the check.
  In three sampled 1.313 runs the printing pane's zmx pair reached 0.47, 2.01 and 3.05 GB, and the quit timed out in the two largest; the candidate's pair stays near 14 MB.

The terminal count has a separate rule.
Both apps can hold a closed pane's terminal with no other process using it (`BDF-app.kept-latest-pane`).
A missed quit also occurred without a held terminal.
Test the combination of a held terminal, App Nap and continuous output separately from the judged shell runs.
Check the terminal and priority at the quit request and require the printing pane's counter to advance across it.
Four such quits of the earlier signed candidate of `b195df3a` ended within 2.39 s, and none came near the 30 s limit.
A diagnostic result does not change the rules for the judged runs.
The sixth cause accounts for a difference in the saved window layout.

- Both apps bring back the window of the pane that sent the AppleScript and the quit with its first tab selected (`launch-window-first-tab`). The candidate's restore differs only because its fixed undo saved two windows, which `requires` reads from the candidate's own record. The `au-layout` runs below show the restore rule with no undo; they stay in scratch.
A fact names the value it needs and where that value is stated, and its control is another value of the same run, taken where the fact is broken on purpose: a bare shell, a session that ended, a client that the run starts after the quit, a daemon that was killed, an undo that came too late, a chunk of text that was not sent.
The tests give each control the markers of the fact, and each control then passes, so none of them fails by its form alone.
The two apps are compared by every value over all the records of a run: a fact differs when the set of values one app shows is not the set the other shows.
`13 --check` fails on each of these (`tests/252-guest-automation.test.ts`):

- another release or candidate than the pins, other steps, a missing run or result, an unfinished run or a clone left behind;
- an app that the release's team did not sign;
- another bundle in place at the end, a peer copy of another app, an app that did not end as planned, a script that failed, a crash record, the developer tools dialog or a privacy prompt;
- a fact that fails or a difference between the apps that `CAUSES` does not state with its values, and a cause that states none;
- a control that passed, values that are not those of the observations, a private token, and rows that differ from the records.

The app is never active in the guest, so password detection, which acts only in the active app, is not covered.
Typed keys, the clipboard, Shortcuts, sleep and wake, the Hosts surfaces and a second Mac are not covered either.
The text that `input text` sends reaches the terminal as a paste and not as keys.
The counts of terminals, processes and sockets before and after the cycles find a pane that the app did not let go within about 72 s; resident memory is recorded and supports no claim about leaks.

```bash
bun scripts/rebuild/13-guest-automation.ts --run au-shell-release --repeat <n> --ssh <target> --work <scratch> --forbid <ssh-user>,<host>
bun scripts/rebuild/13-guest-automation.ts --run au-shell-candidate --repeat <n> --ssh <target> --work <scratch> --forbid <ssh-user>,<host> --tar <dir>/YEN-signed.tar
bun scripts/rebuild/13-guest-automation.ts
bun scripts/rebuild/13-guest-automation.ts --check
```

#### Who keeps a closed pane

`13-guest-automation.ts --run au-holders-release` and `--run au-holders-candidate` look for the object that keeps a closed pane's terminal.
They answer a question and are no part of the four judged runs: the record, the graphs and the traces stay in the scratch folder, and `--check` does not read them.

The engine closes a pane's terminal when its surface is freed, so a terminal that the app keeps points to a surface that something still holds.
A run takes the shell family's steps up to its cycles and then the same 20 cycles (`lib/guest-holders.ts`).
At each settled count `leaks` saves a memory graph of the app, and a second one 30 s later when a terminal is kept; one more pane is then opened and ended, and counted the same way.

`leaks` and `heap` belong to the base system.
They read only processes that the run started, first its own `sleep` and then the app, and save no contents.
The run changes no setting and answers no dialog: it ends at the first refusal, dialog or time limit and records which.

`lib/guest-holders-read.ts` turns the tool's text into class names, field names and owner chains:

- A graph counts only when the same number of terminals was kept before and after it.
- A kept surface is one that not every graph has; the surfaces in every graph are the panes that stayed open, and each must show its window or controller as an owner.
- An owner counts when both graphs of one count show it. A chain that ends on a stack proves no owner.
- `below the surface` means that the app keeps a terminal but no surface beyond those of the open panes, so the holder is in the engine or a copied descriptor.
- A kept surface with no chain was retained and never released, or only a stack refers to it.

Without contents the tool does not name the function of a closure, so a chain through one ends in the type of its owner.
Saving a graph pauses the app, so the counts of these runs decide nothing about how often a pane is kept.

One run of each app finished with no refusal, dialog or time limit, and every graph shows the windows of the panes that stayed open (`executed`, scratch only):

- 1.313 keeps a surface in both graphs of the count after one more pane; in the count before the cycles it let the pane go while the graph was saved.
- The candidate keeps a surface in both graphs of the counts before the cycles, after them and after one more pane, and lets go after ten.
- In every kept count of both apps an owner chain runs through the window's `_firstResponder`, and after one more pane also through `TerminalController.focusedSurface`, a strong property (`BDF-app.kept-latest-pane`).
- The graphs do not show which of these references keeps the surface alive.
- In both runs the quit after the cycles timed out.

```bash
bun scripts/rebuild/13-guest-automation.ts --run au-holders-release --ssh <target> --work <scratch> --forbid <ssh-user>,<host>
bun scripts/rebuild/13-guest-automation.ts --run au-holders-candidate --ssh <target> --work <scratch> --forbid <ssh-user>,<host> --tar <dir>/YEN-signed.tar
```

#### Why a session ends after a restart

`13-guest-automation.ts --run au-restarts-release` and `--run au-restarts-candidate` look for what ends a session at a restart.
Like `au-holders`, they answer a question and are no part of the judged runs: the record, the zmx logs and the polls stay in the scratch folder, and `--check` does not read them.
A run takes the shell family's steps through the cycles, so a launch keeps a closed pane only as often as a judged run does, and then makes 12 restarts, by quit and by `SIGKILL` in turn, with no planned fault (`lib/guest-restarts.ts`).
Its cycles step has a longer limit than the judged one: in some launches that kept a pane the first cycle pane opened minutes late, once after more than 20 minutes.

- Each pane shell writes how it ended: `exit status=<n>` from `zshexit`, and the signal before it for `SIGHUP` and `SIGTERM`, with zsh's own outcome kept. A shell that a signal no trap sees ends, or that exits inside a trap function, writes nothing.
- Before each restart a poller writes the zsh, zmx, login and app processes every 0.1 s for 50 s, only when they change.
- After each restart the run copies the zmx logs, each shell's exit file, a process list, any zsh crash report and the crash reporter's log lines that name zsh.

The zmx log records a client's connect and disconnect, each resize, a state replay at reattach, a `kill` command and a shell that exited.
It does not record the shell's exit status, the sender of a `kill` or a signal sent to the daemon.
`--run au-rearm-release` and `--run au-rearm-candidate` add, before each restart by a quit, a pane on a new session that `yen sessions kill` ends while the app shows it, and a count of the terminals the app then keeps.
`--run au-nohook-candidate` runs the restart steps with the poller and without the exit hook, to show whether the hook lengthens the candidate's cycles.
`--run au-layout-release` and `--run au-layout-candidate` make two windows of two tabs with AppleScript's new window and new tab, with no undo, and read which tab each restored window selects (`lib/guest-layout.ts`).

What the restart runs show:

- Every lost session was lost at a restart after a `SIGKILL` end, by the run or after a quit that timed out.
- The zmx logs and polls place the two diagnostic losses in the second of the reattach, after the state replay and the first resize.
- One lost shell had a child zsh in the foreground that stayed: its counter stopped and it gave no answer to `SIGUSR1`.
  A local repro of the pane fragment in a pty wedged the same way, with no app: a look that lands while the alarm tick's `print` holds a stdio lock runs the look's command substitution inside the signal handler, and the forked child waits for ever on the copied lock while the shell waits on the child.
- Another shell exited in that second with no exit-hook line: a signal no trap sees ended it, or it exited inside a trap function.
- The loss in the judged candidate record has the same shape: a reattach, then the shell and the daemon gone at the next look.
- The exit mode did not appear again in 84 later restarts, and no crash report or crash reporter log line named zsh in any run.
- The re-armed runs made the app keep a terminal at 13 of 24 re-arms, but the quit after a re-arm timed out at 2 of those and at 2 of the 11 that kept nothing, so a re-arm does not stand for a launch that kept a pane before the cycles.
- In every run without a re-arm the quit after the cycles timed out exactly when the count before the cycles kept a terminal; a later diagnostic run missed its quit with no held terminal, so a held terminal is not needed for a missed quit (`unbounded-zmx-queue`).
- A first cycle pane opened more than 10 s late in 9 of 15 runs that kept a pane before the cycles and in none of 11 that kept nothing, in both apps.
- Three candidate runs with the exit hook passed the judged cycles limit and none of nine without it did, but each of them with a record had kept a pane, so the runs do not show whether the hook lengthens the cycles.
- The shell exit in the earlier candidate run has no shown mechanism and did not occur again.
  All six current shell records report `restarts.kept` as `every one`.
  With the signal-safe harness and a control pane, 24 restarts of each app kept every session, 12 of them after a `SIGKILL` end: the same shell and daemon in the control pane and in the four instrumented panes, with rising counters.
  A new loss fails the check.
- In two earlier 1.313 runs the control pane's `open -a` did not return within 300 s; in four later 1.313 runs it returned within 22.8 s, so the reason is not known.
- The first pane's wait and the time a closed pane's terminal stays were read again from 67 kept runs and seven diagnostic guest runs, and no judged record changed.
  A closed pane's terminal goes 4.5 to 6.8 s after the close in both apps: the undo expiry is 5 s in both, and it held for 50 of 50 lone closes in five diagnostic runs and for every cycle pane.
  A hold through all 13 looks of a count occurred in 12 of 22 runs of 1.313 and in 13 of 32 runs of candidates without the bounded zmx queue; the earlier signed candidate of `b195df3a` had none in 13 kept runs and none in four diagnostic runs.
  Later panes ended such a hold in 23 of 25 runs, so time alone does not.
  A first cycle pane opened more than 10 s after its request in 15 of 25 runs with such a hold and in none of the other 42; the earlier candidate of `b195df3a` had none in 15 runs.
  In the one sampled case, 1.313 opened the pane 208 s after the request while its main thread ran at priority 4 with about 0.3% of a processor, zmx held 1.8 GB and the compressor ran about 500,000 compressions in 5 s; no diagnostic run reached that state, so the starved main thread is an account that fits one run and is not shown.
  With App Nap off and window restoration on, the candidate released 7 of 10 lone closes after 27.4 to 29.6 s; 1.313 with App Nap off released all 10 within 13.1 s, and the candidate with `window-save-state = never` released all 10 within 5.7 s.
  Memory graphs of the candidate name the holders of the closed view in that interval: a block registered with the notification center in 3 of 3 closes and the restoration archiver's visited set in 2 of 3, and the view count returns from 6 to 5 each time, so nothing leaks.
  The restoration code is the same in both apps, each of these three conditions is one run, and what makes the candidate's restoration save keep the view longer is not found.
  Releases after 9 to 16 s occur in both apps and have no named owner.

Each restart run opens one control pane in `work/control` after the cycles.
Its `open -a` runs under a 120 s alarm on the guest, and the step records the call's time and exit status (`control_open_s`, `control_open_rc`), with `control_open_limit=reached` when the alarm ends the call.
The 60 s wait for the pane's line follows either way, so a slow answer from the app is a value and never the controller's SSH timeout.
Its shell stops reading `.zshrc` after it writes `control.txt` (`<pid> <session>`), so it sets no trap, no counter and no exit hook.
The run adds that session to `sessions.txt` as `control`, each sample records its shell, daemon, clients, socket and records, and the result lists each restart as `kept`, `lost` or `none` for it (`controlAfter`).
A loss in the control pane points at the app or the daemon; a loss only in the trapped panes points at the harness.

#### What the app does during the quit wait

`--run au-quit-wait-release` and `--run au-quit-wait-candidate` show what the app does while the quit after the cycles waits (`lib/guest-quit-wait.ts`).
Like `au-holders`, they are no part of the judged runs: the record and the samples stay in the scratch folder, and `--check` does not read them.
A run takes the shell family's steps up to that quit unchanged, so its first look before the cycles says whether the launch held a terminal.
Its quit sends the judged request, keeps the answer of `quit.js`, and waits the same 30 s before it ends the app by `SIGKILL`.
Before the request and every 5 s of the wait it records a look in the judged form, the app's windows and a one-second `sample` of the app's threads.
The windows come from `CGWindowListCopyWindowInfo`, which needs no privacy grant; without Screen Recording it gives no titles, so each window is its number, layer, bounds, alpha and whether it has a name.
A sample or a window list that fails is recorded as failed in the tool's words, and the samples stop at the first program that asks the user.
`tests/284-guest-quit-wait.test.ts` proves the list, the wait and the failure records with no launch.

```bash
bun scripts/rebuild/13-guest-automation.ts --run au-quit-wait-release --ssh <target> --work <scratch> --forbid <ssh-user>,<host>
bun scripts/rebuild/13-guest-automation.ts --run au-quit-wait-candidate --ssh <target> --work <scratch> --forbid <ssh-user>,<host> --tar <dir>/YEN-signed.tar
```

#### Candidate gates

`08-candidate-gates.ts --run` runs the release gates that can read a tracked-host bundle on the unpacked candidate archive, then makes one change at a time that each must refuse.
It judges only the tar that `pack.json` names, once that record agrees with `root.json` on the commit, host inputs, bundle digest and file count, and refuses another tar or a bundle whose manifest is not the receipt's; a missing pack record fails (`candidateArchive`, `tests/245-candidate-gates.test.ts`).
Before the gates run, it strips its scratch copy with the release's own `strip_build_paths`, so they judge the files a release would ship ([Signing and Notarization](05-infrastructure.md#signing-and-notarization)).
The record holds the UUID, the function names and the symbol-table paths of both executables before and after, and the bundle paths that changed, which are those two files.
The scan refuses the candidate as it was built, and the signature gate reads that copy, because the strip breaks its ad hoc signature.
It writes `rebuild/build/gates/candidate-gates.json` and the `CGT` rows: one per property of the release-candidate box, per change and per release check that is not run.
A gate runs from its own file (`GATES` in `scripts/rebuild/lib/candidate-gates-run.ts`): a whole script, a function, or a block of `05-detect-failures.sh` cut out between two of its own lines.
A gate passes only when it reaches its end, returns 0 and gives no reason.

Every shell gate runs under `sandbox-exec` with no network, no write outside the scratch folder and no execution of a file in it.
That last rule makes `[ -x file ]` answer no, so the vendor audit and the CLI block, which ask it, run with a rule that refuses scripts only.
`tests/245-candidate-gates.test.ts` runs the audit on a fixture whose tools leave a file when they run, and finds none.

| Gate | Judges |
|------|--------|
| `verify-macos-floor.sh`, `verify_bundle_arm64_only`, `verify_bundle_required_resources` | The macOS floor, the architectures, the 37 required paths |
| `verify-decomposed-paths.py` | No composed path name, which a copy from the release image would decompose |
| `third_party_notices_bundle_issues`, `third_party_notices_source_issues`, the pin test of `tests/171` | The notices in the app and in the sources |
| `12-verify-vendor-audit.sh --app` | The tool inventory, each vendored tool's pin, every Mach-O file of the app, and the pins of Sparkle's executables |
| `13-scan-artifact-fingerprints.sh --app` | Names, identifiers, cache paths and build paths, in every file of the app |
| Blocks and functions of `05-detect-failures.sh` | Bundle identifiers, the bundled shell CLI, `Resources/bin`, URLs and credential shapes |
| `inputFindings` (`lib/build-root.ts`), `engineFindings` (`lib/tracked-host.ts`) | The vendored tools and the engine artifact a candidate build is given |

The audit accepts a tool whose digest is the `output_sha256` or `companion_output_sha256` of its baseline.
The release signer signs each tool again, so a tool with another digest must hold the same code as the vendored file, and that file must have the pinned digest.
The code is the file without its signature and without the header fields that hold the signature's size.
The audit accepts the ad hoc candidate and the signed 1.313 bundle, each with 8 pinned tools and 18 declared Mach-O files.

The unchanged candidate passes every gate that can judge it.
Each of the 38 controls in `scripts/rebuild/lib/candidate-gates-controls.ts` fails in exactly the gates and for exactly the reasons it names, every other gate of its subject passes, and the folder equals the unchanged one after the change is undone.
The two controls that put back the app executable and the Dock tile plug-in as built name no count.
The run counts the build paths, the upstream name and `ReleaseLocal` in that file's symbol table with its own string-table reader, records the counts with the run, and the scanner must give exactly those counts (`tests/274-unstripped-control-counts.test.ts`).
Entitlements, nested signatures, the hardened runtime and notarization have the result `needs-signed-build`: the signature block of `05` refuses the ad hoc candidate for its missing timestamp.
Published module names have the result `not-judged`: the candidate links the engine through YENKit, and no gate reads a module name.

A change that every gate passes is a `gap` row, which says what a gate needs to see it; there is none.
The upstream name in a text file fails the scan, also in a file that has an allowance ([Upstream Name in Text Files](04-security.md#upstream-name-in-text-files)).
A changed byte in a Sparkle executable fails the vendor audit ([Sparkle Executable Pins](04-security.md#sparkle-executable-pins)).

`08 --check` judges the record offline and fails on each of these:
- another archive, or a candidate built from other host inputs than the tree's;
- a gate, or a file it reads, with another digest than the record names;
- a strip that left a path, lost a UUID or a function name, or changed another file;
- a gate that refuses the unchanged candidate, or a property with no result;
- a control that is missing, failed for another reason or was not undone, and a gap that a gate now sees;
- a release script from 01 to 13 with neither a gate nor a reason, a sandbox that refused nothing, and stale rows.

The record shows what the gates read in a bundle that is not signed, and no command of the app or its CLI runs.

```bash
bun scripts/rebuild/08-candidate-gates.ts --run --work <empty scratch dir> --tar <dir>/YEN-candidate.tar
bun scripts/rebuild/08-candidate-gates.ts
bun scripts/rebuild/08-candidate-gates.ts --check
```

### Unregister runs

`59-unregister-runs.ts` records one real run each of `24-clean-root.ts`, `27-offline-rebuild.ts` and `82-budget-build.ts` with their unregister step, each in its own empty work folder (`rebuild/build/unregister-runs.json`, the `LSR` rows).
`59 --sample` reads `lsregister -dump` outside the script, with a parser of its own that also counts the `/tmp` spelling of a `/private/tmp` path.
A sample is taken before the run, every 20 seconds during it, after it, and after its folder is removed.
Each sample counts the records under the work folder, under the scratch folder that holds it and at `/Applications/YEN.app`, counts the bundle paths of the whole database, and keeps the digests of the script, `lib/build-unregister.ts` and `lib/app-registration.ts`.
`59 --record` refuses a sample of another script, work folder or scratch folder, and a sample that read no dump.
The record keeps counts and receipt fields, and no path.
The clean-root run's receipt holds `unregistered=2 remaining=0`, and its samples hold 2 records under its root during the build and none after it.
The budget smoke run (`--runs 1 --smoke`) holds `unregistered=2 remaining=0`, with the same 2 records during the run and none after it.
The offline rebuild builds a library and no app, so its receipt holds `unregistered=0 remaining=0`, and no sample holds a record under its folder.
The 2 records at the installed app's path and the database's count of bundle paths are the same before and after each run, so no run leaves a record outside its folder.
The database holds a path under `/private/tmp` or `/private/var` in that spelling only, which is the spelling `lib/app-registration.ts` matches.
A clean-root run writes `rebuild/build/root-<name>.json` into the checkout, so the recorded run uses the name `u`, which no committed record uses, and that file is not committed; the other two runs write nothing into the checkout.
`59 --check` reads the record offline and fails on each of these (`tests/236-rebuild-unregister-runs.test.ts`):
- one of the three scripts with no run;
- a run that did not print `RAN`, did not exit 0 or did not print `remaining=0`;
- `unregistered=0` from a script that builds `YEN.app`, as the script table in `lib/unregister-runs.ts` says, not the record;
- a count that is not 0 under the work folder before the run, after it or after its removal, or under the scratch folder at the end;
- a change at the installed app's path, or in the database's count of bundle paths;
- a script or library digest other than the tree's;
- a private token, and rows that differ from the record.

A change to one of the three scripts fails the check for that script, and a change to either library fails it for all three, until the run is made and recorded again.
Another app installed or removed during a run changes the database's count too, so such a run is made again.
The record does not cover a run that is killed before its unregister step, and no run opens the app by its bundle identifier.

```bash
bun scripts/rebuild/59-unregister-runs.ts --sample --script <24|27|82> --work <dir> --scratch <dir> --out <file>
bun scripts/rebuild/59-unregister-runs.ts --record --script <24|27|82> --log <run log> --before <file> --after <file> --removed <file> --during <file>
bun scripts/rebuild/59-unregister-runs.ts --check
```

### Rollback archive

`07-rollback-archive.ts` keeps every build input of 1.313 in one folder outside the repository and rebuilds the app and zmx from that folder alone, with no network.
`--collect` fills an empty folder, accepts each item only by its pin and writes the manifest `rebuild/build/rollback/archive.json` with the size, SHA-256 and executable bit of each file; the archive carries a copy as `MANIFEST.json`.
The archive holds 66 files, 779 MB:

| Item | Files | Accepted by |
|------|-------|-------------|
| The app commit as a bare repository with that one commit | 1 | Its commit hash and `git fsck` |
| Engine and zmx archives, release record, Sparkle public key, vendored tools with their version files | 19 | The SHA-256 in `declared-inputs.json` |
| Zig packages of the engine and zmx | 42 | The hash Zig computes from the content, as `build.zig.zon` pins it |
| Sparkle at its pinned revision, and its binary artifact | 2 | The commit hash; the checksum `Package.swift` declares at that revision |
| The Zig installation | 1 | The version it reports, because the repository pins no digest of Zig |
| The published, signed 1.313 DMG | 1 | The SHA-256 of the release record |

The DMG is the previous signed artifact, and the vendored zmx is the session client that 1.313 bundles.
The manifest only names what the archive cannot hold, each with its version and reason:
- Xcode and its SDK, which Apple serves to signed-in developers only and whose license allows no copy to be passed on;
- macOS, which the build runs on, with its `git`;
- `msgfmt`, `msgunfmt`, `node` and `python3` from Homebrew, which load libraries from their own installations;
- bun, which runs the builder in this repository.

The build checks the Xcode and SDK build numbers and the digest of each host tool, so it stops on a Mac that has others.

`--build` verifies the archive against the manifest before it creates a root, then starts the builder itself under `sandbox-exec`, so every process of the build inherits the profile.
The profile denies the network, the lookup of `nsurlsessiond` and of Xcode's source-control services, and every read and write under the home folder, `/private/tmp` and `/Users/Shared`, except the archive, the builder's own files and the work folder.
Before the first step, `curl`, `zig fetch` and a Swift package fetch fail inside the profile because no host resolves, and each works outside it.
The operator's DerivedData, Zig, Swift package and Xcode caches and the engine mirrors and vendored tools of the checkouts answer `EPERM` inside the profile and list their entries outside it.
The root's seven package caches are empty before the archive fills them, and the engine and zmx unpack the 40 and 42 packages that `audit-a.json` lists.
The per-user cache folder stays readable, because Xcode keeps its SDK and plug-in caches there; a service that launchd starts does not inherit the profile.

The steps are those of `24-clean-root.ts`, with these differences:
- macOS refuses a sandbox inside another, so Xcode cannot resolve a package or expand a Swift macro under the profile until its own nested sandboxes are off; the root's `xcodebuild` passes the four settings that turn them off.
- `git` in the root's home reads Sparkle's URL from the packed repository, and SwiftPM takes the artifact from the root's cache after it checks the checksum.
- The Zig packages are copied into the empty caches in the form `zig build` writes; `zig fetch` writes another form, which `zig build` refuses with a hash mismatch.

`--compare` records the rebuilt app beside the app of the archived DMG, path by path under the rules of `57-host-bundle.ts`, and runs no file of either (`rebuild/build/rollback/bundles.json`).
The rebuilt bundle has the release's 484 paths, and 457 of them are equal.
The other 27 each have a proven cause, and the same 27 differ from the checkout-built reference in `bundle-snapshot.json`:

| Paths | Cause | Shown by |
|-------|-------|----------|
| 6 `_CodeSignature/CodeResources` and 16 Mach-O files | Signature | Both bundles hold the 6 files, whose content is not compared; the Mach-O copies without signatures and with `__LINKEDIT`'s vmsize zeroed are equal |
| The app and the Dock tile plug-in executables | The folder of the build | The byte comparison below |
| `Assets.car` | The build time `actool` writes | The digests of `assetutil --info` without the build-time fields are equal |
| `Metadata.appintents/extract.actionsdata` | List order | The digests with keys and lists sorted are equal |
| `yen/version.json` | The release is built before its DMG exists, so its record has an empty `sha256` | The rebuilt file with that value emptied has the released digest |

A catalog digest depends on the reader that made the dump, so two digests made by different readers do not compare.
The snapshot records its reader beside each catalog digest (`catalog_reader`, the dump's `DumpToolVersion`); `bundles.json` records none, and all its digests come from one `--compare` run.
Read on macOS 27.3, the reference `Assets.car`, which has the release file's bytes, gave another digest than `bundles.json`'s; with only `DumpToolVersion` set back from 1011.5 to 1011.4, today's dump of that file gives the old digest `3895ef8c`, and no stored 27.2 dump exists.
So in the checkout comparison a reference catalog whose bytes are the release file's is the release file, and the offline-versus-release result of `bundles.json` stands for it (`checkoutSide` in `scripts/rebuild/lib/rollback-compare.ts`, `tests/301-rollback-catalog-reader.test.ts`).
Nothing else substitutes: a reference catalog with other bytes keeps the old comparison, and a reader that is not the offline entry's is then a finding.

Each of the two executables and zmx is also compared as a copy without signature and debug map, and each differing byte must fit one decoded cause; a byte that fits none fails `--check`.
- The app differs in 1,081 of 30,227,240 bytes: its UUID, seven constants that are each 39 larger, as the root's folder path is 39 characters longer, and 1,052 stubs that load the other of two import slots, which both bind `_objc_msgSend`.
- The Dock tile plug-in differs in its UUID alone.
- zmx differs from the pinned zmx that 1.313 bundles in 44 bytes: its UUID and the name of one Zig cache folder in one string.

The debug maps of the app and the plug-in name the same objects below their two folders, and the fixups of each pair are equal.
The recorded roots a and b have the same number of paths, and 16 of their 18 Mach-O files have the rebuilt files' UUIDs; the app and the plug-in, which `root-compare.json` lists as differing, do not.

Three points are not proven, and the record names them, because only a second build at the same root path could show them:
- The roots keep no digest per file, so the rebuilt bytes are compared with the release and the checkout build, not with the roots.
- The UUIDs of the app and the plug-in may depend on more than the root's path.
- The cache folder name in zmx may depend on more than the root's path, and the zmx files of the two roots are not kept.

`--controls` runs `--build` on three changed copies of the archive, and each fails before a root exists, for its own reason: a removed Zig package, one flipped bit in the zmx archive, and an added package the manifest does not list.
`--check` judges the manifest, the build record, the comparison and the controls against the pins the tree holds, and needs no archive (`tests/244-rebuild-rollback-archive.test.ts`, `244-rebuild-rollback-executables.test.ts`, `244-rebuild-rollback-judgment.test.ts`, `244-rebuild-rollback-records.test.ts`).
`--verify` checks an archive against the manifest, so run it on each copy of the archive.

```bash
bun scripts/rebuild/07-rollback-archive.ts --collect <empty dir> --zig-cache <dir> --scratch <empty dir> --inputs <dir>
bun scripts/rebuild/07-rollback-archive.ts --verify <archive dir>
bun scripts/rebuild/07-rollback-archive.ts --build --archive <archive dir> --work <dir> --name a
bun scripts/rebuild/07-rollback-archive.ts --compare --out <dir>/root-a/out --archive <archive dir> --scratch <dir>
bun scripts/rebuild/07-rollback-archive.ts --remove --work <dir> --name a
bun scripts/rebuild/07-rollback-archive.ts --controls --archive <archive dir> --work <dir>
bun scripts/rebuild/07-rollback-archive.ts --check
```

## zmx and linked engines

zmx is the session daemon at `Contents/Resources/bin/zmx`; it runs its own copy of the terminal engine as a Zig module, apart from the app's engine.
Five generators record how it is built, what it could build against, how its replay compares, and which engine each executable of a bundle links.

```bash
bun scripts/rebuild/65-zmx-trace.ts --work <scratch> [--check]
bun scripts/rebuild/66-zmx-options.ts --work <scratch> [--check]
PATH=<zig 0.17 folder>:$PATH bun scripts/rebuild/67-zmx-experiment.ts --work <scratch> [--check]
bun scripts/rebuild/69-zmx-replay.ts --work <scratch> --experiment-receipt <67 work>/zmx-experiment-receipt.json [--check]
bun scripts/rebuild/68-linked-engines.ts --work <scratch> [--check]
bun scripts/rebuild/68-linked-engines.ts --bundle <YEN.app> [--direct]
```

### Build trace

`65-zmx-trace.ts` writes one `zmx-trace` (`ZBT`) row per step of the shipped build, from a fresh download of the pinned archive and the text of `scripts/48-vendor-zmx.sh`.
The recipe's seven listed source edits are nine anchors, and the trace runs them from an empty environment on a scratch copy.
The engine input id is recomputed over 79 inputs and must equal both the baseline and the recipe's `--print-input-id`.
Further rows name the branded `yen-vt` module, the Zig version, the build flags and fixed build root, the vendored binary, its bundle row and every gate predicate that names zmx.
`rebuild/zmx/trace.json` adds the attach contract as file and line proofs in the zmx source and the reference app source.

### Snapshot contract

The daemon sends the attach replay as VT text from the engine's formatter, in the same `Output` message as live PTY output, and the client writes it to the pane's PTY unchanged.
The client and daemon share frozen IPC tags with no version field.
No library snapshot (`GHOSTSNP`) crosses that wire, so the library's statement that snapshot format version 1 carries no binary-compatibility guarantee does not reach the app today.
The app attaches to a session with the recorded copy of the zmx build that started it, kept by digest beside the sockets.
`next_release_accepts` in the trace record lists what the next release must accept from a daemon the reference release started, each rule tied to a proof or recipe edit: the recorded-copy attach, VT text on the PTY, unwrapped rows, the `<name>.tty` record, and a wire-compatible zmx when the copy is gone.

### Dependency options

`66-zmx-options.ts` writes one `zmx-options` (`ZDP`) row per engine zmx could use: the pinned mirror as today, the signed release source tarball as a Zig module, the released C ABI, and zmx's own upstream pin.
It counts 50 engine call sites outside test code in the pinned zmx source and groups them into 18 needs.
The release headers declare a C equivalent for 15 needs; the escape parser over client input, the shell-redraws-prompt flag zmx clears around a resize, and whether a program set the cursor shape have none.
The stability page of the pinned release says the C ABI is stable across 1.x and does not mention the Zig module.
The recommended option is the release Zig module: it changes no call site, needs one build patch, and its build and replay are executed; the C ABI is the promised surface once the three gaps close.
The generator fails when the experiment or replay stops passing or when every need gains a C equivalent, so the recommendation is reviewed when its evidence changes.

### Build experiment

`67-zmx-experiment.ts` builds zmx in a scratch root from the pinned archive with the recipe's edits against the release source tarball, verified with `SHA256SUMS`, the pin and the minisign key.
The `--system` folder holds the verified dependency tarball and zmx's own `translate_c` and `aro` packages, fetched by their pinned hashes.
The first build fails with `panic: unable to find module "yen-vt"`; `rebuild/zmx/release-module-name.patch` changes the four lookups to `ghostty-vt`, and the second build gives an arm64 zmx that links only `libSystem`.
Zig's cache manifests list every input the build read; none lies in the checkout, the canonical checkout or a `yen-terminal/` path.
Two roots in one run give the same digest, but the digest changes between scratch folders, because the binary keeps one assert path under `.zig-cache/o/<digest>/`; the shipped zmx keeps one too.
The release build holds `libghostty` and `ghostty_simd_*` strings, so the recipe's `strings | grep -qi ghostty` name check would reject it.
The record names two unstable inputs, the Zig module and the Zig toolchain, each owned by the operator through the `/update-yen` vendor phase and checked by this build and the replay.

### Replay comparison

`69-zmx-replay.ts` runs seven synthetic streams (plain, wrapped, alternate screen, colors, wide characters, a resize and scrollback) in sessions of the shipped and the experiment zmx.
Each session has its own short `ZMX_DIR`, which is also its `HOME`; the probe acts only on processes it started or that its own `ZMX_DIR` names, and requires each to be gone after `zmx kill`.
The second client's replay must be equal byte for byte, without normalization, and all seven are.
The negative control changes one input byte and requires a difference.

### Linked engines

`68-linked-engines.ts` classifies each Mach-O file of a bundle by engine family: the internal framework (the embedder functions under the mirror's `yen_*` names and upstream's `ghostty_*` names), the released library linked statically or dynamically, or a Zig module copy found by four marker strings with no symbol family.
A file fails with two families, an engine import the release headers do not declare, no engine in the app or zmx, or an engine in any other file; `--direct` also fails on internal-framework symbols.
On the 1.313 reference all 18 Mach-O files match the artifact manifest and pass; the same bundle judged in direct mode fails on the main executable, as it must.

### Library update rehearsal

`77-vt-update-rehearsal.ts --run` rehearses an update of the pinned `libghostty-vt` release in scratch and changes no product file.
The release host publishes no folder listing, so the script asks for `<version>/SHA256SUMS` at each patch of the pin's minor up to three past the pin, the first three patches of the next minor and the next major, and verifies each list it finds with the pinned minisign key.
It finds 1.0.0, 1.0.1 and 1.0.2.
No version it asks for beyond the pin is published, so the rehearsal runs the last real version step, 1.0.1 to 1.0.2; it is a rehearsal of the procedure, not a pending update.
The fixed list cannot show a release outside it.
For each release it verifies `SHA256SUMS` with the pinned key and the archive against its signed line, with the verification of `93-vt-pane-run.ts`, and requires the headers of the three slices to be equal.
It diffs the public headers by declaration (functions, types, callbacks, enum constants, option and data keys, and macros), each compared with comments and spacing removed.
From 1.0.1 to 1.0.2 no declaration is added or removed, the two version macros change, and `mouse/encoder.h` and `unicode.h` change only in comments, which describe the mouse encoder's last-cell rule and the width of a skin tone modifier.
It stages `yen-vt` against each release with only `vt-inputs.json` changed, builds it, and runs the suite once with libdispatch strict.
Staged that way against 1.0.1, 102 of 106 tests fail with `headers are 1.0.1, the package pins 1.0.2`, because `VTLibrary.pinnedVersion` in `Library.swift` is a second pin.
The script then also edits each package source that quotes the pinned version, and on both releases 104 tests pass and the two gated controls skip.
So an update edits `yen-vt/vt-inputs.json` and `yen-vt/Sources/YenVT/Library.swift`, and no other package file.
The script compiles the driver of `76-vt-replay.ts` against each release and replays the 39 streams at the ten chunkings with its comparison.
A driver run that crashes is recorded with its exit status, signal and panic line: the same crash in both releases is a result, and a crash in one release only is an exit difference.
All 672 key cells are equal across the two releases, 370 of the 390 runs leave equal states, and the 1.0.2 side equals the committed candidate of `rebuild/replay/run.json` in all 390 runs.
Both releases panic on `reflow-grapheme-pages` at all ten chunkings (`unexpected copy row failure`), so no release the script found carries `VTC-9f5ca91112c9`.
`kitty-drag-source` differs at all ten chunkings: 1.0.1 answers the drag commands with `EPERM` errors and answers both queries, and 1.0.2 sends no reply, as the 1.313 engine's library does.
In those ten runs 1.0.2 gives the reference's exit status and state, so the difference does not fail the update ([Phase 4 exit decision](#phase-4-exit-decision)).
No stream puts a skin tone modifier after a narrow character, and the driver does not use the mouse encoder, so the replay does not reach the two behaviors the changed comments describe.
The known differences of the replay, `VTC-b3210e27a30e`, `VTC-7e87c995ddfc` and `VTC-9f5ca91112c9`, are the same in 1.0.1 and 1.0.2, so no release the script found closes any of them.
An update of the real pin then reruns `02`, `03`, `10`, `31`, `32`, `76 --run`, `93`, `94 --check`, `95`, `96 --direct`, `78`, `79` and this rehearsal.
`77 --check` fails when the record's rerun list is not the list in `scripts/rebuild/lib/vt-update-record.ts`, and `tests/230` fails when a numbered script reads the pin and the list does not name it.

Without `--run` the script checks `rebuild/vt-update/rehearsal.json` offline and writes the `vt-update` (`VUR`) rows, one per finding.
It fails on a pinned side that is not the release `yen-vt/vt-inputs.json` names, an unverified archive, a version whose suite did not run or has a failure the record does not list, a header change the record does not list, a changed package file the record does not list, a replay run that is missing or did not exit 0 and records no crash, and a replay difference the record does not list.
`tests/230-rebuild-vt-update.test.ts` breaks each rule on a fixture record, and proves the header diff and the state diff on made-up inputs.

```bash
bun scripts/rebuild/77-vt-update-rehearsal.ts --run --work <empty scratch dir> --from 1.0.1 --to 1.0.2
bun scripts/rebuild/77-vt-update-rehearsal.ts --check
```

## Tracked host

The tracked host is the app's Xcode project as a tracked file: it builds YEN from tracked sources with no overlay step and links the pinned engine artifact without rebuilding it.
The reference pipeline (`apply-overlays.sh`, the overlay phases, the patch plan and the release scripts) keeps producing every public release until cutover; the host is a candidate and ships nothing.

### Host layout

| Path | Content | Written by |
|------|---------|------------|
| `yen-app/YEN.xcodeproj/project.pbxproj`, `xcshareddata/xcschemes/YEN.xcscheme` | The host project and scheme, with the reference's target and configuration identifiers | `scripts/rebuild/53-tracked-host.ts` from `rebuild/tracked/project-model.json` |
| `yen-app/YEN.xcodeproj/project.xcworkspace/` | The workspace data, `Package.resolved` and `IDEWorkspaceChecks.plist`, byte copies of the reference's | `53` |
| `yen-app/inherited/` | Byte copies of the inherited upstream files the host compiles, at their generated-tree path, and nothing else | `53` |
| `yen-app/engine.json` | The engine artifact: its path in the generated tree and the size and SHA-256 of each file | `53` |
| `rebuild/tracked/project-model.json` | The build settings per target and configuration, with each setting the host changes and the reason | Hand, reviewed |
| `yen-app/derivations/<path>.diff` | For each patched inherited copy, the zero-context diff from the pinned upstream blob to the copy; it holds upstream text, so it sits beside the copies rather than under the privacy-checked `rebuild/` | `53` |
| `rebuild/tracked/admission-deviations.json` | Each file admitted at a later step than its recorded order, with the names it reads from the later step and whether the resolver or a build error found it | `scripts/rebuild/55-tracked-order.ts` |
| `rebuild/tracked/admission-builds.json` | One build receipt per admission step: steps, files, targets, the completion marker and the compiler's diagnostics | `scripts/rebuild/54-tracked-build.ts` |
| `rebuild/rows/tracked-host.jsonl` (`THA`, kind `record`) and `rebuild/tracked/ledger.json` | The admission ledger: one row per admitted file, deferred file and left-out file, with its host path, class, targets and step | `scripts/rebuild/56-tracked-ledger.ts` |

`yen-app/` is a new top-level folder, so candidate commits stay out of the paths `64-shipping-commits.ts` watches (`yen-terminal/`, `yen-cli/`, `scripts/lib/`).

### One path per file

Each admitted file of `host-admission` has exactly one class and one host path:

- YEN-owned, including an overlay that replaces an upstream file: compiled in place from `yen-terminal/overlays/`, the same file the reference pipeline copies into the generated tree; the host references the overlay folders with file-system synchronized groups and never copies them.
- Inherited unchanged: a copy under `yen-app/inherited/` whose git blob equals the `host-inherited` row's `upstream_blob`.
- Inherited patched (branding, rename, emoji, project or patch-plan steps): a copy of the final text under `yen-app/inherited/`, with the row's `via` steps and a derivation diff; reversing the diff on the copy must give the pinned upstream blob.
- Engine header (`include/yen.h`, `include/module.modulemap`): read from the engine artifact, whose headers must equal the generated tree's `include/` files.
- Alias: the two `06-copy.sh` symlinks (`YEN.ConfigTypes.swift`, `YENPackageMeta.swift`) that no target compiles; the host leaves them out.
- Deferred: a resource that only bundling needs (asset catalogs, the icon, the `zig-out/share` folders, the Dock tile plug-in's assets); the build-responsibilities slice admits it.
- Retired: a file whose inventory label is retire; never present.

The agreement check fails when an overlay differs from its generated-tree file, when an inherited copy differs from the file the reference pipeline generated at the same pin, when a derivation no longer reverses to the pin, when one generated-tree path has two host paths, and when a retired file is in the host.
A vendor bump or a shipping fix that changes an inherited file therefore fails `53 --check` until `53 --write` refreshes the copy and its diff in the same commit, so the fix reaches both pipelines together.
A shipping fix that changes a YEN-owned overlay file fails `53 --check` until `yen-terminal/apply-overlays.sh` copies the file into the generated tree, and fails `55 --check` until `55` rewrites the deviations when the names the file reads or declares change.
Each of these changes also changes the host inputs, so the bundle and signature rows of the Phase 3 exit check turn open until the host is built and recorded again ([Recorded builds](#recorded-builds)).

### Engine

`54` verifies every file of `yen-app/engine.json` by size and SHA-256 before it starts `xcodebuild` and fails closed on a missing file, an extra file or a different digest.
The one exception is opt-in: with `--admit-rebuilt-engine`, which only the candidate clean root passes, the engine library alone may differ when it holds the declared members and symbols ([Candidate root](#candidate-root)).
A change to an engine source, patch or Zig overlay needs the library of record built again before any host build: the release `zig build` line in the generated tree, then `53-tracked-host.ts --write` for the pin and `86-candidate-root.ts --engine-structure` for the members and symbols, or the host links the old engine and the candidate root refuses the library.
That build keeps the global Zig cache inside the engine tree (`.yen-zig-global-cache`) and sets no local cache variable, because a cache outside the build's folder writes its absolute path into the library, as it does into zmx (`scripts/48-vendor-zmx.sh` unsets `ZIG_LOCAL_CACHE_DIR` and refuses a binary that holds such a path).
The project links `YENKit.xcframework` in place and only reads it; every build product, DerivedData, module cache, package checkout and temporary file lies in the build's scratch folder, with its own `HOME`, `CFFIXED_USER_HOME` and `TMPDIR`.
Xcode records each built app in the user's LaunchServices database, which no scratch `HOME` redirects, so a scratch copy could answer for the installed app's bundle identifier.
After its last build `54` removes every bundle under the work folder from that database (`scripts/rebuild/lib/app-registration.ts`) and fails when one is still registered.

### Admission

The recorded order (`37-admission-order.ts`) resolves type names, so a file that reads an extension member, a global or a nested type can sit before the file that declares it.
`55` adds those dependencies: it moves a file to the step of the latest file it reads, carries the move to every file that names the moved file's types, and repeats until nothing moves.
A move only goes later, never earlier, and each one is a deviation with its cause in `admission-deviations.json`.
The resolver reads names only, so a build can still fail on a name it missed; `55 --learn <log> --through <order>` reads the compiler's missing-name errors from that build and records the move with the message as its cause.
`main.swift` holds the app's entry point and reads members declared late, so until its step the app compiles but cannot link; a build whose only error is the undefined `_main` before that step counts as a compile pass and says so in its receipt.

`54 --through <order>` writes the project with the steps up to that `host-admission` order, builds it in scratch, reads the compiled Swift file list of each target from the build, and records the receipt; `--through all` is the full build.
A target whose compiled list differs from the steps admitted so far fails the step, and a target with zero compiled sources fails once its steps are admitted, so an empty synchronized group cannot pass as a build.
`56` joins the receipts with the admission rows into the ledger and compares the full build with the reference build of the same commit: the compiled Swift sources per target, the linked libraries and frameworks, and the module, product and executable names and bundle identifiers.
`56 --snapshot` reads the reference build into `rebuild/tracked/reference-build.json`, so `56 --check` reads committed data only and runs offline.
A difference fails unless `project-model.json` lists it under `comparison_exceptions` with its cause, and an exception that no longer matches a difference fails too.
The only differences are the asset-symbol source Xcode generates from the deferred asset catalogs and one Swift overlay library the plug-in links only through that source's imports.

```bash
bun scripts/rebuild/53-tracked-host.ts --check
bun scripts/rebuild/54-tracked-build.ts --work <scratch> --through all
bun scripts/rebuild/55-tracked-order.ts --check
bun scripts/rebuild/56-tracked-ledger.ts --check
```

## Direct VT pane

`yen-vt/` is a Swift package that hosts one terminal pane on the released `libghostty-vt` XCFramework, wired the way the release's own guides describe.
It is product code for the rebuilt app, not evidence like `rebuild/pane`, but no shipping build links it until the tracked host adopts it.
The package targets arm64 macOS at the app's deployment target, builds in Swift 6 language mode with strict concurrency, and holds no parser, cell grid, scrollback or protocol encoder of its own.

### Artifact

`yen-vt/vt-inputs.json` declares the library version, the XCFramework archive name and SHA-256, the `SHA256SUMS` digest and the minisign key; `tests/217-rebuild-vt-pane.test.ts` requires each value to equal the `libghostty_vt` pin in `rebuild/reference.json`.
`scripts/rebuild/93-vt-pane-run.ts` downloads `SHA256SUMS`, its signature and the archive into a scratch folder, verifies the signature with the pinned key, the archive against the pinned digest and the `SHA256SUMS` line, unzips it with no links allowed, and compares the header version with the pin.
It then copies the package into scratch, links the framework there as `GhosttyVt.xcframework`, and builds; a missing, unsigned or different artifact fails before `swift build` starts.
No binary or header enters the repository, and `yen-vt/.gitignore` ignores the link and `.build`.

### Layers

| Layer | Type | Owns |
|-------|------|------|
| PTY and child | `PTYProcess`, C target `YenVTPTY` | `forkpty` and `execve` with an explicit argument list, environment and working folder; the window size; the reader; the non-blocking writer; signals to the recorded pid; the exit status; teardown |
| Terminal handle | `TerminalCore` | The `GhosttyTerminal` handle and every handle that reads it, on one serial queue; every `GhosttyResult` goes through one checking function |
| Effects | `Effects` | The pty write callback, registered first, then one callback or a recorded off decision per effect option |
| Renderer | `RenderPipeline`, `FrameDrawer`, `CoreGraphicsDrawer`, `DrawCaches` | The render state, the render hold with its host timeout, the frame model with its row cache, and the drawing behind a protocol with its shaped-row and texture caches |
| Input | `InputEncoder` | The key, mouse and focus encoders, paste through the library, and the selection gesture |
| View | `PaneView` | An `NSView` that shows the drawn frame, forwards AppKit key, mouse, focus and size events, and takes input-method marked text through `NSTextInputClient` |

`Pane` composes the layers and is the adapter boundary product code calls.
Its public API follows the `ADP` operations, not the engine's embedder API, and `rebuild/vt-pane/adapter-coverage.json` records which operations the package provides and which it does not yet.

### Threading model

The conventions page says the library creates no threads, calls on one handle are never thread-safe, and every callback runs on the thread whose call triggered it.
So one serial queue per pane, the terminal queue, makes every call on the terminal handle, on the handles borrowed from it, and on the key and mouse encoders and the selection gesture, which read the terminal.
Each entry into the handle checks a queue-specific key and throws when it runs anywhere else, so a call from another thread fails instead of racing; a test makes that call on purpose.

The PTY reader runs on its own queue and hands each chunk to the terminal queue synchronously, so it never reads ahead by more than one chunk.
When parsing falls behind, the kernel buffer fills and the child blocks in its own `write`, which is the backpressure; nothing in the pane buffers output without a bound.
Bytes to the PTY go to a writer queue that writes without blocking and keeps the order, because an effect callback must not block.
The reader starts only after the pane has wired the reply path, so a question in the child's first bytes gets its answer.

Teardown follows two lifetime rules.
`dispatch_source_create(3)` allows a monitored descriptor to close only after its source's cancel handler has run, so `PTYProcess` closes the PTY when every dispatch source on it has finished cancelling, and every read, write and `ioctl` goes through one guarded holder that refuses a closed descriptor.
A reader that is held back therefore delays the hangup, and the child is killed at the end of the grace period.
The terminal reaches its effect context through a raw pointer, and a reader that is still handing it bytes keeps the terminal alive past its pane, so the terminal owns that context.

The render state is a separate handle with its own lock.
The renderer takes the terminal queue only for `ghostty_render_state_begin_update()`, as the rendering guide's two-phase update shows, and calls `ghostty_render_state_end_update()` and reads the rows outside it.
The lock order is always the terminal queue first and the render lock second, so the render-hold callback, which runs on the terminal queue inside `ghostty_terminal_vt_write()`, can update the render state without a deadlock.
That callback waits at most for one frame capture, because the capture only copies rows into a frame model and the drawing reads the copy with no lock held.
An internal probe, which only the package's tests install, notes whether `begin_update`, `end_update`, `clean`, each search tick and each search feed runs on the terminal queue, right before the call, so moving a call moves its note.

Effect callbacks copy every borrowed string, never call back into the terminal's write functions, and pass each event to a sink queue that is the main queue in the app, so UI work runs on the main actor.
A test passes its own serial queue instead, so it can drain the events it checks.
The terminal refuses and counts a write that a callback makes from inside `ghostty_terminal_vt_write()`, so a callback that feeds its own terminal never re-enters the parser.
The search handle ticks on its own queue and takes the terminal queue only to feed, as the search guide describes.

### Effects

The release has 19 effect options.
`rebuild/rows/vt-effect-decisions.jsonl` (`EFD`, written by `94-vt-effect-decisions.ts`) gives each one its callback or its off decision, the reason, what the reference engine does for the same sequence at the engine pin with file and line, and the test that proves the answer reaches the PTY.
Program status (OSC 7501) is off, because the reference leaves it unimplemented and a registered callback would answer the support query that the reference ignores.
The render hold is on, and the renderer owns it.

The library asks for a clipboard answer before the callback returns, so a provider answers from state it already has.
`DecidedClipboard` keeps one decision per pane for reads and one for writes: `allow` answers from the stored contents or stores the written ones, `deny` refuses, and `ask` refuses now and sends the question to the host's queue, the main queue by default.
The host asks the user there and stores the answer with `decide`, which the next request uses, and hands allowed writes to the system pasteboard; no part of the package touches the pasteboard.

### Identity

The library's default replies differ from the reference, so the pane answers with the Phase 1 identity rows: XTVERSION `yen <version>`, DA1 `ESC [ ? 62 ; 22 ; 52 c` while clipboard writes are allowed, DA2 `ESC [ > 1 ; 10 ; 0 c`, and `TERM=xterm-yen` with the same name for the terminfo query.
`tests/217` compares the package's identity constants with the `EID` rows, and a Swift test reads each reply back through a real shell on the PTY.
The reference does not answer DA3 (`ESC [ = c`); the release always answers it once a device-attributes callback exists, so DA3 is a recorded difference.

### Start modes and theme

The reference creates each terminal with mode 2027 (grapheme clustering) set for the default `grapheme-width-method = unicode`, and DEC mode 12 (cursor blinking) set unless `cursor-style-blink` is false (`src/termio/Termio.zig`, `default_modes`).
When the pane creates its terminal it sets mode 2027 as a reset default with `GHOSTTY_TERMINAL_OPT_MODE_DEFAULT`, so a full reset keeps it.
The 1.0.2 library refuses a reset default for mode 12 (`GHOSTTY_INVALID_VALUE`) and derives the mode from the default cursor blink, so the pane sets `GHOSTTY_TERMINAL_OPT_DEFAULT_CURSOR_BLINK`, which sets mode 12 at once and again on each full reset, as the reference's unset `cursor-style-blink` blinks.
The engine source applies the same default on `CSI 0 q` (`src/terminal/Terminal.zig`, `setCursorStyle`); no pane test sends that sequence.
`PaneConfiguration.graphemeClustering` and `cursorBlink` carry the host's two settings.
`PaneConfiguration.theme` takes a `PaneTheme`: the default foreground, background and cursor color, and the palette entries the theme names, which replace those entries of the library's default palette.
The pane passes them with `GHOSTTY_TERMINAL_OPT_COLOR_FOREGROUND`, `_BACKGROUND`, `_CURSOR` and `_PALETTE`, so OSC 10, 11, 12 and 4 answer with the theme; no theme keeps the library's defaults, which have no foreground, background or cursor color to report.
All of these are `ghostty_terminal_set()` calls before the reader starts, not sequences fed to the parser, so no reply reaches the PTY and the screen does not change.
The Swift suite `StartupTests` reads each answer back through a hex-echo child on the PTY, with the theme and without it.
`yen-direct` passes no theme, so its window does not show YEN's colors.
The blink default and the theme are proven as replies only: no window run shows them.

### Renderer and fonts

The drawer rasterizes the frame model with CoreGraphics and CoreText into a bitmap, one `CTLine` per cell, at the backing scale it is given.
CoreText's cascade list supplies fallback glyphs, a wide cell spans two columns, a grapheme cluster with combining marks draws as one line, and bold and italic use font traits.
It draws the five underline styles (single, double, curly, dotted, dashed) in the SGR 58 color when one is set, strikethrough and overline.
The cursor follows the render state's style and blink flag: a block with the glyph in the background color, a bar or an underline, and a hollow block while the pane is unfocused, as the reference draws it.
The host reports focus through `focus(_:)` and flips `cursorBlinkOn` on its blink timer; a blinking style is hidden in the off phase and a steady one is not.
Input-method marked text draws over the cells from the cursor on, underlined, and never reaches the terminal.
Against the reference it lacks ligatures and shaping across cells, a glyph atlas, Metal and frame pacing, and the configured fallback order and font features; emoji draw from the system emoji font fitted to the cell.

Shaped text is cached per row, keyed on the row's id and its revision; the pipeline gives a row a new revision exactly when it rebuilds the row because the row is new or dirty, so a clean row reuses its shaped cells.
Each `CTLine` takes its color from the context, so selection, inverse and cursor colors never invalidate the shaping.
Kitty images draw from the render state's placement list; the pane copies an image's pixels out of the terminal once per generation, and the drawer makes its texture once per generation.
The library never reuses an image generation, not even in another terminal, and a row revision is unique across panes, so a drawer that two panes share draws each one correctly.
Both caches keep only what the current frame uses, so a shared drawer drops one pane's entries when it draws the other's; each pane keeps its own drawer.
The drawing sits behind the `FrameDrawing` protocol, so a later slice can replace it without touching the other layers, and no budget is claimed for it.

The reference enables the Kitty file, temporary-file and shared-memory media with its temporary folder (`src/termio/Termio.zig`, `.allWithTempDir(global.tmpDirPath())`).
The pane enables all three when the host passes `kittyTempDirectory`, which the host sets to its temporary folder to match, and leaves them off, the library default, otherwise.
A temporary file must sit in that folder and carry `tty-graphics-protocol` in its name, and the terminal deletes it once loaded; a shared memory object is unlinked once read.

### Proof without a window

`93-vt-pane-run.ts` runs `swift test` three times on the clean scratch build with `LIBDISPATCH_STRICT=1` and once under the thread sanitizer, and records the count of tests run, which must be positive, and each test's result; a run fails unless every declared test passed, except the two gated controls, which skip.
In strict mode libdispatch traps the test process when a descriptor closes under a live dispatch source, where it otherwise only logs.
The runner then runs each gated control alone: closing a monitored descriptor must trap, and reading shared state from two threads must make the sanitizer report a race.
Each test starts a real `/bin/zsh -f` on a real PTY with an explicit environment, a scratch `HOME` and `ZDOTDIR` and no history file, renders offscreen, and gives each clipboard effect an injected fake, so no test touches the pasteboard, a window or the operator's state.
The other negative controls in the Swift suite change a cell, answer with the library's default identity, skip the option-as-alt reapply, leave the render-hold callback unregistered, keep the default scrollback limits, move `end_update` and a search tick onto the terminal queue, wait for the host in a clipboard callback, write to the terminal from one, draw without the caches, and turn each Kitty medium off.
The tests drive marked text by calling the `NSTextInputClient` methods on a view in no window, as the input context calls them; the input context's own path inside `keyDown` needs a window.

Each plain run also prints the resident bytes of the library's memory report for three workloads: an empty pane, 10,000 plain lines, and 32 MiB of 80-byte lines with every eighth one colored, the print of `BUD-memory-after-workload`.
The runner records them under `memory` in `report.json`, beside that budget row, with the verdict that the two are not comparable: the pane's number is the terminal's resident pages in a test process, and the budget's is the physical footprint of the whole signed app in a window after its print and keys, which has no reference value yet.
`tests/217` plants a parser state machine, a cell grid, an unchecked result and a missing effect decision, and requires each scan to catch it.
The runner writes `rebuild/vt-pane/report.json` and a few PNG frames; `95-vt-pane-ledger.ts` writes `rebuild/rows/vt-pane-wiring.jsonl` (`VTP`), one row per requirement sentence of the two pane items of the direct backend plan, and the real pane's state for each `PAN` row the throwaway pane did not make work.
What needs a window, a screen or a person stays `needs-window` or `needs-person` with the run that would prove it.

### Wiring ledger

Each `VTP` requirement row is `proven`, `partial`, `not-done`, `needs-window` or `needs-person`.
A `proven` row names at least one check, every Swift check it names passed in `rebuild/vt-pane/report.json`, and it has no gap; any other state names its gap and the run that would close it.
A check is a Swift test in `yen-vt` or one of the offline checks in `tests/217` (`ts:` prefix).
The run record holds the digest of the package sources it ran, and `95-vt-pane-ledger.ts` fails when that digest differs from the tracked sources, so a package change needs a new run of `93-vt-pane-run.ts` before any row counts as executed.
It also fails when the record's library archive digest is not the one `yen-vt/vt-inputs.json` pins, because the sources digest does not cover the pin.
It also fails when the record lacks three clean strict runs, a clean sanitizer run or either negative control.
A `PAN` row that `works` needs every Swift check it names to have passed, a `proven` row needs each Swift negative control it names to have passed, or for a gated control to be recorded as observed, and the memory record needs every workload with a positive byte count from each plain run.
`95-vt-pane-ledger.ts` reads the sentences from the direct backend entry in `_docs/todos.md` and fails when one has no row or two; a line under an item that cites `rebuild/`, `yen-vt` or this section is evidence, not a requirement.
An `ADP` operation is `provided` only when the package gives the host every part of the operation that the direct design needs.
An operation with a missing or untested part is `partial`, and a part the direct design does not need is named in the note of a `provided` operation.
Each `ADP` operation the package provides or partly provides names its tests in `ADAPTER_COVERAGE` (`scripts/rebuild/lib/vt-pane-ledger.ts`): the `yen-vt` tests that call or read one of its symbols and assert on the result.
`95-vt-pane-ledger.ts` fails when a named test is not a `@Test` function in `yen-vt/Tests`, when that function's source, without its comments, names none of the operation's symbols, when the test is not in the run record's `passed_tests` or is in its `skipped_tests`, and when a run of the record failed or skipped a test outside `skipped_tests`.
A function whose source holds another `@Test` does not count as a test function, because a brace in a string makes its source run into the next test.
The rule proves that a passed test names a symbol; that the test asserts on the operation's result is a reading of the test source, and `ADAPTER_COVERAGE` records that reading.
`rebuild/vt-pane/adapter-coverage.json` carries each operation's `checks` and `evidence`: `executed` only for a `provided` operation with at least one check that passes every rule, and `source-inspected` for every other operation, so a `partial` operation never reads `executed` and its note says what is missing.
The thread sanitizer sees only the package's own memory, because the release XCFramework is not instrumented, so a race inside the library is out of its reach; the serial queue and the off-queue refusal are what keep calls on one handle ordered.

### Adopting the package

The tracked host adds `yen-vt` as a local package dependency and runs the fetch step of `93-vt-pane-run.ts`, or an equivalent that keeps the same verification, before it builds.
It calls `VTLibrary.checkCompatibility()` at app start, which settles the pending `OFD` row that compares the header version with the linked library.
It adds `yen-vt/` to `PRODUCT_PATHS` in `scripts/rebuild/lib/upgrade-shipping.ts`, so `64-shipping-commits.ts` requires an upgrade decision for each later package commit.
It lists the release XCFramework and the licenses from the release source tarball in the generated third-party notices; the package carries no file derived from upstream source.

```bash
bun scripts/rebuild/93-vt-pane-run.ts --work <empty scratch folder>
bun scripts/rebuild/94-vt-effect-decisions.ts --check
bun scripts/rebuild/95-vt-pane-ledger.ts --check
```

### Bundle

The host's ReleaseLocal build produces the whole app bundle with no overlay step and no engine rebuild.
It keeps the reference project's Xcode phases, rendered from `bundle` in `rebuild/tracked/project-model.json`, and adds one script phase that runs the reference's bundle-resource driver unchanged.
The only generated-tree files it reads are the engine artifact: `macos/YENKit.xcframework` and `zig-out/share`, each declared by size and SHA-256, in `yen-app/engine.json` and `yen-app/engine-share.json`.

- Resources phase: the asset catalog (also in the plug-in), the Icon Composer icon, the AppleScript dictionary and nine engine `zig-out/share` folders, the same phase and objects as the reference.
- Composed resource folders: `actool` compiles a catalog as one folder, so `yen-app/inherited/macos/Assets.xcassets` and `yen-app/inherited/images/YEN.icon` hold the inherited copies and an entry for each file whose authority is an overlay or a customization; `53 --check` requires each entry to match its authority and nothing else to be in the folder.
- Catalog entries are relative symbolic links; `YEN.icon` entries are copies, because Icon Composer's export, which `actool` runs for the app icon, refuses an entry that is not a regular file (measured), and `53 --check` requires each copy to equal its customization byte for byte.
- Bundle script phase: `scripts/rebuild/lib/tracked-bundle.sh` builds a view folder in `DERIVED_FILE_DIR` that holds one link for each path `yen-terminal/customizations/bundle-yen-resources.sh` reads, each to its authoritative file, and runs that driver on the built app with a cleared environment; a read of a path the view does not hold fails the build.
- The phase declares the products the driver edits in place (`Info.plist`, `YEN.icns`, the `locale` and `yen` folders) as inputs, so Xcode runs it after the tasks that write them, and runs it on every build, because Xcode refuses a second producer of one output.
- The driver's `PATH` drops Xcode's own tool folders, so `swiftc` resolves to the `/usr/bin` shim that picks the SDK, as in the reference.
- Declared host tools: `54` puts wrappers for the five traced host tools of `rebuild/build/declared-inputs.json` (`git`, `msgfmt`, `msgunfmt`, `node`, `python3`) on `PATH`, after each digest matches.
- Coverage: the scheme's test plan turns coverage on and `xcodebuild` applies it to a plain build, so `54` passes `CLANG_COVERAGE_MAPPING=NO` to a build; the reference builds `-target YEN`, which has no test plan.

| Row | Reference producer | Host |
|-----|--------------------|------|
| `app-target`, `test-host-unit`, `test-host-ui` | `zig build` (`scripts/lib/build-release-phases/04-build.sh:246`) runs the generated project's ReleaseLocal build (`yen-terminal/overlays/build.zig:337`) | The same targets compiled from tracked sources ([Admission](#admission)) |
| `dock-tile-plugin` | The same build and the `Copy DockTilePlugin` phase | The same target and copy phase |
| `app-intents-metadata`, `interface-nibs` | Xcode's metadata extraction and `CompileXIB` on the synchronized `Sources` group | The same tasks on the overlay `Sources` group |
| `applescript-dictionary` | Resources phase on `macos/YEN.sdef` (`scripts/lib/overlay-phases/02-renames.sh:96`) | Resources phase on `yen-terminal/overlays/macos/YEN.sdef` |
| `icons-asset-catalogs` | `actool` on the catalog and the icon; `01-themes.sh:6` copies `Yen.icns`; `02-cli-resources.sh:33` copies the menu mark | `actool` on the composed folders; the driver copies `customizations/icons/Yen.icns` through the view and the menu mark |
| `info-plist-version` | `ProcessInfoPlistFile`, then `02-cli-resources.sh:29` writes the version and commit keys | The same task with the model's settings, then the same driver lines; the proposal's build-time read of `version.json` is not taken, because the driver already does it |
| `sparkle-framework` | The Sparkle package at `Package.resolved`, embedded by Xcode | The same package and resolved file |
| `engine-library`, `fonts`, `shaders` | `zig build` | The engine artifact, linked in place |
| `engine-share-resources`, `terminfo` | Resources phase folders `../zig-out/share/<name>` | The same folders, read from the engine artifact |
| `locales`, `shell-integration`, `themes` | The `share` folders, then `06-locales.sh:19`, `05-shell-integration.sh:30` and `01-themes.sh:207` | The same folders, then the same driver |
| `cli-resources`, `bundled-tools`, `file-browser`, `notices`, `thumbnailers` | `02-cli-resources.sh`, `03-binaries.sh`, `04-yazi.sh` | The same driver through the view; the view holds each thumbnailer folder as a real folder of links, so `build.sh` writes its binary into the build folder, never into the checkout |
| `entitlements` | `02-renames.sh:91`, then `03-sign.sh:100` | `CODE_SIGN_ENTITLEMENTS` names the inherited copy ([Host layout](#host-layout)) |
| `code-signing` | `03-sign.sh` with the Developer ID identity | Xcode's ad-hoc signature; the Developer ID signing is release-only |
| `dmg`, `notarization`, `sparkle-update-feed` | `04-dmg.sh`, `05-metadata.sh`, `07-appcast.sh` | Release-only; not in the host build |
| `arch-gate`, `fingerprint-gate` | Release gates on the built product | Release gates; the host bundle passes the required-resources gate (`57`) |
| `generated-tree` | `03-overlays.sh:17` | None: the host reads no generated-tree file but the engine artifact |

#### Comparison

`scripts/rebuild/57-host-bundle.ts --snapshot --work <folder>` records the host ReleaseLocal bundle and the reference bundle `yen-terminal/ghostty/zig-out/YEN.app` into `rebuild/tracked/bundle-snapshot.json`; property lists keep one digest per key, so no value is committed.
The snapshot names the commit each bundle was built at (`built_at`, read from `YENCommit`).
It also names the host inputs its host bundle was built from (`host_inputs`, [Recorded builds](#recorded-builds)): a bundled source that changes later changes that digest, so the snapshot is never read as a record of sources it was not built from.
`57 --check` compares the two path by path offline and writes one `HBN` row per path with its `BND` row and host mechanism.
A path in one bundle only, a changed type and changed bytes are differences, except under five rules:

- `signature`: a `_CodeSignature/CodeResources` counts by presence only.
- `macho-signature`: a Mach-O file is compared without its signature and with each slice's `__LINKEDIT` vmsize zeroed, because `codesign --remove-signature` keeps the size the removed signature needed.
- `macho-structure`: a thin Mach-O file whose bytes still differ is compared by its section names, the strings of its literal sections (C strings, Objective-C class, method and type names, Swift reflection names), its exported and imported symbol names and its linked libraries.
  It settles the dock tile plug-in, and the app executable while both bundles compile the same sources; neither can be byte-equal: each holds the paths of its checkout and its build folder in its debug map, and two host builds of the same sources in one folder differ in the app executable's Objective-C stub order and UUID (measured: 1,051 bytes in `__objc_stubs`, one in `__stubs` and the 16 of the UUID; the plug-in was byte-equal).
  A source change after the reference commit adds or removes strings, so the file is then a difference that needs a recorded cause.
  The rule does not compare code bytes or layout; `56 --check` compares the compiled sources per target and the linked libraries with the reference build.
- `asset-catalog-time`: `assetutil --info` without its `Timestamp` and without the name and digest of each app-icon rendition, which a second export of the same icon renews (measured: seven renditions).
- `app-intents-order`: App Intents metadata, and no other file, as JSON with keys and array elements sorted.

Every remaining difference needs a cause in `rebuild/tracked/bundle-differences.json`; a difference without one, an empty cause and a cause that matches nothing fail.
A recorded difference accepts any content of its file, so a cause for a Mach-O file must also name what differs.
The snapshot keeps the difference of each thin Mach-O file whose structures differ (`structure_deltas`): per structure part, one digest for each string that only one bundle holds.
The cause lists those strings in clear text (`structure`), and the check fails unless they are exactly the snapshot's; `57 --snapshot` prints them to the terminal.
A Mach-O file with no structure to compare cannot be recorded, and neither can a difference in order or count alone (`tests/219-rebuild-host-bundle.test.ts`).
The snapshot also runs `verify_bundle_required_resources` on the host bundle and on an APFS clone without `terminfo`, which must fail on that class; the clone is unregistered and removed.

#### Build toolchain

The reference bundle was built with Xcode 27B52 and SDK 26B118, the host with the candidate's 27C47 and SDK 26C57, and Xcode writes its own version into the bundle.
One cause in `bundle-differences.json` covers those places (`toolchain`, `scripts/rebuild/lib/toolchain-cause.ts`), and it holds only while its two toolchains are the ones `rebuild/reference.json` records and the candidate pins (`CANDIDATE_TOOLCHAIN`).
It lists each place exactly, and anything else that differs stays a finding (`tests/296-bundle-toolchain-cause.test.ts`):

- The app's and the Dock tile plug-in's `Info.plist`: the 7 keys `BuildMachineOSBuild`, `DTPlatformBuild`, `DTPlatformVersion`, `DTSDKBuild`, `DTSDKName`, `DTXcode` and `DTXcodeBuild`, each with its value in each bundle.
- Both `Assets.car` files: only the header fields `AssetStorageVersion`, `Authoring Tool` and `MainVersion`; every other entry must be equal under the asset-catalog rule.
  That rule leaves out the name and the digest of each app-icon rendition the build exports, because the name holds a new identifier, the exporting process id and a counter at every build, and the encoded image's digest changes with it, also between two builds on one toolchain; the rendition's size, scale, encoding, compression and size on disk are compared, and so is every other rendition with its digest.
- `Metadata.appintents/version.json`: `toolsVersion`, and the key `platformFamily` with the value `macOS`, which 27C47 adds.
- `Metadata.appintents/extract.actionsdata`: only `/generator/version`.
- `Contents/MacOS/yen`: 6 imports the SDK adds for protocol requirements with default implementations, `AppEntity.authenticationPolicy` (2) and `PHPickerViewControllerDelegate`'s primary and secondary actions (4), on top of the strings the source cause names.
  The cause lists each with its library and as weak, and the snapshot reads both from the built executable (`nm -m`); a strong one, one from another library or one the executable does not import new is a finding.
  The deployment target is macOS 27.0 in both `LC_BUILD_VERSION` and `LSMinimumSystemVersion`, so a system library that lacks one leaves it unbound instead of stopping the launch.
The snapshot keeps what the cause is judged on (`toolchain_facts`): each catalog header key and the digest of the other entries, each App Intents toolchain field and the order-free digest of the rest, and the library and weakness of each import only the host has, with the deployment target, of each Mach-O file whose structure differs.
It also keeps the SHA-256 of each such file, of each property list and of each `_CodeSignature/CodeResources`, with the digest of each sealed entry and of the record's rules and frame, so another record of the same bytes can be tied to what 57 judged.
Each catalog digest carries the version of the tool that made the dump (`catalog_reader`, the dump's `DumpToolVersion`), because the dump of one file changes with the reader.
Every other judge that meets a covered file reads this one cause through `scripts/rebuild/lib/bundle-toolchain.ts` and keeps no list of its own (`tests/300-toolchain-cause-judges.test.ts`):

- The matrix `IAC-bundle-plist` row accepts a listed key of the app's `Info.plist` only at the cause's value on each side, while the cause holds and the candidate root was built on the cause's host toolchain; any other key that differs is a finding.
- The guest CLI static part accepts a covered file only when the release's and the candidate's bytes are the ones the snapshot's reference and host hold; a property list must differ in exactly the listed keys.
  A bundle's `CodeResources` is derived: it stands only when the sealed entries that differ are exactly the covered files it seals, and every other entry and rule is equal.

`54-tracked-build.ts --drop <path>` takes one overlay Swift source out of the plan for one run and records the build in `rebuild/tracked/drop-builds.json`; a fresh and an incremental build each compile the target without it, where the reference's incremental build still compiles a removed overlay file (`rebuild/build/controls.json`, `removed-source`).
Without `--clean` the run is refused unless an earlier build in the work folder compiled the file, so an incremental receipt starts from a build that held it.

```bash
bun scripts/rebuild/57-host-bundle.ts --check
bun scripts/rebuild/54-tracked-build.ts --work <scratch folder> --through all --config ReleaseLocal --action build --clean --record
bun scripts/rebuild/57-host-bundle.ts --snapshot --work <scratch folder>
```

### Direct pane app

`yen-direct/` is the smallest real AppKit app on the direct backend: one window whose content view is one `yen-vt` `PaneView`, running the user's login shell, and the public libghostty-vt release as its only engine.
At start it compares `GHOSTTY_VT_VERSION` with `ghostty_version()` and, on a difference, prints one refusal line naming both versions and exits 3 before AppKit starts.
Edit > Paste goes through `ghostty_terminal_paste()`, and text that needs confirmation asks in a sheet before anything is written.

`78-direct-app.ts` verifies the pinned release as `93` does, stages `yen-vt` and `yen-direct` in scratch with no checkout, overlay or generated tree, and builds with `swift build -c release`.
It assembles and ad hoc signs `YenDirect.app`, then judges it into `rebuild/vt-direct/build.json`: `68-linked-engines.ts --direct` with no problem, one file holding an engine, no framework, every Mach-O file arm64 only, and no path of the work folder, checkout or home folder outside the executable's debug map.
A path is allowed only when its whole string is a debug-map entry (`N_OSO`, `N_SO`, `N_SOL` or a Swift module `N_AST`), and the receipt keeps a count per rule, never a path.
The negative control is the same app built on a copy of the XCFramework whose `version.h` names 1.0.3; both bundles are packed as archives whose digests the receipt holds.

`78 --check` reads the receipt offline and fails on:

- A receipt of another pin than `yen-vt/vt-inputs.json`, or another bundle identifier, main executable or signature than the ad hoc signed `YenDirect.app`.
- A receipt built from other `yen-vt` or other `yen-direct` sources than the tree's, each with its own message.
- A linked-engine finding, a check outside direct mode, an executable whose engine is not the static release alone, a second engine file, or a framework.
- A Mach-O file that is not arm64 only, or a local path outside the debug map.
- A negative control on the pinned header or equal to the app.
- A LaunchServices record left under the work folder, or a private token.

The receipt holds the digest of each staged package copy, the bytes the build compiled: for `yen-vt` the Swift, C and header files, the same digest `93-vt-pane-run.ts` records, and for `yen-direct` those files plus the bundle template `bundle/Info.plist`, which the bundle takes from the staged copy.
`78 --check` digests the tree the same way, so a change to either package fails it until `78` runs again; `79` then runs again on the new archives, because `79 --check` compares the guest record's archive digests with the receipt's.

`79-direct-guest.ts` clones the stopped baseline on the second Mac, installs both bundles, and runs the negative control directly and through `open`, then the app through `open` with `--self-test`.
The self-test drives its own window in-process and writes a report of counts and booleans: window, resize with `stty size`, a typed command read back from the screen, a double-click selection, marked text, paste with its confirmation sheet from a private pasteboard, a layer bitmap, the guest's window list, the shell's exit and teardown.
It uses no system pasteboard, no synthetic system event and no capture; the window list records owners and counts, never titles.
The guest session keeps Setup Assistant in front, so the app shows its window but never becomes active: keys go to the window, the double click to the view and Edit > Paste through the view's responder chain, and each step records the route it took.
`VDA-guest.active-routing` stays not observed until a run where the window is key, and `VDA-person.window-seen` needs a person who sees the window, types into it and pastes with the system pasteboard.
The steps are the app's own report.
From outside the app, the harness records the digest of each installed executable, the installed bundle's identifier and signature, the app's window count in the guest's window list, whether the app ended by itself, the processes it left and its crash reports.
The record and the `VDA` rows hold no guest user or host name; `79 --check` judges them offline against the receipt and fails on:

- An archive or executable digest that differs from the receipt's, or an installed bundle with another identifier or signature.
- A negative control that did not exit 3 with a refusal naming both versions, directly and through `open`, or that left a window, a process or a report.
- A missing, repeated, unknown or failed step, a report of another library version, or a pane error.
- A window list without the app's window, an app that did not end by itself, a process or crash report it left, or a clone left behind.
- Stale `VDA` rows, or a private token.

`OFD-version.app-start` stays pending.
It asks for the start comparison in the candidate app, which does not link the library, because this version ships on the extracted host; the direct pane app is evidence for the Phase 4 exit decision, and `VDA-start.version-match` and `VDA-start.version-mismatch` hold its two halves.

To launch the kept bundle by hand, unpack the archive from `--keep` and open it:

```bash
bun scripts/rebuild/78-direct-app.ts --work <empty scratch folder> --keep <folder>
tar -xzf <folder>/yen-direct-app.tgz -C <folder> && open <folder>/YenDirect.app
bun scripts/rebuild/78-direct-app.ts --check
bun scripts/rebuild/79-direct-guest.ts --check
```

## Phase 3 exit check

`scripts/rebuild/58-host-exit.ts` turns the Phase 3 exit text of `_docs/todos.md` into `rebuild/rows/host-exit.jsonl` (`HEX`, kind `record`), one row per requirement, and `rebuild/tracked/host-exit.json`.
A row is `proven` only when `58 --check` recomputes it from committed records with no finding; every other row is `open` and names the run it needs and who can do it.
`--check` reads committed data only and runs offline.
The current check proves 14 of the fifteen rows, and none fails.
`HEX-matrix-non-vt-rows` stays open: its offline part is the stored offline matrix of the current candidate, and its native, signed-app, human and hardware rows need their own runs.
`HEX-running-verify-copy` is the guest observation in `verify_copy` of `rebuild/tracked/host-exit-runs.json`.
The menu-edit copy showed the new title with Settings enabled, and the drop copy showed the old title with Settings disabled.
The disposable guest was deleted, and the baseline guest was left stopped.

| Requirement | Row | How `58 --check` decides it |
|-------------|-----|-----------------------------|
| A visible menu edit, built without overlays or an engine rebuild | `HEX-menu-edit-build` | The `menu_edit` run in `rebuild/tracked/host-exit-runs.json`: a passing `54` receipt, the new title in the built `MainMenu.nib`, the generated tree's `MainMenu.xib` unchanged in bytes and time, the engine artifact unchanged, and the overlay restored |
| A removed Swift source, built the same way | `HEX-source-removal-build` | The fresh and the incremental build of `rebuild/tracked/drop-builds.json` ([Comparison](#comparison)) |
| Both shown in a running verify copy | `HEX-running-verify-copy` | Open: no agent may show a window on the shared Mac |
| Matrix rows that do not depend on the VT backend, run against both builds | `HEX-matrix-non-vt-rows` | Open: the row counts the independent rows by area and by the kind of test that covers them, and those that [ran on both builds](#offline-rows-on-both-builds); the native tests have run on no host build |
| `Info.plist` keys, resource paths, App Intents metadata, linked libraries | `HEX-diff-info-plist`, `HEX-diff-resource-paths`, `HEX-diff-app-intents`, `HEX-diff-linked-libraries` | `57-host-bundle.ts`'s offline comparison with no finding, every App Intents path equal, equal under a rule, or listed by the toolchain cause while `57` finds nothing against that cause (the candidate builds with another toolchain than the reference bundle; the row names the cause and the paths it rests on), every Mach-O path equal, equal under a rule or different by a named structure difference that names no library, and a snapshot of this tree's host inputs |
| Entitlements, designated requirement, signing identity | `HEX-diff-entitlements`, `HEX-diff-designated-requirement`, `HEX-diff-signing-identity` | The recorded signatures of both bundles, a cause in `rebuild/tracked/signature-causes.json` for each difference, and a record of this tree's host inputs |
| Removing one test file fails the exit | `HEX-control-test-file` | The recorded control, and the committed build-for-testing lists replayed without its file |
| Removing one `Info.plist` key fails the exit | `HEX-control-plist-key` | The recorded control, and the committed snapshot replayed without its key |
| Admitted files against the matrix | `HEX-admission-count` | The `THA` rows joined with each source's `INV` label, and a walk of every synchronized group folder (`GROUPS` in `lib/tracked-host.ts`) |
| Docs and gates | `HEX-align-docs-gates` | The citing sentences, cited anchors and named paths of the three owner docs, with no claim that the tracked host ships ([Docs and gates](#docs-and-gates)); the gates are the run at the branch tip of the change |

### Recorded builds

The four bundle rows and the three signature rows rest on a recorded host bundle, so each is proven only for the tree that bundle was built from.
`scripts/rebuild/lib/host-inputs.ts` gives the host inputs as one digest over the tracked files a host build reads: `yen-app/`, `yen-terminal/overlays/`, the bundle phase script and each tracked source of the bundle driver's view.
`54` stamps its work folder with that digest after a passing build, and marks a build with `--drop`, `--drop-test` or a partial `--through` as a scratch build.
`57 --snapshot` and `58 --signatures` refuse a folder with no stamp, with a scratch build's stamp, or with the stamp of other inputs than the tree holds, and each record keeps the digest (`host_inputs`).
A build that ran with a scratch edit in place carries that edit's digest, so a folder is refused after a control or a menu edit; record the snapshot and the signatures first.
`58 --check` compares each record's digest with the tree: when they differ, the row is `open` and names the build to record, and the receipt prints `inputs=changed(<rows>)`.
An open row is not a finding, but the committed rows are then stale, so the check fails until `58` rewrites them as open or the host is built and recorded again.
The menu edit, the source removal and the two controls each prove a mechanism on the build they ran in, so they do not follow the host inputs.

### Signatures

`58 --signatures --work <54 work folder>` reads, for the app and each nested code item of both bundles (the dock tile plug-in, Sparkle's framework, helpers and XPC services, and each loose Mach-O file), the signing identifier, the signature kind, the team, the code-directory flags, the designated requirement and one digest per entitlement key, with `codesign -d` only.
A team identifier is kept as a digest, and the designated requirement keeps its form with each cdhash and team value replaced.
The host signs ad hoc and the release signs with the Developer ID identity in `scripts/lib/finalize-build-phases/03-sign.sh`, so most fields differ by design.
Each difference needs a cause in `signature-causes.json`: a cause names one key or a glob over code items, and may bind the host and reference values, so a cause for an ad-hoc host never covers another change.
An entitlement cause names one key, so an entitlement that differs with no cause is a finding, and a cause that covers nothing is stale.

### Controls

`54-tracked-build.ts --drop-test <path>` builds the test targets for one run without one test-target Swift file, and `58 --control test-file` must then fail, naming the file, because the compiled test list lacks an admitted file.
`58 --control plist-key --key <key>` removes one key from the host's `Info.plist` authority (`yen-app/inherited/macos/YEN-Info.plist`) for one incremental ReleaseLocal build through `54`, restores the file on success and on failure, and must fail naming the key, because the bundle's keys no longer match the reference's under the recorded differences.
`58 --menu-edit` changes one title in `yen-terminal/overlays/macos/Sources/App/MainMenu.xib` for one incremental ReleaseLocal build through `54` and restores it.
Each scratch edit of a tracked file, and `54`'s rendered project, is restored when the run ends, when it fails, and when SIGINT, SIGTERM or SIGHUP ends it (`scripts/rebuild/lib/scratch-restore.ts`).
`tests/225-rebuild-host-exit.test.ts` replays both controls on the committed records, so weakening either check fails the suite.

### Unplanned files

The host compiles each overlay folder through a file-system synchronized group, and its exceptions exclude only files the plan names, so a file added under such a folder with no `host-admission` row would compile with no row.
`58` walks every file under each synchronized group folder and fails on one that no plan entry names as its host path, and on a group folder that holds no file; the row records the count of files walked.
A shipping fix that adds a YEN-owned file must therefore be admitted before the host builds.

### Docs and gates

`_docs/01-architecture.md`, `_docs/05-infrastructure.md` and `_docs/09-quality.md` describe the line that ships and cite this document where a reader needs a tracked host fact.
`CITES` in `scripts/rebuild/lib/host-exit-docs.ts` names each citing sentence by a phrase it holds and the anchor it links.
`58 --check` fails when one of those sentences is gone, when one of the three docs cites an anchor this document lacks or a heading it has more than once, when a rebuild path, bare rebuild script name or relative link they name is not in the tree, and when a clause that names the tracked host says, without a negation, that it ships, builds or produces a release, is the release pipeline, replaces the release scripts or is authoritative.
The ships rule matches a fixed list of wordings, so it does not catch every way to say it.
The public surfaces in `PUBLIC_SURFACES` describe the app that ships, so `58 --check` also fails when one of them names the tracked host, `yen-app`, `yen-vt`, `yen-direct`, `libghostty-vt` or a rebuild script before the release.
`tests/227-rebuild-host-docs.test.ts` breaks a copy of the committed docs once per rule and requires each break to fail.
The public pages (`README.md`, `CONTRIBUTING.md`, `public/llms.txt`, the `/#guide` manual and the privacy and terms pages) state nothing about the tracked host, and the row does not check them.
The gates half of the row is the run of the `AGENTS.md` gates at the tip of the branch that aligned the docs; the row names that run and does not repeat it.

### Offline rows on both builds

The offline tests run the CLI, the shell integration, the file browser configuration and the bundled tools from a source tree.
A tree whose product files have the digests of a bundle's files therefore runs that bundle's bytes, with no app launched and no file inside a bundle executed.

`100-offline-matrix.ts --run` makes three clones of the tracked files: one with the candidate's product files, one with 1.313's from the release's app commit, and one with none.
Each clone answers git from its own throwaway `--mirror --shared` copy of the checkout's git, with HEAD detached at the checkout's commit and a copy of its index, so a test that writes to git changes only that copy (`isolatedGit`, `tests/256-offline-matrix.test.ts`).
Each side writes its own JUnit report in the work folder (`report-<side>.xml`), so the text of a failure stays after the later sides run.
A run on uncommitted files lists them from an index that `scratchIndex` builds outside the checkout, with its objects in a scratch folder that each clone reads as a second alternate, so the run changes no object, ref, index or config of the checkout.
It refuses a product file whose digest the candidate's manifest (`root.json`) or the release's file list lacks, and runs each test file of an independent row in each clone.
The vendored tools are the same pinned files in the first two clones.

A loaded host fails tests on time limits: runs at a 1 minute load average of 108 to 135 and of 644 failed 20 and 34 tests that way, and repeats under 15 failed none.
The run therefore samples the 1 minute load average at its start, every 30 seconds and at its end, and the record states the start, peak and end values, the sample count and the limit (`host_load`).
A run whose start or any sample has a 1 minute load average above 60 writes no record, leaves the committed one as it was, exits non-zero and prints `VOID|offline-matrix|peak=<n> limit=60`; it stops after the side that is running.
A load it cannot read fails the run the same way.
The limit is `LOAD_LIMIT` in `scripts/rebuild/lib/offline-matrix.ts`, and no variable or flag raises or skips it (`tests/283-offline-matrix-host-load.test.ts`).

A row counts as run on both builds when every test of its file passes on the candidate's files and on 1.313's, and the file does not pass with no product file.
A test that fails on 1.313 needs an entry in `scripts/rebuild/lib/offline-matrix-causes.ts` that names the later change it tests.
A file that passes with no product file tests a script or a document of the repository, so it says nothing about a build, and its rows are counted apart.
A bundle carries no copy of a compiled source, so the overlays and the thumbnail helpers come from the sources of each build: the host inputs bind them to the candidate, and the app commit binds them to 1.313.

Seven rows ask about a signed or a running app, and `scripts/rebuild/lib/matrix-records.ts` judges them from the committed records: the fingerprint scan, the login shell of a persistent pane, the architecture, entitlements, `Info.plist` and structure of the bundle, and the engine's shell resources (`tests/260-matrix-records.test.ts`).
The `Info.plist` row reads the build-toolchain cause for its 7 keys ([Build toolchain](#build-toolchain)).
The shell-resources row compares the file names under the 8 resource folders of `root.json` with the release's list.
It reads the terminfo clause from the guest automation runs of the signed candidate (`au-shell-candidate-*`): in each shell `infocmp -x xterm-yen` exits 0, and with `TERMINFO` and `TERMINFO_DIRS` unset it finds no entry.
That row depends on the VT backend, so the receipt counts it as `recorded_vt` and the Phase 3 exit leaves it out (`tests/256-offline-matrix.test.ts`).
A row a record judges is counted by that record alone, also when its test ran on both builds, and a failure of that test is still a finding (`tests/256-offline-matrix.test.ts`).

Without `--check`, `100` writes the status of each row in `RECORD_ROWS`: every judged row except the login-shell row, which `13-runtime-capture-rows.ts` writes.
A row with no finding passes and names the records its judge read; a row with a finding stays pending with the finding in its notes.
`EPV-artifact-fingerprints` stays pending: no record says which rule of `scripts/lib/fingerprint-allowlist.txt` covered each finding of the scan, so the clause that every allowlist entry is used has no evidence.
`--check` fails when a committed row differs from what its judge gives.

The tests of 185 rows ran on both builds, and the records judge 6 more.
An automated row that neither covers says in its `notes` which guest runner, native suite or step of the operator shows it, or which defect both builds have.
The exceptions are the `+boo`, `+crash-report` and `+show-config` rows of `ghostty-baseline`, which `22-baseline-compare.ts` writes: `98-guest-cli.ts` runs the three actions on both apps.
A test marked as failing states a contract that neither build meets and names its `BDF` row; the fix turns it red until the marker goes.
The source fixes the contracts of `tests/259` and `tests/265` that were marked so (`BDF-app.detect-left-at-exit`, `BDF-app.changed-files-no-match`, `BDF-app.ide-needs-python3`, `BDF-app.debug-start-reads-stale`), so their tests fail on 1.313, and a matrix run on a build with the fixes needs a cause for each in `offline-matrix-causes.ts`.
The row of the live site (`tests/10-production.prod.ts`) is not part of the run.

`100 --check` fails after a change of a product file, of one of the test files or of the candidate build, on a skipped or failed test, on a cause that no failure needs (`tests/256-offline-matrix.test.ts`), and on a record that states no host load or a peak above the limit (`tests/283-offline-matrix-host-load.test.ts`); `58` takes the count from it.

```bash
bun scripts/rebuild/100-offline-matrix.ts --run --work <empty scratch dir>
bun scripts/rebuild/100-offline-matrix.ts --check
```

### Matrix rows and the VT backend

The matrix is the acceptance sets with a check: `entry-identity`, `entry-ide-flags`, `entry-privacy`, `entry-sessions`, `entry-shell-cli`, `entry-workspace`, `ghostty-baseline`, `inventory-acceptance` and `upstream-vt`.
A row depends on the VT backend when the engine produces its behavior: every `upstream-vt` row, the configuration, value, keybind and theme rows of `ghostty-baseline`, the terminal identity replies of `entry-identity`, and the engine rows of `inventory-acceptance` that `VT_RULES` in `scripts/rebuild/lib/host-exit.ts` names with a reason; this classification is `source-inspected`.
The offline tests that the other rows cite have run on the files of both builds ([Offline rows on both builds](#offline-rows-on-both-builds)); the native tests need a launched test host, so none has run against a host build.

```bash
bun scripts/rebuild/13-runtime-capture-rows.ts --check
bun scripts/rebuild/58-host-exit.ts --check
bun scripts/rebuild/54-tracked-build.ts --work <scratch> --through all --config ReleaseLocal --action build --clean
bun scripts/rebuild/04-capture-runtime.ts --work <scratch 2> --tar <dir>/YEN-signed.tar --quiet 120
bun scripts/rebuild/04-capture-runtime.ts --work <scratch 3> --tar <dir>/YEN-signed.tar --sessions on --quiet 120
bun scripts/rebuild/13-runtime-capture-rows.ts --check
bun scripts/rebuild/57-host-bundle.ts --snapshot --work <scratch>
bun scripts/rebuild/58-host-exit.ts --signatures --work <scratch>
bun scripts/rebuild/58-host-exit.ts --menu-edit --work <scratch> --from <title> --to <title>
bun scripts/rebuild/58-host-exit.ts --control plist-key --work <scratch> --key <key>
bun scripts/rebuild/54-tracked-build.ts --work <scratch 2> --through all --config Debug --action build-for-testing --clean --drop-test <path>
bun scripts/rebuild/58-host-exit.ts --control test-file --work <scratch 2> --file <path>
```

## VT core replay

`scripts/rebuild/76-vt-replay.ts` feeds the same synthetic byte streams to the reference terminal core and the released `libghostty-vt` 1.0.2 and compares what each holds afterwards.
`--run --work <scratch>` builds and runs both cores in scratch and writes `rebuild/replay/run.json`; the default and `--check` modes read that record, compare again, and write or check the `vt-replay` (`VRP`) and `vt-replay-open` (`VRO`) rows.
`tests/226-rebuild-vt-replay.test.ts` holds the negative controls and checks the committed record offline.

### Reference side

The reference core is the library target (`zig build -Demit-lib-vt=true -Doptimize=ReleaseFast`) of the generated mirror at the engine pin in `rebuild/reference.json`, the engine of YEN 1.313.
The script builds it from an APFS clone of the mirror under `sandbox-exec`, with the network denied, writes allowed only in the build root and the per-user temporary and cache folders, an empty environment, and Zig 0.17.0; the packages come from the mirror's `zig-pkg`, so the build is offline.
It then reads every input the Zig cache manifests name and judges each against `rebuild/rows/source-files.jsonl`: 593 of 906 inputs are files the app engine unit (`zig:compile:src/main_c.zig`) compiled, with the same SHA-256; the other 313 are build scripts, package manifests and packages the app engine does not compile, and none is under `src/terminal`.
A clone file whose bytes differ from its row, or from the digest Zig recorded, fails the run.
The library is built with `artifact=lib`, `c_abi=true` and `oniguruma=false`; the app engine uses `artifact=.yen`, which changes the default Kitty image storage limit (10 MB for the library, 320 MB for the app) and leaves the library without PNG decoding.
The app answers queries through `src/termio/stream_handler.zig`, which the library target does not compile, so replay compares the library's stream handler on both sides; the driver gives both cores the 1.313 identity answers of `entry-identity` (DA1, DA2, XTVERSION, size and color scheme).

### Driver

`scripts/rebuild/lib/replay-driver.c` compiles with `-Werror` against each core.
The mirror's headers, with the YEN branding reversed, equal the release headers except two version lines and two comment lines, and the run fails on any other line; a generated header maps each of the 216 `yen_*` functions of the reference archive to its `ghostty_*` name.
The run requires the reference driver to define only `yen_*` functions and the candidate driver only `ghostty_*` functions (209 each).
For each stream and chunking the driver prints the screen and scrollback cells (text, width, resolved style, cell background, hyperlink, protection, semantic content), row flags, cursor, 34 modes, colors and palette, title, working directory, Kitty keyboard flags, Kitty images and placements, every reply byte, and every host callback in order.

### Streams and chunkings

`lib/replay-streams.ts` holds 39 streams: 32 of its own and the seven streams of `69-zmx-replay.ts`.
They cover the alternate screen, reflow on resize, cursor movement and save and restore, scroll regions, SGR colors (16, 256 and direct), wide and combining characters, emoji with variation selectors and ZWJ, tabs, erase and insert, OSC 8 links, the OSC title, bracketed paste and mouse modes, DA, XTVERSION, DSR and DECRQM queries, color queries, synchronized output, Kitty graphics and keyboard queries, charsets, malformed input, semantic prompts, RIS and in-band resize, and the fixtures of two upstream change rows: a reflow across pages (`VTC-9f5ca91112c9`) and the kitty drag source (`VTC-c83edf15b4db`).
The comparison reads the state a stream leaves, so `final-state` and `modes-left-set` leave set what the other streams set and reset again: a protected cell, a palette entry, the dynamic colors, Kitty keyboard flags, a pen, a pending wrap, the parser inside a CSI, and each of the 34 modes away from its default.
`lib/replay-chunk.ts` writes each stream whole, byte by byte, in fixed pieces of 2, 3, 7 and 64 bytes, and in four seeded random splits of 1 to 13 bytes; across all streams the chunkings make 126,651 cuts, 78,087 inside an escape sequence and 7,379 inside a UTF-8 sequence.

### Results

A driver process that does not exit 0 is a result: `lib/replay-run.ts` records its exit status (128 plus the signal number for a signal), its signal and its panic line for that chunking, and the run goes on.
Within each core every chunking of every stream ends as the whole write does, and 770 of the 780 driver processes exit 0: the candidate panics on `reflow-grapheme-pages` at all ten chunkings.
36 streams are equal across the cores; the three that differ have a cause in `lib/replay-causes.ts`:

| Stream | Difference | Cause |
|--------|------------|-------|
| `clear-at-prompt` | ED2 while a command runs: the candidate keeps the erased screen as scrollback | `VTC-b3210e27a30e` |
| `kitty-storage-limit` | A chunked load past the limit: the reference answers ENOMEM, the candidate EINVAL | `VTC-7e87c995ddfc`, `VTC-dd63f6986ebf` |
| `reflow-grapheme-pages` | Widening moves a joined row of grapheme clusters to a new page: the candidate panics (`unexpected copy row failure`, SIGTRAP), the reference completes | `VTC-9f5ca91112c9` |

The matching control streams `clear-without-command` and `kitty-first-chunk-limit` are equal.
`reflow-grapheme-pages` is upstream's test of the fix ("PageList resize reflow moves a joined row that outgrew its source page") written as bytes at 200 columns and widened to 400.
The candidate's panic message is the one `moveLastRowToNewPage` raises when the row does not fit the new page, and the reference keeps all 160 combining-mark and 10 ZWJ clusters and the link of the cell after them, the assertion of upstream's test.
The stream opens 4,000 links to fill the page's link set: the reference keeps all 4,000 cells and the links of 1,663, and sets its processing-error flag.
`kitty-drag-source` is equal and gets no reply on either core: neither C API installs a drop or drag effect, so both stream handlers return before the drag-source code, and the stream cannot show `VTC-c83edf15b4db`, which stays pending.
`prompt-wide-wrap` is equal: the one `Screen.zig` hunk that marks a wrapped prompt row is in the test helper `testWriteString`, and the runtime path is the same in 1.0.2.
`VTC-1cc29db489e0` (prompt click-to-move) and the other pin-only rows that need a mouse click or the app's handler have no library entry point, so replay does not reach them.

### What the generator refuses

`76-vt-replay.ts` fails, with or without `--check`, on a record that cannot carry the comparison:

- The record does not name this tree's driver source, pinned release (`yen-vt/vt-inputs.json`) or reference commits (`rebuild/reference.json`), or a stream, a chunking or the key lists changed since the run.
- A driver defines functions of the other library, the reference inputs are not app engine files plus build files, or a library-only input is under `src/terminal`.
- A chunking ends otherwise than the whole write inside one core, a driver process does not exit 0 in a stream whose exit difference no cause explains, or the key matrix or synchronized-output row fails.
- A difference has no cause, or a cause explains no difference or another number than its entry says (44, 1 and 1), so a new difference cannot hide in a stream that already has a cause.
- A crash is not the one its cause names: the core, the exit status and the panic line must match, and the other core must exit 0.
- A field of the final state, or one of the 34 modes, keeps its default value in every stream of a core, because two cores always agree on such a field.

The three observed differences also show that the sides are two cores: with one core on both sides each cause explains nothing, and the generator fails.
No stream sets the processing-error flag, so the comparison of that flag proves nothing.

### Library-level host comparisons

Three `VRO` rows settle at library level what the library alone can:

- `VRO-key-matrix-library` runs 28 key events under 24 encoder settings through each core's key encoder; all 672 cells are equal, and flipping option-as-alt changes the legacy bytes of every untranslated left Alt key.
- `VRO-synchronized-output-library` requires both cores to report the mode 2026 hold on and off through the render-hold callback, in the same order.
- `VRO-exit-status-library` requires every driver process to exit 0, and is a `fail`: the candidate's ten runs of `reflow-grapheme-pages` end with SIGTRAP.

The other `VRO` rows stay open because they need a running app: captured frames, the key matrix through layouts, dead keys and an IME, synchronized-output redraw, password-prompt detection, and the replies through the app's stream handler.

### Negative controls

`tests/226-rebuild-vt-replay.test.ts` changes one fixture state at a time and requires the comparison to name the stream, the position and the kind: one cell's text (`cell-text|row 1 col 0`), one cell's style only (`cell-style`), a missing reply (`reply-missing|reply byte 0`), one extra reply byte (`reply-extra`), one dropped scrollback line (`scrollback`, `row-count` and the shifted cells), and one chunking that differs inside a core (`candidate|cursor|random-2|cell-text|row 2 col 0`).
It holds one control for each field the comparison reads: 29 edits of one fixture state, each required to be the one difference of its kind, and each field probe required to read its own field.
It also flips option-as-alt in a synthetic key table, and breaks each rule of the generator on a copy of the committed record: a foreign driver, release or reference commit, a driver of the other library, the same core on both sides, a difference with no cause, one more difference in a stream that has a cause, a failed key, hold or exit row, and a field or mode no stream leaves set.
For a crash it runs a fake driver that traps on one stream and requires the signal and panic line at each chunking and the next stream to run, judges a crash at every chunking through a planted cause, and refuses the same crash with no cause, at some chunkings only, or with another message at one chunking.

```bash
PATH=<zig 0.17 folder>:$PATH bun scripts/rebuild/76-vt-replay.ts --run --work <empty scratch dir>
bun scripts/rebuild/76-vt-replay.ts --check
```

### App query replies

The replay cannot say what the shipped app answers, because the app answers through `src/termio/stream_handler.zig`, which the library target does not compile.
`scripts/rebuild/96-app-replies.ts` compares the replies of the running 1.313 app with the replies of the direct VT pane instead.

`scripts/rebuild/lib/app-replies.ts` declares 27 queries once, each with its bytes and a reply grammar:

- XTVERSION, DA1, DA2 and DA3, the operating-status report and both cursor-position reports.
- DECRQM for modes 2026, 2004, 1004, 1, 1049, 2027 and 2031, the color-scheme report and the Kitty keyboard flags.
- XTGETTCAP for `TN` and `colors`, and DECRQSS for SGR, the margins and the cursor style.
- OSC 10, 11 and 12, palette entry 1, the Kitty graphics query and the text-area size in cells.

It leaves out OSC 52, whose answer is clipboard content, the title and icon-label reports, whose answer can carry a path or a host name, and the pixel, screen-size and rectangle-checksum queries, whose answers depend on the display or on what the screen shows.

One zsh first-prompt fragment runs on both sides.
It drains pending input, puts the tty in raw mode without echo, clears the screen and homes the cursor.
Then it writes each query and reads the reply one byte at a time: up to 2 seconds for the first byte, then while each next byte arrives within 0.3 seconds.
It writes one line per query, the name and the reply as hex or `none`.
A reply enters a record only when its bytes are one or more matches of the query's grammar; other bytes become the class `unmatched` and a byte count.

- Reference: `28-guest-run.ts --probe app-replies-off` and `app-replies-on` launch the release in a guest clone with persistent sessions off and on, with the fragment in the pane shell's `.zshrc` (`scripts/rebuild/lib/guest-replies.ts`).
  The watch prints counts only, and the harness copies the reply file to local scratch before it judges each reply, so no reply byte reaches a step marker.
  The records are `rebuild/guest/probes/ar-replies-off.json` and `ar-replies-on.json`; the harness refuses `--built` for both.
- Direct: `96 --direct --work <scratch>` stages `yen-vt` as `93-vt-pane-run.ts` does and adds one scratch Swift test.
  The test starts the pane with a login, interactive zsh whose `ZDOTDIR` holds the fragment, at 80 by 24 cells with the dark scheme, 1.313's clipboard defaults (read ask, write allow) on a private queue and the colors of YEN's default theme, and writes `rebuild/vt-replies/direct.json`.
  The theme is `yen-terminal/customizations/themes/YEN`, the theme the app writes into a config that names none (`ThemeConfigRepair.defaultThemeName`); the probe reads it when `96` writes or checks, so a change to the file changes the probe digest and fails `96 --check` until `96 --direct` runs again.
  No window opens, nothing reaches the pasteboard, and no checkout file changes.

The default mode writes `rebuild/vt-replies/comparison.json` and one `app-query-replies` (`AQR`) row per query; `--check` reads the committed records offline.
Each difference between the direct pane and sessions off, and between sessions on and off, needs exactly one cause in `scripts/rebuild/lib/app-replies-compare.ts`.

What the records show:

- With sessions on every reply equals the reply with sessions off: no reply is doubled or changed, so zmx adds no answer of its own.
  The sessions-on record names the zmx daemon among the app's processes and the sessions-off record names none, so the two records differ in what they claim to differ in.
- 23 queries are equal on all three sides, among them XTVERSION `yen 1.0.313`, DA1 `62;22;52`, DA2 `>1;10;0`, XTGETTCAP `TN=xterm-yen`, the cursor reports at the home position, the Kitty keyboard flags, the Kitty graphics query, mode 2027 set, the blinking block cursor, and OSC 10, 11, 12 and palette entry 1 in YEN's default theme ([Start modes and theme](#start-modes-and-theme)).
- 4 differ between the direct pane and the release, and no cause is a finding:

| Queries | Release | Direct pane | Cause |
|---------|---------|-------------|-------|
| `da3` | no reply | `DCS ! \| 00000000 ST` | `da3-library-answers`: the library answers once a device-attributes callback exists ([Identity](#identity)) |
| `decrqss-margins`, `text-area-cells` | 96 by 37 | 80 by 24 | `window-grid`: the guest window sets the grid |
| `color-scheme` | light (2) | dark (1) | `system-appearance`: the guest session is light, and the host sets the pane's scheme |

`96-app-replies.ts` fails, with or without `--check`, on:

- A reference record that is not the pinned 1.313 release or not the probe's sessions preference, or a record made with another query list or fragment.
- A sessions-on record whose process tree names no zmx daemon, a sessions-off record whose tree names one, or a tree with no pane shell.
- A query with no line in a record, a name outside the list, or a reply that does not match its grammar.
- A direct record made from other package sources than the tree's, with another library archive than `yen-vt/vt-inputs.json` pins, or with another probe test.
- A direct record whose probe test did not pass, or whose pane block is not the pane the probe starts (`DIRECT_PANE`).
- A private token in a record or inside a reply's bytes, a difference with no cause or two, and a cause that explains no difference or another count than it names.

A record holds each reply as hex, so the privacy scan of `28-guest-run.ts` and of `96-app-replies.ts` reads the decoded replies as well as the record text.
A change to a Swift source of `yen-vt` or to the library pin makes `96 --check` fail until `96 --direct` runs again.

`tests/235-app-query-replies.test.ts` runs the fragment against a fake tty from zsh's `zpty` module, with prompt, late, doubled, malformed and missing replies, and breaks each rule above on a fixture.
`VRO-app-stream-handler` keeps `pending`: the candidate app gives 1.313's 27 replies ([Candidate parity](#candidate-parity)), but it links the engine through YENKit, so the row needs the same probe once the tracked host adopts `yen-vt`.
The records hold one window grid and one appearance, no query runs while a program holds the alternate screen, and each reference record is one run.

```bash
bun scripts/rebuild/28-guest-run.ts --ssh <target> --probe app-replies-off --run-id ar-replies-off --work <scratch> --forbid <ssh-user>,<host>
bun scripts/rebuild/96-app-replies.ts --direct --work <empty scratch dir>
bun scripts/rebuild/96-app-replies.ts --check
```

## Phase 4 exit decision

`scripts/rebuild/97-phase4-exit.ts` states the exit rule of the direct backend in `_docs/todos.md`, reads every committed record that answers it, and computes the outcome from the rows alone.
It writes `rebuild/exit/phase4.json` and one `phase4-exit` (`PFE`) row per input; `tests/239-rebuild-phase4-exit.test.ts` regenerates both byte for byte and breaks each rule below on a fixture.
The operator decided that this version ships on the extracted host with the pinned engine, and that the direct `libghostty-vt` backend waits ([todos.md](todos.md#direct-libghostty-vt-backend)).
The record holds that decision as `operator_decision`, beside the computed `outcome`: no row computes the decision, and the decision changes no row.

### The rule

The rule asks three questions, each answered by rows:

| Question | Rows | Met when |
|----------|------|----------|
| Correctness and coverage | `VTP` requirement and pane rows, `ADP` coverage, `VRO`, `AQR`, `VDA`, `CAP`, and each `VTC` row that can run in YEN or that a replay cause names | `proven` or `works`, `provided`, `pass`, `equal` or `explained`, `observed`, a tested `CAP` status with an owner, `pass` |
| Maintenance work | The library update rehearsal, the files an update edits, the zmx dependency, the zmx recipe's name check, the owned code | Final suites pass and each replay run is equal across the releases or ends in the new one as the reference's does, an update edits only pin files, the recommended zmx option builds and replays equal on the pinned release, the name check passes, the owned code is within a set limit |
| Budgets | One row per `BUD` row through its `PXD` verdict, and the Phase 1 decision | `within`, and `continue` |

A row is `not-met` only on a value the judgment declares a failure: a `VRO` or `VTC` status of `fail`, an `AQR` result of `finding`, a `PXD` verdict of `fails`, a Phase 1 outcome of `stop`, a failed rehearsal, an update that edits another file, a zmx build or replay that fails, or an owned-code count over a set limit.
The zmx name check's `fails` is `pending`: it records a release check to decide, not a build that failed.
Any other value is `pending`, so a row the generator cannot read is never `met`.
A row is `met` only on executed evidence: a value that reads as met on a source read stays `pending`, so an `ADP` operation is met only when it is `provided` and the coverage record gives it `executed` evidence from its named tests, and an operation the record gives no evidence for is `unverified`.
`scripts/rebuild/lib/phase4-exit-rows.ts` holds each judgment, and `WHO_OVERRIDES` names the pending rows whose next step is the operator's or a person's.
The owned-code row counts the non-blank lines of the Swift, C and header files under `yen-direct/Sources`, `yen-vt/Sources` and `yen-vt/Tests`, against the extracted-host total that `44-adapter-tradeoff.ts` computes from the tree.
No owner doc sets a limit on that count, so `OWNED_CODE_LIMIT` is empty and the row stays pending.
The two counts are not like for like: the direct count is today's packages with their tests, and the extracted-host total is the app's Swift under `macos/Sources` plus `BUD-lines-total`.

The outcome is `proceed` when every row is `met`, `keep-extracted-host` when a row is `not-met`, and `undecided` when no row is `not-met` and a row is `pending` or a question has no row.
`held_by` names every row that holds the outcome, grouped by question, state and who can act.
While the outcome is not `proceed`, the stop rule that opens Phase 4 in `_docs/todos.md` holds, and the record carries it as `stop_rule`: the migration stops at the extracted host.

### What the generator refuses

`97-phase4-exit.ts` fails, with or without `--check`, on:

- A record that says `proceed` while a row is pending or not met, an outcome the rows do not give, or a `held_by` that names other rows (the committed record, with `--check`).
- An input that fails its own generator's exported rules: `43`, `44`, `66` (the zmx records name the pinned release), `74`, `75`, `76`, `77`, `78`, `79`, `95` and `96`, each run against the tree, with the rows each writes regenerated offline.
  A record of another pin or of other package sources than the tree's fails here as it fails its own generator.
- A missing or empty input record, a row that cites a record that does not exist, and a row-backed input that is not a row of the file it cites.
- A replay cause whose `VTC` row is missing, says `pass` or `not-applicable`, or, for a crash, is not a `fail` that cites the stream on both sides.
- A `WHO_OVERRIDES` entry whose input has no row that is not met, a direct backend entry in `_docs/todos.md` that no longer says a sentence of the rule, and a Phase 4 there that no longer states its stop rule or the operator's decision.

A check that throws is a finding, never a pass, and the receipt counts the generators it checked.
The zmx experiment and replay records, the zmx option rows and the `VTC` rows have no offline rule here, because `66`, `67`, `69` and `03` need a work folder or the upstream clones: a change to one makes the record stale, and `97` then writes what the changed input says.

### Outcome

The outcome is `keep-extracted-host`: of 272 rows, 79 are met, 2 are not met, and 191 are pending.
The 2 rows not met are one defect: `VTC-9f5ca91112c9` (released 1.0.2 panics on a widening reflow that the 1.313 engine completes) and `VRO-exit-status-library` (the same panic, in 10 of 780 driver processes).
Bytes a program prints and a wider window are enough to reach the panic, and it ends the process that links the library, so the direct route cannot ship on 1.0.2 under this rule.
Both rows wait for a release that carries the fix, which is one condition that reopens the direct backend; the pending rows below are the rest.

| Rows | Pending | Who | What closes them |
|------|---------|-----|------------------|
| `ADP` | 95 of 98 | An agent | `ADP-config.color-scheme` and `ADP-events.terminal` have a public `yen-vt` symbol and no test whose source names it, 15 are partial and 78 are not provided; `yen-vt` or the host that adopts it provides each operation with a test the ledger names |
| `CAP` | 19 of 19 | An agent; a person for `CAP-accessibility` | Each recommended implementation built on the direct route and tested against the reference; the set's only status is `proposed`, and VoiceOver needs a person |
| `VTP` | 10 of 38 | An agent for 5, a person for `VTP-input-3`, `VTP-pane-1`, `VTP-pane-5` and `VTP-pan-key-events`, the operator for `VTP-memory-search-2` | Configuration and keybindings are the host's; the font and cell drawing rows lack shaping across cells and ligatures; the window row's pane draws offscreen; paste, selection, typing and the input method path need a person in a shown window; the memory row needs `BUD-memory-after-workload` |
| `VRO` | 5 of 8 | An agent | Frames, the host key matrix, synchronized-output redraw, password prompts and the app's stream handler, each in a running app that uses `yen-vt`, in the guest or as an operator step |
| `VDA` | 2 of 18 | A person | `VDA-guest.active-routing` needs the window to become key, which the guest's Setup Assistant prevents for an agent; `VDA-person.window-seen` needs a person who types and pastes |
| `VTC` | 6 of 7 | The operator for 3, an agent for 3 | `VTC-b3210e27a30e`, `VTC-7e87c995ddfc` and `VTC-dd63f6986ebf`: the replay shows the pinned release lacks each change, and no release the rehearsal found carries it; a release that does, or the operator's decision on the release's behavior. `VTC-1cc29db489e0` and `VTC-b445ef196762`: the engine pin holds each change and no replay cause names it; a run of each row's fixture on both sides. `VTC-c83edf15b4db`: its fixture ran on both sides and does not reach the change, because neither C API installs a drag effect; a library entry point or a host that installs one. `VTC-9f5ca91112c9` is not met |
| Maintenance | 2 of 5 | The operator | `scripts/48-vendor-zmx.sh` rejects a release-module zmx, whose strings name `libghostty`: the operator decides whether a shipped zmx may hold those strings, then the check changes or the strings go and `67` runs again; the operator sets a limit on the 5,849 lines the direct route adds today against the extracted host's 97,163 |
| `BUD` | 51 of 51 | The operator for 6, an agent for 45 | 6 reference budgets are pending and need the operator's runtime command; for the other 45 no direct-route measurement uses the budget's method |
| Phase 1 decision | 1 | The operator | `75-phase1-decision.ts` is `undecided` while its own rows are open |

The met rows: 28 `VTP` rows, the 3 `provided` `ADP` operations whose named tests passed (`ADP-input.focus`, `ADP-input.key` and `ADP-surface.free`), all 27 `AQR` replies, the key matrix and synchronized-output `VRO` rows, 16 `VDA` claims, the library update rehearsal, the files an update edits (`yen-vt/vt-inputs.json` and the second pin in `Library.swift`), and the recommended zmx dependency.

```bash
bun scripts/rebuild/97-phase4-exit.ts --check
```

After a generator this rule reads rewrites its records, run `97` without `--check`.
A library pin update is one such case: the rerun list of the update rehearsal ends with `77`, and after it the zmx records (`66`, `67`, `69`) and `97` run again; until then `97 --check` names each input of the old pin.
