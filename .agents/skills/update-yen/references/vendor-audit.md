# Vendor Audit (Step V3) — 6-Layer Breaking Change Audit

The audit decides whether upstream changes break YEN's customizations. Record one `LAYER n: <finding>` line per layer in `$AUDIT_LOG` as you go; `verify-audit-layers.sh` fails closed without them.

## Layer 1: Overlay Health (Ghostty only)

**Question:** did every `apply-overlays.sh` patch apply, and does the script re-apply idempotently?

The update run already applied overlays once. Re-run it to prove idempotency (VA-01), then run the vendor-output suites (VA-02), the tests that read what a vendor run writes:

```bash
bash $HOME/Documents/yenchat/yen-terminal/apply-overlays.sh
cd $HOME/Documents/yenchat && bun test tests/45-overlay-patching.test.ts tests/119-vendor-process-guardrails.test.ts tests/171-third-party-notices.test.ts
```

`tests/45` covers the overlays and patches, `tests/119` the baselines, manifest and recorded build inputs, and `tests/171` the license notice against the engine's pinned dependencies. They are the vendor commit's only tests, because the release runs the full component gate and the full suite on the tree that contains it.
`tests/45` proves apply/idempotence/fail-closed behavior. It does not replace semantic review when upstream touches AppKit hit testing, coordinate conversion, responder-chain focus, or local event monitors.

**If a patch failed (anchor drift):** repair with the smallest change that restores the gate, then re-run only Step V2.
- Read upstream's change from the forge compare range (`<baseline>...<new>`), not from the local tree.
- Anchor still exists in a new shape → update the `.old`/`.new` pair in `scripts/lib/patches/` and the `--marker`.
- Upstream now does what the patch did → retire it (checklist in Layer 6). If the retired patch protected an invariant, keep the invariant as a fail-closed assertion only when the gate needs it.
- Hardening beyond that (shared libraries, extra release gates, broader suites, tool refreshes) is not part of the vendor phase; name it in the run summary, because maintenance mode keeps it out of `_docs/todos.md`.

## Layer 2: Structural Changes (Ghostty only)

**Question:** did upstream rename, split, or move files our overlays depend on?

After overlays are applied, `ghostty/` equals `overlays/` for every overlaid file, so a post-overlay diff is always empty and proves nothing. Read the pre-overlay gate receipts from the update output instead:

```bash
OUT=$HOME/Documents/yenchat/tmp/skill-telemetry/yen-vendor-update.out
/usr/bin/grep -E 'Overlay pairs: [0-9]+ tracked|build.zig: only YEN customization diverges|RAN\|structural-diff' "$OUT"
```

Then inventory targets, feature directories, and pbxproj membership (use `/usr/bin/...` paths — the operator shell aliases `sed`, `grep`, `find`, and `ls`):

```bash
xcodebuild -project $HOME/Documents/yenchat/yen-terminal/ghostty/macos/YEN.xcodeproj -list 2>/dev/null | /usr/bin/grep -A8 'Targets:'
/bin/ls $HOME/Documents/yenchat/yen-terminal/ghostty/macos/Sources/Features/
/usr/bin/grep -c 'PBXFileSystemSynchronizedBuildFileExceptionSet' $HOME/Documents/yenchat/yen-terminal/ghostty/macos/YEN.xcodeproj/project.pbxproj
/usr/bin/grep -E '^\t+[A-Za-z].*\.swift' $HOME/Documents/yenchat/yen-terminal/ghostty/macos/YEN.xcodeproj/project.pbxproj | /usr/bin/sed 's/[\",;]//g; s/^[[:space:]]*//' | sort -u | while read -r p; do [ -f "$HOME/Documents/yenchat/yen-terminal/ghostty/macos/Sources/$p" ] || echo "MISSING: Sources/$p"; done
```

New targets need signing in `finalize-build.sh`, branding validation, and overlay handling if they import types YEN defines. Fragile overlays to check by name: `TerminalCommandPaletteCatalog.swift` (action catalog), `AppDelegate.swift` (whole file), `YENCustomResources.zig`, `YENCustomNotifications.swift`, and every `patch_file` target in `apply-overlays.sh`.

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

Confirm before continuing: every `NSPoint` is used in the coordinate space it was converted for; descendant hits inside a pane still belong to that pane; sibling overlays above a pane do not steal ownership unless intended; targeted coverage exists (`yen-terminal/overlays/macos/Tests/Splits/SplitFocusClickHitTestingTests.swift`, `tests/45-overlay-patching.test.ts`). Treat any change here as P1: the split-focus regression that motivated this check came from upstream reusing a surface-local point with `window.contentView.hitTest(...)`.

