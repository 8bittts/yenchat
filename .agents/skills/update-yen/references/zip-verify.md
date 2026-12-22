# Verify Phase (Steps 6-7)

## Step 6: Post-Build Verification

### 6a. Conditional AppleScript / Workspace Verifier

Run the conditional AppleScript/workspace verifier through VF-01, on a verify copy of the app.
Never open the signed app itself before Step 6b published it: macOS can add `com.apple.macl` to an app that is opened, and Step 6b refuses that attribute.

```bash
set -o pipefail; cd $HOME/Documents/yenchat && V=$HOME/.local/state/yen/verify && YEN_VERIFY_DIR="$V" bash $HOME/Documents/yenchat/scripts/manual/18-make-verify-copy.sh && bash $HOME/Documents/yenchat/scripts/manual/16-verify-applescript-if-needed.sh --app "$V/YENVerify.app" 2>&1 | tee $HOME/Documents/yenchat/tmp/skill-telemetry/update-yen-applescript.out
```

The wrapper triggers on AppleScript/workspace contract paths changed in the worktree OR committed since the verified commit stamped in `yen-terminal/.applescript-verified`, and runs the verifier when that stamp is missing or unresolvable. It emits `RECEIPT gate=16-verify-applescript-if-needed`; read `SKIP|verifier|` versus `RAN|verifier|` in the saved `update-yen-applescript.out` to tell a skip from a pass, never the exit code alone, because `eval-phase.sh` deletes a passing check's own log. The verify copy has an identity and settings of its own (`_docs/05-infrastructure.md` -> "Validating the local build without quitting your own YEN.app"), so the operator's `YEN.app` can stay open; never kill it. The verifier writes a temporary config override, so it refuses `com.yenchat.yen` while a settings file of that app exists. `18-make-verify-copy.sh` stops while another `YENVerify` runs: wait for the session that owns it. Never launch the host app by hand, because it shares `com.yenchat.yen` and LaunchServices activates the installed instance instead. Use `--keep-open` when AppleScript or workspace-shortcut handling changed and the final physical `Cmd + Option + 2` spot-check is wanted; AppleScript key injection bypasses the app-wide local key monitor, so it is not authoritative for that layout check.
After `--keep-open`, quit the copy.
Leave the copy at its path, because its access grants in System Settings need it.

### 6b. Failure Detection (7 categories) and Publish

Run Step 6a first: this step makes the release public.
`--publish` copies the folder of the Package step, runs `scripts/05-detect-failures.sh --release-dir <copy>` on the copy, uploads that copy only after the gate passes, and moves it to `public/stable`.
Always give it the app and the commit it was built from, so the gate reads that app and the release tag names that commit.
Require `RAN|finalize-build|uploaded=yes files=<n> sha256=<image> folder=<public/stable>` with the `sha256` of the Package step.
It uploads only the files that GitHub does not hold yet, and replaces none.
It stops before the upload when GitHub has the version's tag on another commit, or holds a file for it that is not equal to one of the copy.
After a network failure, run the same command again; it makes no file again.
After a gate failure nothing is public: fix the cause and restart from Step 0.
Once the image is public, only these files can finish this version, and a new build needs the next version.

```bash
cd $HOME/Documents/yenchat && FILES=/private/var/tmp/yen-release-$(jq -r .version public/stable/version.json)
REPO_ROOT=$PWD && source scripts/lib/host-app.sh
bash $HOME/Documents/yenchat/yen-terminal/customizations/finalize-build.sh --app "$YEN_HOST_APP" --commit "$(git rev-parse HEAD)" --publish "$FILES"
```

To run `05-detect-failures.sh` alone on these files, give it the same `--app` and `--commit`, and `--release-dir <folder>`.

7 verification categories:
1. **Build Artifacts** — app exists, holds only listed entries, and has no set-id file, no path that others can write, no access list and no foreign extended attribute, the main binary meets the architecture and macOS floor, the CLI and bundled tools exist and are arm64-only, static config/flavors are valid, shell integration is present, legacy upstream-named shell/theme files are absent, release DMG/checksum/appcast/version signature exist, and DMG contract/trust/layout gates pass.
2. **Security** — hardened runtime, timestamp, Sparkle signed, app signature valid, exactly the entitlements of `YEN.entitlements`, required bundled Mach-O binaries pass `codesign --verify --strict`, and the DMG holds the app that was checked (`image_app` in the receipt).
3. **Critical Files** — key metadata and runtime files exist and are non-empty.
4. **Consistency** — download links match version metadata, and `scripts/release/check-feed.ts` accepts the feed, `version.json`, both signatures and every file of the folder as an installed YEN reads them.
5. **Artifact Credential/URL Scan** — release metadata and built artifacts are scanned for credential-like material and unexpected public URL domains. Mode: `YEN_ARTIFACT_URL_SCAN_GATE_MODE=off|report|enforce` (`enforce` default).
6. **Artifact Fingerprint Gate** — built app and release DMG payload are scanned for lineage/provenance residues across paths, code-signature metadata, Mach-O strings, the bundled shell CLI (`Contents/Resources/bin/yen`), and locale catalogs. Mode: `YEN_FINGERPRINT_GATE_MODE=off|report|enforce` (`enforce` default).
7. **Git State** — unstaged/staged summary, informational only. It reports a skip on a clean worktree, because the receipt framework fails any unit recording RAN with a bare zero quantity.


