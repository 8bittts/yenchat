# Contributing to YEN

Contributions are welcome: bug reports, crash reports, fixes, and pull requests.

## Before you start

- Read [`AGENTS.md`](AGENTS.md).
  It is the enforceable contract for this repository, and its rules name the tests that guard them.
- YEN is in maintenance mode: bug, crash, security, and build fixes are in scope.
  Open an issue before a feature or a large change, so the approach can be agreed before you write it.
- Work on the tracked app in `yen-app/` and the direct pane in `yen-vt/`.
  Change engine sources through `yen-terminal/overlays/`, `yen-terminal/customizations/`, or the engine patch plan in `scripts/lib/engine-prep/`.
  `yen-terminal/ghostty/` is a generated upstream mirror and is never edited by hand.
- For any visual change, read [`_docs/02-design-system.md`](_docs/02-design-system.md) and use the existing design.

## Hard rules

- The desktop app sends no terminal content and no usage telemetry, and it needs no account.
- Never commit secrets, tokens, signing keys, notarization credentials, or local credential state.
- Never commit a DMG, a Sparkle delta, or the generated Ghostty mirror.

## Run the gates

From the repository root, install the dependencies and fetch the verified vendor tree before running tests.
The native checks need Xcode and the pinned Zig toolchain.

```sh
bun install --frozen-lockfile
bash scripts/14-vendor.sh
bun run check
bun scripts/44-build-web-csp.ts
bun run test
bun run test:policy
```

For native work, run `bash scripts/native/01-macos-smoke.sh --local` to build the framework before the first `--fast` run.
See the [native test suite](_docs/09-quality.md#native-test-suite) for the rebuild rules.
Maintainers run the [full gates](AGENTS.md#required-gates), including the bundle secret scan in `bun run build`.
Use Bun for all JavaScript package work.
Add or update tests for the behavior you change, and keep the gates green.

## Pull requests

- Keep each pull request to one topic.
- Describe what changed and how you verified it, including a screenshot for visible UI work.
- Write commit subjects in plain user language.

Releases, signing, notarization, and deploys need owner credentials, so the maintainer runs them.

## License

By contributing, you agree that your contribution is licensed under the [MIT License](LICENSE).
The YEN name and logo are not covered by that license.