New command-palette actions merge into `TerminalCommandPaletteCatalog.swift`; preserve the overlay's `actionCatalog` / `PaletteActionDescriptor` groupings.

### Feature baseline (both upstream projects)

Ghostty is YEN's feature baseline: YEN keeps every user-facing Ghostty feature on macOS unless `_docs/04-security.md` → Ghostty Feature Baseline records an opt-out.
An upstream addition is never informational. Give each one exactly one disposition before the layer closes.

Read both projects:

```bash
cd $HOME/Documents/yenchat && source scripts/lib/upstream.sh
# Ghostty: the range this run vendored (app, engine and library source)
echo "$(upstream_compare_url <baseline> <new>)"
# libghostty-vt: release tags live in the same repository, so a new release arrives with a Ghostty bump
git ls-remote --tags "$(upstream_git_url)" 'refs/tags/vt-*' | /usr/bin/sed 's|.*refs/tags/||' | /usr/bin/grep -v '\^{}' | sort -V
```

- **Ghostty.** In the compare range, list every addition a user can reach: config keys and values, keybind actions, menu and palette items, App Intents, AppleScript commands, CLI actions, shell-integration features, and terminal protocol support. When the range crosses a Ghostty release, read its notes at `https://ghostty.org/docs/install/release-notes` as a second list.
- **libghostty-vt.** For every release newer than the one `_docs/04-security.md` → Ghostty Feature Baseline names, read `https://lib.ghostty.org/vt/release-notes.html` and the changed guides. List new functions and options, deprecations, and every documented practice that differs from what YEN or zmx does today. The guides for one release are in `libghostty-vt-<version>-docs.zip` in its release directory; check the archive against that directory's `SHA256SUMS`.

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
   - **An item that names a `GFB-` row.** It is a Phase 1 comparison row (`_docs/16-rebuild.md` → Ghostty feature baseline).
     Set the same answer as that row's `decision` in `scripts/rebuild/23-baseline-judgments.ts` (`adopt`, `adopted` or `opted-out`) and run `bun scripts/rebuild/22-baseline-compare.ts`.
     `tests/192-rebuild-ghostty-baseline.test.ts` fails while the row and the backlog disagree.
5. An open decision does not hold the release, because YEN keeps what it ships today.

#### Tracked-host upstream checks

The tracked host copies upstream files instead of regenerating them, so no upstream change reaches it by itself.
Two checks list what this bump changed against the engine pin of `rebuild/reference.json`; their dispositions accumulate, so a file or item decided in an earlier run needs no new line unless upstream changed it again.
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
4. Rerun both commands until each ends with a `RAN|` line, append those two lines to `$AUDIT_LOG`, and stage both dispositions files with the vendor commit.

Never pass `--from`: both checks start at the revision `rebuild/host/inherited-files.tsv` pins.
`verify-audit-layers.sh` fails a Ghostty audit without both `RAN|` lines, with a `from=` other than that revision, with a `to=` other than the baseline pin, with `findings` other than 0, or with fewer dispositions than changes.
Delete the clone after the audit.

End the Layer 4 line with the receipt. `added` is the number of additions listed, the five disposition counts sum to it, `asked` is the number of features put to the operator in this run, and `vt` is the newest `libghostty-vt` release read:

```
LAYER 4: <finding>; baseline: added=<n> inherited=<n> adopted=<n> pending=<n> opted-out=<n> not-applicable=<n> asked=<n> vt=<x.y.z>
```

`verify-audit-layers.sh` fails a Ghostty audit whose Layer 4 line has no receipt, lacks a field, has counts that do not sum, or opts out of more features than it put to the operator.
The receipt proves each listed addition has a disposition; it cannot prove the list is complete, so build the list from the range and the release notes, not from memory.
Update the release named in Ghostty Feature Baseline when `vt` moves (Layer 6).

## Layer 5: Compile Risk

**Question:** what in the range can break the compile?

Name it from the Layer 4 review: Swift concurrency isolation, renamed upstream APIs, new `@MainActor` requirements, Zig std renames that reach `.old`/`.new` payloads, and bool-to-enum config migrations. Coordinate and responder bugs compile cleanly, so Layer 4 is the only gate for them.
The vendor phase runs no build. Release Step 5's clean build is the one compile in the run and the compile gate for this bump; a failure there follows the compile repair entry in `vendor-troubleshooting.md`.

## Layer 6: Decision and Documentation

