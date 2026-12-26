# Foundation

History and decisions for YEN; every other doc describes the code as it is.

## Timeline

Dates are the evidence in this doc; the owner docs carry none.

- 2025-11-06: the initial commit of the desktop terminal, built on a vendored Ghostty mirror with YEN overlays.
- 2025-11-10: the Ghostty update checklist becomes the canonical reference for upstream syncs, with a mandatory exception review step.
- 2025-11-25: the first end-to-end rebrand cycle completes and YEN v0.1.0 is the first official release.
- 2025-11-28: the baseline-plus-diff vendoring strategy ships, so upstream changes are applied as patches over the mirror.
- 2025-12: v0.3.x releases land, the Sparkle updater is paused behind a welcome banner, and the `/release` notes adopt one entry per week.
- 2026-10-18: the macOS 27 SDK cutover closes with v1.228, following AppKit's default menu-image visibility.
- 2026-10-22: the custom analytics events move from Title Case (`Download Click`) to snake_case (`download_click`) ([09-quality.md](09-quality.md)).
- 2026-11-16: YEN enters maintenance mode, and `/yen-vendor` is folded into `/yen-zip` as its vendor phase, so one command updates vendors and ships.
  Superlogical, the company Ghostty's creator started in July 2026, began public testing of its Rex terminal on 2026-10-05; it is free, funded, and built on the same engine.
- 2026-11-17: the source goes public under the MIT license as a fresh repository with a new root commit, because the old history held company records and operator-private files.
- 2026-11-18: the yen.chat `/release` page is retired; its weekly release notes move to blog.yen.chat/releases, and the blog index lists them beside the creator's posts.
  The same change moves release downloads from Supabase Storage to GitHub Releases and removes the download database, the owner daily report, and the `yen-tunes/` music pipeline.
  The Supabase project, its `auth.yen.chat` DNS record, and every web environment variable in Infisical and Vercel were deleted the same day.
- 2026-11-19: the operator lifts maintenance mode for one feature, always-on sessions: panes that outlive the app and attach from another Mac over Tailscale, plus the window-chrome and split design work around them.
- 2026-11-21: `/yen-zip` becomes `/update-yen`, which adds a deps phase (Bun packages and Sparkle) ahead of the vendor phase and the release cut; `/update-projs` stops covering yenchat, so one command owns every YEN update.
- 2026-11-21: the operator approves an opt-in local token menu and built-in MovingPaper controls on supported Macs.
- 2026-11-22: the operator approves two animated effects for the window border, Spark and Aura, and a homepage preview of them, because a focused-split outline is a visual cue few terminals offer.
- 2026-11-23: the operator retires JP the Cat and MovingPaper, whose repositories are deleted, and approves JP the Cat features for the token menu: per-folder counts in the panel and the tab sidebar, plan limit alerts with JP's meow as a built-in alert sound, `yen usage`, Grok turns counted while they run, and an hour-by-weekday chart.
- 2026-11-29: the operator restores two plan sources JP the Cat had and the token menu lacked.
  The Cursor key connection, removed on 2026-11-22 so that the menu held no credential and made no request, returns for the Cursor and Grok Bot pools, because no local file records them.
  The menu also asks Claude Code for usage in the background for the Fable bar, because Claude Code 2.1.325 stopped sending per-model limits to the statusline and refreshes its usage cache only on a fetch.
- 2026-12-06: the operator approves rebuilding the native app as one tracked YEN app on libghostty, to replace the generated mirror and the overlay pipeline ([16-rebuild.md](16-rebuild.md)).
  Two rules come with it: Ghostty is the feature baseline, and the rebuild admits code by acceptance row instead of porting legacy code.
  It ships as the next major release, and its upgrade floor is 1.313, the most recent release that day.
