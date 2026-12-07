// What the guest runs captured for each fixture coverage entry the synthetic
// home could not hold (`phase2` and `partial` in
// `rebuild/upgrade/fixture-manifest.json`), and why the rest stays unwritten
// (`_docs/16-rebuild.md` → Reference runs in the guest). A fill that claims a
// capture names the rule whose matched items show it; 29-guest-reconcile.ts
// fails when a claimed rule matched nothing or an entry has no fill.

export interface CoverageFill {
	/** What a run wrote for this location, as a shape; null when no run reached it. */
	captured: string | null;
	/** The reconciliation rule whose items show the capture. */
	shown_by: string | null;
	/** Why the fixture still cannot hold it; null when it now can. */
	remains: string | null;
}

const PIXELS =
	"needs a person or pixels: no script answers a dialog or drives the window in the guest";

export const COVERAGE_FILLS: Record<string, CoverageFill> = {
	"UPS-app-support.wallpaper-media": {
		captured:
			"the fixture-home run read MovingWallpaper/YouTube/fixture.1080p.mp4 and logged Playback failed ... Cannot Open for the placeholder",
		shown_by: null,
		remains:
			"a playable clip and Photos or Finder bookmark data; bookmark data only macOS creates, so the step stays with a person",
	},
	"UPS-external.claude-binary": {
		captured: "no run wrote under .claude/local or .local/bin",
		shown_by: null,
		remains: "the fixture places no other tool's executable, by design",
	},
	"UPS-external.file-browser": {
		captured: null,
		shown_by: null,
		remains: `running the bundled file browser in a pane ${PIXELS}`,
	},
	"UPS-home.agents": {
		captured: null,
		shown_by: null,
		remains:
			"no run starts yen agents; the CLI run belongs to a shell probe, which the runs do not have yet",
	},
	"UPS-home.ide-records": {
		captured:
			"the shell integration wrote only the detect cache and per-detect result files in $TMPDIR, nothing under .config/yen/ide",
		shown_by: "RWS-temp.ide-detect-cache",
		remains:
			"history, profiles, evidence and verify records need yen ide commands in a repository, which no run starts",
	},
	"UPS-home.install-location": {
		captured:
			"every run installed the signed 1.313 DMG to /Applications/YEN.app and launched it by that path",
		shown_by: null,
		remains: null,
	},
	"UPS-home.remote-terminfo": {
		captured: null,
		shown_by: null,
		remains:
			"written on a remote Mac by remote attach, which a single guest cannot run",
	},
	"UPS-keychain.cursor-plan": {
		captured:
			"no run added a com.yenchat keychain item; the only items added were com.apple.assistant",
		shown_by: null,
		remains: `connecting a Cursor key in the token menu ${PIXELS}`,
	},
	"UPS-pref.TerminalDefaultLevel": {
		captured: "no run wrote it",
		shown_by: null,
		remains: `Float on Top > Use as Default is a menu action; it ${PIXELS}`,
	},
	"UPS-prefs.system-dock-trackpad": {
		captured:
			"the Dock wrote recent-apps and mod-count after each launch; autohide and the global trackpad key stayed unchanged",
		shown_by: "exempt.system-services",
		remains:
			"the before-and-after digests belong to the upgrade run, not to a reference run",
	},
	"UPS-prefs.system-hotkeys": {
		captured: "no run changed com.apple.symbolichotkeys",
		shown_by: null,
		remains: "the before-and-after digests belong to the upgrade run",
	},
	"UPS-prefs.system-screencapture": {
		captured: "no run changed com.apple.screencapture",
		shown_by: null,
		remains: "the before-and-after digests belong to the upgrade run",
	},
	"UPS-restoration.saved-state": {
		captured:
			"no run wrote Saved Application State: each ends the app by SIGTERM to its pid, and the window list held only the launch windows",
		shown_by: null,
		remains: `saved windows need a Cmd+Q quit with splits, a Quick Terminal and a remote pane; it ${PIXELS}`,
	},
	"UPS-session.binaries": {
		captured:
			"sessions-on runs copied the bundled zmx to .local/state/yen/zmx/bin/zmx-<16 lowercase hex>, mode 0755, about 2.2 MB",
		shown_by: "UPS-session.binaries",
		remains:
			"the fixture places no executable; the reference writes it at the first persistent pane",
	},
	"UPS-session.socket-dir": {
		captured:
			"sessions-on runs made .local/state/yen/zmx (0700) with one socket per pane named by the pane UUID; the zmx daemon kept it and the shell after the app ended",
		shown_by: "UPS-session.socket-dir",
		remains:
			"a socket exists only while a daemon runs; the live-session check starts one",
	},
	"UPS-system.delivered-notifications": {
		captured: null,
		shown_by: null,
		remains: `posting and clicking a notification ${PIXELS}`,
	},
	"UPS-system.grants": {
		captured:
			"every run raised the Accessibility warning (universalAccessAuthWarn) and changed no TCC record",
		shown_by: "exempt.launch-prompts",
		remains: `granting needs the operator; the brief forbids TCC changes in the guest, and answering a prompt ${PIXELS}`,
	},
};
