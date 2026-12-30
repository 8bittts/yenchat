# Architecture

Component boundaries, cross-component contracts, native interaction and input patterns of YEN.

Feature behavior lives in its owner doc; see `_docs/00-docs-map.md`.

## Components

Each component builds and ships independently; never mix concerns between them.

| Component | Location | Owns | Owner docs |
|-----------|----------|------|------------|
| Web | `app/`, `components/`, `lib/`, `public/`, `proxy.ts` | Next.js site on Vercel, `/download`, release metadata hosting | `10-gtm`, `08-growth`, `05-infrastructure` |
| Upstream engine | `yen-terminal/ghostty/` | Generated upstream mirror: rendering, input, config system | `04-security`, `05-infrastructure` |
| App | `yen-app/` | The Xcode project of `YEN.app`, and its copies of upstream app files | `16-rebuild` |
| Native customizations | `yen-terminal/overlays/`, `yen-terminal/customizations/`, `scripts/lib/engine-prep/` | Branding, overlays, engine patches, shell integration, bundled resources | `13-desktop-features`, `05-infrastructure` |
| CLI | `yen-cli/` | The `yen` command, bundled at `Contents/Resources/bin/yen` | `12-commands` |
| Native helpers | `yen-vidthumb/`, `yen-pdfthumb/`, `yen-svgthumb/`, `yen-thumbcommon/`, `scripts/lib/yen-zstd.zig` | arm64 thumbnailers for file-browser previews and the decoder of compressed Codex records, built from source | `14-file-browser`, `04-security` |

Hard boundaries:

