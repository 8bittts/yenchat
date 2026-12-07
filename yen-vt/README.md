# yen-vt

One terminal pane on the released `libghostty-vt`, as a Swift package.
The design, the threading model, the effect decisions and the renderer's limits are in `_docs/16-rebuild.md`, section "Direct VT pane".

The package links the verified XCFramework of the release declared in `vt-inputs.json`.
No binary and no header enters the repository: `bun scripts/rebuild/93-vt-pane-run.ts --work <empty scratch folder>` fetches the release, checks its digests and its minisign signature, links it as `GhosttyVt.xcframework`, builds the package clean, runs `swift test` and a thread-sanitizer run, and writes the evidence under `rebuild/vt-pane/`.

The package is not part of the shipping app until the tracked host adds it as a dependency.
