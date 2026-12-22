# Vendor Troubleshooting

Recovery patterns for the `/update-yen` vendor phase. Each entry names the symptom, the cause, and the smallest fix.

**Upstream status UNKNOWN or rate limited** — `14-vendor.sh` counts it as its own outcome and exits non-zero in update mode. Authenticate (`GITHUB_TOKEN=$(gh auth token)`) and rerun; do not set `YEN_VENDOR_ALLOW_UNKNOWN_STATUS=1` to make it green.

**`prepare-engine.sh` reports an engine patch problem** — upstream rewrote the block an edit of `patch-plan.json` anchors on. The run lists every problem and patches no file. `10-update-ghostty.sh` restores the previous tree. Read upstream's change from the forge compare range, then re-anchor or retire per `vendor-audit.md` Layer 1, and rerun only the update phase.

**`[3a/5]` pair tripwire fired** — upstream edited a file a whole-file overlay replaces. Port the change into `yen-terminal/overlays/` (including symbols upstream's tests need), rerun with `YEN_VENDOR_ACCEPT_OVERLAY_CONTENT_DRIFT=1` so the manifest re-pins, and confirm the port survived with `git status --porcelain -- yen-terminal/overlays` before the build. A missing overlay or counterpart is structural: re-anchor the overlay, or set `YEN_VENDOR_ACCEPT_OVERLAY_PAIR_LOSS=1` after review.

**Release Step 5 fails to compile after a vendor bump** — the vendor phase builds no app, so a range that breaks the compile shows up here, usually as a Swift isolation error or `Cannot find type` for an API upstream renamed. Fix the overlay source or patch pair (`vendor-audit.md` Layer 1 rules, never the build tree), and iterate with `bash $HOME/Documents/yenchat/scripts/native/01-macos-smoke.sh --local` until it prints `BUILD COMPLETE (local)`. Commit the repair as `vendor: repair <what>`, push it, and restart the release from Step 0.

**Zig build flake (`uucode_build_tables: FileNotFound`)** — a shared or half-cleaned `.zig-cache`. Do a full `trash yen-terminal/ghostty/.zig-cache` (keep `.yen-zig-global-cache`), then rebuild from the canonical checkout.

**Ghostty build hangs or the xcframework is stale after an update** — `trash yen-terminal/ghostty/macos/*.xcframework` and rebuild with `bash $HOME/Documents/yenchat/scripts/native/01-macos-smoke.sh --local`. Never run `zig build` directly after a vendor update.

**Binary not found during build** — run `bash $HOME/Documents/yenchat/scripts/14-vendor.sh <vendor>` (add `--force` to re-download).

**Swift concurrency errors after an adopted app change** — upstream tightened isolation. Add `@MainActor` or `nonisolated` in the overlay or the `yen-app/inherited/` copy, never in the build tree. See `vendor-audit-decision-matrix.md`.

**`'YEN' is ambiguous` after an adopted app change** — a `yen-app/inherited/` copy and an overlay now declare the same type. Diff the overlay against upstream's new layout and retire or re-base the overlay.

**Yazi shows "Yazi:" instead of "YEN:" in the title** — check the `ind-app-title` subscriber in `yen-terminal/customizations/yazi-config/init.lua`; it writes `YEN: <cwd>`. The static `title_format` key is obsolete; rebuild to bundle the current config.

**Branding gate fails on a symbol that moved** — `04-verify-branding.sh` greps for named symbols; a YEN refactor can move one without upstream dropping it. Confirm whether the symbol moved before treating it as a vendor regression.

**Stale lock** — the error names the lock path and PID. Confirm the PID is dead with `command ps -p <pid>` (the aliased `ps` rejects the flags and looks like "dead") and rerun, which clears the lock of a dead PID; remove the path by hand only when the error says that it holds no PID file.

**Integrity bypass left exported** — `YEN_VENDOR_ALLOW_UNVERIFIED_DOWNLOADS` is read live on every call. `unset YEN_VENDOR_ALLOW_UNVERIFIED_DOWNLOADS YEN_VENDOR_INTEGRITY_BYPASS_REASON` after a deliberate bump; the summary warning tells you it was active.

**A config value changed type upstream** — read what each new case means before porting a default. A name can stay while its meaning changes: `copy-on-select`'s `clipboard` now means the system clipboard only, so YEN's default is `both`.