- 2026-12-21: the operator decides that `2.000` ships without the IDE features, so that YEN is the fastest and trimmest complete terminal on libghostty.
- 2026-12-21: after an audit of every feature YEN adds to the engine, the operator names the further removals for `2.000`.
- 2026-12-21: the operator decides that `2.000` is a reset with no continuity for `1.313` users beyond a working update.
- 2026-12-21: the operator asks for one view per task: a permission is asked for in the Settings pane that owns the feature, not in a window of its own, followed by a full design review of the trimmed app.
- 2026-12-22: the operator decides that YEN never writes to the user's Claude Code status line script; Claude's limits come only from Claude Code's own usage answer.
- 2026-12-23: the operator puts the direct `libghostty-vt` backend into `2.000`, and `2.000` waits for it.
- 2026-12-26: the operator settles the open questions of the direct backend: continue by measurement, drop no Ghostty feature that works on a Mac, delete the engine when every check passes, hold the release for the fix of issue 15464, and do every hands-on check in one session at the end.

## Remote session validation

- Two Macs on a LAN exercised listing, typing, resize, disconnects and reattaching to a pane after the peer app quit.
  Exit codes 10 through 14 and 16 ran on the LAN.
  Changed host keys (15) ran on private loopback SSH.
- Over a tailnet, both Hosts surfaces opened a session on the peer.
  The same session survived a link drop and a Tailscale outage, and its Reconnecting indicator cleared on reattach.
  Discovery and listing also worked by IP with MagicDNS off, and through the open-source daemon beside a stopped Tailscale app.
  Listing produced exits 10 through 16 through both the peer's Tailscale SSH server and its own sshd, with peer fixtures for 12 and 13; Tailscale SSH signs in by tailnet identity, so 16 comes only from sshd.
  Through the peer's sshd, an attach returned to the same running session after a Tailscale outage.
  A remote pane restored at relaunch reattached on its own and rode out a later Tailscale outage.
- With Tailscale SSH on the peer, its in-band status distinguished missing YEN, an older installation and a missing session.
  A due check produced exit 17, the Hosts approval row and the approval link in the pane.
  A pane advanced when the check cleared immediately.
  A pane waited 18 minutes through repeated keepalive timeouts with the link shown once, then attached when a person approved.
  That pane returned to the same running session after a Tailscale outage.
  An attach given no approval stopped with exit 17 at its deadline.
  The approval page offered no deny control: signing in to the tailnet approved a due check with no further step.
  So the only refusal observed was to leave a check unapproved until that deadline.
  A partial listing kept its valid rows, exited 1, and Hosts added a row saying some sessions could not be read.
  A session ended while the link was down: the tab showed the struck-through globe through the 30-second retry interval.
  Once the link returned, that pane said the session had ended and closed on Return.
  A temporary known-hosts file with a wrong key made listing exit 15 and Hosts report the changed key; the user's known-hosts file stayed byte-identical.
- Real OpenSSH on loopback exercised held sign-in and recovery after a dropped authenticated link.

## Decisions

- **Maintenance mode.** YEN gets vendor updates, dependency updates, desktop releases, and fixes for bugs, crashes, security issues and broken builds.
  New features, redesigns, refactors, performance work, and growth or SEO work wait for an explicit operator request, because a solo project cannot compete with a funded team on the same engine (Timeline, 2026-11-16).
  `AGENTS.md` → Maintenance Mode carries the rule; `_docs/todos.md` holds only work inside it.
