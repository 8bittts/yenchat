# Publish Mode (`/update-yen publish <files> <release>`)

This mode publishes release files that exist, are signed and notarized, and passed the update rehearsal.
It updates no package and no vendor, changes no version, and builds, signs and notarizes nothing.
It takes only a build made in the order of `_docs/16-rebuild.md` → From a commit to a candidate ready for signing, because only that order leaves the records that this mode judges.
A build that nobody rehearsed ships with `/update-yen`.

## Inputs

| Input | What it is |
|-------|------------|
| `<files>` | The folder that `finalize-build.sh --app … --no-upload <files>` wrote and the guest runs read: the image, its checksum, `version.json`, `version.sig`, `appcast.xml` and the deltas |
| `<release>` | The folder with the `YEN.app` that the same run signed |
| The release branch | The branch whose tree holds the build's records: `rebuild/build/candidate/` and all 6 records of `rebuild/guest/rehearsal/`, all committed |
| `<commit>` | Never typed by hand: `jq -r .commit rebuild/build/candidate/pack.json` |

Ask the operator for a folder that the invocation does not name; never search for one and pick it.
Never open, drag or launch the app in `<release>`: macOS then adds `com.apple.macl` to it, and VF-05 refuses that attribute.
Never repair, sign or make a file in either folder: a changed file has another digest, and every guest record names the first.

## What Proves the Build

| Statement | Check |
|-----------|-------|
| The image is the one that all 6 guest runs of the updater name, and the feed and deltas carry the signature of the app's key | PF-07 |
| The app in the image is the copy that the candidate gates judged and the guest ran, with secure timestamps, and this tree still holds its sources | PF-08 |
| Each acceptance row is proved, but for the 2 that read the published files and the live site | PF-12 |
| The image is signed, notarized and stapled, holds the app of `<release>`, and that app names `<commit>` | VF-05, before its first upload |
| `<commit>` is part of `origin/main` | PF-10 |

## Step P1: Preflight and Merge

Work in the canonical checkout, on `main`, with a clean tree.
Read the workflow locks as in Step D1 of `deps-update.md`, then run `eval-phase.sh begin update-yen`, PF-01, PF-03 and PF-05.

```bash
cd $HOME/Documents/yenchat && git fetch origin && git merge --ff-only origin/main
git merge --ff-only origin/<release branch>
bun install --frozen-lockfile
git log -1 --format=%s
```

- When this checkout made the build, skip the second merge, and in the block below only move `yen-terminal/overlays/.zig-cache` to the Trash: its engine mirror and tools are those of the build.
- When it cannot fast-forward, `main` moved. Merge `main` into the release branch there, and start again; PF-08 then says whether the build still belongs to the tree.
- The newest subject must not carry `[deploy]`, because Step P3 pushes it before the release is public.
- The gates need the engine mirror and the vendored tools of this tree's baselines. Git does not carry them, and the old ones stay in the way. Replace them, and remove the caches that Git ignores (leave out a path that does not exist):

  ```bash
  B=<the checkout that made the build>
  trash yen-terminal/ghostty yen-terminal/customizations/vendor yen-terminal/overlays/.zig-cache
  cp -cRp "$B/yen-terminal/ghostty" yen-terminal/ghostty
  cp -cRp "$B/yen-terminal/customizations/vendor" yen-terminal/customizations/vendor
  git ls-files --others --ignored --exclude-standard -- yen-terminal/overlays yen-app
  ```

  The last command must print nothing, because the tests read those folders as they are on disk.
  When it names a file, look at the file: move a cache or a build product to the Trash, stop on anything else, and run the command again.

## Step P2: Prove the Build

Run PF-07, PF-08 and PF-12, then PF-09.
PF-09 runs the `AGENTS.md` Required Gates without `test:prod`, which reads the live site: until Step 10 the site still serves the pages of the last release.
`git status --porcelain` must stay empty after it.

