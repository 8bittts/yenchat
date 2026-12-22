# Tracked Host and Acceptance Data

Owns the tracked app project in `yen-app/`, the engine it links, the candidate build, the guest runs, and the records under `rebuild/` that judge them.
The release path is in [05-infrastructure.md](05-infrastructure.md), the open work is in [todos.md](todos.md), and [scripts/00-scripts-readme.md](../scripts/00-scripts-readme.md) lists every script with its flags.
`<n>` below, such as `53`, names the script `scripts/rebuild/<n>-*.ts`.

## Tracked host

The tracked host is the app's Xcode project as tracked files, and every release and candidate is built from it.
`scripts/lib/host-app.sh` names the project and the built app, and holds the engine and host build steps that the release and the candidate root share.
The host takes only the engine library, its header and `zig-out/share` from the mirror that `yen-terminal/prepare-engine.sh` prepares.

### Host layout

| Path | Content | Written by |
|------|---------|------------|
| `yen-app/YEN.xcodeproj/project.pbxproj` and its scheme | The project, rendered from the model | `53 --write` |
| `rebuild/tracked/project-model.json` | The build settings per target and configuration, the bundle's resources and script phases, and the reason for each change from the reference project | Hand, reviewed |
| `yen-app/inherited/` | A copy of each upstream file the app compiles or bundles, and the composed resource folders | Hand; `53 --write` writes only the composed entries |
| `yen-app/derivations/<path>.diff` | The diff from the pinned upstream file to each copy that YEN changed | `53 --write` |
| `rebuild/host/inherited-files.tsv` | Each upstream file the host took, with its blob at the pin and the file YEN keeps for it | `34` |
| `yen-app/engine.json`, `yen-app/engine-share.json` | The size and SHA-256 of each file of the engine artifact and of the engine's resources | `53 --write` |

### Edit the host

- YEN Swift code: edit, add or delete the file under `yen-terminal/overlays/macos/`.
  The project reads those folders as synchronized groups, so it needs no edit.
