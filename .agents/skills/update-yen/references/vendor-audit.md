# Vendor Audit (Step V3) — 6-Layer Breaking Change Audit

The audit decides whether upstream changes break YEN's customizations. Record one `LAYER n: <finding>` line per layer in `$AUDIT_LOG` as you go; `verify-audit-layers.sh` fails closed without them.

The audit reads the vendored files and never changes them.
Do not re-sign a binary under `yen-terminal/customizations/vendor/`: a new signature changes the bytes, so the digest no longer equals the baseline's `output_sha256`.

## Layer 1: Overlay Health (Ghostty only)

**Question:** did every engine patch apply, and does a second run of `prepare-engine.sh` change nothing?

The update run already prepared the engine once. Re-run the script; the tally must say `0 applied` (VA-01), then run the vendor-output suites (VA-02), the tests that read what a vendor run writes:

```bash
bash $HOME/Documents/yenchat/yen-terminal/prepare-engine.sh
cd $HOME/Documents/yenchat && bun test tests/45-overlay-patching.test.ts tests/475-engine-preparation.test.ts tests/119-vendor-process-guardrails.test.ts tests/171-third-party-notices.test.ts tests/610-tool-library-notices.test.ts
```

`tests/475` covers the preparation script and the patch plan, `tests/45` what the patches do, `tests/119` the baselines, manifest and recorded build inputs, `tests/171` the license notice against the engine's pinned dependencies, and `tests/610` the library lists of yazi and zmx against their baselines. They are the vendor commit's only tests, because the release runs the full component gate and the full suite on the tree that contains it.
`tests/475` proves apply, second-run and fail-closed behavior. It does not replace semantic review when upstream touches AppKit hit testing, coordinate conversion, responder-chain focus, or local event monitors.

**If a patch failed (anchor drift):** repair with the smallest change that restores the gate, then re-run only Step V2.
- Read upstream's change from the forge compare range (`<baseline>...<new>`), not from the local tree.
- Anchor still exists in a new shape → update the `.old`/`.new` pair in `scripts/lib/engine-prep/patches/`, and the number of places in `patch-plan.json` when it changed. `.new` holds the end state.
- Upstream now does what the patch did → retire it (checklist in Layer 6). If the retired patch protected an invariant, keep the invariant as a fail-closed assertion only when the gate needs it.
- Hardening beyond that (shared libraries, extra release gates, broader suites, tool refreshes) is not part of the vendor phase; name it in the run summary, because maintenance mode keeps it out of `_docs/todos.md`.

## Layer 2: Structural Changes (Ghostty only)

**Question:** did upstream rename, split, or move files our overlays depend on?

After the preparation, `ghostty/` equals `overlays/` for every overlaid engine file, so a post-overlay diff is always empty and proves nothing. Read the pre-overlay gate receipts from the update output instead:

```bash
OUT=$HOME/Documents/yenchat/tmp/skill-telemetry/yen-vendor-update.out
/usr/bin/grep -E 'Overlay pairs: [0-9]+ tracked|build.zig: only YEN customization diverges|RAN\|structural-diff' "$OUT"
```

The mirror's `macos/` folder is upstream's own app, which YEN does not build. Compare its targets and feature directories with the host's (use `/usr/bin/...` paths — the operator shell aliases `sed`, `grep`, `find`, and `ls`):

```bash
xcodebuild -project $HOME/Documents/yenchat/yen-terminal/ghostty/macos/Ghostty.xcodeproj -list 2>/dev/null | /usr/bin/grep -A8 'Targets:'
/bin/ls $HOME/Documents/yenchat/yen-terminal/ghostty/macos/Sources/Features/
xcodebuild -project $HOME/Documents/yenchat/yen-app/YEN.xcodeproj -list 2>/dev/null | /usr/bin/grep -A8 'Targets:'
```

`scripts/rebuild/35-inherited-bump.ts` lists each upstream app file that changed, moved, went away or is new, and fails until each has a disposition. A new target needs a place in the host project and signing in `finalize-build.sh`. Fragile overlays to check by name: `TerminalCommandPaletteCatalog.swift` (action catalog), `AppDelegate.swift` (whole file), `YENCustomNotifications.swift`, and every `target` in `scripts/lib/engine-prep/patch-plan.json`.

## Layer 3: Branding Residue

```bash
bash $HOME/Documents/yenchat/scripts/04-verify-branding.sh
```

Read the receipt: `RECEIPT gate=04-verify-branding ... result=PASS` with `guarded-subjects present=N/N` and `upstream-path-manifest resolved=N/N`. Accepted residues are listed in `_docs/04-security.md` → Upstream Branding Residues.

