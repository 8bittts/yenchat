# Release Phase (Steps 8-12)

## Step 8: Release Notes, Gates and Commit

The release commit carries the release artifacts Step 7a staged, both release-notes copy layers, the generated notes and the CSP hashes, so one push and one production deploy publish the build and its notes.

### 8a. Write Both Copy Layers

```bash
git diff --cached --stat
```

The public release notes voice (blog.yen.chat/releases) comes from the hand-curated `lib/release-notes/release-notes-copy.ts`, merged by `scripts/gen-release-notes.ts` over the terse commit line. Builds from before the open-source history come from the frozen `lib/release-notes/release-ledger.ts`, so a regeneration must still report every earlier week; a run that prints far fewer weeks than `/release` shows is the ledger not being read, and `tests/161` fails on it. A maintenance build with no user-facing change goes in `RELEASE_EXCLUDE` instead of `RELEASE_COPY`. See `_docs/10-gtm.md` -> "Release Notes".

1. Check the line for `v<version>` in `RELEASE_COPY` against the commits. Step 2 wrote it, and the signed feed already carries it, so do not change it here: when it is wrong, correct it, and make and prove the build again from the Package step, which writes the feed. The public SEO gate checks the line against the generated weekly history.
2. Create or refresh the current Monday-start `RELEASE_WEEK_COPY` story in the same file. Write it for the person considering the update: establish the meaningful theme or user situation, name the most important concrete improvements, and close on why YEN is better to use or worth downloading. Break the story into blank-line-separated paragraphs (a literal `\n\n` in the string) — the page renders one `<p>` per paragraph, so a missing break ships a wall of text; target 2-3 paragraphs for a substantial week, 1-2 for a thin one. Lead with the change a person would feel, address them in the second person, and prefer one concrete detail over a category. Keep it specific and proportional to the evidence; do not concatenate every build into a feature inventory. No invented benefits, emojis, hype, exclamation-mark marketing, upstream engine name, or retired runtimes. Missing copy in either layer fails generation; do not weaken that gate.
   The week is the Monday-start week of the UTC release date (`date -u`), so a release cut on a Sunday evening Pacific time opens a new week and needs its own story.

**Trace every claim.** Each sentence in `RELEASE_COPY` and the week story must trace to a commit message or diff in the release range; for a vendor bump, read the upstream compare range, not the vendor commit subject. Drop any clause that adds a benefit the change does not state (for example a bug the change never mentions fixing).