1. `_docs/04-security.md` — `14-vendor.sh` already synced the snapshot metadata and overlap header via `11-sync-vendor-audit.sh`; run `bash $HOME/Documents/yenchat/scripts/12-verify-vendor-audit.sh` to confirm. Hand-edit the Source Patches table and overlap notes only when a patch, risk, or watch item changed. In Ghostty Feature Baseline, add a row for each opt-out the operator decided and update the `libghostty-vt` release reviewed.
2. Skill docs — if upstream-source, forge-adapter, parity-harness, or vendor-gate behavior changed, update the `/update-yen` `SKILL.md` and the affected `references/vendor-*.md` in the same commit.
3. Memory — a new pattern (anchor shape, API shift, retirement) goes into the `vendor-workflow` memory file, not the `MEMORY.md` index.
4. Baselines — already written by the vendor scripts.
5. License notice — when VA-02's `tests/171` reports a stale pin, an engine dependency moved: run `bun scripts/gen-third-party-notices.ts`, then VA-02 again, and stage `yen-terminal/customizations/notices/ThirdPartyComponents.txt` with the vendor commit.

### Overlay Retirement Checklist

When upstream adopts a patch's behavior (or a stricter equivalent), update these surfaces atomically in one commit:

| # | File | Change |
|---|------|--------|
| 1 | `yen-terminal/apply-overlays.sh` and `scripts/lib/overlay-phases/*.sh` | Replace the `apply_overlay_patch <name>` call (find it with `command grep -rn '<name>' scripts yen-terminal/*.sh`) with a `RETIRED:` comment naming the upstream commit and reason. Keep a fail-closed assertion only if the gate needs the invariant. |
| 1b | `scripts/lib/overlay-patch-plan.json` | Delete the operation entry. Removing only this entry fails the run with `unknown patch operation` while the call in row 1 remains. |
| 2 | `scripts/lib/patches/<name>.{old,new}` | Delete the payloads so a reintroduced label cannot resolve against a leftover block. |
| 3 | `scripts/04-verify-branding.sh` | If a check guarded the patch, retarget it to upstream's new shape instead of deleting it. If none existed, add one only when the invariant must hold at release time. |
| 4 | `_docs/04-security.md` | Remove or rewrite the row in the Source Patches table. |
| 5 | `tests/45-overlay-patching.test.ts` | Replace the wired/idempotent tests with one retirement-marker test asserting the label, anchors, and payloads are gone. Behavioral coverage of any replacement assertion goes in `tests/123`. |

Re-run `bun test tests/45-overlay-patching.test.ts` afterwards, and run `bun run check` before the commit: a hand-edited test file can fail Biome formatting, and `bunx biome format --write <file>` fixes it.

## Binary and Source-Built Vendors (Layers 3-6)

- **Yazi:** `for f in $HOME/Documents/yenchat/yen-terminal/customizations/yazi-config/plugins/*/*.lua; do luac -p "$f"; done`; `bun test tests/35-yazi-config.test.ts tests/365-yazi-extract-helper.test.ts tests/438-file-browser-external-calls.test.ts`; `$HOME/Documents/yenchat/yen-terminal/customizations/vendor/yazi/yazi --version`; YEN bundles no `ya`, `fd`, `rg`, `fzf`, `zoxide`, ImageMagick, mediainfo or exiftool, so read the release's preset `yazi-default.toml`, `keymap-default.toml` and `yazi-plugin/preset/plugins/*.lua` for every opener, key, previewer and preloader that starts a program outside macOS and the bundle, override each one in YEN's `yazi.toml` or `keymap.toml`, and update the preset lists in `tests/438` (today `play` and `reveal` are `open` only, `download` and `trash` are empty, `extract` runs `yen-yazi-extract`, AVIF, HEIC, JPEG XL and font previews use `file`, and `s` and `S` run `search-guard`); if upstream adds a native `<S-Enter>` binding, re-evaluate YEN's terminal-level Shift+Enter mapping.
- **zmx:** the flags and output formats YEN's session code reads are unchanged; `lipo -archs` prints exactly `arm64` (the scripts enforce it).
- Read the upstream release notes for the new version and record the impact in the audit log.

## Eval Checks

| Check ID | Description | Command |
|----------|-------------|---------|
| VA-01 | Overlays re-apply idempotently | `bash $HOME/Documents/yenchat/yen-terminal/apply-overlays.sh` |
| VA-02 | Vendor-output suites pass: overlays, baselines and build inputs, license notice | `cd $HOME/Documents/yenchat && bun test tests/45-overlay-patching.test.ts tests/119-vendor-process-guardrails.test.ts tests/171-third-party-notices.test.ts` |
| VA-03 | Branding clean, with a `result=PASS` receipt | `bash $HOME/Documents/yenchat/scripts/04-verify-branding.sh` |
| VA-04 | Every required layer has a recorded finding | `bash $HOME/Documents/yenchat/.agents/skills/update-yen/scripts/verify-audit-layers.sh <vendor> "$AUDIT_LOG"` |