## Layer 4: Config, Feature and Baseline Audit

Review the compare range for new config keys (map in `config.yen`), changed defaults, removed features, and new keybind defaults. Then confirm the anchors YEN overrides are still present:

```bash
/usr/bin/grep -n 'window-save-state\|copy-on-select\|toggle_quick_terminal\|Shift+Enter' $HOME/Documents/yenchat/yen-terminal/ghostty/src/config/Config.zig
/usr/bin/grep -n 'Preserve the current selection state on right-click and\|\.@"context-menu"' $HOME/Documents/yenchat/yen-terminal/ghostty/src/Surface.zig
/usr/bin/grep -r 'toggle_\|new_\|show_' $HOME/Documents/yenchat/yen-terminal/ghostty/src/input/Binding.zig | head -20
```

If the range touched AppKit input routing, review the current source explicitly:

```bash
/usr/bin/grep -Rnw 'hitTest\|locationInWindow\|addLocalMonitorForEvents\|mouseDown\|mouseUp\|firstResponder\|becomeFirstResponder' $HOME/Documents/yenchat/yen-terminal/ghostty/macos/Sources 2>/dev/null | head -40
```

Confirm before continuing: every `NSPoint` is used in the coordinate space it was converted for; descendant hits inside a pane still belong to that pane; sibling overlays above a pane do not steal ownership unless intended; targeted coverage exists (`yen-terminal/overlays/macos/Tests/Splits/SplitFocusClickHitTestingTests.swift`). Treat any change here as P1.

A new engine action appears in the command palette by itself; `YEN.Command.unsupportedActionKeys` hides one that the Mac app does not support.

### Feature baseline

Ghostty is YEN's feature baseline: YEN keeps every user-facing Ghostty feature on macOS unless `_docs/04-security.md` → Ghostty Feature Baseline records an opt-out.
An upstream addition is never informational. Give each one exactly one disposition before the layer closes.

The recorded comparison of `22-baseline-compare.ts` holds Ghostty's side at the engine pin of `rebuild/reference.json`, which no vendor bump moves, so it never shows an addition of this range.
The compare range and `36-upstream-surface.ts --to` do.

Read the range this run vendored (app, engine and library source):

```bash
cd $HOME/Documents/yenchat && source scripts/lib/upstream.sh
echo "$(upstream_compare_url <baseline> <new>)"
```