**Gate modes are not freely selectable.** `05-detect-failures.sh` refuses to run at all when `YEN_ARTIFACT_URL_SCAN_GATE_MODE`, `YEN_FINGERPRINT_GATE_MODE` or `YEN_DMG_LAYOUT_GATE_MODE` is anything other than `enforce`, unless `YEN_ALLOW_GATE_DOWNGRADE=1` is set explicitly (non-shipping use only). `report` is therefore not a quiet 'warning only' setting — without the acknowledgement it is a hard failure.

The script must exit 0. Any failure blocks the release.

`build-release.sh` already ran `04-verify-branding.sh` during Step 5. This verify phase focuses on artifact-level failure detection plus any AppleScript/workspace contract changes.

**Local mode:** skip this verify phase entirely. Local builds do not produce signing, notarization, DMG, staging, upload, or push artifacts.

## Step 7: Stage Release

### 7a. Stage Release Files

Run it in the checkout that published.
It compares each file of `public/stable` with the digests that the finalizer kept in `tmp/released-files.sha256`, and Git does not carry that file to another checkout.

```bash
bash $HOME/Documents/yenchat/scripts/07-stage-release.sh
```

This stages:
- `public/stable/version.json`
- `public/stable/version.sig`
- `public/stable/appcast.xml`
- `public/stable/*.dmg.sha256`
- `package.json`, `yen-app/YEN.xcodeproj/project.pbxproj` and `rebuild/tracked/project-model.json` (version bump)

### 7b. Agent Verification

```bash
bash $HOME/Documents/yenchat/.agents/skills/update-yen/scripts/verify-agent-work.sh verify
```

Asserts that the 4 `public/stable` files are staged and that the 3 version files are staged or already committed, and fails when any is not.
Run it AFTER Step 7a — it is not a mid-phase probe.
`tests/120` drives it in a sandbox to prove it can fail.

## Eval Checks

| Check ID | Description | Command |
|----------|-------------|---------|
| VF-01 | AppleScript verifier passes when its contract paths changed, receipt saved | `set -o pipefail; cd $HOME/Documents/yenchat && V=$HOME/.local/state/yen/verify && YEN_VERIFY_DIR="$V" bash $HOME/Documents/yenchat/scripts/manual/18-make-verify-copy.sh && bash $HOME/Documents/yenchat/scripts/manual/16-verify-applescript-if-needed.sh --app "$V/YENVerify.app" 2>&1 \| tee $HOME/Documents/yenchat/tmp/skill-telemetry/update-yen-applescript.out` |
| VF-02 | Failure detection passes on the release files, which are then published | `set -o pipefail; cd $HOME/Documents/yenchat && REPO_ROOT=$PWD && source scripts/lib/host-app.sh && bash $HOME/Documents/yenchat/yen-terminal/customizations/finalize-build.sh --app "$YEN_HOST_APP" --commit "$(git rev-parse HEAD)" --publish "/private/var/tmp/yen-release-$(jq -r .version public/stable/version.json)" 2>&1 \| tee $HOME/Documents/yenchat/tmp/skill-telemetry/update-yen-publish.out` |
| VF-03 | Release staging passes | `bash $HOME/Documents/yenchat/scripts/07-stage-release.sh` |

**Commit any vendor bump BEFORE release Step 0.** `07-stage-release.sh` stages only `public/stable/*`, `version.json`, `version.sig`, `appcast.xml`, the DMG checksum and the 3 version files. It does **not** stage `yen-terminal/.*-baseline`, `yen-terminal/VENDOR_INFO.txt` or `_docs/04-security.md`. If the vendor phase ran without its own commit first, the release ships from an engine whose baseline is untracked, and the release commit will look complete while those files sit dirty. Step V4 exists for exactly this — do not skip it just because the release follows.