Feature documentation is not part of the release commit. A user-facing change updates its owner docs (`_docs/12-commands.md`, `_docs/13-desktop-features.md`, the field guide at yen.chat/#guide, `public/llms.txt`) in its own commit, and the vendor commit carries `_docs/04-security.md`.

### 8b. Generate Against the Pending Commit

The generator reads the ship date from Git history.
To give it the pending bump, use a temporary bare repository with the staged release tree, the intended subject, and the same author date as the release commit:

```bash
release_history=$(mktemp -d)
release_version=$(jq -er .version public/stable/version.json)
release_subject="v${release_version}: $(jq -er .notes public/stable/version.json) [deploy]"
release_tree=$(git write-tree)
release_date="$(date -u '+%Y-%m-%dT%H:%M:%SZ')"
git clone --bare --shared --quiet . "$release_history"
release_draft=$(GIT_AUTHOR_DATE="$release_date" git --git-dir="$release_history" commit-tree "$release_tree" -p HEAD -m "$release_subject")
git --git-dir="$release_history" update-ref HEAD "$release_draft"
GIT_DIR="$release_history" bun scripts/gen-release-notes.ts
```

Every Bash-tool call is a fresh shell, so save `release_history`, `release_subject` and `release_date` to a scratch file for 8d.
The generator prints curated and fallback counts and warns on typo'd keys; confirm the new version and every week use curated copy.

### 8c. Gates (RL-04)

Publish mode runs RL-05 of `zip-publish.md` here, and the live tests after the deploy.

Run the `AGENTS.md` Required Gates once, as the single RL-04 check, on the final tree. The tree holds the `vendor:` commit, so this is also that commit's web gate. Its `bun run build` refreshes the CSP inline-script hashes for the new notes.
Chain the gates with `&&` in one check; never record each gate as its own check, because `eval-phase.sh summary` keeps only the latest result per check ID and a later pass would hide an earlier failure.
Read the counts from the saved `tmp/skill-telemetry/update-yen-gates.out`, because `eval-phase.sh` deletes a passing check's own log.

`tests/245`, `253` and `256` judge the records of the last candidate, and an ordinary release does not renew them (`_docs/16-rebuild.md` → Records of a released candidate).
A failure there means that a record changed, or that a candidate waits for its release and the tree moved after its build.
Stop on it; never skip or loosen them.

### 8d. Stage and Commit

Stage `lib/release-notes/release-notes-copy.ts`, `lib/release-notes/release-notes-data.ts` and `lib/csp/generated-inline-script-hashes.ts` by path; Step 7a already staged the release artifacts. Also stage the 4 files of Step 5's app record by path: `rebuild/rows/baseline-yen.jsonl`, `rebuild/captures/baseline-capture.json`, `rebuild/rows/ghostty-baseline.jsonl` and `rebuild/ghostty-baseline-summary.json`. Stage `yen-terminal/.applescript-verified` too when Step 6a changed it. Never `git add .` or `git add -A`.

```bash
GIT_AUTHOR_DATE="$release_date" git commit -m "$release_subject"
bun scripts/gen-release-notes.ts
git status --porcelain
```

The regeneration from the real history must leave the tree clean. A changed `release-notes-data.ts` means the commit's date or subject differs from the draft; amend before pushing. Then trash the draft repository.

Commit message rules:
- Format: `v<version>: <concise description> [deploy]`
- Version matches `public/stable/version.json`
- No AI/Claude attribution (per global rules)
- Description summarizes what changed in this release
- `[deploy]` is required because `/update-yen` always stages `public/stable/*`, which Vercel serves

## Step 9: The Published Image

Nothing to run: `07-upload.sh` checked the address and the size of the image and its checksum on GitHub, and `07-stage-release.sh` refused a version whose published checksum is not the one in `public/stable`.
When Step 7a reports that the version is not published, read `tmp/skill-telemetry/update-yen-publish.out` for upload errors and run Step 6b's `--publish` again with the same folder (VF-05 in publish mode).
Never run the finalizer without `--publish` here, because it makes another image with another digest.

## Step 10: Push

```bash
git push origin HEAD:main
```

Claude Code runners must pass `dangerouslyDisableSandbox: true` on this Bash call. Its sandbox heuristic can block default-branch pushes even when broad permissions are enabled.
Keep the push on its own Bash call, so that its exit status is the push's own.

**The release commit is the HEAD of the push.** `vercel.json`'s `ignoreCommand` evaluates only the **HEAD commit of a push**, not every commit in it. If a commit without `[deploy]` lands on top of the release commit in the same push, Vercel cancels the build, and the new `version.json`, appcast and release notes never reach production. This is silent: the release commit shows `[deploy]`, the push succeeds, and only the live site is wrong. If it does happen, the fix is an empty `[deploy]` commit to re-trigger.

Only push after:
1. Commit is clean (Step 8)
2. The published image is the one in `public/stable` (Step 7a)
3. All verification passed (Steps 6-7)
4. The release commit includes `[deploy]` so Vercel rebuilds `yen.chat/stable/*`

## Step 11: Verify Production

Verify the pushed release commit by exact SHA, never by the latest deployment:

```bash
S=$(git rev-parse HEAD)
gh api repos/8bittts/yenchat/commits/$S/status --jq '[.statuses[] | "\(.context)=\(.state)"] | join(" ")'
```

Poll until `Vercel=success`; `pending` is a build still running, and `failure` or `error` stops the release for a build-log review. A cancelled build (the `ignoreCommand` saw a HEAD without `[deploy]`) shows no `Vercel=success` for that SHA and needs an empty `[deploy]` commit.
Check the weekly story at `https://blog.yen.chat/releases` and the version at `/stable/version.json`.
Check that `/stable/appcast.xml` and the homepage return 200.
Verify that the homepage contains the field guide and the legacy `/docs` URL redirects there.
A GET to `/download` returns a 302 whose Location matches the GitHub asset URL in the manifest.
The route records no download.
In publish mode, run RL-06 from `zip-publish.md` once to verify both deferred rows.
For an ordinary release run RL-06 below, because RL-04 read the previous site and the saved candidate belongs to an earlier release.
Then move the folder of the Package step (`/private/var/tmp/yen-release-<version>`) to the Trash. In publish mode keep `<files>` and `<release>` until RL-06 passes.

---

## Step 12: Release Summary

**Always end `/update-yen` with a clear summary table.** Include the vendor phase's Vendor Summary and Upstream Changelog (`references/vendor-commit.md`) when it updated anything.

```text
## Release Summary: v<version> [deploy]

| Category | Details |
|----------|---------|
| Version | <version> |
| DMG Size | XXM |
| Build Time | total, compile (04-build) and notarization seconds from the build's TIMING lines; in publish mode, `none: published the rehearsed build` |
| Vendors Updated | [list or "None"] |
| Changes | [bullet list of what's in this release] |
```

If vendors were updated, include a sub-table:

```text
### Vendor Updates

| Vendor | From | To | Commits/Notes |
|--------|------|----|---------------|
| Ghostty | abc123 | def456 | 10 commits |
```

## Release Artifacts

On the `v<version>` GitHub Release of `8bittts/yenchat` (nothing is pruned; older DMGs are delta sources): `yen-<v>.dmg` (signed DMG), `yen-<v>.dmg.sha256`, and `YENXXXX-YYYY.delta` Sparkle binary-delta patches from version YYYY to XXXX (up to 5 per release when history is available). In git under `public/stable/`: the DMG checksum, `version.json` (URL points to the GitHub Release asset), `version.sig` (Ed25519 signature for `version.json`), and `appcast.xml` (Sparkle feed).

## Eval Checks

RL-04 runs at Step 8c, before the commit. RL-01 binds its match to the version in `public/stable/version.json`; a release commit from history cannot satisfy it. RL-03 is a read-only publication assertion after Step 10.

It must not push a second time.

| Check ID | Description | Command |
|----------|-------------|---------|
| RL-01 | The release commit for this version carries the deploy suffix | `v="$(jq -r .version public/stable/version.json)"; git log --extended-regexp --grep="^v${v}: .*\\[deploy\\]$" -1 --format=%s \| /usr/bin/grep -qE "^v${v}: .*\\[deploy\\]$"` (binds the match to `version.json`'s version, so an older release commit cannot satisfy it; the newest match is still read when a commit lands on top, without an early-closing pipe) |
| RL-03 | Published remote matches local HEAD | `test "$(git rev-parse HEAD)" = "$(git ls-remote origin refs/heads/main \| awk 'NR == 1 {print $1}')"` |
| RL-04 | Every required gate passed, in one check | `set -o pipefail; cd $HOME/Documents/yenchat && ( bun run check:full && bunx react-doctor@latest . --verbose --scope changed --base main ) 2>&1 \| tee $HOME/Documents/yenchat/tmp/skill-telemetry/update-yen-gates.out` |
| RL-06 | The live site passes after an ordinary deployment | `set -o pipefail; cd $HOME/Documents/yenchat && bun run test:prod 2>&1 \| tee tmp/skill-telemetry/update-yen-live.out` |

## Local Mode

For `/update-yen local`, this phase is skipped entirely. Local builds:
- Do not commit
- Do not upload
- Do not push
- Are never shipped to users