- **Ghostty.** In the compare range, list every addition a user can reach: config keys and values, keybind actions, menu and palette items, App Intents, AppleScript commands, CLI actions, shell-integration features, and terminal protocol support. When the range crosses a Ghostty release, read its notes at `https://ghostty.org/docs/install/release-notes` as a second list.
- **libghostty-vt.** It has its own audit: see [The library](#the-library-vt-layers-3-6).

Dispositions:

| Disposition | Use when | Record |
|-------------|----------|--------|
| inherited | The mirror delivers it and no overlay, patch or config default override hides it | The receipt count |
| adopted | YEN had to port it and this run did, or YEN already has an equal or better form | The receipt count; name the port in the vendor commit body |
| pending | YEN lacks it and the port does not fit this run, or the operator has not decided | An item in `_docs/todos.md`, marked `Decision: adopt` or `Decision: open` |
| opted out | The operator decided YEN does not carry it | A row in the Ghostty Feature Baseline table; never choose this without the operator |
| not applicable | It cannot run in YEN: another platform, or a surface YEN does not ship | The receipt count |

A feature in a file that a whole-file overlay replaces is not inherited: the `[3a/5]` pair receipt names the changed upstream file, and the port is the adoption.
A removed upstream feature that YEN still uses follows the decision matrix; it is not a baseline addition.

#### Ask the operator during the run

The run notes every addition and asks about each one that needs a decision.
It never adopts or opts out for the operator.

1. Note every addition in the audit log and in the Upstream Changelog, the inherited ones included.
2. Collect the decisions: each addition YEN lacks, hides or changes, and each item in `_docs/todos.md` marked `Decision: open` by an earlier run.
   An addition needs no question when it arrives with no work, cannot run in YEN, or YEN already has an equal or better form.
3. Ask before Layer 4 closes, one question per feature and at most four per prompt.
   State what the feature gives a user, what the port touches, and a recommendation.
   The answers are adopt, opt out and decide later.
   Claude Code uses `AskUserQuestion`; Codex asks in its reply and waits.
4. Record each answer.
   - **Adopt.** Port it in this run when the port is small and the run's gates cover it, and count it `adopted`; otherwise count it `pending` and write the `_docs/todos.md` item with `Decision: adopt`.
   - **Opt out.** Add the row to the Ghostty Feature Baseline table with the operator's reason, and remove an open item for it.
   - **Decide later, or no answer.** Count it `pending`, write the item with `Decision: open`, and the next run asks again.
   - **An item that names a `GFB-` row.** It is a comparison row (`_docs/16-rebuild.md` → Ghostty feature baseline).
     Set the same answer as that row's `decision` in `scripts/rebuild/23-baseline-judgments.ts` (`adopt` or `opted-out`) and run `bun scripts/rebuild/22-baseline-compare.ts`.
     When the port is in the app, capture YEN again with `20-baseline-capture.ts --yen-app` and remove the entry.
     `tests/192-rebuild-ghostty-baseline.test.ts` fails while the row and the backlog disagree.
5. An open decision does not hold the release, because YEN keeps what it ships today.

#### Tracked-host upstream checks

The tracked host copies upstream files instead of regenerating them, so no upstream change reaches it by itself.
Two checks list what upstream changed since the revision the host took its files from; their dispositions accumulate, so a file or item decided in an earlier run needs no new line unless upstream changed it again.
`_docs/16-rebuild.md` → Upstream tracking for the tracked host owns the rules.

```bash
cd $HOME/Documents/yenchat && source scripts/lib/upstream.sh
CLONE="$(mktemp -d)/ghostty"
git clone -q --filter=blob:none --no-checkout "$(upstream_git_url)" "$CLONE"
NEW=$(/usr/bin/sed -n 's/^upstream_commit=//p' yen-terminal/.ghostty-baseline)
bun scripts/rebuild/35-inherited-bump.ts --ghostty-repo "$CLONE" --to "$NEW" --template
bun scripts/rebuild/36-upstream-surface.ts --ghostty-repo "$CLONE" --to "$NEW"
```

1. Inherited files. Read the upstream diff of each `CHANGE|` line and complete its `TEMPLATE|` line in `rebuild/host/inherited-dispositions.tsv`: `take`, `adapt` or `skip`, the reviewer role and a reason. A skip drops an upstream fix, so it needs the operator.
2. Surface additions. Each `ADDED|` line is an upstream addition: put it to the operator with the questions above, and record the answer in `rebuild/host/surface-dispositions.tsv` as `adopt`, `opt-out`, `not-applicable` or `pending` (decide later), with a reason. An opt-out also gets its Ghostty Feature Baseline row, and a pending answer its `_docs/todos.md` item.
3. Removals and changed defaults. Each `REMOVED|` and `CHANGED|` line needs no disposition; read it as Layer 4 evidence for a removed feature or a changed default.
4. Port each `take` and `adapt` line of this run.
   For the copies in `yen-app/inherited/`, first run `bun scripts/rebuild/53-tracked-host.ts --write --to "$NEW" --ghostty-repo "$CLONE"`, which merges every changed copy, or stops on a conflict and writes nothing.
   Then undo the hunks of each `skip` line, and port by hand what the merge does not cover.
   The third field of the file's line in `rebuild/host/inherited-files.tsv` names the host file.
   - A copy in `yen-app/inherited/`: apply upstream's change to it, in YEN's names, then run `bun scripts/rebuild/53-tracked-host.ts --write`, which writes its derivation again.
   - A replacement in `yen-terminal/overlays/`: apply the change there.
   - `engine`: the engine build takes the file from the mirror, so nothing is ported.
   - A new upstream file: put YEN's copy under `yen-terminal/overlays/macos/`. `53 --check` refuses a file in `yen-app/inherited/` that the list does not name, and `34-inherited-manifest.ts --set` cannot name a file that the old pin does not hold.
5. Prove each port: `git diff --stat HEAD -- yen-app/inherited yen-terminal/overlays` and `git status --porcelain` must name the host file of every new `take` and `adapt` line.
   `35` and `verify-audit-layers.sh` read the disposition alone, so both pass a `take` that nobody ported.
   Append `ports: take=<n> adapt=<n> ported=<n> engine=<n>` to the Layer 4 finding, before its `baseline:` receipt; `ported` and `engine` must sum to the other 2.
6. Rerun both commands until each ends with a `RAN|` line, append those two lines to `$AUDIT_LOG`, and stage both dispositions files with the vendor commit.

Never pass `--from`: the verifier accepts only the revision that `rebuild/host/inherited-files.tsv` pins.
`verify-audit-layers.sh` fails a Ghostty audit without both `RAN|` lines, with a `from=` other than that revision, with a `to=` other than the baseline pin, with `findings` other than 0, or with fewer dispositions than changes.
Delete the clone after the audit.

End the Layer 4 line with the receipt. `added` is the number of additions listed, the five disposition counts sum to it, and `asked` is the number of features put to the operator in this run:

```
LAYER 4: <finding>; baseline: added=<n> inherited=<n> adopted=<n> pending=<n> opted-out=<n> not-applicable=<n> asked=<n> vt=<version reviewed>
```

`verify-audit-layers.sh` fails a Ghostty audit whose Layer 4 line has no receipt, lacks a field, has counts that do not sum, or opts out of more features than it put to the operator.
The receipt proves each listed addition has a disposition; it cannot prove the list is complete, so build the list from the range and the release notes, not from memory.

## Layer 5: Compile Risk

**Question:** what in the range can break the compile?

Name it from the Layer 4 review: Swift concurrency isolation, renamed upstream APIs, new `@MainActor` requirements, Zig std renames that reach `.old`/`.new` payloads, and bool-to-enum config migrations. Coordinate and responder bugs compile cleanly, so Layer 4 is the only gate for them.
The vendor phase builds no app. Release Step 5's clean build is the one app build in the run and the compile gate for this bump; a failure there follows the compile repair entry in `vendor-troubleshooting.md`.

## Layer 6: Decision and Documentation

1. `_docs/04-security.md` — `14-vendor.sh` already synced the snapshot metadata and overlap header via `11-sync-vendor-audit.sh`; run `bash $HOME/Documents/yenchat/scripts/12-verify-vendor-audit.sh` to confirm. Hand-edit the Engine Patches table and overlap notes only when a patch, risk, or watch item changed. In Ghostty Feature Baseline, add a row for each opt-out the operator decided.
2. Skill docs — if upstream-source, forge-adapter, parity-harness, or vendor-gate behavior changed, update the `/update-yen` `SKILL.md` and the affected `references/vendor-*.md` in the same commit.
3. Memory — a new pattern (anchor shape, API shift, retirement) goes into the `vendor-workflow` memory file, not the `MEMORY.md` index.
4. Baselines — already written by the vendor scripts.
5. License notice — when VA-02's `tests/171` reports a stale pin, an engine dependency moved: run `bun scripts/gen-third-party-notices.ts`, then VA-02 again, and stage `yen-terminal/customizations/notices/ThirdPartyComponents.txt` with the vendor commit. When `tests/610` reports that a library list is not for the vendored pin, yazi or zmx moved: correct its revision and compiler version in `yen-terminal/customizations/tool-libraries.json`, run `bun scripts/gen-tool-library-notices.ts`, then VA-02 again, and stage both files.

### Overlay Retirement Checklist

When upstream adopts a patch's behavior (or a stricter equivalent), update these surfaces atomically in one commit:

| # | File | Change |
|---|------|--------|
| 1 | `scripts/lib/engine-prep/patch-plan.json` | Delete the patch's entry, or the one edit upstream took. Name the upstream commit and the reason in the commit message. Keep a fail-closed check in `prepare-engine.sh` only if the gate needs the invariant. |
| 2 | `scripts/lib/engine-prep/patches/<edit>.{old,new}` | Delete the payloads; `tests/475` fails on a payload that no edit names. |
| 3 | `scripts/04-verify-branding.sh` | If a check guarded the patch, retarget it to upstream's new shape instead of deleting it. If none existed, add one only when the invariant must hold at release time. |
| 4 | `_docs/04-security.md` | Remove or rewrite the row in the Engine Patches table. |
| 5 | `tests/45-overlay-patching.test.ts` | Delete the test of what the patch did, or point it at upstream's new behavior. Coverage of any replacement assertion goes in `tests/123`. |

Re-run `bun test tests/45-overlay-patching.test.ts tests/475-engine-preparation.test.ts` afterwards, and run `bun run check` before the commit: a hand-edited test file can fail Biome formatting, and `bunx biome format --write <file>` fixes it.

## The Library (vt, Layers 3-6)

The pin check uses the signed library release.
Keep the reference engine available for the comparison until the replay instructions retire it.
The comparison accepts only the engine sources of the original pin, so finish these layers through VA-04 before a Ghostty update moves the tree.
Run the checks in the checkout under review.

- **Layer 3:** run `04-verify-branding.sh` as above.
- **Layer 4:** list what the pinned release adds since `additions_since` in `yen-terminal/.vt-baseline`:

  ```bash
  bun --no-env-file scripts/49-vendor-vt.ts --audit
  ```

  The signed source also holds Ghostty's settings, keybind actions and commands, so the list has those as well as the library's functions, options, modes and states.
  Give each `ADDED|` line a line in `rebuild/host/surface-dispositions.tsv`, with the dispositions and questions of Layer 4 above.
  Read `release-notes.html` and the changed guides in the verified archive that the `DOCS|` line names, because a fix, a new default or a deprecation adds no name.
  Read each `REMOVED|` and `CHANGED|` line: a constant with another value, a removed function or a changed default can break the package.
  Review the differences from `previous_version` as well, including changes to names introduced since `additions_since`.
  Append the final `RAN|vt-additions|` line once to `$AUDIT_LOG`.
  End the finding with the Ghostty baseline counts through `asked`.
  Only the Ghostty audit requires the trailing `vt=` field.
  The verifier compares the addition counts and repeats the signed source audit.
- **Layer 5:** run [the comparison](../../../../_docs/16-rebuild.md#run-the-comparison) and [the pane tests](../../../../_docs/16-rebuild.md#check-the-vt-pane) in both modes on the new release.
  Append both `VT <version> <mode> passed <n> tests, isolated control verified` lines to `$AUDIT_LOG`.
  Set `VT_RELEASE` to the signed release directory and `VT_REPLAY` to the replay's `verified.json`.
  Set `VT_STRICT` and `VT_TSAN` to the two directories printed after `Pane work`, in that order.
  Export all four absolute paths and keep the files available through VA-04.

  ```bash
  export VT_RELEASE VT_REPLAY VT_STRICT VT_TSAN
  bun --no-env-file scripts/lib/vt-proof.ts >> "${AUDIT_LOG:?set AUDIT_LOG}"
  ```

  Stop on failure.
  Verify the layers from this checkout with the same environment, then unset the four variables.
  A difference in the comparison needs the upstream commit that explains it.
- **Layer 6:** as above; a changed behavior that YEN's own code worked around goes with its workaround in the same commit.

## Binary and Source-Built Vendors (Layers 3-6)

- **Yazi:** `for f in $HOME/Documents/yenchat/yen-terminal/customizations/yazi-config/plugins/*/*.lua; do luac -p "$f"; done`; `bun test tests/35-yazi-config.test.ts tests/365-yazi-extract-helper.test.ts tests/438-file-browser-external-calls.test.ts`; `$HOME/Documents/yenchat/yen-terminal/customizations/vendor/yazi/yazi --version`; YEN bundles no `ya`, `fd`, `rg`, `fzf`, `zoxide`, ImageMagick, mediainfo or exiftool, so read the release's preset `yazi-default.toml`, `keymap-default.toml` and `yazi-plugin/preset/plugins/*.lua` for every opener, key, previewer and preloader that starts a program outside macOS and the bundle, override each one in YEN's `yazi.toml` or `keymap.toml`, and update the preset lists in `tests/438` (today `play` and `reveal` are `open` only, `download` and `trash` are empty, `extract` runs `yen-yazi-extract`, AVIF, HEIC, JPEG XL and font previews use `file`, and `s` and `S` run `search-guard`); Yazi's `<S-Enter>` binding stays unreachable, because YEN sends `\r` for Shift + Enter. The plugin tests run Lua against stubs, so they pass a changed Yazi API: after release Step 5, open the file browser in a copy from `scripts/manual/18-make-verify-copy.sh` and preview one file of each kind before Step 7.
- **zmx:** the flags and output formats YEN's session code reads are unchanged; the message tags between client and daemon are unchanged, because an updated app can attach with the new client to a daemon that the earlier release started (`_docs/16-rebuild.md` → zmx and linked engines); `lipo -archs` prints exactly `arm64` (the scripts enforce it).
- Read the upstream release notes for the new version and record the impact in the audit log.

## Eval Checks

| Check ID | Description | Command |
|----------|-------------|---------|
| VA-01 | A second preparation changes nothing (`0 applied`) | `bash $HOME/Documents/yenchat/yen-terminal/prepare-engine.sh 2>&1 \| /usr/bin/grep 'Engine patches: 0 applied'` |
| VA-02 | Vendor-output suites pass: engine preparation, baselines and build inputs, license notice | `cd $HOME/Documents/yenchat && bun test tests/45-overlay-patching.test.ts tests/475-engine-preparation.test.ts tests/119-vendor-process-guardrails.test.ts tests/171-third-party-notices.test.ts tests/610-tool-library-notices.test.ts` |
| VA-03 | Branding clean, with a `result=PASS` receipt | `bash $HOME/Documents/yenchat/scripts/04-verify-branding.sh` |
| VA-04 | Every required layer has a recorded finding | `bash .agents/skills/update-yen/scripts/verify-audit-layers.sh <vendor> "$AUDIT_LOG"` |