- Never edit `yen-terminal/ghostty/`; change it through the Zig overlays or the plan that `yen-terminal/prepare-engine.sh` applies.
- The app takes two things from the mirror: the engine library and its header.
  Its resources are `yen-app/share`, made from pinned sources ([Direct pane resources](16-rebuild.md#direct-pane-resources)).
  Its sources are `yen-app/` and `yen-terminal/overlays/macos/`, so nothing may read the mirror's `macos/` or `images/` folder as YEN's app.
- Never put CLI behavior in upstream source, and never bundle web code into the desktop app.
- The bundled shell CLI at `Contents/Resources/bin/yen` stays inside the release artifact fingerprint scan even though it is not Mach-O.
- Every user-facing binary in `Resources/bin/` is registered in the CLI; the checklist is `_docs/12-commands.md` → Adding New Commands.

## Cross-Component Contracts

**Release distribution.**
`public/stable/version.json` is the public release source.
`app/download/route.ts` reads it once per instance and 302-redirects only to the canonical `github.com/8bittts/yenchat/releases/download/*.dmg` URL it declares (`lib/release-host.ts`).
Prefetch requests return `204` and a missing manifest returns `404` before any redirect.
The route records nothing and sends no email.
`appcast.xml`, `version.sig` and checksums are served from `public/stable/`; the DMGs and deltas are GitHub Release assets ([05-infrastructure.md](05-infrastructure.md) → Release Hosting).
The site has no database and Vercel functions run in `pdx1`.

**Engine to customizations.**
`yen-terminal/prepare-engine.sh` brands the engine sources, copies YEN's Zig sources over them, and applies the patch plan, so the result survives a vendor bump.
A patch fails closed when its anchor drifts or when its target is half patched ([04-security.md](04-security.md) → Engine Patches).
`build-release.sh` builds the app from `yen-app/` (`YEN_HOST_APP` in `scripts/lib/host-app.sh`), with the CLI, helpers and vendored binaries in it, and `finalize-build.sh` signs and packages it.
`yen-app/` holds the app's Xcode project as tracked files, and every release and candidate is built from it ([Tracked host](16-rebuild.md#tracked-host)).
It compiles each overlay source in place and each inherited upstream file from a byte copy under `yen-app/inherited/`, with no overlay step, and links the engine artifact that `yen-app/engine.json` declares without rebuilding it ([One path per file](16-rebuild.md#one-path-per-file)).
Edit an inherited copy in place, then run `scripts/rebuild/53-tracked-host.ts --write`, which writes its derivation, the project and the links; change the project itself in `rebuild/tracked/project-model.json`.
`53-tracked-host.ts --check` fails when a copy, a derivation or the project does not match its pin or its model ([Host layout](16-rebuild.md#host-layout)).

### Shell integration

The engine injects its integration into a new zsh, and into a bash newer than macOS's own.
`scripts/lib/shell-integration-files.sh` installs the engine build's scripts with only the brand renamed, plus one YEN addendum per shell at the path the engine's loader opens; `scripts/05-detect-failures.sh` compares the built app with the engine build byte for byte.

| Shell | The engine's loader | YEN addendum | The engine's script, loaded by the addendum |
|-------|---------------------|--------------|---------------------------------------------|
| zsh | `zsh/.zshenv` through `ZDOTDIR`, which it restores | `zsh/yen-integration` | `zsh/engine-integration` |
| bash | `ENV` with a POSIX-mode start | `bash/yen.bash` | `bash/engine.bash` |

An engine change to these scripts reaches YEN with the next vendor update, with no merge.
Never copy an engine script into `customizations/`; report an engine defect upstream, or change it through the patch plan.

### Persistent sessions

A persistent pane runs inside the bundled zmx (`Contents/Resources/bin/zmx`, vendored by `scripts/48-vendor-zmx.sh`), so its shell keeps running when the app quits, crashes or updates.
Settings > General > Keep Sessions Running stores `com.yenchat.yen.persistentSessions`.
It is on by default only in the release app (`com.yenchat.yen`), so the Debug build and the verify copy never start sessions in the user's state directory unless the preference is set, and a test host never starts one.
- The app only marks a pane.
  `PersistentSessions.prepare` sets `YEN_PERSISTENT_SESSION=<pane UUID>`, `ZMX_DIR=~/.local/state/yen/zmx` and `ZMX_DIR_MODE=0700`, and always overwrites or removes a marker in the pane's own variables, because a split or tab inherits its parent's.
  The engine starts each pane from the app's process environment, so the app removes `YEN_PERSISTENT_SESSION` and `YEN_PERSISTENT_SESSION_ZMX` from it before `main` (`YENMinimumSystemVersion.m`), and a marker the app was started with reaches no pane.
  It removes `ZMX_SESSION_PREFIX` there too, and `yen sessions` unsets it, because zmx puts that prefix in front of every session name and YEN finds, ends and reaps a session by its pane's UUID alone (`tests/506-session-name-prefix.test.ts`).
  `prepare` also sets `ZMX_NO_DETACH_KEY=1`: without it zmx takes Ctrl+\ as its detach key, the client ends, and the pane closes (`tests/505-session-control-backslash.test.ts`).
- The engine wraps the final command in `src/termio/yen_session.zig` after shell integration, as `zmx attach <UUID> /bin/bash --noprofile --norc -c 'exec -l <shell>'`, so integration and login semantics apply to the shell zmx starts; the marker never reaches the child.
  The engine also drops an inherited `ZMX_SESSION` from every pane, because an app launched from a persistent pane inherits that pane's value and zmx refuses an attach under it as nested.
- A restored pane keeps its UUID, so restore reattaches to the same session and zmx replays the screen and scrollback.
- A pane with an explicit command (AppleScript, palette actions, file openers) stays ephemeral, and so does a pane whose socket path would pass 103 bytes.
- zmx stores local diagnostic logs under `<ZMX_DIR>/logs`.
  These can retain working directories and connection environment details after the session ends.
- The session directory and its `logs/` and `bin/` are private to the user. zmx creates them 0750 unless `ZMX_DIR_MODE` says otherwise, so every YEN path that runs zmx passes `ZMX_DIR_MODE=0700`: pane sessions, the close path and the reaper in the app (`PersistentSessions.zmxEnvironment`), and `yen sessions` and `list-pane-sessions.sh` in the CLI.
  An existing directory loses group and other access when the app claims a pane or sweeps, and when `yen sessions` runs; each of the three is changed only when it is a real directory the user owns, never through a symlink, nothing is ever made more open, and a failed repair never stops a session.
- Closing a pane ends its session: `paneLeftTree` checks once undo can no longer bring the pane back and kills the session unless a terminal window holds it again.
  Each close replaces the one before, so a pane closed, undone and closed again keeps its session for the whole undo time of its last close (`tests/650-pane-departures.test.ts`).
  The release of a pane's view ends nothing, because a window restore that fails releases panes nobody closed; the first sweep of that launch reopens their sessions in windows (`tests/651-failed-restore-reopens-its-sessions.test.ts`).
  A pane that closes because its zmx client ended alone (a crash or a stray kill) keeps its session, because nobody closed it and nobody was asked (`tests/649-session-outlives-its-client.test.ts`).
  `yen sessions` lists that session, the next launch reopens it, and the reaper treats it as an orphan until then.
- Quitting only detaches: `applicationWillTerminate` sets `PersistentSessions.markTerminating()`, and quit confirmation skips panes whose session answers (`quitKillsProcess`, `tests/508-session-stale-socket.test.ts`).
  Review Windows asks for each window and closes none, because a closed window ends the sessions of its panes (`tests/503-quit-review-keeps-other-sessions.test.ts`).
  A pane closed inside the undo window before the quit is the exception: `endDepartedPanes` ends its session first, because the delayed check never runs after a quit and the session would reopen in a window at the next launch.
- A restored pane whose session died gets a fresh shell in its saved directory, because `zmx attach` creates a missing session.
  A restart of the Mac leaves the dead session's socket on disk; `sessionAnswers` connects to it, and a refused connection makes the pane a new one: it records the current zmx build, and with the preference off it gets no session (`tests/508-session-stale-socket.test.ts`).
- A persistent pane's `YEN_SURFACE_ID` is its UUID (the app's route stamp wins over the engine's per-launch id), so `yen pane cwd` and notification routes still reach the pane after a restore.
  The Quick Terminal saves its split tree, so its pane reattaches when toggled after a relaunch.
- YEN lists, attaches and explicitly closes each session with the zmx build that created it, because a Sparkle update or vendor bump can ship a zmx with another protocol.
  The app keeps digest-named copies of the bundled zmx in `<ZMX_DIR>/bin/zmx-<digest>`, records the copy that started each session in `<UUID>.zmx`, and passes it to the engine as `YEN_PERSISTENT_SESSION_ZMX`; the reaper deletes copies no record uses.
  The CLI and the reaper run `yen-cli/lib/list-pane-sessions.sh`, which gives each build a private temporary directory of links to its own sockets for `zmx ls`.
  The listing script removes a refused socket only when the socket is at least 10 seconds old (`tests/165-cli-sessions.test.ts`).
  The bundled zmx [publishes the session name](04-security.md#high-priority-watch-items) only after it starts listening on a hidden socket.
  Sockets without a build record use the bundled client.
  Sessions with an unusable record appear as unreachable and are excluded from automatic recovery and cleanup.
- Password-prompt detection reads the session's inner pty.
  The pane's own pty belongs to the zmx client, which runs raw, so `canonical and !echo` never shows there.
  `scripts/48-vendor-zmx.sh` patches the zmx daemon to record its pty path in `<ZMX_DIR>/<UUID>.tty` (`zmx ls` skips non-socket files), and to remove the record when the session ends.
  A helper that is killed leaves its record, so the native backend also checks that the terminal's first program was started for this session (`SessionTerminal`).
  The engine's termios poll keeps that `/dev/tty*` path open while its timer runs, and opens it again when the record changes or a read fails (`InnerTty` in `yen_session.zig`).
  An open descriptor does not keep a session alive, because the kernel revokes the pty when the shell exits.
  Closing a pane asks its recorded backend to end the session.
- The direct pane sends configured `input` only through the client that created the session.
  See [session startup](16-rebuild.md#terminal-backend) for how the pane verifies the client before it sends any input.
  The reaper keeps recovery records while the socket exists and gives new records one normal sweep interval to acquire a socket.
- A session's output waits for its reader, as on a plain terminal.
  `scripts/48-vendor-zmx.sh` bounds each zmx output queue at 256 KiB, and while the client that typed last (the leader) is that far behind and still reading, the program's writes wait.
  A leader that takes no byte for 1 s while another attached client reads, or for 30 s when it is alone (a remote Mac with its lid closed), stops holding, and the program runs on.
  The daemon buffers up to 4 MiB for that leader and releases the memory after the client catches up.
  A client that led when it fell behind keeps its 4 MiB until it has caught up, also when another client types.
  The present leader always has its own 4 MiB, and all former leaders share 4 MiB more: past that, the one that has read nothing for the longest time drops its waiting output and is redrawn when it reads again.
  Another client that falls behind, or a leader past its limit, skips output, and when it reads again it gets the visible screen with its modes reset, not the scrollback it missed.
  4 MiB is about 50,000 lines of 80 characters, and past them the leader misses every line until it reads again; `tests/287-zmx-output-bound.test.ts` covers each case.
  When the leader pauses, the test reads the second client independently of memory sampling.
  Both clients must receive all 9,500 lines once in order without a redraw.
  A missing measurement or a peak of 32 MiB or more for either the leader or the daemon fails this check.
- Each session records the copy of the app that shows it.
  `PersistentSessions.prepare` writes the bundle identifier, the bundle path and the process identifier to `<ZMX_DIR>/<UUID>.owner`, and a restored or reopened pane rewrites the record.
- After a crash, a session survives but macOS may have saved no window to restore.
  On the first sweep after launch, `PersistentSessionReaper` reopens each orphan this copy was showing (at most 8) in a new window under its own UUID, so it reattaches.
  An orphan qualifies only when its owner record names the same bundle identifier and bundle path and a process that is no longer running.
  An orphan of this same process qualifies too when nobody closed its pane, which is what a failed window restore leaves.
  A session that another copy started, such as a local build or a verification copy sharing the socket directory, opens no window; `yen sessions` lists it and the same expiry rules apply.
- `PersistentSessionReaper` ends orphans: UUID-named sessions with no client that no terminal window holds.
  It runs only in an app whose preference is on, so a Debug build or test host sharing the socket directory never ends the release app's sessions.
  It sweeps 30 seconds after launch and every 10 minutes, and ends an orphan only after watching it orphaned for 24 hours without a gap: a sweep more than three intervals after the last one restarts observation, because a session detached while YEN was quit was never watched.
  Before ending a session, YEN checks again for clients and identifies the process listening on the session socket.
  Its executable and any usable saved copy must match the bundled zmx byte for byte.
  A missing or stale build record alone cannot identify the listener.
  A sweep starts no process while a window holds every session (`tests/680-reaper-sweep-processes.test.ts`).

### Remote attach

Another Mac's sessions are reached over plain `ssh` to its tailnet name, with YEN installed on both ends; YEN embeds no Tailscale, runs no relay, and sends nothing to YEN.
The transport lives only in the CLI (`yen-cli/lib/sessions-remote.sh`); the app runs its bundled CLI and maps the exit code.
- `yen sessions list --host <target>` and `yen sessions attach --host <target> <id>` run `/usr/bin/ssh [options] -- <target> <command>`, where the command is fixed text: `exec /bin/sh -c '<snippet>' yen-remote <words>`.
  The snippet runs the first executable `Contents/Resources/bin/yen` under `/Applications/YEN.app` or `$HOME/Applications/YEN.app` with `sessions <words>`, and reports 127 when there is none, because a non-interactive login has no `yen` on `PATH`.
  Only `/bin/sh` parses the snippet, so the login shell runs one `exec` with a single-quoted argument; `tests/172-cli-sessions-remote.test.ts` runs it under zsh, bash and sh.
- The peer's status travels in-band, because a transport can drop it: Tailscale SSH on a macOS peer runs each command under macOS `login`, which exits 0 whatever the command's status was, so ssh reports 0 for a peer that failed (Tailscale issue 18256, open through 1.104; OpenSSH's sshd and Tailscale SSH on Linux pass the status through, and no client option changes it).
  A listing's snippet ends its stderr with one line, `yen-remote-status <n>`; the CLI takes the last such line as the peer's status, falls back to ssh's status when there is none (ssh failed before the snippet ran), and removes every such line before it replays stderr. ssh's own 255 is classified before the line is read, so a status line never becomes an ssh failure.
  An attach shares a terminal with the session, so its status cannot be read back.
  When the snippet's parent process is `login`, a failed attach prints why and waits for Return on the peer before it exits, so the message stays on screen although the CLI then exits 0 and the pane closes; under any other parent the snippet execs the peer's CLI, so its status reaches the CLI and the pane holds locally.
  Through Tailscale SSH on a Mac, the reconnect loop ends at that 0 like any normal end.
  `tests/182-cli-sessions-status-dropping-transport.test.ts` runs both paths through a fake ssh whose `exec-login` step does what macOS `login` does.
- The peer's own CLI lists and attaches with the zmx build that created each session, and its `attach` refuses an id with no socket, so a remote attach never creates a session.
- In a remote pane the app opened (`YEN_REMOTE_RECONNECT_MARK=1`), the snippet exports `ZMX_NO_DETACH_KEY=1` on the peer, so Ctrl+\ reaches the program there; an attach typed by hand keeps Ctrl+\ as its way to detach.
- Input is untrusted on both sides.
  The target must be `[user@]host` with a DNS name (no trailing dot), an IPv4 or an IPv6 address, and never starts with `-`; the id must be a UUID.
  The CLI checks both byte-wise under `LC_ALL=C` before ssh runs, and `RemoteSessions.isValidTarget` mirrors the target rule for the app on printable ASCII bytes.
- Every connection passes `RemoteCommand=none` (a `RemoteCommand` in the user's config makes ssh refuse a command-line command), `ConnectTimeout=10`, `ServerAliveInterval=10`, `ServerAliveCountMax=3`, `ControlMaster=no`, `ControlPath=none`, `ForwardAgent=no`, `ForwardX11=no` and `ClearAllForwardings=yes`.
  Host key checking stays as the user configured it: YEN never passes `StrictHostKeyChecking` or a known-hosts file.
  A listing adds `BatchMode=yes` and `-T`; an attach adds `-t` and may prompt in its pane.
  The rest of the user's config still applies: the loopback script proves a `ProxyJump`, a `RequestTTY force` and a `LocalForward` that cannot bind leave the listing working.
- ssh runs in the background of the CLI, which waits for it, so SIGTERM, SIGINT or SIGHUP to the CLI ends ssh and removes the temporary directory at once; bash defers a trap until a foreground child exits.
- `yen sessions kill` stays local.
  A remote session ends from a pane attached to it, so nothing ends a peer's session without a person at its shell.

`yen sessions list --porcelain` is the only format the app and `--host` parse.
The first line is `yen-sessions<TAB>1`; each further line is `<id><TAB><state><TAB><started><TAB><directory>`.
`state` is `attached`, `detached` or `unreachable`; `started` is Unix seconds or `-`; `directory` is an absolute path or `-`, with every control character, tab and newline replaced by `?`.
A reader ignores extra trailing fields within version 1, and an incompatible change bumps the number.
`--host` skips lines before the header, which a login shell can print, then re-validates every row, drops a malformed one and exits 1.
Without a version 1 header, the peer is too old (13) when it exited 2 (a YEN with sessions rejecting `--porcelain`), printed `Unknown command: sessions` and exited 1 (a YEN from before sessions), or printed another `yen-sessions` version; any other output is a listing failure (1).

| Exit | `--host` meaning | App state (`RemoteSessionList`) |
|------|------------------|---------------------------------|
| 0 | Listed, or the attached session ended or detached normally | `.sessions(_, complete: true)` |
| 1 | The peer reported a listing error, sent a malformed row, or failed before its header | `.sessions(_, complete: false)`, or `.failed` without a header |
| 2 | Usage error: bad target, id or option | `.failed` |
| 10 | Cannot reach the host: refused, timed out, unknown name, or closed before sign-in | `.unreachable` |
| 11 | The host key is not trusted yet (unknown under BatchMode) | `.firstConnectionNeeded` |
| 12 | YEN is not installed on the peer | `.yenNotInstalled` |
| 13 | The peer's YEN predates `--porcelain` or speaks another version | `.yenTooOld` |
| 14 | `attach` only: the peer's CLI refused the attach, almost always because the session ended | not listed |
| 15 | The host key changed | `.hostKeyChanged` |
| 16 | The host key is trusted but no key signs in without a prompt, as on a peer that offers only a password | `.keySignInNeeded` |
| 17 | Tailscale SSH on the peer asks for a `check` approval in a browser, or the approval was denied or not given in time | `.tailscaleCheckNeeded` |

`ssh` exits 255 for every failure of its own, so the CLI classifies its stderr: `REMOTE HOST IDENTIFICATION HAS CHANGED` is 15, `Host key verification failed` is 11, the Tailscale check banner is 17, `Permission denied`, `Too many authentication failures` or `No more authentication methods` is 16, and anything else is 10. ssh checks the host key before it signs in, so a password-only peer with an unknown key reports 11 first and 16 once the key is trusted (measured against a loopback sshd with `PubkeyAuthentication no`).
Remote sessions need sign-in to work without a password prompt, with an SSH key; a listing runs with `BatchMode=yes` and never prompts.
A Tailscale SSH `check` rule can hold sign-in for up to 30 minutes and sends an approval link in an SSH authentication banner.
The watcher recognizes the line `# Tailscale SSH requires an additional check.` on ssh's stderr.
A listing stops with exit 17 and keeps the link private.
An attach shows the link in the pane so the user can approve in a browser.
If OpenSSH's keepalive expires while approval is pending, the CLI retries after one second and suppresses the repeated banner for that check.
The first observed banner starts the shared approval deadline (`YEN_SSH_CHECK_WAIT`, default 1800 seconds).
Denial or expiry ends the attach with exit 17.
Successful sign-in clears that deadline and banner state.
If the authenticated link drops, the pane reconnects and shows the link for any newly required approval.
A user's ssh setting below `LogLevel INFO` hides the banner, so the app can reach its listing deadline and report the Mac as unreachable.

A peer status of 127 is 12, and a remote attach that exits 1 is 14.
The peer's `yen sessions attach` exits 1 for a missing socket, for a damaged install (`zmx is not available`, a missing `common.sh`), and when its zmx client fails (measured: zmx attach exits 1 on a connect error and 0 when the shell exits, whatever the shell's status); the peer's own message shows in the pane first.

Reconnect lives in `attach --host`.
ssh runs `LocalCommand` only after it authenticates, so the CLI passes `PermitLocalCommand=yes` with a `LocalCommand` that touches a marker in its private temporary directory; the marker separates a dropped link from a connection that never succeeded, which both exit 255.
- A first attempt that never connects is reported with its exit code and not retried.
  `--retry-unreachable` (attach only) retries the unreachable class (10) from the first attempt with the same backoff and a "cannot reach … yet; retrying" line; every other failure still stops at once.
  YEN passes it only for a pane restored at launch, when the network or Tailscale may not be up yet.
- After a connection was established, an unreachable failure (`Connection ... closed by remote host`, `Timeout, server ... not responding`, refused, timed out) prints one status line and retries after 1, 2, 4, 8, 16, then 30 seconds, resetting after each successful connection, until it reattaches, the session is gone (14), the host key changes (15) or is no longer trusted (11), sign-in fails (16), or the user presses Ctrl-C.
- The remote zmx session keeps running through all of this, and zmx replays its screen on reattach.

**Reconnecting mark.** A remote pane's CLI tells the app it is waiting to reconnect through the pane's own terminal, with a ConEmu progress report the engine already parses and publishes on the surface (`progressReport`).
- `RemotePanes.prepare` sets `YEN_REMOTE_RECONNECT_MARK=1` in the pane's environment; without it the CLI writes nothing, so `yen sessions attach --host` run by hand in another terminal never sends OSC 9.
- While it waits (after a dropped connection, and in the `--retry-unreachable` wait), the CLI writes `ESC ] 9;4;4;0 BEL`, a report paused at 0%, which YEN reserves for this (`RemotePanes.isReconnectReport`).
  It writes it again before every retry and at least every 10 seconds of a wait, because the engine clears a report after 15 seconds.
- The `LocalCommand` that ssh runs after it signs in also writes `ESC ] 9;4;0 BEL` (`/usr/bin/printf`, with the same strict scratch-path rule as the marker), so the mark clears the moment the session is back, while the CLI itself is still blocked on ssh.
  The CLI's exit trap clears it on every other way out: Ctrl-C, a hang-up, a failure class that stops, the session gone.
- While ssh waits before sign-in after a mark, as under a Tailscale `check` that holds sign-in for up to 30 minutes, `yen-cli/lib/sessions-remote-watch.sh` writes the mark again every 10 seconds until the `LocalCommand` marker appears, and clears it once more if sign-in came while it wrote.
  A denied check (17) stops like any other failure class, so the exit trap clears the mark.
- The app reads the report only for a remote pane.
  The tab accessory recomputes when the tree or a pane's `$progressReport` changes, and the sidebar row on its existing progress-report refresh; nothing polls or reads processes.
- The engine's own bar for that report has 0 width, so the pane shows no bar; the pane already prints the CLI's "reconnecting in Ns" line, and the tab marker carries the state.
  With `progress-style = false` the engine drops every report and no tab shows the mark.
- What a peer can fake: the peer, or any program in the session, can write the same sequence while connected and show "Reconnecting" on its own remote tab, or clear its own mark; it cannot reach another pane, because a report belongs to the pane that printed it.
  While the link is down the peer sends nothing.

Tailscale discovery is `TailscaleDiscovery` in `Sessions/TailscalePeers.swift`.
It runs `status --json` off the main thread with a 5-second deadline, from the first executable of `/Applications/Tailscale.app/Contents/MacOS/Tailscale` (with `TAILSCALE_BE_CLI=1`, because the app executable is also the CLI), `/usr/local/bin/tailscale` and `/opt/homebrew/bin/tailscale`.
It keeps peers whose `OS` is `macOS`, whose `UserID` equals `Self.UserID`, that are not `ShareeNode` or `Expired`, and that run Tailscale's peer API (a non-empty `PeerAPIURL`).
A node another app embeds (tsnet) reports the user's `OS` and `UserID` too, but no peer API (`TaildropTarget` 8) and no ssh server, so it is not one of the user's Macs.
Tailscale fills `PeerAPIURL` from the peer's Hostinfo services, the same Hostinfo that gives `OS`, not from whether the peer is online, so an offline Mac still shows as offline (`TailscaleDiscovery.isFullClient` cites the source).
The ssh target is `DNSName` without its trailing dot only when `CurrentTailnet.MagicDNSEnabled` is true and the name resolves on this Mac to one of that peer's own `TailscaleIPs`; otherwise it is the first valid entry of `TailscaleIPs`.
Tailscale fills `DNSName` from the netmap even with MagicDNS off, `CurrentTailnet` is nil when not connected, and `MagicDNSEnabled` is the tailnet's setting, not this Mac's: with "Use Tailscale DNS settings" off in the Tailscale app (`CorpDNS: false`, or `--accept-dns=false`) it still reads true while the name does not resolve here.
Discovery resolves the name of each online peer inside the refresh, all at once with a 1-second deadline each (`TailscaleDiscovery.usableNames`); an answer with any other address, such as a split-horizon or spoofed one, is never used, and an offline peer is not resolved and keeps its IP.
A peer with no valid target is dropped, and the label is `HostName` without control or format characters.
No Tailscale, a stopped backend and a logged-out node are states (`TailscaleStatus`), not errors; `status --json` prints the state and exits 0 even when stopped.
With the Tailscale app installed, every Tailscale CLI's default query reaches the app's backend, even with the app quit; so when that answer is not running and the open-source daemon's socket (`/var/run/tailscaled.socket`) exists, discovery asks again with `--socket` and uses that answer only when it is running (`TailscaleDiscovery.status`).
The Mac App Store and standalone Tailscale apps cannot be a Tailscale SSH server; only the open-source `tailscaled` build can (Tailscale's macOS variants page).
So a peer running either app needs an ordinary ssh server, which on macOS is Remote Login, and the tailnet only carries the connection.

**Hosts store.**
`RemoteHostsStore.shared` (`Sessions/RemoteHostsStore.swift`, main actor) holds the `TailscaleStatus`, the peers and each peer's `PeerState`: `loading` before its first listing, `offline` when Tailscale reports it offline, else `listed(RemoteSessionList)`.
YEN never runs the Tailscale CLI or ssh for discovery at launch or in the background.
- A Hosts surface calls `surfaceDidAppear` when it shows and `surfaceDidDisappear` when it hides.
  The tab sidebar's Hosts section is a Hosts surface only while it is expanded and its sidebar is on screen (`TabSidebarController.transientPanelShowsHosts`, `DockedTabSidebarModel.followScreen`).
  In the command palette that is Hosts intent, not the palette itself: the palette is a Hosts surface only while its query passes `RemoteHostsIntent` (a word that starts `hosts` with at least three characters, or the whole word `remote`, `ssh` or `tailscale`; `rem` or `tail` on the way to `remove` or another command does not count).
  Opening the palette for anything else starts nothing.
- The first visible surface refreshes when the last refresh started 30 seconds ago or more, then a 30-second timer refreshes while any surface stays visible.
  The last surface to hide invalidates the timer, so with no surface visible the store holds no timer and starts no refresh (`RemoteHostsStoreTests`).
- An explicit refresh (the palette's Hosts rows) runs at once.
  A refresh in flight is reused, never stacked; one that is running when the surface hides finishes, because each process has its own deadline.
- Offline peers are never contacted.
  At most four listings run at once, and a peer keeps its last listing on screen while it is listed again.

**Remote panes.**
A remote pane is a local pane whose command is the bundled `yen sessions attach --host <target> <id>`; it stays ephemeral locally, and its identity (`RemotePaneIdentity`: display name, ssh target, session id) is recorded per pane UUID and read as `SurfaceView.remotePaneIdentity`.
- `RemotePanes.open` focuses the pane whose client is attached to the same target and session id, because a second client in one app only mirrors the first and resizes it; otherwise it registers the identity in process and opens a new tab whose base configuration carries only a random one-time token in `YEN_REMOTE_PANE`.
  AppleScript and the App Intent can fill a new surface's environment, so the identity never travels there; `prepare` honors only a token it issued, once.
- A pane counts as attached (`RemotePanes.isAttached`) while its process tree, read from the foreground process with `proc_listchildpids` and `KERN_PROCARGS2`, still names the session id.
  A pane whose client ended is left as it is, showing why, and selecting the session opens a new tab; the engine cannot restart a surface's command in place.
- `PersistentSessions.prepare` calls `RemotePanes.prepare` first for every new surface.
  It always removes `YEN_REMOTE_PANE`, ignores it on a pane that has its own command, sets the attach command, and records the identity; every other pane is recorded as local.
  A split or tab made from a remote pane inherits no command and no marker, so it is a local, unlabeled shell.
- The command is `/usr/bin/env /bin/sh -c <RemotePanes.attachWrapper> yen-remote-attach <bundled yen> sessions attach --host …`.
  The engine's `exec -l` puts a dash in front of the first word's argv[0], and env takes that dash so sh is not a login shell: run bare, bash 3.2 as /bin/sh runs `~/.bash_logout` when the wrapper calls `exit`, and dash or ksh selected as /bin/sh read `~/.profile` (measured on macOS 27; `RemotePanesContractTests`).
  The wrapper exits with a normal end (0) or Ctrl-C (130), so the pane closes like a local shell that exits; any other status replaces the wrapper with a shell that prints the status under the CLI's own message and waits for Return.
  The engine holds every surface created with a command after it exits (the embedded API forces `wait-after-command`), so each split leaf closes a remote pane when its process ends (`RemotePanes.paneProcessEnded`); the engine's own exit status is not used, because it is unreliable on macOS behind `login`.
- The identity is forgotten when the pane leaves its tree for good: `PersistentSessions.paneLeftTree` (also used for a closing window) calls `RemotePanes.forget` after the undo time plus the close grace, unless undo or a move put the pane back.
- The identity is checked again wherever it comes from: the target must pass `RemoteSessions.isValidTarget`, and the display name goes through `TailscaleDiscovery.displayLabel` and is cut to 32 characters.
- Window restore saves `remotePanes` (pane UUID to identity) in `TerminalRestorableState` and `QuickTerminalRestorableState` and registers it before the split tree decodes, so a restored remote pane is created with its attach command, with `--retry-unreachable`, and reattaches through the CLI.
  A saved entry that fails validation is dropped on its own.
  The window stays restorable, because its base configuration has no command (a window created with a command is not restorable).
  This reattach is the only ssh YEN starts at launch, and only for panes the user opened.
- Session state is recorded once per pane at creation: `RemotePanes.prepare` records the remote identity and `PersistentSessions.prepare` records whether the pane got a persistent session (`PaneSessionRecords`).
  Both are forgotten with the remote identity after the undo window (`RemotePanes.forget`).
  A tab's state (`TabSessionState`) is a lookup over its panes' records, recomputed only when the tab's split tree changes (the tab accessory follows `surfaceTree`) and when the sidebar's row list already refreshes; nothing scans processes or files for it.
- Quit confirmation skips a remote pane (`quitKillsProcess`), because quitting ends only the local client; the session keeps running on the peer.

Test hooks, never set by the app: the CLI reads `YEN_SSH_BIN` (the ssh client, default `/usr/bin/ssh`), `YEN_SSH_RETRY_MAX_DELAY` (the backoff cap in seconds; 0 never sleeps) and `YEN_REMOTE_APP` (the one YEN.app the remote command runs); the app reads `YEN_TAILSCALE_BIN`.
`tests/172-cli-sessions-remote.test.ts` drives the CLI with `tests/fixtures/fake-ssh.sh`, and `scripts/manual/35-verify-remote-attach-loopback.sh` runs it against a real loopback sshd ([09-quality.md](09-quality.md) → Loopback SSH peer).

## Native Patterns

### Native-First Interaction Parity

When a YEN surface has a native analog, mirror the analog's mechanism, curve, duration and secondary effects exactly.
Surfaces with no analog (layout templates, dictation) define their own interaction.

Quick Terminal slides from the screen edge.
The transient Tab Sidebar slides from the terminal edge.

- One motion runner: `SlidingUtilityPanel.transition`.
- Constant geometry and rigid translation of one full extent; never animate a constraint from zero, which reflows content like an accordion.
- `.easeIn` in both directions at `quick-terminal-animation-duration` (default `0.2s`), with a synchronized alpha fade.
- Park hidden past the edge at alpha 0, animate to rest, then exit with synchronous `orderOut` or teardown; no controller-local `Task` hop.
- Reduce Motion passes a zero duration through the same envelope instead of a second code path.
- A shared **10pt** continuous corner radius on the edge facing the terminal.
- Floating panels set `animationBehavior = .none` so AppKit's own show/hide cannot stack on the envelope.
- The slide plays only on open and close, never on a content refresh.

Quick Terminal keeps upstream screen state, dock handling, focus restoration and lifecycle, and its geometry except for the display rules in `_docs/13-desktop-features.md` → Workspace Panels.
The inherited copy of its controller calls `SlidingUtilityPanel.transition` in place of the two `NSAnimationContext` calls, and its `syncAppearance` gives the window its rounded corners and fill (`applyTerminalFacingCorners`) before each slide.

The transient Tab Sidebar uses `EdgeRevealView`, which applies Quick Terminal's `setInitial`/`setFinal` to content instead of a window.
It clips to its bounds, parks its content one full extent past its edge, and slides it to rest inside the shared envelope.
The sidebar hosts this view inside its panel.
The sidebar rests flush inside the window's content area (`contentLayoutRect`, below the titlebar) and keeps a fixed frame.
The sidebar uses its host window’s corner radius and has no separate window shadow.
The scratchpad uses an AppKit utility panel with a native title bar, resize handles, and window shadow.
Its first layout registers the text editor before the panel gives it keyboard focus.

### Scrollable Text Surface Alignment

Any scroll view showing code, logs or selectable text pins content top-leading in every branch, including empty states.
In SwiftUI use `.frame(minWidth: geometry.size.width, minHeight: geometry.size.height, alignment: .topLeading)`; a bare `minWidth` centers short content.

### Terminal Input Patterns

| Need | Pattern | Why |
|------|---------|-----|
| Insert text at the cursor | Save the pasteboard, set the text, `NSApp.sendAction(#selector(NSText.paste(_:)), to: nil, from: nil)`, restore after 0.3s | Goes through `SurfaceView.paste(_:)`, which honors bracketed paste in every TUI |
| Run a command | Resolve the focused `SurfaceView`, send `Ctrl + C` if a clean prompt is required, then each character and Enter through `surfaceModel.sendKeyEvent` | Real keystrokes bypass bracketed paste |

Never use `sendText` for printable characters: zsh's bracketed paste wraps it in `\e[200~` sequences that leak into the prompt.
`TerminalSurfaceCommandLauncher.swift` is the shared command dispatcher; cross-app dictation paste is owned by `_docs/11-speech-to-text.md`.
A feature's menu item is in `MainMenu.xib` with an `AppDelegate+FeatureName.swift` action, or its controller adds the item to the View menu.

### Vendor-Don't-Fork

The upstream engine is vendored as source, its library as a signed release, and every other tool as a pinned binary or source build, each tracked by a git-tracked `.<name>-baseline` and listed once in `scripts/lib/vendor-manifest.sh`.
Vendor artifacts are gitignored; baselines are committed with each update.
Adding a vendor: `scripts/00-scripts-readme.md` → Adding a Vendor.
Gate contracts and overlap watch items: `_docs/04-security.md`.

## Testing

Test lanes and the test philosophy: `tests/00-tests-readme.md`.
Gate scripts: `scripts/00-scripts-readme.md`.
Native test rules (TCC, real config, green-but-empty runs): `_docs/09-quality.md` → Native Test Suite.

## Optional desktop integrations

The token status item owns a cancelable utility worker and filesystem notifications for local Claude Code, Codex, Grok Build and OpenCode records.
Counts belong to the recording tool and use the local calendar day.
JSONL cursors and event contributions commit together in a YEN-owned SQLite cache.
Two reads of one cache file can overlap (the menu switched off and on while a read runs, or a canceled worker still reading the Codex plan), so `TokenUsageIndex` runs one read or history pass at a time per file in the process, and every connection sets `busy_timeout` before any statement that takes a lock; SQLite answers "database is locked" without waiting where waiting could deadlock (`TokenUsageIndexTests`).
The reader parses only the lines that carry a tool's usage marker (`TokenTool.markers`).
The reader skips a record over 8 MB for Claude Code and over 1 MB for Codex and Grok without holding it in memory (`TokenTool.recordLimit`), because usage records are small and image, tool and compaction payloads are not.
A provider directory can be a symbolic link.
OpenCode reads only its database, in read-only mode, and prefers the current copy of a message during schema migration.
OpenCode uses cumulative session counters only when the store has no dated assistant usage across its history.
Each legacy session belongs to its creation day.
A record can be in several files and can grow while a reply streams, so the index keeps one row for each record: the copy with the most output, then the most tokens.
A record that was counted stays counted for the day, also when its file is archived, deleted or written again.
Codex counts each request by its own usage (`last_token_usage`), because the running total of a subagent's rollout starts at its parent's; the total only names the request, since Codex repeats a count when just the limits changed (`TokenCodex`).
Grok uses completed turns, whose output already holds the reasoning, and OpenCode includes all gateways in its store.
OpenCode's store is hundreds of megabytes and changes with every reply, so the query filters on the time column before it parses a message (`TokenOpenCode.source`).
The menu reads the 89 finished days before today into a scratch index in the temporary folder, and keeps each day’s total per provider in `history.sqlite` beside the day cache.
It reads history at startup and at the start of each day, even when the analytics view stays closed, because Claude Code deletes transcripts after about 30 days.
A saved total survives the removal of its records and is never recomputed.
The cache saves a day ten minutes after it ends, and a read covers only the days that are not saved yet.
Codex compresses older rollouts into `.jsonl.zst` files, and a read of missing days sends each one through the bundled `yen-zstd` helper into the same line reader (`TokenUsageIndex.ingestArchive`).
YEN identifies a rollout by its UUID or, when absent, its filename without `.jsonl` and `.zst`.
This lets a request in both files count once.
The rows of an archive count only when the helper exits with 0, so a damaged archive adds nothing.
A helper that cannot start fails the whole read, and no day is saved from it.
A request that Codex writes again after midnight counts once, on its first day.
For matching requests in the files it reads, the history index keeps the earliest day and hour regardless of file order.
The scratch index compares all requests in selected Codex rollouts before filtering for missing days.
An older file is read only if it shares a rollout with a file modified during or after those days.
This check cannot identify an earlier request absent from the files read.
The live reader skips compressed files.
No task awaits a read, because awaiting raises it to the priority of the task that waits (`TokenUsageIndex.inBackground`).
The menu reads Claude’s account-matched usage cache, Codex’s account limits in token-count events and Grok Build’s latest billing log reading.
Claude Code writes `cachedUsageUtilization` in `~/.claude.json` only when it fetches usage, such as on `/usage`, so a cached window can expire while the official one is current.
That cache holds the plan-wide windows and the per-model ones, such as Fable, and it is the only source of Claude's limits: YEN never writes to the user's Claude Code status line script.
While the opt-in Claude Plan Limits switch is on, the menu starts the installed Claude Code in `~/.local/state/yen`, sends it one `get_usage` control request on standard input (`TokenClaudeUsage.request`), and reads the cache again.
With the switch off, the menu shows what Claude Code last fetched for itself.
It runs when Claude Code wrote records since the last fetch and neither YEN's last run nor the cache is newer than 15 minutes; Refresh lowers that floor to one minute.
The run carries no prompt, as an argument or on standard input, so no Claude Code version can answer it with a model request: a print-mode run of a slash command the installed version did not know cost one model turn, and a version that does not know the control request answers with an error at no cost (2.1.100 answers `Unsupported control request subtype`, 2.0.77 prints nothing, and 2.1.250 already answers the request).
A run counts as a fetch only when the output holds the success answer to that request (`TokenClaudeUsage.answered`), because both cases exit 0.
The run saves no session, runs none of the user's hooks, starts none of their MCP servers and skips Claude Code's scan of local transcripts (`TokenClaudeUsage.arguments`).
Claude Code signs in and makes the request itself; YEN reads no Claude credential and opens no connection.
Three runs took 0.7 to 1.0 seconds with a peak near 270 MB at a load average of 2; Claude Code answered each from its recent snapshot, so the time excludes its network request.
A fetch ends with a new read of Claude's limits, after any read that is still running.
Codex records its limits only while it runs, so the index also reads the newest rollout from an earlier day.
A plan reading stays until its own reset time, and a percentage outside 0 to 100 is clamped.
A Grok weekly reading older than 12 hours remains eligible only when its timestamp falls inside the reported weekly window and the window has not reset.
Token counts come only from the four tools’ own records.
Plan readings have one source that holds a credential and opens a connection: the optional Cursor connection (`TokenPlanConnection`), because no local file records the Cursor or Grok Bot pools.
It exchanges a Cursor API key the user supplies for a temporary access token on api2.cursor.sh, and the same host supplies Cursor’s billing-cycle pools and Grok Bot’s weekly included pool, which join Grok’s row after its own reading (`TokenPlanMeter.merging`).
[04-security.md](04-security.md) → Optional local usage and wallpaper sources owns how the key is stored, sent and removed.
The menu asks Cursor when it starts, every 5 minutes and on Refresh; a failed request keeps the last reading until its reset, and a rejected key clears it.
A source that was readable and fails one read, such as a locked store, gets one more try after the 8-second debounce; a second failure waits for the next file change, so an absent tool costs no wakeups.
macOS reports a file change when the writer closes the file, so a tool that kept its record file open would be read again only when it closed it or the panel opened; Claude Code appends and closes for each record.
Disabling the token menu cancels requests and ends a Claude Code run that is still working (`HelperProcess.run`).
Measured on a release before `2.000`, and not yet on `2.000`, with no terminal window open and a 12 GB record history, against the same build with the menu off: the footprint is 36 to 62 MB against 30 MB and peaks at 83 to 93 MB during the first read of the day.
With no record changing the menu uses no measurable CPU time and no idle wakeups, and a refresh holds the main thread for about 2 ms.
That was measured in the total view; the rotating limits view wakes once every 5 seconds to show the next reading (`TokenUsageMenu.configureRotation`), and touches the menu bar only when the text changes.
The menu also wakes once every 5 minutes to ask a connected Cursor key and to check whether a Claude usage fetch is due, which that measurement leaves out.
Typing is not measurably slower with the menu on: key-to-frame latency averaged 18.7 ms against 18.4 ms off, and ten identical runs with the menu off ranged from 17.9 to 19.8 ms.
While the first analytics read runs, the average rises by about 2 ms and the slowest keys are unchanged.
Terminal panes and the renderer do not subscribe to usage updates; the tab sidebar redraws its rows on `.yenTokenProjectUsageDidChange`, which the menu posts only when today's folders change.

Each event keeps its local hour and the working folder its record names: Claude Code's `cwd`, Codex's `cwd` from the rollout's `session_meta` and `turn_context` (the Codex reader also parses those two lines), and Grok's percent-encoded folder under `~/.grok/sessions`.
OpenCode folders come from the `directory` of the message's session in `session` or `session_v2`, and its messages of the day replace the earlier ones in the same index at each read.
`TokenUsageIndex.projects` and `hours` read today's cache after a reading; `rhythm` adds the hours `history` keeps for finished days (the `hours` table of `history.sqlite`; a file saved under older counting rules is dropped and read again once).
Grok writes a turn's usage only when the turn completes, so the reader also tails `~/.grok/logs/unified.jsonl` for `shell.turn.inference_done` requests under their own label.
The public Grok channel (1.0.116) writes those requests and the billing line of the subscription bar; Grok Build 2.0, an opt-in channel, writes neither, so there a turn counts when it completes and the row has no subscription bar.
For each session, finished requests minus completed turns is the turn still running; the requests of a finished turn add up to that turn, so they add nothing, and a log rotated mid-session only undercounts.
After each reading the menu writes `~/.local/state/yen/token-usage.json` (mode 0600) for `yen usage` and evaluates `TokenLimitAlerts`; neither runs in the test host.

The experimental wallpaper feature hosts MovingPaper-derived AppKit panels behind desktop icons.
Video playback uses AVFoundation and animated GIFs use ImageIO.
GIF frames decode into IOSurfaces on a background task, because the main thread also handles terminal input.
`CGAnimateImageAtURLWithBlock` decodes on the main queue, and a bitmap frame is still copied and color-matched at commit, so the view uses neither.
The wallpaper engine suspends occluded playback and responds to power and thermal pressure.
Its cache, preferences and controls belong to YEN alone.
Reset and disable tear down feature-owned workers, observers and windows.
Stopping the wallpaper engine cancels pending assignments.
A file dialog that returns after `WallpaperManager.tearDown` can save its selection, but cannot reopen a panel.
