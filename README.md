# YEN

**Quit the app. Keep the shell.**

![YEN Terminal](https://yen.chat/doc-images/_yen-0.png)

YEN is a free, open-source, GPU-accelerated terminal for macOS that just works.
Your panes keep running through quits, crashes and updates, and nothing needs configuring before it is useful.
It is built on [Ghostty](https://github.com/ghostty-org/ghostty) and released under the [MIT License](LICENSE).

[Download for macOS](https://yen.chat) · [Docs](https://yen.chat/#guide) · [Release notes](https://blog.yen.chat/releases)

## Why YEN

### Leave a server running

Quit YEN, let it update, or watch it crash: your shell sessions keep running.
Open it again and each restored session reattaches with its screen and scrollback, right where you left it.
A build finishes, a dev server keeps its port, and an SSH connection stays up while YEN is closed.

There is nothing to set up: no tmux config, no session names, no extra commands.
It is on by default.
Settings > General shows how many sessions are running and stops them all with one button, and `yen sessions` lists, attaches and ends them from any shell.
Closing a local pane ends its session.
You can also attach from another Mac over SSH on your tailnet.
Closing that remote pane detaches and leaves the shell running on its original Mac.
[Remote sessions guide](https://yen.chat/#remote-sessions)

### Speech-to-text in any app

Turn on Settings > Dictation, hold `Option + Space`, talk, and your words land in the terminal or in any other macOS app.
Dictation is off until you turn it on, and it runs only on your Mac, through Apple's on-device `SpeechAnalyzer`.
YEN never receives your audio or transcripts.

### Paste anything

`Cmd + V` knows what is on your clipboard.
Paste a screenshot or a copied picture and YEN saves it to a private, auto-pruned folder and pastes its path, ready for your editor or coding agent.

### Built-in tools

- A native file browser, command palette, tab sidebar and scratchpad, all one shortcut away.
- 20 curated themes, previewed live in Settings.
- A focused outline around the pane that receives the next keystroke, with a choice of comfortable gutters or compact dividers.

### A menu bar for your agents

The [agent token usage experiment](https://yen.chat/#agent-token-usage) shows daily counts including cached tokens and available plan readings for active tools in the menu bar.
The breakdown follows your Mac’s local day, including activity outside YEN.

### A moving desktop

Experimental > Moving Wallpaper plays video behind your desktop icons.
Choose a local clip, a GIF, or a video from Photos, and assign a different selection to each desktop.
Token counting and wallpaper both start switched off.

### Private by default

No YEN account.
No desktop usage telemetry sent to YEN.
No terminal content is sent to YEN.

## Requirements

- macOS 27.0 or later on Apple silicon.
- For Intel Macs or macOS 13 through 26, download [YEN 1.283](https://github.com/8bittts/yenchat/releases/tag/v1.283).
- Accessibility, Microphone, and Speech Recognition permissions if you turn on Dictation, and Accessibility also if you turn on Open Quick Terminal from Any App.

Dictation uses Apple's on-device SpeechAnalyzer, so audio never leaves your Mac.

## Install

1. Download YEN from [yen.chat](https://yen.chat) or the [latest GitHub Release](https://github.com/8bittts/yenchat/releases/latest).
2. Open the DMG and drag YEN to Applications.
3. Open YEN from Applications.

YEN checks for a new version once a day and downloads it only when you choose Download in Settings > General.
See the [public documentation](https://yen.chat/#guide) for every feature and command.

## Development

Use Bun for all package operations: `bun install`, then `bun run dev` for the website on port 8987.
The website needs no environment variables.
The required gates are listed in [AGENTS.md](AGENTS.md); the default native loop is `scripts/native/01-macos-smoke.sh`, which needs Xcode and the Zig version pinned by Ghostty.
`yen-terminal/ghostty/` and the bundled tool binaries are not in the repository: `scripts/14-vendor.sh` downloads and verifies them.
See [CONTRIBUTING.md](CONTRIBUTING.md) before opening a pull request.
[`_docs/00-docs-map.md`](_docs/00-docs-map.md) indexes the internal documentation, and [`_docs/05-infrastructure.md`](_docs/05-infrastructure.md) covers desktop builds, releases, and environment variables.

## Structure

| Path | Purpose |
|------|---------|
| `app/`, `components/`, `lib/` | Public Next.js website |
| `yen-terminal/ghostty/` | Generated upstream terminal mirror |
| `yen-app/` | The macOS app: its Xcode project and the upstream files it keeps |
| `yen-terminal/overlays/` | YEN-owned native sources |
| `yen-terminal/customizations/` | Desktop assets and integration files |
| `yen-cli/` | Bundled `yen` command |
| `public/stable/` | Public release metadata and checksums |
| `scripts/` | Build, vendor, verification, and release automation |
| `_docs/` | Owner documentation for maintainers |

## License

YEN is released under the [MIT License](LICENSE).
Three shell files derived from Kitty are GPLv3.
The rest of YEN is MIT.
YEN is built on Ghostty, which is also MIT licensed; its notice is included in [LICENSE](LICENSE).
Persistent sessions use [zmx](https://github.com/neurosnap/zmx), which is MIT licensed.
Bundled third-party tools keep their own licenses.
The YEN name and logo, and the JP the Cat name and alert sound, are not covered by the MIT License.
