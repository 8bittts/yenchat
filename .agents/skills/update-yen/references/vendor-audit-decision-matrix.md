# Audit Decision Matrix

Conflict resolution patterns for vendor update audits. Default to the smallest change that restores the gate; name any hardening idea in the run summary, because maintenance mode keeps it out of `_docs/todos.md`.

## Ghostty Source Updates

### Overlay Conflicts

| Conflict Type | Resolution | Priority |
|--------------|------------|----------|
| Upstream renamed or moved a file we overlay or patch | Update the overlay path, the rename in `yen-terminal/prepare-engine.sh` or the `target` in `scripts/lib/engine-prep/patch-plan.json` | P0 — blocks build |
| Upstream changed a function signature in patched code | Re-anchor the `.old`/`.new` pair to the new signature | P0 — blocks build |
| Upstream split a file we overlay | Decide which fragment carries the overlay; update references | P0 — blocks build |
| Upstream rewrote a patch's anchor block (drift) | Re-anchor with the minimum edit; do not widen the patch | P1 — blocks vendor run |
| Upstream adopted an equivalent (or stricter) of an existing patch | Retire it via the Overlay Retirement Checklist in `vendor-audit.md` Layer 6 | P1 — blocks vendor run |
| Upstream changed hit-testing / responder-chain / event monitor code | Audit coordinate spaces and pane ownership; add or update targeted regression coverage before shipping | P1 — blocks functionality |
| Upstream added new "Ghostty" references | Add a branding rule or exclusion in `yen-terminal/prepare-engine.sh` | P1 — blocks branding check |
| Upstream changed a config default we override | Confirm the override still applies; update `config.yen` mapping if needed | P2 — may affect UX |
| Upstream added a user-facing feature | Give it one disposition in the Layer 4 baseline review: inherited, adopted, pending, opted out or not applicable. Ask the operator before an adoption or an opt-out, and port it when an overlay, patch or default override hides it | P1 — blocks the audit until it has a disposition |
| `libghostty-vt` released a new version | Run the audit of `vt`: a disposition for each addition, the release notes, the comparison and both pane runs | P1 — blocks the audit until reviewed |
| Ghostty changed its glslang or SPIRV-Cross pin (`pkg/glslang`, `pkg/spirv-cross`); `tests/790` fails | Read both release notes and the options in `src/renderer/shadertoy.zig`, move `yen-vt/shader-inputs.json` to the same version, and run `scripts/rebuild/141-shader-library.ts --record` | P1 — a shader could work in Ghostty and fail in YEN |
| Upstream removed a feature we use | Assess impact; defensive guard or overlay | P1 — blocks functionality |

### Patch Priority Order

When multiple patches conflict: build-critical, then security (entitlements, signing, updater floor), then branding, then behavior, then cosmetic.

### Swift Concurrency Conflicts

| Pattern | Resolution |
|---------|------------|
| `@MainActor` isolation error | Add `@MainActor` to the class or method, or `nonisolated` to the callback, in the overlay source |
| `@Sendable` coercion warning | Use the async API variant (for example `UNUserNotificationCenter.add(request)`) |
| Static property initializer error | Use explicit type qualification, not `Self.` |

## Binary Vendor Updates

| Conflict Type | Resolution |
|--------------|------------|
| Binary interface changed | Confirm the CLI flags YEN's plugins and scripts use still work |
| New runtime dependency | Verify it is bundled or present on the deployment target |
| Minimum macOS raised | Compare against YEN's deployment target before adopting |
| Binary size grew materially | Record in `_docs/04-security.md`; decide whether acceptable |

## Decision Escalation

1. Change touches a file we overlay or patch → P0.
2. Change affects user-visible behavior → P1.
3. Change is purely internal → P3.
4. When in doubt, treat as P1 and investigate before proceeding.
