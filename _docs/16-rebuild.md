# Rebuild Acceptance Data

Owns the machine-readable reference and acceptance matrix for the libghostty rebuild: the `rebuild/` layout, the row schema, the ID scheme, the labels, and how to regenerate and validate each file.
The plan and its phase order live in [todos.md](todos.md) under "Build YEN directly on libghostty"; this doc never restates them.

## Sources of truth

- `scripts/lib/rebuild-data.ts`: canonical JSON, the row-set registry reader and the validator.
- `scripts/lib/rebuild-reference.ts`: the offline drift check of the reference record and the upstream coverage check.
- `scripts/rebuild/`: the generators, numbered in the order they run, and `validate.ts`.
- `tests/190-rebuild-acceptance-data.test.ts`: proves the validator passes and fails as this doc says, and runs both offline checks on the committed data.

## Layout

| Path | Content | Written by |
|------|---------|------------|
| `rebuild/sets.json` | The registry: one entry per row set | Hand, reviewed |
| `rebuild/rows/<set>.jsonl` | One row set, one row per line | Hand or a generator, per set |
| `rebuild/reference.json` | The pinned reference: release, app and engine commits, vendor pins, engine dependency hashes, Sparkle, the latest `libghostty-vt` release, compiler, SDK and test machine | `scripts/rebuild/02-reference-record.ts` |
| `rebuild/upstream-vt-commits.json` | Every upstream commit between the latest `libghostty-vt` tag and the engine pin that touches the VT paths, with its endpoints and count | `scripts/rebuild/03-upstream-vt-commits.ts` |
| `rebuild/captures/reference-artifact.json` | Facts of the released DMG: `Info.plist`, entitlements, designated requirement, nested signatures, Mach-O facts and linked libraries | `scripts/rebuild/01-capture-artifact.ts` |
| `rebuild/captures/reference-artifact-files.jsonl` | One line per bundle path, with type, mode, size and SHA-256 | `scripts/rebuild/01-capture-artifact.ts` |
| `rebuild/captures/reference-runtime.json` | What the signed verify copy of the release did against a synthetic fixture, with a digest manifest of the raw output | `scripts/rebuild/04-capture-runtime.ts` |

Every file is canonical: a single record is JSON with keys sorted at every level, tab indent and a final newline; a row set is JSON Lines with sorted keys, no spaces, and rows sorted by `id`.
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

The later Phase 1 checkboxes fit as new sets with no validator change: the source and bundle inventory as `inventory`, the Ghostty comparison and the entry-point matrix as `acceptance` with their own `enums` (for example an adopt or opt-out decision), the engine-surface classification as `record` with a provider enum, and the budgets as `record` with numeric fields.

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

The runtime harness builds the verify copy from the verified release DMG with `scripts/manual/18-make-verify-copy.sh` in its own `YEN_VERIFY_DIR`, so a later build cannot replace it mid-run ([05-infrastructure.md](05-infrastructure.md) owns the verify copy).
It refuses to start while any `yenverify` runs or the screen is locked.
It starts the copy with `open -g` from an empty environment, because `open` passes its caller's environment to the app and an agent shell holds credentials and another YEN's `TERMINFO` and `ZMX_DIR`; a canary variable set only in the harness must not reach the fixture shell.
The fixture is a short home under `/tmp` set as `CFFIXED_USER_HOME`, a scratch `config.yen`, and a `ZDOTDIR` whose `.zshrc` records the shell's view at the first prompt, asks for XTVERSION, DA1 and DA2, and then replaces the shell with `sleep` so a stray keystroke runs nothing.
It opens one window with an Apple Event to the copy's own path, posts no key or mouse events, quits the copy by that path and falls back to `SIGTERM` on the recorded pid only.
It exports the `com.yenchat.yenverify` domain first and restores it with delete and import.
It hashes the operator's `config.yen` folder, Application Support, preferences, saved state, crash records and session directory before and after, and fails on any difference, on a process left running, or on an unrestored domain.
`--control <seconds>` hashes that state twice and launches nothing, which measures background change before a run.

The verify copy keeps sessions only when its preference is set, so the runtime capture records ephemeral panes; a persistent-session capture needs that preference and the short fixture home together.

## Regenerate

```bash
W=<scratch directory outside the repository>
bun scripts/rebuild/01-capture-artifact.ts --work "$W"
bun scripts/rebuild/02-reference-record.ts --work "$W" --ghostty-repo <blobless clone of ghostty-org/ghostty>
bun scripts/rebuild/03-upstream-vt-commits.ts --ghostty-repo <the same clone>
bun scripts/rebuild/04-capture-runtime.ts --work "$W"
bun scripts/rebuild/validate.ts
```

`02` needs `zig` on `PATH` and verifies the `SHA256SUMS` signature with `minisign` when it is installed; without it the record says `unverified`, never verified.
Every download goes into its own new folder under the work directory, and each pinned digest is required before use.