Nothing is public yet.
On a failure, put local `main` back with `git reset --keep origin/main`, put the 2 old folders back from the Trash, and report which check failed.
A failed PF-07 or PF-08 means that these files are not the rehearsed build; only a new build and new guest runs repair that.
A failed PF-12 names each acceptance row that nobody has proved yet. Prove it; never waive a row, and never move its wait to pass the check.
What a person saw, and a run without a record of its own, go into `rebuild/hand-checks.json` as `_docs/16-rebuild.md` → What a person saw says.

## Step P3: Push the Source

The release tag names `<commit>`, so GitHub must have it on `main` before the release exists.

```bash
gitleaks git --no-banner
git push origin main
```

Pass `dangerouslyDisableSandbox: true` on the push in Claude Code.
Then run PF-10.
This push starts no web deploy, and no installed YEN sees a new version, because the feed comes from the deployed site.

## Step P4: Publish

Run VF-05.
It copies `<files>`, judges the copy, and sends only that copy.
It stops before it sends anything when one of these is true:

- GitHub does not hold `<commit>`, or `<files>` have another version than `public/stable`.
- `05-detect-failures.sh` fails on the copy with the app and the commit, or `<files>` holds a file that is not of this release.
- GitHub has the version's tag on another commit, or holds a file for it that is not equal to one of the copy.
- The 6 guest records do not name this image and these deltas.

Then it uploads the image, its checksum and the deltas that GitHub does not hold yet, and replaces no file there.
It checks the address and the size of the image and its checksum, and moves the copy to `public/stable`.
Require `RAN|finalize-build|uploaded=yes files=<n> sha256=<image> folder=<public/stable>`, where `<image>` is the `archive=` digest that PF-07 printed.
Report each `WARNING: GitHub holds no <delta>` line and run VF-05 again before Step P5: it sends only what is missing. Without its delta an installed copy downloads the whole image.
Then `git ls-remote origin "refs/tags/v<version>"` must print `<commit>`.

## Step P5: Finish the Release

Run these steps of the ordinary release, in this order:

1. Step 7 of `zip-verify.md`, in the checkout that ran VF-05: stage the release files (VF-03) and verify them.
2. Steps 8a and 8b of `zip-release.md`: check the story of the week and generate the release notes. The version's `RELEASE_COPY` line is in the signed feed already, so never change it here. Never edit `version.json`: the app holds a copy, and `version.sig` signs it.
3. Step 8c with RL-05 in the place of RL-04.
4. Step 8d: the `v<version>: … [deploy]` commit. It holds only the files that Step 7a staged, the 2 release-notes files and the CSP hashes. The app record of Step 5 is already committed.
5. Steps 9 to 12, with RL-01 and RL-03. Run RL-06 after `Vercel=success`.
   Require the `RAN|published-rows` receipt for both deferred rows and the reviewed image digest before reporting acceptance.
6. `verify-agent-work.sh release`, then `eval-phase.sh summary update-yen`, which must print `Result: PASS`.

Steps D1 to V4, 0b, 1 to 5 and 6a do not run.
Their work on this app is in the records that PF-08 judges and in the guest records.
Keep `<files>` and `<release>` until RL-06 passes.

## Around the Release

Before Step P1, commit on the release branch what must go live with the version: new screenshots, `LEGAL_LAST_UPDATED` and changed public pages. PF-08 then says whether the build still belongs to the tree.
After the last of these edits run `bun run build`, and commit `lib/csp/generated-inline-script-hashes.ts` when it changed: each page carries an id of every file in `app/`, `components/` and `lib/`, so a build in PF-09 would change that file and the tree would not be clean.
After RL-06 and the summary:

1. Do the items of `_docs/todos.md` that wait for the release, such as deleting the rehearsal guest, and remove the finished plan in a commit without `[deploy]`.
2. Keep the signed files of the last release and the candidate's `<pack>` where the operator can reach them, because a bad release is replaced by the last good code with a higher version.
3. Then move `<files>` and `<release>` to the Trash, and remove the build's worktree and branch when the operator agrees.