- An upstream file: edit its copy under `yen-app/inherited/`, then run `53 --write`, which writes the derivation again.
- A build setting, resource or phase: edit `rebuild/tracked/project-model.json`, then run `53 --write`; never edit `project.pbxproj`.
- Another upstream file: add its copy and name it with `34 --ghostty-repo <clone> --set <upstream path>=<host file>`; `--drop <upstream path>` takes a file off the list.
- The engine: change it through `yen-terminal/prepare-engine.sh` and its patch plan, and then follow [Engine](#engine).

```bash
bun scripts/rebuild/53-tracked-host.ts --write [--ghostty-repo <blobless clone>]
bun scripts/rebuild/53-tracked-host.ts --check
bun scripts/rebuild/54-tracked-build.ts --work <folder outside the checkout> [--config Debug|ReleaseLocal] [--action build|build-for-testing] [--clean]
```

`--write` needs the clone only for a blob that no committed copy and derivation can give back, as after a pin change.
`--check` renders the project again and fails on a copy, a derivation, a composed entry or a declaration that does not match its source.
Without a prepared mirror it cannot judge the engine artifact.
`54` builds the whole host in the work folder and fails when a target compiled other Swift files than git tracks for it.
It stamps the folder with the digest of the tracked files the build read, so a later step can refuse a build of other sources.

### One path per file

Each file of the app has one authoritative path:

- A YEN file, or a YEN replacement of an upstream file, is compiled in place from `yen-terminal/overlays/`.
- An unchanged inherited file is a copy under `yen-app/inherited/` whose git blob equals the pin.
- A changed inherited file is the copy with its final text, and its derivation: the diff reversed on the copy must give the pinned blob.
- The engine header is read from the engine artifact.
- `actool` compiles a catalog as one folder, so the composed folders `Assets.xcassets` and `YEN.icon` also hold an entry for each file whose authority is an overlay or a customization.
  A catalog entry is a relative link; a `YEN.icon` entry is a byte-equal copy, because Icon Composer's export refuses an entry that is not a regular file.

### Engine

The project links `yen-terminal/ghostty/macos/YENKit.xcframework` in place and copies the folders of `zig-out/share` as resources.
`54` compares every file of both with its declaration before it starts `xcodebuild`, and fails on a missing, extra or different file.

Two builds of one engine source do not give the same library bytes, because the library holds the paths it was built at.
A rebuilt library is therefore admitted by its content: it must hold the archive members and symbols that `rebuild/build/candidate/engine-structure.json` records.
`53 --check` always judges the library by that rule, and `54` does with `--admit-rebuilt-engine`, which the release build and the candidate root pass.
Every other engine file must be byte-equal to its declaration.

After a change to an engine source, patch or Zig overlay, record the engine again in the same commit:

1. Run `yen-terminal/prepare-engine.sh`, then build with the `zig build` line of `yen_build_engine`.
   Leave `ZIG_LOCAL_CACHE_DIR` unset and keep the global cache in the engine tree, because a cache elsewhere writes its path into the library.
2. Run `53-tracked-host.ts --write` for the declarations.
3. Run `86-candidate-root.ts --engine-structure` for the members and symbols.

Without step 3 the next build refuses the library.

Each build writes its products, caches, package checkout and temporary files to its own work folder, with its own `HOME`, `CFFIXED_USER_HOME` and `TMPDIR`.
Xcode still records the built app in the user's LaunchServices database, so `54` removes the records under its folder and fails when one stays.

### Bundle

The ReleaseLocal build makes the whole app bundle.
Xcode compiles the sources and catalogs, embeds Sparkle and copies the engine resources.
One script phase, `scripts/rebuild/lib/tracked-bundle.sh`, then runs the bundle driver `yen-terminal/customizations/bundle-yen-resources.sh`, which adds the CLI, the bundled tools, the locales, the shell integration, the themes and the notices, and writes the version and commit into `Info.plist`.

- The phase gives the driver a view folder with one link per path it reads (`VIEW_SOURCES` in `scripts/rebuild/lib/tracked-host.ts`), and a read of any other path fails the build.
- The phase runs on every build, because Xcode refuses a second producer of one output.
- `54` puts only the pinned host tools on `PATH` and passes `CLANG_COVERAGE_MAPPING=NO`, because the scheme's test plan otherwise turns coverage on in a plain build.
- Xcode signs ad hoc; the Developer ID signature, notarization and the DMG belong to the release scripts.

## Upstream tracking for the tracked host

The host copies an upstream file once, so a copy ages unless a check compares it with upstream at every engine bump.
The rule: every upstream change to a file the host took, and every addition to the upstream surface, has a written disposition before the pin moves.

| Script | Question | Dispositions |
|--------|----------|--------------|
| `35-inherited-bump.ts --ghostty-repo <clone> --to <rev>` | Which listed files changed, moved or went away, and which new files are in scope? | `rebuild/host/inherited-dispositions.tsv`: `take`, `adapt` or `skip` |
| `36-upstream-surface.ts --ghostty-repo <clone> --to <rev>` | Which config keys, keybind actions, action tags, CLI actions and exported functions are new? | `rebuild/host/surface-dispositions.tsv`: `adopt`, `opt-out`, `not-applicable` or `pending` |

The clone is blobless and outside the repository: `git clone --filter=blob:none https://github.com/ghostty-org/ghostty <scratch>/ghostty`.

- Each disposition names the new blob or item, so a later change to the same file needs a new line.
- Both checks start at the engine pin of `rebuild/reference.json`, which stays through a bump, so the dispositions accumulate.
- A `take` or `adapt` may be the maintainer's decision; a `skip`, an `opt-out` and every surface addition are the operator's.
- `pending` records that the operator was asked and deferred; it also needs a [todos.md](todos.md) item, and the next run asks again.
- `35 --template` prints the missing lines.
- `36` without `--to` writes the surface at the pin, the `USF` rows and `rebuild/host/surface.json`.
- The scope is the host side of the upstream tree, which the header of `inherited-files.tsv` lists; the engine's Zig sources reach the host only through the engine artifact.

`verify-audit-layers.sh` of `/update-yen` fails a Ghostty audit without both receipts from the pin to the new revision, each with `findings=0` (`tests/209-rebuild-upstream-tracking.test.ts`).

## Clean-root builds and maps

### Candidate root

The candidate is the build that the guest runs judge before a release.
`86-candidate-root.ts` builds the engine and the host from one commit in an empty folder, with the same steps as the release.

- The root is `<work>/root-c`, outside every checkout, with its own home, temporary folder and caches.
- No root goes under `/Users`: an unstripped executable holds the root's path, and the release scanner would report it as a home folder.
  A root under `/private/var/tmp` stays across a restart, which clears `/private/tmp`.
- The inputs folder holds exactly `engine.tar.gz`, whose digest `rebuild/build/declared-inputs.json` declares (`24`).
- Each vendored tool must have the digest of the commit's `yen-terminal/.<tool>-baseline`.
- `CANDIDATE_TOOLCHAIN` in `scripts/rebuild/lib/candidate-root-build.ts` pins Zig, Xcode and the SDK, and any other version builds nothing.
- `rebuild/build/candidate/host-tools-trace.json` pins `git`, `msgfmt`, `msgunfmt`, `node` and `python3` by path and digest.
  A Homebrew or macOS update makes it stale; write it again with `--trace-tools`.
- `--pack` writes the app and its dSYMs as 2 archives and the record `pack.json`.
  A rebuild does not give the same bytes, so keep the archives outside temporary storage.
- `--remove` deletes the root and its LaunchServices records.

| Script | Judges | Record in `rebuild/build/candidate/` |
|--------|--------|--------|
| `86` | The commit, the inputs, the toolchain and the engine's admission | `root.json`, `pack.json` |
| `87` | The built root: no path of a checkout, the home folder or another root, no symlink out, no undeclared source, header, library or stale output | `audit.json`, and `controls.json` from `--controls` |
| `88` | The committed records of `86` and `87`, offline | None |

A record is evidence only for the host inputs it names, so an edit of the host makes each candidate record stale until the next candidate is built.

```bash
bun scripts/rebuild/86-candidate-root.ts --work <dir> --inputs <dir> --commit <sha> [--trace-tools]
bun scripts/rebuild/87-candidate-audit.ts --root <dir>/root-c --other <another root>
bun scripts/rebuild/87-candidate-audit.ts --root <dir>/root-c --other <another root> --controls --vt-header <vt.h>
bun scripts/rebuild/86-candidate-root.ts --work <dir> --pack <kept folder>
bun scripts/rebuild/86-candidate-root.ts --work <dir> --remove
bun scripts/rebuild/88-candidate-maps.ts
```

#### Candidate gates

`08-candidate-gates.ts --run` runs the release gates that can read an unsigned bundle on the packed archive, then makes one change at a time that each must refuse.
It accepts only the archive that `pack.json` names, and strips its copy as a release does before it signs.
The gates run in a sandbox with no network, and no file of the app runs.
A gate passes only when it reaches its end and gives no reason, and a control must fail for exactly the reason it names (`tests/245-candidate-gates.test.ts`).
Entitlements, nested signatures, the hardened runtime and notarization need the signed release build.

```bash
bun scripts/rebuild/08-candidate-gates.ts --run --work <empty dir> --tar <dir>/YEN-candidate.tar
bun scripts/rebuild/08-candidate-gates.ts --check
```

#### Signed copy

The guest runs install one copy of the archive that the release identity signs.
macOS asks before a program in a pane of an ad hoc signed YEN may send it an Apple event, and no one answers in the guest.
`09-signed-candidate.ts --sign` strips the archive's app, signs it with the release's own signing phase and packs it as `YEN-signed.tar`.
The copy has no secure timestamp and no notarization ticket, is uploaded nowhere, and stays outside the repository.
`signed.json` proves that each file is the archive's, apart from the signatures and the strip, and names no value of the certificate.
`--rehearse` does the same with no certificate, and no guest run accepts that copy.

```bash
bun scripts/rebuild/09-signed-candidate.ts --sign --tar <dir>/YEN-candidate.tar --work <empty dir> --out <new dir>
bun scripts/rebuild/09-signed-candidate.ts --check
```

#### Build toolchain

The engine embeds its compiled Metal shaders, and another Metal compiler writes other bytes for the same source.
`rebuild/build/candidate/engine-shader.json` covers that one member and section when the declared library and the candidate come from different compilers, and any other difference in the engine's code stays a finding.
Its proof is a second build in another folder (`86 --build 2`, then `86 --shader-cause --second <dir 2>`).
Equal bytes do not prove an equal picture, so compare the rendering in a running app.

## Acceptance budgets

Two runners measure what an app costs to ship and run.
They hold no threshold; `rebuild/measurements/1.313.json` keeps the numbers of that release for context.

| Runner | Measures | Writes |
|--------|----------|--------|
| `80-app-size.ts --app <app> --work <dir> [--dmg <dmg>]` | The DMG, the app, its executable, frameworks, plug-ins and resources, and each bundled tool | `<dir>/size.json` |
| `83-app-runtime.ts --app <app> --work <dir> [--smoke]` | Launch to the first window and first prompt, a key-latency proxy, scrolling throughput, memory after the workload and with 10 panes, idle CPU and wakeups | `<dir>/runtime.json` |

- Measure the candidate, stock Ghostty and the earlier release in one session on the same Mac.
- `83` takes one unreported probe run and at least 5 reported ones, and waits for the 1-minute load to fall to `--max-load` (2 by default) before each.
- A difference inside the 2 ranges is no difference; report any other regression with its limiter, and the operator decides whether it blocks the release.
- `--smoke` proves the runner with one run and is not a result.
- `83` measures a YEN app as its signed verify copy with persistent sessions off, and a stock Ghostty as an unchanged copy, both against a short fixture home.
- The keys arrive through the app's scripting dictionary, so the key number leaves out the HID path, the window server and drawing.
- `83` needs the operator at the Mac, signed in with the screen unlocked, and an idle host.

`tests/451-app-measurements.test.ts` proves both runners offline.

## Acceptance data

`rebuild/` holds machine-readable records, and `scripts/lib/rebuild-data.ts` holds their schema.
The site build does not read the folder.

- `rebuild/sets.json` lists each row set with its file, kind, `id_prefix`, own fields and allowed values; `rebuild/rows/<set>.jsonl` holds one row per line.
- A set's kind is `acceptance` (a contract with a `fixture`, an `expected` value, a `check` and a `status`), `inventory` (a required `disposition`) or `record` (its own fields only).
- Every row has an `id`, an `owner` document and an `evidence` label: `executed`, `source-inspected` or `unverified`.
- An acceptance `status` is `pending`, `pass`, `fail`, `blocked` or `not-applicable`; a `pass` or `fail` names its `candidate_evidence`.
- `check` is `automated`, `signed-app`, `hardware` or `human`.
- An ID is the set's prefix and a key that never moves, and a retired ID is never used again.
- Every file is canonical: sorted keys and sorted rows, so equal data has equal bytes.
- A generated row changes only through its generator; an authored set changes by hand, and `41 --format` or `70 --format` puts it back in canonical form.

`rebuild/reference.json` pins the release, commits, engine, vendored tools and toolchain that the records compare with.
It changes on purpose (`01`, then `02`), never as part of a vendor bump, and each digest in it needs a new `.gitleaksignore` entry.

### Validation

```bash
bun scripts/rebuild/validate.ts
```

It prints `RAN|rebuild-data|sets=<n> rows=<n> findings=0`, or one `FAIL` line per finding, and `tests/190` runs the same checks.
It fails on a missing or empty set, a line that is not canonical, a duplicate ID, an unknown label, a missing field, and an owner that is not an owner document.
It also fails on a home path, a temporary path or an email address in any file under `rebuild/`, and on this machine's user or host name in a line that `origin/main` does not hold.

### Retired rows

A product decision can remove a surface that rows cover.
`rebuild/decisions.json` holds each such decision once: its id, its date, its record in [00-foundation.md](00-foundation.md#decisions), a reason, and the row IDs it retires per set.

- A row that a decision lists is never deleted; it becomes `not-applicable` with the decision's reason and id in `retirement`.
- An inventory group has no status, so it becomes a `retire` group with `retire_reason` `product-decision`.
- A generator keeps retired rows through `carryRetiredRows`, and fails when the tree still has a surface that a decision removed.
- A new contract for a changed surface takes the id `<old id>.after-<decision>`.
- A retired row is evidence for nothing: `41` counts none of its citations, and `100` leaves it out.

`tests/374` to `tests/379` hold these rules.

## Reference facts

These sets describe the pinned reference release and engine.
They change only when the reference moves.

### Captures

`01` records the facts of the released DMG in `rebuild/captures/`.
`04-capture-runtime.ts` records what a verify copy does against a synthetic home, and `102` runs it in a guest clone.

- `04` takes the reference DMG, the candidate's [signed copy](#signed-copy) with `--tar`, or a local app with `--app`, and launches only a bundle with the identifier `com.yenchat.yenverify`.
- Every run passes the [run guards](#run-guards), starts from an empty environment, and fails when an operator root changed or a process stays.
- A supervisor runs each cleanup step, also after a signal, and acts only on a process whose pid, start time and executable match the record.
- A record holds facts and digests, never a screenshot, a log or an address.
- A guest record is provisional until its clone is deleted and each run problem has the one named cause in `lib/runtime-capture-judges.ts`.

```bash
bun scripts/rebuild/102-guest-runtime-capture.ts --run --app reference|candidate [--sessions on] [--entry-shell bash] <guest arguments> --verify <YENVerify.app>
bun scripts/rebuild/102-guest-runtime-capture.ts --check
bun scripts/rebuild/13-runtime-capture-rows.ts --check
```

`13-runtime-capture-rows.ts --apply` writes the rows that these records judge.

### Source inventory

`05` explains each file the reference build read: the `source-files`, `source-dependencies` and `change-inputs` sets.
It replays the reference's own overlay pipeline at `app.commit` with a line trace, and reads the Xcode and Zig build records of the tree that `--mirror` names.
Both spellings of a build root count, because Xcode records it as given and Zig with its links resolved.
The replay is cached outside the repository, and each use checks it against the digest of its whole tree (`lib/reference-replay.ts`, `tests/268-reference-replay.test.ts`).
A fact about the reference is read from that replay, never from the live mirror, whose `macos/` folder is upstream's.

```bash
bun scripts/rebuild/lib/reference-replay.ts --engine-archive <verified engine archive>
```

### Bundle inventory

`06` traces each path, `Info.plist` key and entitlement of the released bundle to the step that made it: the `bundle-paths`, `bundle-info-plist` and `bundle-entitlements` sets.
It holds a digest of each value and never the value.
`tests/191` checks both inventories offline against git objects at `app.commit` and the captures.

### Ghostty feature baseline

The comparison of YEN with a pristine Ghostty at the reference engine pin.
The baseline rule and the opt-out table are in [04-security.md](04-security.md#ghostty-feature-baseline).

- `20` lists the surfaces of both apps from the built bundles, and `38` adds the config keys that the engine's own dump omits.
- `22` writes one `GFB` row for each Ghostty item that YEN lacks, hides or changes.
- `23-baseline-judgments.ts` holds the reviewed effect, recommendation and `decision` for each gap, and a gap with no judgment fails `22`.
- Write the operator's answer there, run `22`, and edit the backlog in the same change, because `tests/192` fails when a row and its backlog line disagree.

| `decision` | Line in [todos.md](todos.md#ghostty-feature-baseline-decisions) |
|------------|------|
| `open`, `adopt` | One, with the same word |
| `adopted`, `not-applicable` | None |
| `opted-out` | None; the table in `04-security.md` has the row |

#### Baseline judges

`122` gives each opted-out row and 3 entry rows their status from committed records only, and `117` does so for the adopted themes.
A row passes only when every clause of its contract holds, and a pending row names the clause that does not.
An item read from source never passes this way.

### Entry points

`40` writes 6 sets from tracked files: each `yen` command and flag, shell-integration name, preference and Settings control, native suite, check script and owner-doc heading.
The authored acceptance sets `entry-sessions`, `entry-workspace`, `entry-shell-cli`, `entry-privacy` and `entry-identity` cite those items.
`41` fails unless each item is cited by a row or exempt in `entry-exemptions` as `no-contract` with a reason.
After a source change run `40`, then cite or exempt each new item (`tests/194-rebuild-entry-points.test.ts`).

### Authored inventory

`rebuild/rows/inventory-groups.jsonl` puts each row of the source and bundle inventories in exactly one group, with a behavior, a caller, an owner, a disposition and the acceptance rows that prove it.
A rule is `{"set", "where", "except"}`: `*` matches within a path segment, `**` matches any characters, and a list matches when one entry does.
`70` fails on a row with no group or 2, a group that matches nothing, and a group with neither an acceptance row nor a `drop` reason; `--write` writes the summary (`tests/197-rebuild-inventory.test.ts`).

### Native test record

The record holds each native test identifier that the reference lanes ran, and each declared test that no lane ran.
`lib/native-lanes.ts` names the lanes and the script that defines each one, and the lanes build and test the tracked host.

- `50` runs one lane on a prebuilt test bundle and reads the identifiers from the result bundle, never from the log; `--listing` launches nothing.
- `52 --lane` fails when a recorded identifier is missing, skipped, failed or ran fewer cases, and when a new test fails or skips.
- `52 --dispositions` fails unless each test that no lane ran has one route: a lane, a prerequisite or a retirement.
- A lane opens windows in the Debug test host, so it needs `--dedicated-session` and the operator's screen.
- The reference record is a pin: `51` writes it only while the lane scripts equal those of the reference commit.

```bash
bun scripts/rebuild/54-tracked-build.ts --work <dir> --config Debug --action build-for-testing
bun scripts/rebuild/50-native-lanes.ts --work <dir 2> --derived-data <dir>/dd --lane native-fast --dedicated-session
bun scripts/rebuild/52-compare-native-lane.ts --lane native-fast --result <dir 2>/lanes/native-fast/capture.json
```

### zmx and linked engines

zmx is the session daemon in the bundle, and it compiles its own copy of the terminal engine.
`scripts/48-vendor-zmx.sh` builds it from a pinned archive and the prepared engine, and stops when one of its source edits finds no anchor.
`yen-terminal/.zmx-baseline` pins the archive, the engine input id and the digest of the binary.
`tests/476` proves which files the id covers, and `tests/119` fails when the recorded id is not the id of the tree.

`68` classifies the engine that each executable of a bundle links.
It fails on 2 engines in one file, an undeclared engine import, no engine in the app or zmx, and an engine in any other file.

An update keeps these properties of a daemon that an earlier release started:

- The app attaches with the zmx copy that the session's record names while that copy exists.
- The replay is VT text on the pane's PTY, and its unwrapped rows wrap again at the pane's width.
- The app reads the session's tty path from `<ZMX_DIR>/<name>.tty`.
- When the recorded copy is gone, the bundled zmx has the wire tags of the old daemon.

```bash
bun scripts/rebuild/68-linked-engines.ts --bundle <YEN.app>
```

### Generated-tree predicates

A gate that reads a path in `yen-terminal/ghostty/` or `yen-terminal/customizations/vendor/` fails when that path is absent, and never passes or skips without a word.
`YEN_ALLOW_MISSING_VENDOR_TREE=1` is the only opt-out, and a gate honors it only by printing a `SKIP|generated-tree|<check>|<path>` line; tests do this through `requireGeneratedPath` in `scripts/rebuild/lib/generated-tree.ts`.
`GHOSTTY_REQUIRED_PATHS` in `scripts/lib/ghostty-paths.sh` lists the paths that `04-verify-branding.sh` resolves after the build.
`tests/203` runs the gates in scratch copies that have no generated tree.

## Upgrade from 1.313

The floor: an upgrade accepts the state, config and live sessions of 1.313 and every later release, and nothing older.
That floor bounds the installs a run starts from.
What `2.000` promises such a user is narrower: the update installs and the app runs ([Decisions](00-foundation.md#decisions)).

`62` builds the synthetic 1.313 home that the guest runs start from, twice, and requires equal digests.
Every value in it is invented.

```bash
bun scripts/rebuild/62-fixture-home.ts --work <empty dir> --check
```

### Persisted state

`rebuild/rows/upgrade-state.jsonl` lists each location and preference key where 1.313 keeps state, and what may happen to it.

The Application Support and Caches folders of a copy follow its own bundle identifier, so a Debug or verify copy never writes the folder of the installed app.
The engine, Settings, the Scratchpad and the bundled CLI (`yen_app_support_dir` in `yen-cli/lib/common.sh`) all use that folder.
An identifier that is not plain letters, digits, dots and hyphens gives `com.yenchat.yen` in both the engine and the CLI, so the 2 always name the same folder.

### Upgrade runs in the guest

`103` installs 1.313 on the populated home, launches it until a pane reaches its prompt, quits it, copies the signed candidate over `/Applications/YEN.app`, and launches that.
It passes when each app opened a pane and quit, the candidate's signature holds, its `+show-config` accepts the 1.313 config, and no crash record appears.
The copy stands in for Sparkle's download, signature check and relaunch, so the run does not prove how an update reaches the Mac.

```bash
bun scripts/rebuild/103-guest-upgrade.ts --run <guest arguments> --tar <dir>/YEN-signed.tar
bun scripts/rebuild/103-guest-upgrade.ts --check
```

## State isolation

A run must never read or write the operator's real state.
`rebuild/isolation/state-isolation.json` and the `ISO` rows say how a macOS guest, a second account and the operator's own account (a shared Mac) each keep a run apart from it.
`14` writes both from the reviewed data in `lib/isolation-data.ts`, and fails on a location with no row, an empty cell, or a citation that no longer holds.

On a shared Mac:

- A launch passes every variable of the record's `harness.shared_mac` list, and `lib/isolated-launch.ts` refuses a launch whose variable or config points outside the fixture home.
- `YEN_CONFIG_PATH` moves the config file only, so a run also sets `CFFIXED_USER_HOME`, `HOME` and the XDG variables.
- `login(1)` sets `HOME` from the account, so a CLI in the pane sees the real home unless its own variable names another folder.
- Foundation's temporary folder follows neither `CFFIXED_USER_HOME` nor `TMPDIR`, and only zsh startup files can be redirected (`ZDOTDIR`).
- No override isolates the install location, the system privacy grants or the clipboard.
  The keychain item, the ssh configuration and the release preference domain are unsafe there too.
- `auto-update = off` in the fixture config keeps a run off the update feed.

Only a guest isolates all of these, so a run that touches one belongs in the guest.

```bash
bun scripts/rebuild/14-state-isolation.ts --check
```

### State isolation in the guest

`101` launches a verify copy through the run guards in a clone whose home holds decoys, and its controls must fail: a changed control file, an include outside the fixture, a wrong process, 2 apps on one session folder and a written clipboard.
The Dock loads the tile plug-in of 1.313, which reaches the release preference domain from any copy; `2.000` has no such plug-in.

```bash
bun scripts/rebuild/101-guest-isolation.ts --run --app reference|candidate <guest arguments> --verify <YENVerify.app> --release <YEN.app>
bun scripts/rebuild/101-guest-isolation.ts --check
```

## Run guards

Every harness run that starts an app goes through the run guards (`lib/run-guard.ts`, or `15` from a shell).

```bash
bun scripts/rebuild/15-run-guard.ts check-plan --plan <plan.json>
bun scripts/rebuild/15-run-guard.ts before --plan <plan.json> --state <file outside the repository> [--quiet <seconds>]
bun scripts/rebuild/15-run-guard.ts after --state <file> [--harness-pid <pid>] [--started <pid,...>]
```

- **Target.** Before each event, quit or signal, the recorded pid must still run the main executable of the intended bundle, with the same identifier, signature, inode and start time.
  The guard refuses `/Applications/YEN.app`, `~/Applications/YEN.app` and, on a shared Mac, any bundle with the release identifier.
  It reads the image with `proc_pidpath`, because `ps -o comm=` reports argv[0] after an exec.
- **Script.** An AppleScript names an app by its exact path and only as `if it is running then <command>`, and a JXA script only as `Application(<pid>)`.
  `lintScript` and `lintJxa` refuse every other address, and each verb that acts on the frontmost app.
- **Write.** `before` hashes the operator's roots, copies the fixture and plants canaries; `after` fails on any difference and names the path.
  The operator's live app writes its session folder and its preference file, so use `--quiet`, which starts only after every root stays unchanged for that long.
- **Leftover.** After a run no process, socket or held lock of the run may remain.
- **Plan.** A plan is refused when 2 apps share a writer, a path leaves the fixture home, or a provider log is a real one.

A pass does not cover a write that is undone, a read, or a store with no digest: the keychain, the grants, LaunchServices and the clipboard.
`tests/207-rebuild-run-guards.test.ts` makes each mistake for real, and `16 --junit <report>` writes its results as the `RGD` rows.

## Disposable macOS guest

A guest is a Lima macOS virtual machine on a second Mac, with no host folder mounted.
Each run uses a clone of one stopped baseline and deletes it after.
`rebuild/guest/evaluation.json` records what the guest can do, and `17 --check` judges it.

```bash
bun scripts/rebuild/19-guest-baseline.ts --ssh <target> --forbid <ssh-user>,<host>
bun scripts/rebuild/18-guest-setup.ts --ssh <target> --instance <name> --kickstart
```

- `19` creates the baseline `yen-ref-base`, proves that it holds no YEN state, and stops it; YEN is never installed in it.
- The first `limactl create` downloads the restore image, and `limactl prune` deletes it.
- `limactl start` can time out on the boot scripts while the guest is fine; `18 --kickstart` finishes the boot.
- Keep the template's display, because a guest without one never logs in.
- The guest window comes to the front of the second Mac's screen when it starts.
- Setup Assistant stays in front in the baseline, so a run that needs the desktop finishes it in its clone.
- `screencapture` fails in the guest without a grant; `limactl screenshot` captures it from the host.
- Run one guest at a time on a Mac with little memory.

### Log in without a person

`18` prepares the login before the guest's first login: it writes the Setup Assistant keys, a LaunchAgent that keeps the display awake, and auto-login.
The LaunchAgent comes first, because one display sleep locks the session, and every later login then waits for a person.
The generated password stays inside the guest: no command prints it, copies it to the host or logs it.

### Reference runs in the guest

Every guest run takes the same arguments, written `<guest arguments>` in this document:

| Argument | Value |
|----------|-------|
| `--ssh <target>` | The guest's host |
| `--work <dir>` | A scratch folder outside the repository |
| `--forbid <ssh-user>,<host>` | The names that no record may hold; they are never stored |
| `--tar <dir>/YEN-signed.tar` | The [signed copy](#signed-copy), for a run that installs it |
| `--verify <YENVerify.app>` | A verify copy that `scripts/manual/18-make-verify-copy.sh` made on this Mac, for a run that pushes one |

- `--run` makes the clone, runs the steps, deletes the clone and writes one record.
- `--check` judges the committed records offline, and a script that owns rows writes them when it runs with neither flag.
- A record of another candidate than `signed.json` names does not count, so every candidate record is run again after a new signed build.
- Each family has a control that breaks its facts on purpose, and a control that passes is a finding.
- A record holds no host name, user name, home path, address or password, and its generator refuses one that does.
- A loaded host slows a guest, so repeat a failed run on a quiet host before you believe it.

`28-guest-run.ts` is the plain run: it installs one app from a verified DMG, or a `54` build with `--built`, launches it on a fixture home, and records the files, keys, processes, sockets and windows it left.
`--probe <name>` runs one small case instead (`PROBES` and `APP_PROBES` in `lib/guest-run.ts`).

```bash
bun scripts/rebuild/28-guest-run.ts <guest arguments> --run-id <id> --fixture fresh|current --sessions on|off
bun scripts/rebuild/28-guest-run.ts <guest arguments> --run-id <id> --probe <name> [--built <54 work folder>]
```

### Session survival in the guest

`39` puts a live persistent session under an in-place replacement of the app.
A transition holds when the daemon and the shell keep their pid and start time, the shell gives the same secret digest, its counter never restarts, and a client attaches under the new app.
A new shell in the same folder is no proof.
`sv-killed` ends the daemon and must fail.

```bash
bun scripts/rebuild/39-guest-survival.ts --run <sv-same|sv-upgrade|sv-upgrade-kill|sv-killed> <guest arguments> [--tar <dir>/YEN-signed.tar]
bun scripts/rebuild/39-guest-survival.ts --check
```

### Config and CLI parity in the guest

`98` gives 2 apps the same commands, config files and preferences in one clone, and compares exit statuses, output digests, state files and crash records.
`lib/guest-cli.ts` holds the plan and the commands it leaves out, each with a reason.
A difference stands only when one named cause explains it exactly.
`--reverse` runs the candidate first, and `--compat` runs only the config fixture in the 1.313 format.

```bash
bun scripts/rebuild/98-guest-cli.ts --run [--reverse | --compat] <guest arguments> --tar <dir>/YEN-signed.tar
bun scripts/rebuild/98-guest-cli.ts --check
```

### Session contracts and faults in the guest

`99` runs one plan of `lib/guest-sessions-plan.ts` per clone, and `SESSION_RUNS` there names them all.
The families are `contracts`, `relaunch`, `faults`, `interrupt`, `limit`, `ops`, `loopback`, `reaper`, `build`, `cli`, `names` and `rollback`.
The expected values come from [01-architecture.md](01-architecture.md), never from the candidate.
`AWAITING` names each declared run that has no record, with its reason, and any other missing record fails.
A time in a record is an observation of one run, not a budget.

#### Session operations in the guest

The `ops` runs cover a split and a new tab, an undone close, a close, a close then a quit, a session that ends while no app runs, the owner record, the reaper with sessions off, and a socket path past the limit.

#### zmx protocol versions

Old and new zmx protocol versions are closed by a decision made under the operator's delegation, not by a run.
The floor in [Upgrade from 1.313](#upgrade-from-1313) accepts no release older than 1.313, whose zmx is already v1.0.2.
So no supported upgrade source holds a session of the older protocol, and no older DMG is pinned for a run.

#### Panes and themes

`104` runs the contracts of a pane with sessions off, and its control.

`117-theme-set.ts` judges each bundled theme: the offline half compares the bundle with the engine's theme package (`116-upstream-themes.ts`), and the live half loads each theme in a pane.

```bash
bun scripts/rebuild/99-guest-sessions.ts --run <se-run> <guest arguments> [--tar <dir>/YEN-signed.tar]
bun scripts/rebuild/99-guest-sessions.ts --check
bun scripts/rebuild/104-guest-pane-contracts.ts --run pc-candidate|pc-control <guest arguments> --verify <YENVerify.app>
bun scripts/rebuild/116-upstream-themes.ts --mirror <engine mirror> --check
bun scripts/rebuild/117-theme-set.ts --run th-candidate|th-control <guest arguments> --verify <YENVerify.app>
```

### Reference tests in the guest

`119` runs the CLI's own test files (`GT_FILES` in `lib/guest-tests.ts`) with a pushed `bun` on the signed candidate's files, in a clone with no developer tools.
Its control removes one fixed ssh option and must fail.

```bash
bun scripts/rebuild/119-guest-tests.ts --run gt-candidate|gt-control <guest arguments> --tar <dir>/YEN-signed.tar
bun scripts/rebuild/119-guest-tests.ts --check
```

### Privacy and reliability in the guest

- `12` watches the sockets, files and processes of each app through launches, an offline launch and repeated restarts, and runs a remote attach against an unknown and a changed host key.
  A listener, a remote end that is not Apple's, loopback or the update host, a process left behind or a written host key is a broken rule.
- `105` watches the candidate for an hour with a stand-in for the Tailscale program: no unexpected remote end, and no discovery that nobody asked for.
- `106` plants a session folder that other users can read, and requires the app to repair it.

The sampler misses a connection shorter than about a second, and no run covers sleep, wake, the clipboard or an opt-in feature in use.

```bash
bun scripts/rebuild/12-guest-privacy.ts --run [--reverse] <guest arguments> --tar <dir>/YEN-signed.tar
bun scripts/rebuild/12-guest-privacy.ts --check
bun scripts/rebuild/105-guest-telemetry-watch.ts --run tw-candidate|tw-control <guest arguments> --verify <YENVerify.app>
bun scripts/rebuild/106-guest-session-dir.ts --run sd-candidate|sd-control <guest arguments> --verify <YENVerify.app>
```

### Shells, AppleScript and cycles in the guest

`13-guest-automation.ts` runs one fixed list of steps per clone (`STEPS` in `lib/guest-auto.ts`).

- The `au-shell` runs send no Apple event: bash and zsh panes, window size, a remote attach on loopback, and repeated panes and restarts under output.
  Each app has 3 of them (`--repeat 1` to `3`).
- The `au-script` runs send each command of the scripting dictionary from a pane of the app, which macOS allows with no prompt only between programs of one team.

A failed fact or a difference between the apps stands only when `CAUSES` in `lib/guest-auto-check.ts` names it with its values.
The app is never the active app in the guest, so password detection, real key presses and Shortcuts grants need a person.

```bash
bun scripts/rebuild/13-guest-automation.ts --run au-shell-candidate --repeat <1|2|3> <guest arguments> --tar <dir>/YEN-signed.tar
bun scripts/rebuild/13-guest-automation.ts --run au-script-candidate <guest arguments> --tar <dir>/YEN-signed.tar
bun scripts/rebuild/13-guest-automation.ts --check
```

The next 2 runs, and `au-layout`, are diagnostics: they write only to the scratch folder and judge no row.

#### Who keeps a closed pane

`--run au-holders-candidate` takes a memory graph of the app after its panes close, and names the objects that still hold a closed pane.

#### What the app does during the quit wait

`--run au-quit-wait-candidate` samples the app and its windows every 5 seconds while a quit after the cycles waits, up to 30 seconds.

## Offline rows

`100-offline-matrix.ts --run` runs the offline tests of the acceptance rows twice: on a tree that holds the candidate's product files, and on a tree that holds none.
A file that passes with no product file tests the repository and says nothing about the app, so its rows count apart.
No app starts and no file inside a bundle runs.

A run at a 1 minute load average above 60 writes no record and prints `VOID|offline-matrix|`, because a loaded host fails tests on their time limits (`LOAD_LIMIT` in `lib/offline-matrix.ts`).
`lib/matrix-records.ts` judges a few rows from the committed candidate records instead of a test.
`VT_RULES` in `lib/matrix-rows.ts` names the rows whose behavior the engine produces; no offline test covers those.

```bash
bun scripts/rebuild/100-offline-matrix.ts --run --work <empty dir>
bun scripts/rebuild/100-offline-matrix.ts --check
```

## VT core replay

No script compares 2 terminal cores; the app's own replies are what a program in a pane sees.

### App query replies

`96` compares the answers to one fixed list of terminal queries (`lib/app-replies.ts`) with persistent sessions off and on, and fails on a doubled, missing or changed reply with no cause.
The records are the `app-replies-off` and `app-replies-on` probes of `28`, which keep a reply only when it matches the query's grammar.
The list leaves out each query whose answer can hold clipboard text, a path or a host name.

```bash
bun scripts/rebuild/96-app-replies.ts --check
```
