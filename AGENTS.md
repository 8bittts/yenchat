# YEN Project Rules

Global operator rules apply before this file.
This file contains only YEN-specific constraints.

## Maintenance Mode

YEN is in maintenance mode; `_docs/00-foundation.md` → Decisions owns the decision.

- In scope: dependency updates, vendor updates and desktop releases through `/update-yen` (`/update-projs` does not cover this repo), and fixes for bugs, crashes, security issues and broken builds.
- Also in scope: the always-on sessions feature (persistent panes, Tailscale remote attach, and its window-chrome and split design pass).
- The opt-in token menu, the built-in experimental moving wallpaper and the window border effects (Spark and Aura) are also operator-approved; see `_docs/13-desktop-features.md`.
- Also in scope: the rebuild of the native app on libghostty (`_docs/todos.md`), and adopting a Ghostty feature YEN lacks, because Ghostty is the feature baseline ([_docs/04-security.md](_docs/04-security.md) → Ghostty Feature Baseline).
- Also in scope: the `2.000` trim ([Decisions](_docs/00-foundation.md#decisions)); a name listed in `tests/fixtures/removed-names.ts` stays out of the app, the CLI and the docs, with no stub and no retirement message.
- Out of scope unless the operator asks: other new features, redesigns, refactors, performance work, and growth or SEO work.
- `_docs/todos.md` holds only in-scope work; record an out-of-scope finding in the final report, not the backlog.
- Maintenance mode covers the desktop app and the yen.chat website.

## Product Boundaries

- YEN is open source under the MIT License; `LICENSE` also carries Ghostty's MIT notice, which must stay because the overlays carry Ghostty-derived code.
- Three shell files derived from Kitty are GPLv3. That sentence in `LICENSE` must stay.
- The desktop app requires no YEN account and sends no terminal content or desktop usage telemetry to YEN.
- Remote sessions run the system `ssh` from the user's Mac to the user's other Macs and nothing else: YEN opens no listener, runs no relay, never relaxes host-key checking, and looks for Macs only while the user has asked for hosts ([_docs/04-security.md](_docs/04-security.md) → Remote Attach Threat Model).
- Dictation uses only Apple's on-device `SpeechAnalyzer`; YEN operates no speech-recognition service.
- Dictation is off until the user turns it on, and while it is off YEN starts no hotkey tap and asks for no permission ([_docs/11-speech-to-text.md](_docs/11-speech-to-text.md)).
- Updates never download before the user chooses Download ([_docs/13-desktop-features.md](_docs/13-desktop-features.md#updates)).
- `/download` redirects to the current DMG and records nothing.
  Limit site measurement to Vercel Web Analytics and Speed Insights ([_docs/08-growth.md](_docs/08-growth.md)).

## Public Repository

- This repository is public.
  Never commit personal identity, home-directory paths, customer data, company records, or credentials; use `$HOME` or a repo-relative path in docs and scripts, and `/Users/dev/...` in test fixtures.
- The pre-open-source history is private and never pushed here; the local `pre-push` hook (`scripts/setup-hooks.ts`) rejects a push containing its root commit.
- Run `gitleaks git --no-banner` before pushing a change that touches scripts, config, or fixtures.
  A `.gitleaksignore` entry names its commit, so a rebase makes it stale: scan again after the last rebase and correct the entry before the push.

## Documentation

- `_docs/00-docs-map.md` indexes the owner docs under the fleet documentation standard and their audit rules; read the owner doc before non-trivial work in its domain.
- `_docs/todos.md` is the only backlog; no TODOs live anywhere else.
- State each constraint once, in its owner doc, and cite it elsewhere.
- Reference docs carry no history: no changelogs, dated receipts or review notes.
  Git history and commit messages hold them, and blog.yen.chat/releases is the customer-facing history.
- Update the public manual at `/#guide`, `public/llms.txt`, and the owning internal document when a public feature contract changes.
- Update privacy and terms when a service, data flow, license, or provider changes.

For design or redesign work, read `_docs/02-design-system.md` first for the public design system.
Then read the affected surface owner from `_docs/00-docs-map.md`, with `_docs/02-design-system.md` owning theme behavior and `_docs/13-desktop-features.md` owning desktop interaction surfaces.

## Architecture

- Treat `yen-terminal/ghostty/` as a generated upstream mirror.
- Put YEN changes in `yen-terminal/overlays/`, `yen-terminal/customizations/`, the app's inherited copies in `yen-app/inherited/`, or the engine patch plan.
- Keep the bundled shell CLI at `Contents/Resources/bin/yen` in the release fingerprint scan.
- Prefer native macOS frameworks before adding a bundled binary.
- Every Mach-O file in the bundle is arm64-only, because YEN requires macOS 27; the one exemption is Sparkle's five universal files, which YEN does not rebuild or thin ([_docs/04-security.md](_docs/04-security.md) → Bundled Binary Inventory).
- Vendor only what a caller inside YEN fails without ([_docs/04-security.md](_docs/04-security.md) → Bundled Binary Inventory).
- Every vendored component needs its license notice in `yen-terminal/customizations/notices/`; the engine's is `TerminalEngine.txt`, because a bundle path must not carry the upstream name, and the libraries and fonts the engine links, each third-party file the engine's resources bundle, plus Sparkle, are in the generated `ThirdPartyComponents.txt` ([_docs/04-security.md](_docs/04-security.md) → Third-Party License Notices).

## Web

- Use the tokens and shared utilities in `app/globals.css`.
- Reuse `PageShell`, `DocSection`, shared header, and shared footer.
- Every indexable page needs a canonical URL, contextual Open Graph metadata, contextual Twitter metadata, and `index,follow` robots directives.
- Keep the former `/library` URL redirected and outside public discovery.
- Route blog.yen.chat only in `proxy.ts` (`lib/http/blog-host.ts`); a `next.config.ts` host rewrite would serve the static blog pages a nonce CSP and break hydration ([_docs/10-gtm.md](_docs/10-gtm.md#blog-blogyenchat)).
- Regenerate release notes with `bun scripts/gen-release-notes.ts` after editing release copy or version history.
- Verify public pages at desktop and mobile widths in a real browser.

## Required Gates

Run these gates before commit:

```bash
bun run check
bun run build
bun run test
bun run test:policy
bun run test:prod
bunx react-doctor@latest . --verbose --scope changed --base main
```

`bun run check:full` chains `check`, `build` and `test:all` (`test`, `test:policy`, `test:prod`); react-doctor stays a separate step.
`bun run test` is `bun test --parallel=8`: each test file runs in one of eight worker processes, so a file must not depend on state another file leaves behind.
`lint`, `lint:fix` and the other script names carry the fleet meanings in `8leeai/_docs/13-starter-kit.md` → Script vocabulary.
`.githooks/commit-msg` refuses AI attribution; `bun install` wires it through `prepare` (`scripts/setup-hooks.ts`), and `tests/156-commit-msg-hook.test.ts` proves it.
Verify a native UI finding or fix in a running re-identified copy of the built app before reporting it; a code read, a unit test or an offscreen render is not evidence that a control renders or responds ([_docs/09-quality.md](_docs/09-quality.md) → Native Test Suite).
Build that copy only with `scripts/manual/18-make-verify-copy.sh` (`com.yenchat.yenverify`, Developer ID signed); a copy with a new bundle identifier or an ad-hoc signature is a new app to macOS, so it asks the operator for access again ([_docs/05-infrastructure.md](_docs/05-infrastructure.md) → Validating the local build).
The vendored `Config.zig` and `zmx` must exist before the full test suite.
Do not acknowledge a missing vendor tree as a successful verification run.
A `/update-yen` vendor-phase Zig toolchain preflight failure means Ghostty raised `.minimum_zig_version`; install the required toolchain instead of setting `YEN_VENDOR_SKIP_TOOLCHAIN_PREFLIGHT=1`.

## Infisical

This project's Infisical id is `af507451-0829-4a0f-9362-91209db7f241` (slug `yenchat`); log in with `infisical login` (US cloud).
Infisical is for maintainers only: the website reads no secrets, so contributors need none.
Run `bun run dev:secrets` for local development; it injects Infisical `dev`, and plain `bun run dev` still reads a gitignored `.env.local`.
Infisical `prod` and `dev` hold no web key today; a future key lives in `prod` at `/`, and the `vercel-prod-yenchat` sync copies it to Vercel production as a Sensitive variable; redeploy production to load it.
[`8leeai/_global/infisical.md`](https://github.com/8bittts/8leeai/blob/main/_global/infisical.md) owns the fleet rules: editing a synced key, retiring one, preview and development variables, and shared keys.

## Release

- `public/stable/version.json` is the public release source.
- `lib/release-notes/release-notes-copy.ts` owns customer-facing release prose.
- `lib/release-notes/release-notes-data.ts` is generated and must not be edited directly.
- Keep the production site on the `yenchat` Vercel project in team `8lee`.
- Vercel builds only a commit whose subject carries `[deploy]` (`8leeai/_docs/13-starter-kit.md` → Web stack); `vercel.json`'s `ignoreCommand` matches the subject line only (`head -1`).
- Every desktop release is a GitHub Release tagged `v<version>` on `8bittts/yenchat`; `scripts/01-verify-release-target.sh` fails before a build when the repository is not public or the `gh` session cannot push ([_docs/05-infrastructure.md](_docs/05-infrastructure.md) § Release Hosting).
- `.vercelignore` excludes `scripts/*` behind an allowlist, and `tests/135-static-csp-prerender.test.ts` fails when a script the install or build runs is missing from it (`8leeai/_docs/13-starter-kit.md` → Files to copy).
- Verify the production Vercel target by the pushed commit SHA and `READY` state.
- Verify representative live routes after promotion.

## Rule enforcement

| Rule | Enforced by |
|------|-------------|
| Never edit `yen-terminal/ghostty/`; change it through overlays or the engine patch plan | `.gitignore` (the mirror is untracked, so a direct edit cannot be committed) and `scripts/lib/engine-prep/patch-plan.py` (fail-closed anchors) |
| No AI attribution in commits | `.githooks/commit-msg`, proven by `tests/156-commit-msg-hook.test.ts` |
| Never push the pre-open-source history | `pre-push` hook from `scripts/setup-hooks.ts`, proven by `tests/157-pre-push-hook.test.ts` |
| Keep the site on the designated Vercel project and team | Check the project and team in `.vercel/project.json` before promotion. |
| Vercel builds only a `[deploy]` subject | `vercel.json` `ignoreCommand` |
| `.vercelignore` keeps every script the build runs | `tests/135-static-csp-prerender.test.ts` |
| Releases go only to the public repository | `scripts/01-verify-release-target.sh` |
| The vendored engine tree must exist before the full suite | `tests/45-overlay-patching.test.ts` and `tests/119-vendor-process-guardrails.test.ts` (fail unless `YEN_ALLOW_MISSING_VENDOR_TREE=1`) |
| Indexable pages carry canonical and social metadata | `tests/121-seo-guardrails.test.ts` |
| `/library` redirects and stays outside discovery | `tests/121-seo-guardrails.test.ts` |
| Route blog.yen.chat only in `proxy.ts` | `tests/159-blog-host-routing.test.ts` |
| Do not edit `lib/release-notes/release-notes-data.ts` by hand | none (prose) |
| Run `gitleaks` before pushing scripts, config or fixtures | none (prose) |
| No personal identity or home paths in the public repository | none (prose) |
| Verify native UI in a running copy before reporting it | Manual observation. For updater checks, `scripts/manual/38-check-update-menu.sh` targets the recorded PID and `scripts/lib/verify-check-only-copy.sh` rejects a copy containing Sparkle’s installer. |
| Keep work and backlog entries within the approved maintenance scope | none (prose) |
| Dictation uses only on-device recognition | `tests/411-dictation-on-device-only.test.ts` |
| Preserve the MIT and GPLv3 notices and the desktop account and privacy boundaries | none (prose) |
| Remote sessions use only the system `ssh`, with fixed options and no relaxed host-key check, and discover Macs only on request | `tests/176-cli-sessions-remote-contract.test.ts` (ssh options), `RemoteHostsPaletteContractTests` and `TabSidebarHostsSectionTests` (discovery), `tests/154-documentation-contracts.policy.ts` (public statements) |
| Give every upstream Ghostty and `libghostty-vt` addition a disposition in the vendor audit | `.agents/skills/update-yen/scripts/verify-audit-layers.sh` (the Layer 4 `baseline:` receipt, and the receipts of `scripts/rebuild/35-inherited-bump.ts` and `36-upstream-surface.ts` for each changed inherited file and each surface addition), proven by `tests/119-vendor-process-guardrails.test.ts` and `tests/209-rebuild-upstream-tracking.test.ts`. Whether the list of additions is complete is a manual review. |
| Serve the current GitHub DMG from the download route | `tests/10-production.prod.ts` |
| Keep owner documents current, use one backlog, and align public documentation and legal copy | `tests/154-documentation-contracts.policy.ts` covers named public contracts, `tests/586-public-statements.policy.ts` checks public statements against the source, and `tests/485-removed-names.policy.ts` keeps the main commands, tools and features that `2.000` removed out of the public pages and the internal docs. Other changes require manual review. |
| Ship a license notice for the engine, each vendored tool, each library or font the engine links, and each third-party file in the app's resources | `scripts/lib/third-party-notices.sh` in `scripts/03-verify-components.sh` and `scripts/05-detect-failures.sh`; `tests/171-third-party-notices.test.ts` proves both and fails when an engine dependency or a third-party resource file is unlisted or its pin drifts from `ThirdPartyComponents.txt` |
| Bundled Mach-O files are arm64-only, except Sparkle's five universal files | `verify_bundle_arm64_only` (`scripts/lib/bundle-arch-policy.sh`, which holds the exemption list) over the whole bundle in `scripts/05-detect-failures.sh`, and `assert_arm64_only_binary` for the `Resources/bin` tools in `05`, `scripts/12-verify-vendor-audit.sh` and `scripts/lib/vendor-binary.sh`; proven by `tests/123-release-script-hardening.test.ts` and `tests/162-vendor-build-input-id.test.ts` |
| Scan the bundled shell CLI before release | `scripts/13-scan-artifact-fingerprints.sh`, proven by `tests/46-artifact-fingerprint-gate.test.ts` |
| Ship no build path in YEN's own executables, and archive each release's dSYMs privately | `scripts/lib/finalize-build-phases/03-sign.sh` and `scripts/13-scan-artifact-fingerprints.sh`, proven by `tests/248-release-build-paths.test.ts` |
| Dictation starts nothing until the user turns it on | `tests/357-dictation-opt-in.test.ts` |
| Updates never download before the user chooses Download | `tests/409-update-plist-keys.test.ts`, `tests/407-update-settings-contract.test.ts` |
| Use the shared web design system and verify layouts at desktop and mobile widths | `tests/55-web-ui-dom.test.tsx` checks shared shell behavior. Visual verification requires a browser. |
| Regenerate public release notes when they change | `scripts/gen-release-notes.ts` generates the public data. Invocation is manual. |
| Run the declared gates before commit with the vendored zmx and the required Zig toolchain | `package.json` defines the lanes and `scripts/lib/zig-toolchain.sh` checks the compiler. Precommit invocation is manual. |
| Verify the serving commit and run live checks after promotion | `tests/10-production.prod.ts` checks live routes. The ship workflow verifies the serving commit. |