## Stop and Restart

- Before VF-05 uploads, nothing is public. Fix the cause and start again at Step P1.
- After a network failure in VF-05, run VF-05 again with the same folder. A run that fails after it began to upload the image also prints a `--publish` command, and that one works too.
- When an upload was cut off, GitHub can hold a broken file, and the script prints the command that deletes it. Ask the operator before you run it, because it removes a public file.
- Once the image is public, no other files can go out under this version: the script refuses them.
- After VF-05 passed, repair a failed gate of Step P5 with a commit after which `09-signed-candidate.ts --check` still passes, and go on from the failed step. The tag stays on `<commit>`.
- When only a change to the app can repair it, ask the operator. No installed YEN is offered this release until Step 10, and the repair ships as the next version.

## Eval Checks

Run PF-01, PF-03 and PF-05 from `zip-preflight.md`, VF-03 from `zip-verify.md`, and RL-01 and RL-03 from `zip-release.md`, plus this table.
Replace `<files>` and `<release>` with absolute paths.

| Check ID | Description | Command |
|----------|-------------|---------|
| PF-07 | The feed is whole, and all 6 guest runs name this image | `set -o pipefail; cd $HOME/Documents/yenchat && bun scripts/rebuild/125-guest-rehearsal.ts --check --release <files> 2>&1 \| tee tmp/skill-telemetry/update-yen-rehearsal.out` |
| PF-08 | The app in the image is the tested candidate of this tree | `cd $HOME/Documents/yenchat && bun scripts/rebuild/09-signed-candidate.ts --check && M=$(mktemp -d) && hdiutil attach -readonly -nobrowse -mountpoint "$M" <files>/yen-*.dmg && { bun scripts/rebuild/09-signed-candidate.ts --shipped "$M/YEN.app"; rc=$?; hdiutil detach "$M"; exit $rc; }` |
| PF-12 | Each acceptance row is proved, but for those that read what the release publishes | `cd $HOME/Documents/yenchat && bun scripts/rebuild/124-row-waits.ts --release` |
| PF-09 | The required gates pass before the push, without the live site | `set -o pipefail; cd $HOME/Documents/yenchat && ( bun run check && bun run build && bun run test && bun run test:policy && bunx react-doctor@latest . --verbose --scope changed --base origin/main ) 2>&1 \| tee tmp/skill-telemetry/update-yen-publish-gates.out` |
| PF-10 | The build's commit is part of the pushed `main` | `cd $HOME/Documents/yenchat && git fetch origin && git merge-base --is-ancestor "$(jq -er .commit rebuild/build/candidate/pack.json)" origin/main` |
| VF-05 | Failure detection passes on the rehearsed files, which are then published | `set -o pipefail; cd $HOME/Documents/yenchat && bash $HOME/Documents/yenchat/yen-terminal/customizations/finalize-build.sh --app <release>/YEN.app --commit "$(jq -er .commit rebuild/build/candidate/pack.json)" --publish <files> 2>&1 \| tee tmp/skill-telemetry/update-yen-publish.out` |
| RL-05 | The required gates pass on the release tree, and the guest runs name the published image | `set -o pipefail; cd $HOME/Documents/yenchat && ( bun run check && bun run build && bun run test && bun run test:policy && bun scripts/rebuild/125-guest-rehearsal.ts --check && bunx react-doctor@latest . --verbose --scope changed --base main ) 2>&1 \| tee tmp/skill-telemetry/update-yen-gates.out` |
| RL-06 | The live site passes after the deploy | `set -o pipefail; cd $HOME/Documents/yenchat && YEN_VERIFY_PUBLISHED_ROWS=1 bun run test:prod 2>&1 \| tee tmp/skill-telemetry/update-yen-live.out` |