- **Approved feature work.** Persistent panes with Tailscale remote attach are the feature the operator judged missing to make YEN their default terminal, so it and its design pass are in scope (Timeline, 2026-11-19); [Architecture](01-architecture.md#persistent-sessions) describes the session lifecycle and remote transport.
  The local token menu with its folders, limit alerts, `yen usage`, analytics, Cursor connection and Claude usage fetch, the experimental desktop wallpaper and the window border effects (Spark and Aura) also have explicit operator approval (Timeline, 2026-11-21 through 2026-11-29).
- **Tokens, not dollars.** JP the Cat priced every model from a curated table it re-audited before each release and refreshed from a remote feed; the token menu keeps no price table and fetches no prices, so it shows tokens and the providers' own plan percentages only.
- **zmx is the session backend.** zmx (MIT, Zig 0.17, built on libghostty-vt) owns each pane's PTY in its own process group, so a pane survives the app quitting and replays its screen and scrollback on reattach.
  A spike proved it in a re-identified copy of the shipping app: a pane whose `command` was `zmx attach` kept its counter running through an AppleScript quit and showed the whole history after relaunch.
  No macOS framework keeps a PTY and its screen state alive after the app exits, so the native-first rule allows this bundled binary.
  Rejected: a YEN-owned daemon, which would rebuild zmx on the same library; shpool, which is Linux-first with a single client per session; abduco and dtach, which replay no screen state; and tmux control mode, which needs a tmux install and whose upstream viewer has no macOS interface.
- **Remote attach rides the system `ssh` and the installed Tailscale.** The bundled CLI runs `/usr/bin/ssh` to the other Mac and calls that Mac's own `yen sessions`, so each session is attached with the zmx build that created it, and YEN adds no listener, relay or account.
  Peers come from the installed Tailscale CLI (`tailscale status --json`), read only while the user has asked for hosts.
  Rejected: embedding Tailscale (`tsnet`), which would put a second tailnet node and its keys inside YEN; requiring Tailscale SSH, which the Tailscale apps for macOS cannot serve; and a YEN daemon that listens on the tailnet, which would add an authentication surface of YEN's own.
- **YEN is open source under MIT.** The repository starts from a fresh root commit; the pre-open-source history is private and never pushed to the public repository (`AGENTS.md` → Public Repository).
  Ghostty's MIT notice stays in `LICENSE` because the overlays and `yen-app/inherited/` carry Ghostty-derived code.
- **No account, no telemetry.** The desktop app requires no YEN account and sends no terminal content or usage telemetry; dictation is off by default and runs only on the Mac through Apple's `SpeechAnalyzer` ([11-speech-to-text.md](11-speech-to-text.md)).
- **Ghostty is the feature baseline.** YEN keeps every user-facing Ghostty feature on macOS unless the operator opts out, so a feature YEN lacks is in maintenance scope (Timeline, 2026-12-06).
  Each vendor audit gives every upstream Ghostty and `libghostty-vt` addition a disposition, and one table lists the opt-outs ([04-security.md](04-security.md#ghostty-feature-baseline)).
- **YEN is a terminal, not an IDE.** `2.000` removes the `yen ide` command family, its shell hooks, the IDE palette actions and project search, the review workspaces and the `yen agents` board, because they made the CLI and each shell start heavier and a user who needs such a tool installs one (Timeline, 2026-12-21).
  A removed command is an unknown command, and the app never reads, writes or deletes the state 1.313 wrote for these features.
- **`2.000` is a reset.** YEN is built and judged as an app made from the ground up: the trimmest, lightest and fastest complete terminal on libghostty.
  A `1.313` user can update to `2.000` and the app runs; nothing else carries over by promise, so the app holds no migration code, compatibility path or stub for an earlier version, and may reset state an earlier version left (Timeline, 2026-12-21).
- **YEN builds on the public `libghostty-vt`, not on Ghostty's internal engine.** `2.000` links the signed release of the library and owns the renderer, the fonts, the configuration file, the key bindings and the PTY; the operator chose this over shipping `2.000` first and over deciding after one working pane (Timeline, 2026-12-23).
  The library has a versioned public C API, while the internal engine needs patches, a generated tree and a rebuild for each change.
  The price is more code of YEN's own: no maintained library draws the terminal, and a Ghostty feature in that code no longer arrives with an engine update.
  The app on the current engine stays the fallback until the engine is removed ([16-rebuild.md](16-rebuild.md#terminal-backend), [todos.md](todos.md#phases)).
- **The new backend goes to the end by measurement, not by approval.** The work continues past the text phase when the text matches stock Ghostty and the speed ranges overlap or beat it, and the engine is deleted when every check passes on the new backend (Timeline, 2026-12-26).
  `2.000` still waits for a signed library release with the fix of upstream issue 15464.
  Custom shaders, the terminal inspector and every setting and key action that works in Ghostty on a Mac stay, although YEN must build each one itself ([todos.md](todos.md#phases)).
- **`2.000` ships after a full audit.** Every line that ships is read for defects, optimizations and duplicated code, and a design round closes on the running app, before the operator starts the release; the operator decided it on 2026-12-22 ([todos.md](todos.md#final-audits)).
- **YEN bundles only what a terminal needs.** `2.000` removes `lazygit`, `btop`, `fastfetch`, the file browser's `ya`, `fd` and `rg`, the native browser, the window capture, `yen update`, the wallpaper's YouTube source, the welcome banner, the short wrapper names and the custom app icon, and Dictation starts only when the user turns it on (Timeline, 2026-12-21).
  A user installs such a tool in one command, and macOS already provides the rest; `zmx` stays because sessions fail without it, and `yazi` stays as the file browser ([04-security.md](04-security.md#bundled-binary-inventory-resourcesbin)).
- **Dictation is on-device only.** `2.000` removes the fallback to Apple's legacy recognizer, so Dictation never sends audio off the Mac; the operator decided it on 2026-12-21, and it replaces the earlier boundary that allowed the fallback.
- **Updates never download by themselves.** `2.000` checks yen.chat once a day with no question at launch, shows the result in one Settings section, and downloads and restarts only on the user's 2 presses; the operator picked the design on 2026-12-21 ([13-desktop-features.md](13-desktop-features.md#updates)).
- **Selection follows the system accent.** Brand orange marks the brand only (Aura's default color, the Dictation pill); the operator decided it on 2026-12-21, together with "Pane" as the one word for a split in YEN's labels.
  The window border and split outline keep the Sunrise gradient as their default color, not the brand orange; the operator confirmed it on 2026-12-21 ([13-desktop-features.md](13-desktop-features.md)).
- **The token count shows the mark first and no plan at 0%.** The menu bar item puts the YEN mark left of the count and skips a plan that has no use; the operator decided it on 2026-12-22, with a review of the token code for correct counts and less of it ([13-desktop-features.md](13-desktop-features.md)).
- **The rebuild admits code; it does not port legacy.** The tracked app starts empty and takes one acceptance row at a time: code with a passing test moves unchanged, and a workaround, shim or path with no user contract stays behind ([16-rebuild.md](16-rebuild.md)).
- **Ghostty is a generated upstream mirror.** YEN changes live in overlays, customizations, the app's inherited copies and the engine patch plan, never in the mirror ([01-architecture.md](01-architecture.md), [04-security.md](04-security.md)).
- **Native frameworks before bundled binaries.** Every bundled binary is pinned, inventoried and verified by the vendor audit ([04-security.md](04-security.md)).
- **Deploy by subject marker.** Vercel builds only `[deploy]` in the commit subject; a marker written in a commit body once launched an unintended build ([05-infrastructure.md](05-infrastructure.md)).
- **Releases live on GitHub Releases.** Each version is a release tagged `v<version>` on the public repository, holding the DMG, its checksum and the Sparkle deltas ([05-infrastructure.md](05-infrastructure.md)).
- **The release cost model is settled.** Reusing a prior build for the shipping artifact, caching the SDK probe, and skipping the release's own native slice were each rejected as determinism hazards, so the vendor phase builds no app and the release's clean build is the one compile in a run ([05-infrastructure.md](05-infrastructure.md)).
- **Gate receipts account for every unit.** The unit contract replaced per-incident skip markers ([04-security.md](04-security.md)).
- **Native UI findings are verified in a running build.** The shortcut list once stayed one update behind in the running app, which no test showed because the suites exercised the derived-state model and never the view path that fed it ([09-quality.md](09-quality.md)).
- **No download tracking.** The download database and the owner report were removed when the source went public; the site keeps Vercel Web Analytics only ([08-growth.md](08-growth.md)).
- **Tests never hold a live credential.** A Monday test run once sent a real owner email and burned that day's idempotency key, so `tests/01-preload.ts` strips credential-shaped variables ([09-quality.md](09-quality.md)).
- **Dictation microphone options are seeded eagerly.** Two releases shipped the Microphone row with no reachable UI while it waited on its own `.onAppear` ([11-speech-to-text.md](11-speech-to-text.md)).

## Records

- `_design/`: logo masters, vectors and the Open Graph screenshot set.
