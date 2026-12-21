// The reviewed classification of every state token the 1.313 sources name
// (`_docs/16-rebuild.md` → Upgrade from 1.313). `60-persisted-state.ts` joins
// it with the extraction: each token must be covered by exactly one location
// below, by one preference decision, or by one exclusion with a reason, and
// each entry must still match a token, so neither side can drift alone.
//
// Paths are written with `$HOME`; `<bundle-id>` is the running copy's bundle
// identifier, `com.yenchat.yen` for the release.

export type Carry = "must-carry" | "may-rebuild" | "must-not-touch";

export const CARRY: Carry[] = ["must-carry", "may-rebuild", "must-not-touch"];

export const KINDS = [
	"app-support",
	"cache",
	"config",
	"crash",
	"external-read",
	"home-file",
	"keychain",
	"preference",
	"preference-domain",
	"restoration",
	"session",
	"state-file",
	"system-grant",
	"temporary",
] as const;

export type Kind = (typeof KINDS)[number];

/** One persisted location: a file, a folder, a domain or a system record. */
export interface Location {
	key: string;
	kind: Kind;
	path: string;
	format: string;
	version_marker: string | null;
	readers: string[];
	writers: string[];
	/** What the location's name or access depends on. */
	identity: string;
	carry: Carry;
	owner: string;
	evidence: "source-inspected" | "unverified";
	/** Extracted tokens this location accounts for; empty for a location no token names. */
	covers: string[];
	notes: string;
}

/** The decision for one preference key of the app's own domain. */
export interface PrefDecision {
	carry: Carry;
	format: string;
	owner: string;
	notes?: string;
	/** Set when the stored form is not yet proven. */
	evidence?: "unverified";
}

const O = "yen-terminal/overlays/macos/Sources/";
const M = "yen-terminal/ghostty/macos/Sources/";
const Z = "yen-terminal/ghostty/src/";
const CLI = "yen-cli/commands/core/";
const SH = "yen-terminal/customizations/shell-integration/";

const ARCH = "_docs/01-architecture.md";
const SEC = "_docs/04-security.md";
const INFRA = "_docs/05-infrastructure.md";
const SPEECH = "_docs/11-speech-to-text.md";
const CMDS = "_docs/12-commands.md";
const DESK = "_docs/13-desktop-features.md";
const FILES = "_docs/14-file-browser.md";
const BROWSER = "_docs/15-browser.md";

const APP_SUPPORT = "$HOME/Library/Application Support/com.yenchat.yen";
const PREFS_PLIST = "$HOME/Library/Preferences/com.yenchat.yen.plist";
const BUNDLE_ID = "bundle-id: the release identifier com.yenchat.yen";
const BUNDLE_ID_RUNTIME =
	"bundle-id: the running copy's identifier (Bundle.main.bundleIdentifier), com.yenchat.yen for the release";
const FIXED = "fixed: does not depend on the bundle identifier";
const ENGINE_FIXED =
	"fixed: the engine joins the folder with the constant build_config.bundle_id (com.yenchat.yen), not the running copy's identifier";

export const PREFERENCES_PATH = PREFS_PLIST;
export const PREFERENCES_IDENTITY = BUNDLE_ID_RUNTIME;

/** Every location of the 1.313 app that is not a single preference key. */
export const LOCATIONS: Location[] = [
	{
		key: "config.app-support",
		kind: "config",
		path: `${APP_SUPPORT}/config.yen`,
		format:
			"engine config text: one `key = value` per line, `#` comments, repeatable keys keep order; Settings rewrites only the keys it manages",
		version_marker: null,
		readers: [
			`${Z}config/file_load.zig`,
			`${O}Features/Settings/SettingsController.swift`,
			`${CLI}config`,
		],
		writers: [
			`${O}Features/Settings/SettingsController.swift`,
			`${O}Features/Settings/ManagedConfigDocument.swift`,
		],
		identity: `${ENGINE_FIXED}; Settings and \`yen config\` hard-code the same name`,
		carry: "must-carry",
		owner: CMDS,
		evidence: "source-inspected",
		covers: [
			"appSupportDir:config.yen",
			"path:*/Library/Application Support/com.yenchat.yen/config.yen",
			"path:$HOME/Library/Application",
		],
		notes:
			"The default config file on macOS. A Debug or verify copy reads and writes this same file, because neither the engine nor Settings uses the running copy's identifier.",
	},
	{
		key: "config.xdg",
		kind: "config",
		path: "$XDG_CONFIG_HOME/yen/config.yen (default $HOME/.config/yen/config.yen)",
		format: "engine config text, as config.app-support",
		version_marker: null,
		readers: [`${Z}config/file_load.zig`],
		writers: [],
		identity: FIXED,
		carry: "must-carry",
		owner: CMDS,
		evidence: "source-inspected",
		covers: ["xdg-config:yen/config.yen"],
		notes:
			"Loaded when present; the engine prefers the Application Support file when both exist. The app never writes it.",
	},
	{
		key: "config.legacy",
		kind: "config",
		path: `${APP_SUPPORT}/config and $XDG_CONFIG_HOME/yen/config`,
		format: "engine config text without the .yen extension",
		version_marker: null,
		readers: [`${Z}config/file_load.zig`],
		writers: [],
		identity: `${ENGINE_FIXED}; the XDG path is fixed too`,
		carry: "must-not-touch",
		owner: CMDS,
		evidence: "source-inspected",
		covers: ["appSupportDir:config", "xdg-config:yen/config"],
		notes:
			"Inherited engine fallback for files named before the .yen extension; read only when config.yen is missing, which 1.313 still does (UPF-config.legacy-name).",
	},
	{
		key: "config.includes",
		kind: "config",
		path: "any file a `config-file` line names, relative to the including file",
		format: "engine config text; a leading `?` marks an optional file",
		version_marker: null,
		readers: [`${Z}config/Config.zig`],
		writers: [],
		identity: FIXED,
		carry: "must-carry",
		owner: CMDS,
		evidence: "source-inspected",
		covers: [],
		notes:
			"User files the app reads and never writes; an upgrade must resolve the same paths in the same order.",
	},
	{
		key: "config.themes",
		kind: "config",
		path: "$XDG_CONFIG_HOME/yen/themes/<name> (default $HOME/.config/yen/themes)",
		format: "engine theme file: config text holding palette and color keys",
		version_marker: null,
		readers: [
			`${Z}config/theme.zig`,
			`${O}Features/Settings/SettingsThemeCatalogStore.swift`,
			`${O}Features/Settings/ThemeConfigRepair.swift`,
		],
		writers: [],
		identity: FIXED,
		carry: "must-carry",
		owner: SEC,
		evidence: "source-inspected",
		covers: ["xdg-config:*", "path:*/.config/yen/themes", "path:*/.config"],
		notes:
			"User themes win over bundled themes of the same name; ThemeConfigRepair keeps a `theme` line that names a user theme.",
	},
	{
		key: "config.custom-icon",
		kind: "config",
		path: "$HOME/.config/yen/YEN.icns (default of `macos-custom-icon`)",
		format: "icns image the user supplies",
		version_marker: null,
		readers: [`${M}YEN/Ghostty.Config.swift`],
		writers: [],
		identity: FIXED,
		carry: "must-carry",
		owner: DESK,
		evidence: "source-inspected",
		covers: ["path:~/.config/yen/YEN.icns"],
		notes: "Read only when `macos-icon = custom`.",
	},
	{
		key: "config.runtime-background",
		kind: "config",
		path: `${APP_SUPPORT}/.yen-whole-window-background-runtime.yen`,
		format: "engine config text Settings generates for a background preview",
		version_marker: null,
		readers: [`${O}Features/Settings/SettingsController.swift`],
		writers: [`${O}Features/Settings/SettingsController.swift`],
		identity: "beside the config file Settings writes",
		carry: "may-rebuild",
		owner: DESK,
		evidence: "source-inspected",
		covers: ["path:.yen-whole-window-background-runtime.yen"],
		notes: "Removed on every Settings launch; never user data.",
	},
	{
		key: "prefs.domain",
		kind: "preference-domain",
		path: PREFS_PLIST,
		format:
			"CFPreferences domain (binary plist through cfprefsd); each key has its own row",
		version_marker: null,
		readers: [`${M}Features/Custom App Icon/DockTilePlugin.swift`],
		writers: [],
		identity: BUNDLE_ID_RUNTIME,
		carry: "must-carry",
		owner: DESK,
		evidence: "source-inspected",
		covers: ["domain:com.yenchat.yen"],
		notes:
			"The Dock tile plugin opens the release domain by name from another process. UPS-pref.* rows list every key; keys AppKit and Sparkle add are UPS-prefs.appkit and UPS-prefs.sparkle.",
	},
	{
		key: "prefs.debug-domain",
		kind: "preference-domain",
		path: "$HOME/Library/Preferences/com.yenchat.yen.debug.plist",
		format: "CFPreferences domain of the Debug build",
		version_marker: null,
		readers: [`${M}Features/Custom App Icon/DockTilePlugin.swift`],
		writers: [],
		identity: "bundle-id: com.yenchat.yen.debug",
		carry: "must-not-touch",
		owner: INFRA,
		evidence: "source-inspected",
		covers: ["domain:com.yenchat.yen.debug", "name:com.yenchat.yen.debug"],
		notes: "Developer state; the release upgrade never reads or writes it.",
	},
	{
		key: "prefs.appkit",
		kind: "preference",
		path: PREFS_PLIST,
		format:
			"AppKit-owned keys: `NSWindow Frame com.yenchat.yen.browser.window` (frame string) and the status item keys, which the 1.313 guest runs on macOS 27 wrote as `NSStatusItem VisibleCC Item-<n>` and not under the `YENTokenUsage` autosave name",
		version_marker: null,
		readers: [
			`${O}Features/WebPreview/WebPreviewController.swift`,
			`${O}Features/TokenUsage/TokenUsageMenu.swift`,
		],
		writers: [
			`${O}Features/WebPreview/WebPreviewController.swift`,
			`${O}Features/TokenUsage/TokenUsageMenu.swift`,
		],
		identity: BUNDLE_ID_RUNTIME,
		carry: "may-rebuild",
		owner: DESK,
		evidence: "unverified",
		covers: [
			"autosave:com.yenchat.yen.browser.window",
			"name:com.yenchat.yen.browser.window",
			"autosave:YENTokenUsage",
		],
		notes:
			"The guest runs list the status item keys (rebuild/guest/reconciliation.json); the browser window frame key follows AppKit's autosave scheme and is unverified until a run opens the browser. Losing them resets a window frame and a menu bar position.",
	},
	{
		key: "prefs.sparkle",
		kind: "preference",
		path: PREFS_PLIST,
		format:
			"Sparkle-owned `SU*` keys (for example SUEnableAutomaticChecks, SUAutomaticallyUpdate, SULastCheckTime, SUSkippedVersion, SUHasLaunchedBefore)",
		version_marker: null,
		readers: [`${O}Features/Update/UpdateController.swift`],
		writers: [`${O}App/AppDelegate.swift`],
		identity: BUNDLE_ID_RUNTIME,
		carry: "may-rebuild",
		owner: INFRA,
		evidence: "unverified",
		covers: [],
		notes:
			"Written by the vendored Sparkle framework, so no YEN source names the keys. AppDelegate sets the check and download flags from `auto-update` on each config load, so the config carries the choice.",
	},
	{
		key: "prefs.intent-permissions",
		kind: "preference",
		path: `${PREFS_PLIST} key com.yenchat.yen.shortcutsPermission.<scope>`,
		format:
			"NSKeyedArchiver data of a cached allow or deny decision with an expiry date (PermissionRequest)",
		version_marker: null,
		readers: [
			`${M}Helpers/PermissionRequest.swift`,
			`${O}Features/App Intents/IntentPermission.swift`,
		],
		writers: [`${M}Helpers/PermissionRequest.swift`],
		identity: BUNDLE_ID_RUNTIME,
		carry: "may-rebuild",
		owner: SEC,
		evidence: "source-inspected",
		covers: [
			"name:com.yenchat.yen.shortcutsPermission.*",
			`pref-dynamic:${M}Helpers/PermissionRequest.swift#key`,
		],
		notes:
			"A lost decision asks the user again; it must never turn into an allow.",
	},
	{
		key: "prefs.system-screencapture",
		kind: "external-read",
		path: "com.apple.screencapture domain: location, name, type, include-date",
		format: "system preference domain",
		version_marker: null,
		readers: [`${O}App/AppDelegate+Screenshot.swift`],
		writers: [],
		identity: FIXED,
		carry: "must-not-touch",
		owner: DESK,
		evidence: "source-inspected",
		covers: [
			"domain:com.apple.screencapture",
			"pref:location",
			"pref:name",
			"pref:type",
			"pref:include-date",
			"path:Desktop",
		],
		notes:
			"Screenshots go where the system setting says, else $HOME/Desktop; the screenshot files are the user's.",
	},
	{
		key: "prefs.system-hotkeys",
		kind: "external-read",
		path: "com.apple.symbolichotkeys domain: AppleSymbolicHotKeys",
		format: "system preference domain",
		version_marker: null,
		readers: [`${O}Features/Settings/ConflictDetector.swift`],
		writers: [],
		identity: FIXED,
		carry: "must-not-touch",
		owner: DESK,
		evidence: "source-inspected",
		covers: ["domain:com.apple.symbolichotkeys", "pref:AppleSymbolicHotKeys"],
		notes: "Read to flag shortcut conflicts.",
	},
	{
		key: "prefs.system-dock-trackpad",
		kind: "external-read",
		path: "com.apple.dock domain (autohide) and the global domain (com.apple.trackpad.forceClick)",
		format: "system preference domains",
		version_marker: null,
		readers: [
			`${M}Helpers/Extensions/NSScreen+Extension.swift`,
			`${M}YEN/Surface View/SurfaceView_AppKit.swift`,
		],
		writers: [],
		identity: FIXED,
		carry: "must-not-touch",
		owner: DESK,
		evidence: "source-inspected",
		covers: ["domain:com.apple.dock", "pref:com.apple.trackpad.forceClick"],
		notes: "Inherited engine reads.",
	},
	{
		key: "restoration.saved-state",
		kind: "restoration",
		path: "$HOME/Library/Saved Application State/com.yenchat.yen.savedState/",
		format:
			"AppKit state restoration (windows.plist and encrypted data.data) holding YEN coder payloads: TerminalRestorableState, QuickTerminalRestorableState, SplitTree, surface UUID, working directory, title, split pane labels and remote panes",
		version_marker:
			"coder key `version`: terminal 9, quick terminal 3; SplitTree and ColorizedYENIcon carry their own",
		readers: [
			`${O}Features/Terminal/TerminalRestorable.swift`,
			`${O}Features/QuickTerminal/QuickTerminalRestorableState.swift`,
			`${M}Features/Splits/SplitTree.swift`,
			`${M}YEN/Surface View/SurfaceView_AppKit.swift`,
			`${O}Features/Sessions/RemotePanes.swift`,
		],
		writers: [
			`${O}Features/Terminal/TerminalRestorable.swift`,
			`${O}Features/QuickTerminal/QuickTerminalRestorableState.swift`,
		],
		identity: BUNDLE_ID_RUNTIME,
		carry: "must-carry",
		owner: ARCH,
		evidence: "source-inspected",
		covers: [],
		notes:
			"Written only when `window-save-state` allows it (NSQuitAlwaysKeepsWindows). Each surface UUID names its persistent session, so losing this file orphans every live session.",
	},
	{
		key: "session.socket-dir",
		kind: "session",
		path: "$HOME/.local/state/yen/zmx/<pane-UUID>",
		format:
			"the 0700 folder $HOME/.local/state/yen/zmx and the zmx Unix sockets in it, one per persistent pane, named by the pane UUID",
		version_marker: null,
		readers: [
			`${O}Features/Sessions/PersistentSessions.swift`,
			`${O}Features/Sessions/PersistentSessionReaper.swift`,
			`${Z}termio/yen_session.zig`,
			`${CLI}sessions`,
		],
		writers: [`${O}Features/Sessions/PersistentSessions.swift`],
		identity: FIXED,
		carry: "must-carry",
		owner: ARCH,
		evidence: "source-inspected",
		covers: [
			"path:.local/state/yen/zmx",
			"path:$HOME/.local/state/yen/zmx",
			"path:$HOME/${path#",
		],
		notes:
			"A live session keeps running across the upgrade; the zmx daemon, not the app, owns the socket.",
	},
	{
		key: "session.records",
		kind: "session",
		path: "$HOME/.local/state/yen/zmx/<pane-UUID>.{owner,tty,zmx}",
		format:
			"text records: `.owner` holds three lines (bundle identifier, bundle path, pid); `.tty` the inner pty path; `.zmx` the daemon binary path",
		version_marker: null,
		readers: [
			`${O}Features/Sessions/PersistentSessions.swift`,
			`${O}Features/Sessions/PersistentSessionReaper.swift`,
			`${Z}termio/yen_session.zig`,
		],
		writers: [`${O}Features/Sessions/PersistentSessions.swift`],
		identity:
			"`.owner` records the bundle identifier and bundle path of the copy that showed the pane",
		carry: "must-carry",
		owner: ARCH,
		evidence: "source-inspected",
		covers: [],
		notes:
			"The reaper ends a session whose owner is the same copy and no longer running; a rebuilt app at the same path and identifier must count as the same copy.",
	},
	{
		key: "session.binaries",
		kind: "session",
		path: "$HOME/.local/state/yen/zmx/bin/zmx-<sha256>",
		format: "digest-named copies of the bundled zmx daemon, mode 0755",
		version_marker: "the digest in the file name",
		readers: [
			`${O}Features/Sessions/PersistentSessions.swift`,
			`${O}Features/Sessions/PersistentSessionReaper.swift`,
		],
		writers: [`${O}Features/Sessions/PersistentSessions.swift`],
		identity: FIXED,
		carry: "must-carry",
		owner: ARCH,
		evidence: "source-inspected",
		covers: ["path:zmx-*"],
		notes:
			"A running session keeps the binary its `.zmx` record names; the reaper removes copies no live session records.",
	},
	{
		key: "session.logs",
		kind: "session",
		path: "$HOME/.local/state/yen/zmx/logs/",
		format: "zmx daemon logs",
		version_marker: null,
		readers: [],
		writers: [`${O}Features/Sessions/PersistentSessions.swift`],
		identity: FIXED,
		carry: "may-rebuild",
		owner: ARCH,
		evidence: "unverified",
		covers: [],
		notes:
			"zmx creates the folder; YEN only sets its mode. The content may hold terminal text and never enters a fixture or a commit.",
	},
	{
		key: "state.token-usage-report",
		kind: "state-file",
		path: "$HOME/.local/state/yen/token-usage.json",
		format: "JSON TokenUsageReport: counts, plan readings and folder paths",
		version_marker: "top-level `version` 1",
		readers: [`${CLI}usage`],
		writers: [`${O}Features/TokenUsage/TokenUsageShare.swift`],
		identity: FIXED,
		carry: "may-rebuild",
		owner: ARCH,
		evidence: "source-inspected",
		covers: [
			"path:.local/state/yen/token-usage.json",
			"path:$HOME/.local/state/yen/token-usage.json",
		],
		notes: "Written while the token menu runs and removed when it stops.",
	},
	{
		key: "state.claude-limits",
		kind: "state-file",
		path: "$HOME/.local/state/yen/claude-limits.json",
		format: "JSON the statusline block saves from Claude Code's `rate_limits`",
		version_marker: null,
		readers: [`${O}Features/TokenUsage/TokenClaudeLimits.swift`],
		writers: ["the YEN block in the user's statusline script"],
		identity: FIXED,
		carry: "may-rebuild",
		owner: ARCH,
		evidence: "source-inspected",
		covers: [
			"path:.local/state/yen/claude-limits.json",
			"path:$HOME/.local/state/yen/claude-limits.json",
		],
		notes: "Rewritten on every statusline run.",
	},
	{
		key: "home.claude-statusline-block",
		kind: "home-file",
		path: "the script `statusLine.command` names in $HOME/.claude/settings.json",
		format:
			"shell block between `# BEGIN YEN-CLAUDE-LIMITS` and `# END YEN-CLAUDE-LIMITS`",
		version_marker: null,
		readers: [`${O}Features/TokenUsage/TokenClaudeLimits.swift`, `${CLI}pane`],
		writers: [`${O}Features/TokenUsage/TokenClaudeLimits.swift`],
		identity: FIXED,
		carry: "must-carry",
		owner: ARCH,
		evidence: "source-inspected",
		covers: ["path:.claude/settings.json", "path:$HOME/.claude/settings.json"],
		notes:
			"The only text YEN writes into another tool's file; the rebuilt app must still find and remove this exact block, and must change nothing else in the script.",
	},
	{
		key: "state.crash",
		kind: "crash",
		path: "$XDG_STATE_HOME/yen/crash/*.yencrash (default $HOME/.local/state/yen/crash)",
		format: "crash envelopes the engine writes",
		version_marker: null,
		readers: [`${Z}crash/dir.zig`],
		writers: [`${Z}crash/sentry.zig`],
		identity: FIXED,
		carry: "must-not-touch",
		owner: INFRA,
		evidence: "source-inspected",
		covers: ["xdg-state:yen/crash"],
		notes: "Records the user may send; an upgrade leaves them in place.",
	},
	{
		key: "cache.sentry",
		kind: "cache",
		path: "$XDG_CACHE_HOME/yen/sentry and $HOME/Library/Caches/com.yenchat.yen/sentry",
		format: "crash reporter scratch",
		version_marker: null,
		readers: [`${Z}crash/sentry.zig`],
		writers: [`${Z}crash/sentry.zig`],
		identity: `${ENGINE_FIXED}; the XDG path is fixed too`,
		carry: "may-rebuild",
		owner: INFRA,
		evidence: "source-inspected",
		covers: ["xdg-cache:yen/sentry", "cacheDir:sentry"],
		notes: "",
	},
	{
		key: "cache.app",
		kind: "cache",
		path: "$HOME/Library/Caches/<bundle-id>/",
		format: "engine and framework caches",
		version_marker: null,
		readers: [`${Z}os/macos.zig`],
		writers: [`${Z}os/macos.zig`],
		identity: "bundle-id: the build's identifier",
		carry: "may-rebuild",
		owner: INFRA,
		evidence: "source-inspected",
		covers: ["cacheDir:"],
		notes: "Sparkle also downloads updates under this folder.",
	},
	{
		key: "cache.token-index",
		kind: "cache",
		path: "$HOME/Library/Caches/<bundle-id>/TokenUsage/{history.sqlite,today.sqlite,updates.jsonl}",
		format: "SQLite token index",
		version_marker: "PRAGMA user_version 5",
		readers: [
			`${O}Features/TokenUsage/TokenUsageIndex.swift`,
			`${O}Features/TokenUsage/TokenUsageMenu.swift`,
		],
		writers: [`${O}Features/TokenUsage/TokenUsageIndex.swift`],
		identity: BUNDLE_ID_RUNTIME,
		carry: "may-rebuild",
		owner: ARCH,
		evidence: "source-inspected",
		covers: [
			"path:TokenUsage",
			"path:history.sqlite",
			"path:today.sqlite",
			"path:updates.jsonl",
		],
		notes:
			"Any other user_version drops and rebuilds the tables from the tools' own logs.",
	},
	{
		key: "cache.ssh-terminfo",
		kind: "cache",
		path: "$XDG_STATE_HOME/yen/ssh_cache (default $HOME/.local/state/yen/ssh_cache)",
		format: "engine list of hosts that already received YEN's terminfo",
		version_marker: null,
		readers: [`${Z}cli/ssh-cache/DiskCache.zig`],
		writers: [`${Z}cli/ssh-cache/DiskCache.zig`],
		identity: FIXED,
		carry: "may-rebuild",
		owner: SEC,
		evidence: "source-inspected",
		covers: ["xdg-state:*"],
		notes: "Holds host names; never enters a fixture with a real host.",
	},
	{
		key: "app-support.scratchpad",
		kind: "app-support",
		path: `${APP_SUPPORT}/scratchpad.txt`,
		format: "UTF-8 text, written atomically",
		version_marker: null,
		readers: [`${O}Features/Scratchpad/ScratchpadStorage.swift`],
		writers: [`${O}Features/Scratchpad/ScratchpadStorage.swift`],
		identity: "fixed: the folder name is hard-coded com.yenchat.yen",
		carry: "must-carry",
		owner: DESK,
		evidence: "source-inspected",
		covers: [
			"path:scratchpad.txt",
			"path:com.yenchat.yen",
			"path:Library/Application Support",
		],
		notes: "A missing file shows the starter text.",
	},
	{
		key: "app-support.backgrounds",
		kind: "app-support",
		path: `${APP_SUPPORT}/backgrounds/<file>`,
		format:
			"image files Settings copies in; `background-image` in config.yen names one by absolute path",
		version_marker: null,
		readers: [`${O}Features/Settings/TerminalBackgroundImageStore.swift`],
		writers: [`${O}Features/Settings/TerminalBackgroundImageStore.swift`],
		identity: "fixed: the folder name is hard-coded com.yenchat.yen",
		carry: "must-carry",
		owner: DESK,
		evidence: "source-inspected",
		covers: [
			"path:backgrounds",
			"path:Library/Application Support/com.yenchat.yen",
		],
		notes: "",
	},
	{
		key: "app-support.update-seen",
		kind: "app-support",
		path: `${APP_SUPPORT}/update-seen-version`,
		format: "one line: the last version `yen update` reported",
		version_marker: null,
		readers: [`${CLI}update`],
		writers: [`${CLI}update`],
		identity: "fixed: the CLI hard-codes com.yenchat.yen",
		carry: "may-rebuild",
		owner: CMDS,
		evidence: "source-inspected",
		covers: [],
		notes: "Losing it shows one extra update notice.",
	},
	{
		key: "app-support.wallpaper-media",
		kind: "app-support",
		path: "$HOME/Library/Application Support/<bundle-id>/MovingWallpaper/{YouTube,Photos,PhotosShuffle,Demo}/",
		format:
			"video files; the desktopFiles preference names each by absolute path, with a bookmark for non-YouTube files",
		version_marker: null,
		readers: [
			`${O}Features/MovingWallpaper/AppPaths.swift`,
			`${O}Features/MovingWallpaper/WallpaperPersistenceStore.swift`,
		],
		writers: [
			`${O}Features/MovingWallpaper/YouTubeDownloader.swift`,
			`${O}Features/MovingWallpaper/PhotosService.swift`,
		],
		identity: BUNDLE_ID_RUNTIME,
		carry: "must-carry",
		owner: DESK,
		evidence: "source-inspected",
		covers: [
			"path:YouTube",
			"path:Photos",
			"path:PhotosShuffle",
			"path:Demo",
			"path:*.1080p.mp4",
		],
		notes:
			"A YouTube file that is gone downloads again from its URL; a Photos export does not.",
	},
	{
		key: "app-support.wallpaper-ytdlp",
		kind: "app-support",
		path: "$HOME/Library/Application Support/<bundle-id>/MovingWallpaper/yt-dlp",
		format: "downloaded executable",
		version_marker: null,
		readers: [`${O}Features/MovingWallpaper/AppPaths.swift`],
		writers: [`${O}Features/MovingWallpaper/YTDLPInstaller.swift`],
		identity: BUNDLE_ID_RUNTIME,
		carry: "may-rebuild",
		owner: DESK,
		evidence: "source-inspected",
		covers: ["path:yt-dlp"],
		notes: "Downloaded again on first use.",
	},
	{
		key: "temp.clipboard-images",
		kind: "temporary",
		path: "$TMPDIR/com.yenchat.yen.clipboard-images/com.yenchat.yen.clipboard-image-*",
		format: "image files for pasting an image as a path",
		version_marker: null,
		readers: [`${M}Helpers/Extensions/NSPasteboard+Extension.swift`],
		writers: [`${M}Helpers/Extensions/NSPasteboard+Extension.swift`],
		identity: FIXED,
		carry: "may-rebuild",
		owner: DESK,
		evidence: "source-inspected",
		covers: [
			"path:com.yenchat.yen.clipboard-images",
			"name:com.yenchat.yen.clipboard-images",
			"name:com.yenchat.yen.clipboard-image-",
		],
		notes: "",
	},
	{
		key: "keychain.cursor-plan",
		kind: "keychain",
		path: "login keychain generic password, service <bundle-id>.token-usage, account cursor-plan",
		format: "UTF-8 key, kSecAttrAccessibleWhenUnlockedThisDeviceOnly",
		version_marker: null,
		readers: [`${O}Features/TokenUsage/TokenPlanConnection.swift`],
		writers: [`${O}Features/TokenUsage/TokenPlanConnection.swift`],
		identity:
			"bundle-id in the service name; the item's access list trusts the signing identity (team and designated requirement) of the copy that saved it",
		carry: "must-carry",
		owner: SEC,
		evidence: "source-inspected",
		covers: ["keychain:com.yenchat.yen.token-usage"],
		notes:
			"A rebuilt app with another identifier or signature cannot read it without a prompt.",
	},
	{
		key: "home.ide-trust",
		kind: "home-file",
		path: "$HOME/.config/yen/ide/trusted-{workflow,share,lsp,env,devcontainer,debug}-projects",
		format: "text list of trusted project roots, one per line",
		version_marker: null,
		readers: [
			`${O}Features/Command Palette/TerminalCommandPaletteTypes.swift`,
			"yen-cli/lib/ide/state-trust.sh",
		],
		writers: ["yen-cli/lib/ide/state-trust.sh"],
		identity: "fixed; YEN_IDE_STATE_DIR overrides the folder",
		carry: "must-not-touch",
		owner: SEC,
		evidence: "source-inspected",
		covers: [
			"path:trusted-workflow-projects",
			"path:ide",
			"path:yen",
			"path:.config",
		],
		notes:
			"Security decisions: losing one asks again, gaining one would run code the user never trusted. YEN 2.000 ships without `yen ide` and `yen agents` (decision ide-removal, _docs/00-foundation.md#decisions), so the candidate reads nothing here and must leave the folder as 1.313 left it.",
	},
	{
		key: "home.ide-records",
		kind: "home-file",
		path: "$HOME/.config/yen/ide/ (history, lsp, evidence, timeline.log, benchmarks, profiles, share, watch, verify and the other folders `yen ide` writes)",
		format: "CLI-owned text, JSON and TSV records",
		version_marker: null,
		readers: [
			`${CLI}ide`,
			`${O}Features/Command Palette/TerminalCommandPaletteHistoryResults.swift`,
			`${O}Features/Command Palette/TerminalCommandPaletteDiagnosticsResults.swift`,
			`${O}Features/Review/ReviewWorkingDirectory.swift`,
		],
		writers: [`${CLI}ide`, `${O}Features/Review/PRReviewAuditWriter.swift`],
		identity: "fixed; YEN_IDE_STATE_DIR overrides the folder",
		carry: "must-not-touch",
		owner: CMDS,
		evidence: "source-inspected",
		covers: [
			"path:$HOME/.config/yen/ide",
			"path:~/.config/yen/ide",
			"path:history",
			"path:*.log",
			"path:lsp",
			"path:diagnostics.json",
			"path:evidence",
			"path:timeline.log",
			"path:pr-*-inline-*.md",
		],
		notes:
			"`lsp-tools/` holds downloaded language servers and the rest is the user's history. YEN 2.000 ships without `yen ide` and `yen agents` (decision ide-removal, _docs/00-foundation.md#decisions), so the candidate reads nothing here and must leave the folder as 1.313 left it.",
	},
	{
		key: "home.agents",
		kind: "home-file",
		path: "$HOME/.config/yen/agents/ (sessions, notes, workspaces, exports, timeline.log)",
		format: "CLI-owned text and JSON records",
		version_marker: null,
		readers: [`${CLI}agents`, `${CLI}ide`],
		writers: [`${CLI}agents`],
		identity: "fixed; YEN_AGENTS_STATE_DIR overrides the folder",
		carry: "must-not-touch",
		owner: CMDS,
		evidence: "source-inspected",
		covers: ["path:$HOME/.config/yen/agents"],
		notes:
			"YEN 2.000 ships without `yen ide` and `yen agents` (decision ide-removal, _docs/00-foundation.md#decisions), so the candidate reads nothing here and must leave the folder as 1.313 left it.",
	},
	{
		key: "home.shell-startup",
		kind: "external-read",
		path: "$HOME/.zshenv, .zprofile, .zshrc, .zlogin (through ZDOTDIR), $HOME/.bashrc, .bash_profile, .bash_login, .profile",
		format: "the user's shell startup files",
		version_marker: null,
		readers: [`${SH}zsh/.zshenv`, `${SH}bash/yen-integration.bash`],
		writers: [],
		identity: FIXED,
		carry: "must-not-touch",
		owner: CMDS,
		evidence: "source-inspected",
		covers: [
			"path:$HOME/.bashrc",
			"path:$HOME/.bash_profile",
			"path:$HOME/.bash_login",
			"path:$HOME/.profile",
		],
		notes:
			'Shell integration sources them; a user\'s `eval "$(yen init ...)"` line lives there and must keep working.',
	},
	{
		key: "home.remote-terminfo",
		kind: "external-read",
		path: "$HOME/.terminfo on a remote host",
		format: "compiled terminfo the ssh-terminfo feature installs over SSH",
		version_marker: null,
		readers: [],
		writers: [`${SH}zsh/yen-integration.zsh`, `${SH}bash/yen-integration.bash`],
		identity: FIXED,
		carry: "must-not-touch",
		owner: CMDS,
		evidence: "source-inspected",
		covers: ["path:$HOME/.terminfo"],
		notes: "Written on the remote machine, never on the local one.",
	},
	{
		key: "home.install-location",
		kind: "external-read",
		path: "/Applications/YEN.app or $HOME/Applications/YEN.app",
		format: "the installed bundle the CLI and remote attach look for",
		version_marker: "CFBundleShortVersionString in Contents/Info.plist",
		readers: [
			"yen-cli/bin/yen",
			"yen-cli/lib/sessions-remote.sh",
			`${CLI}update`,
		],
		writers: [],
		identity: "bundle name YEN.app",
		carry: "must-not-touch",
		owner: INFRA,
		evidence: "source-inspected",
		covers: [
			"path:$HOME/Applications",
			"path:$HOME/Applications/YEN.app",
			"path:$HOME/Applications/YEN.app/Contents/Info.plist",
			"path:$HOME/Applications/YEN.app/Contents/Resources",
			"path:$HOME/Applications/YEN.app/Contents/Resources/bin",
			"path:$HOME/Applications/YEN.app/Contents/Resources/bin/yen",
		],
		notes:
			"The updater replaces the bundle in place; the path and name must stay so the CLI and the session records keep resolving.",
	},
	{
		key: "external.ai-tool-logs",
		kind: "external-read",
		path: "$HOME/.claude/projects, $HOME/.claude.json, $HOME/.codex/sessions, $HOME/.grok/{sessions,logs/unified.jsonl}, $HOME/.local/share/opencode/{opencode.db,log/opencode.log}",
		format: "other tools' logs and databases",
		version_marker: null,
		readers: [
			`${O}Features/TokenUsage/TokenRecord.swift`,
			`${O}Features/TokenUsage/TokenPlanMeter.swift`,
			`${O}Features/TokenUsage/TokenUsageIndex.swift`,
		],
		writers: [],
		identity: FIXED,
		carry: "must-not-touch",
		owner: ARCH,
		evidence: "source-inspected",
		covers: [
			"path:.claude/projects",
			"path:.claude.json",
			"path:.codex/sessions",
			"path:.grok/sessions",
			"path:logs/unified.jsonl",
			"path:sessions",
			"path:.local/share/opencode",
			"path:opencode.db",
			"path:log/opencode.log",
		],
		notes: "Read for counts only; never written.",
	},
	{
		key: "external.claude-binary",
		kind: "external-read",
		path: "$HOME/.claude/local/claude or $HOME/.local/bin/claude",
		format: "Claude Code executable the token menu runs for `/usage`",
		version_marker: null,
		readers: [`${O}Features/TokenUsage/TokenClaudeUsage.swift`],
		writers: [],
		identity: FIXED,
		carry: "must-not-touch",
		owner: SEC,
		evidence: "source-inspected",
		covers: ["path:.claude/local/claude", "path:.local/bin/claude"],
		notes: "",
	},
	{
		key: "external.ssh-config",
		kind: "external-read",
		path: "$HOME/.ssh/config and $HOME/.ssh/known_hosts",
		format: "OpenSSH client files the system ssh reads for remote attach",
		version_marker: null,
		readers: ["yen-cli/lib/sessions-remote.sh"],
		writers: [],
		identity: FIXED,
		carry: "must-not-touch",
		owner: SEC,
		evidence: "source-inspected",
		covers: [],
		notes: "YEN never relaxes host-key checking and never writes these files.",
	},
	{
		key: "external.file-browser",
		kind: "external-read",
		path: "the vendored tools' own state (Yazi under $HOME/.local/state/yazi, lazygit, btop)",
		format: "upstream tool formats",
		version_marker: null,
		readers: ["yen-terminal/customizations/bin/browse"],
		writers: [],
		identity: FIXED,
		carry: "must-not-touch",
		owner: FILES,
		evidence: "unverified",
		covers: [],
		notes:
			"YEN sets only YAZI_CONFIG_HOME to the bundled config; each tool keeps its own state where upstream puts it.",
	},
	{
		key: "browser.webkit",
		kind: "cache",
		path: "$HOME/Library/WebKit/<bundle-id> and $HOME/Library/HTTPStorages/<bundle-id>",
		format: "WebKit and URL loading stores",
		version_marker: null,
		readers: [],
		writers: [],
		identity: BUNDLE_ID_RUNTIME,
		carry: "may-rebuild",
		owner: BROWSER,
		evidence: "unverified",
		covers: [],
		notes:
			"The browser preview uses a non-persistent data store, so nothing here is browsing history; the system may still create the folders.",
	},
	{
		key: "system.grants",
		kind: "system-grant",
		path: "TCC and Background Task Management records: microphone, speech recognition, accessibility, notifications, login item",
		format: "system databases keyed by the app's designated requirement",
		version_marker: null,
		readers: [
			`${O}Features/Dictation/DictationController.swift`,
			`${O}Features/Settings/SettingsController.swift`,
		],
		writers: [],
		identity:
			"designated requirement: bundle identifier com.yenchat.yen and the Developer ID team",
		carry: "must-carry",
		owner: SPEECH,
		evidence: "source-inspected",
		covers: [],
		notes:
			"Not files the app writes; they survive an upgrade only while the identifier and team stay the same.",
	},
	{
		key: "system.delivered-notifications",
		kind: "system-grant",
		path: "Notification Center entries the app delivered",
		format:
			"UNNotification userInfo with the surface UUID under `surface` and `requireFocus`",
		version_marker: null,
		readers: [`${O}App/AppDelegate+NotificationSound.swift`],
		writers: [`${O}App/AppDelegate+NotificationSound.swift`],
		identity: BUNDLE_ID,
		carry: "must-carry",
		owner: DESK,
		evidence: "source-inspected",
		covers: [],
		notes:
			"A banner 1.313 posted can be clicked after the upgrade; the rebuilt app must read these keys or ignore the click safely.",
	},
];

/**
 * Decisions for every key of the app's own domain. A key with `*` stands for
 * the keys a Swift interpolation builds, such as one per notification stream.
 */
export const PREFERENCES: Record<string, PrefDecision> = {
	CustomYENIcon: {
		carry: "may-rebuild",
		format: "string: the cached icon name",
		owner: DESK,
		notes:
			"AppDelegate writes it as a cache and UserDefaults+AppIcon removes it on every read; see UPF-pref.custom-icon-v1.",
	},
	CustomYENIconBuild: {
		carry: "may-rebuild",
		format: "string: the build the cached icon belongs to",
		owner: DESK,
	},
	CustomYENIcon2: {
		carry: "may-rebuild",
		format: "data: JSON AppIcon the Dock tile plugin reads",
		owner: DESK,
		notes:
			"1.313 never writes it: the only writer, AppIconUpdater.update, has no caller, so only a record an older build stored can be present.",
	},
	NSQuitAlwaysKeepsWindows: {
		carry: "may-rebuild",
		format: "bool, removed for the default",
		owner: ARCH,
		notes: "Derived from `window-save-state` on each config load.",
	},
	NSWindowLastPosition: {
		carry: "must-carry",
		format: "array of four doubles: x, y, width, height",
		owner: DESK,
	},
	SecureInput: { carry: "must-carry", format: "bool", owner: SEC },
	TerminalDefaultLevel: {
		carry: "must-carry",
		format:
			"NSWindow.Level set through set(_:forKey:); the stored form is unverified",
		owner: DESK,
		evidence: "unverified",
		notes:
			"Written by Float on Top > Use as Default. Swift bridges a non-plist value here, so the Phase 2 capture must show what lands in the plist.",
	},
	YENNotificationBannerWhenFocused: {
		carry: "must-carry",
		format: "bool",
		owner: DESK,
	},
	"YENNotificationDelivery*": {
		carry: "must-carry",
		format: "string delivery mode, one key per stream (General, Build, Usage)",
		owner: DESK,
	},
	"YENNotificationSound*": {
		carry: "must-carry",
		format:
			"string selection ID (`none`, `system:<name>`, `yen:jp-the-cat`), one key per stream",
		owner: DESK,
	},
	YENNotificationSoundWhenFocused: {
		carry: "must-carry",
		format: "bool",
		owner: DESK,
	},
	YENNotificationVolume: {
		carry: "may-rebuild",
		format: "double: the retired global volume",
		owner: DESK,
		notes:
			"1.313 copies it to each stream and deletes it when the sound manager first loads, so 1.313 state keeps it only until the first bell, notification or Settings window; see UPF-pref.global-volume.",
	},
	"YENNotificationVolume*": {
		carry: "must-carry",
		format: "double 0 to 1, one key per stream",
		owner: DESK,
	},
	"com.yenchat.yen.backgroundImage.scope": {
		carry: "must-carry",
		format: "string",
		owner: DESK,
	},
	"com.yenchat.yen.browser.splitEnabled": {
		carry: "must-carry",
		format: "bool",
		owner: BROWSER,
	},
	"com.yenchat.yen.browser.terminalLinkCaptureEnabled": {
		carry: "must-carry",
		format: "bool",
		owner: BROWSER,
	},
	"com.yenchat.yen.dictationLiveTranscriptPreviewEnabled": {
		carry: "must-carry",
		format: "bool",
		owner: SPEECH,
	},
	"com.yenchat.yen.dictationPaused": {
		carry: "must-carry",
		format: "bool",
		owner: SPEECH,
	},
	"com.yenchat.yen.dictationSelectedInputDeviceUID": {
		carry: "must-carry",
		format: "string: a Core Audio device UID",
		owner: SPEECH,
	},
	"com.yenchat.yen.dictationTranslateTargetLanguage": {
		carry: "must-carry",
		format: "string: a language identifier",
		owner: SPEECH,
	},
	"com.yenchat.yen.hasCompletedSetup": {
		carry: "must-carry",
		format: "bool",
		owner: DESK,
	},
	"com.yenchat.yen.hasDismissedSetup": {
		carry: "must-carry",
		format: "bool",
		owner: DESK,
	},
	"com.yenchat.yen.movingWallpaper.desktopFiles": {
		carry: "must-carry",
		format:
			"array of dictionaries: displayID, spaceID, path, youtubeURL, displayUUID, bookmark (data), spaceIndex",
		owner: DESK,
	},
	"com.yenchat.yen.movingWallpaper.enabled": {
		carry: "must-carry",
		format: "bool",
		owner: DESK,
	},
	"com.yenchat.yen.movingWallpaper.isMuted": {
		carry: "must-carry",
		format: "bool",
		owner: DESK,
	},
	"com.yenchat.yen.movingWallpaper.persistenceSchemaVersion": {
		carry: "must-carry",
		format: "integer schema version",
		owner: DESK,
		notes: "1.313 writes 3.",
	},
	"com.yenchat.yen.movingWallpaper.wallpaperMode": {
		carry: "must-carry",
		format: "string mode",
		owner: DESK,
	},
	"com.yenchat.yen.paneStyle": {
		carry: "must-carry",
		format: "string",
		owner: DESK,
	},
	"com.yenchat.yen.persistentSessionOrphanGraceSeconds": {
		carry: "must-carry",
		format: "double; no writer in the app",
		owner: ARCH,
		notes: "A tuning key only `defaults write` sets.",
	},
	"com.yenchat.yen.persistentSessionOrphansFirstSeen": {
		carry: "may-rebuild",
		format: "dictionary of session name to date",
		owner: ARCH,
		notes: "Losing it restarts each orphan's grace period.",
	},
	"com.yenchat.yen.persistentSessionReaperIntervalSeconds": {
		carry: "must-carry",
		format: "double; no writer in the app",
		owner: ARCH,
		notes: "A tuning key only `defaults write` sets.",
	},
	"com.yenchat.yen.persistentSessionReaperLastSweep": {
		carry: "may-rebuild",
		format: "date",
		owner: ARCH,
	},
	"com.yenchat.yen.persistentSessions": {
		carry: "must-carry",
		format: "bool; absent means on for the release identifier",
		owner: ARCH,
	},
	"com.yenchat.yen.scratchpadEnabled": {
		carry: "must-carry",
		format: "bool",
		owner: DESK,
	},
	"com.yenchat.yen.scratchpadSize": {
		carry: "must-carry",
		format: "dictionary: width, height (double)",
		owner: DESK,
	},
	"com.yenchat.yen.settings.lastPane": {
		carry: "may-rebuild",
		format: "string pane name",
		owner: DESK,
	},
	"com.yenchat.yen.showTokenUsage": {
		carry: "must-carry",
		format: "bool",
		owner: DESK,
	},
	"com.yenchat.yen.splitPaneLabelsEnabled": {
		carry: "must-carry",
		format: "bool",
		owner: DESK,
	},
	"com.yenchat.yen.splitPaneLabelsWorktreeNamingEnabled": {
		carry: "must-carry",
		format: "bool",
		owner: DESK,
	},
	"com.yenchat.yen.tabSidebarEnabled": {
		carry: "must-carry",
		format: "bool",
		owner: DESK,
	},
	"com.yenchat.yen.tabSidebarPersistentVisible": {
		carry: "must-carry",
		format: "bool",
		owner: DESK,
	},
	"com.yenchat.yen.tabSidebarPresentationMode": {
		carry: "must-carry",
		format: "string",
		owner: DESK,
	},
	"com.yenchat.yen.tokenUsage.cursorPlan": {
		carry: "must-carry",
		format: "bool: the Cursor key is saved in the keychain",
		owner: DESK,
	},
	"com.yenchat.yen.tokenUsage.display": {
		carry: "must-carry",
		format: "string",
		owner: DESK,
	},
	"com.yenchat.yen.tokenUsage.firedLimitAlerts": {
		carry: "must-carry",
		format: "array of strings: alerts already shown",
		owner: DESK,
		notes: "Losing it shows an alert again for a window already reported.",
	},
	"com.yenchat.yen.tokenUsage.limitAlerts": {
		carry: "must-carry",
		format: "bool",
		owner: DESK,
	},
	"com.yenchat.yen.tokenUsage.twoColumns": {
		carry: "must-carry",
		format: "bool",
		owner: DESK,
	},
	"com.yenchat.yen.translateOnDictateEnabled": {
		carry: "must-carry",
		format: "bool",
		owner: SPEECH,
	},
	"com.yenchat.yen.windowBorder.aura": {
		carry: "must-carry",
		format: "bool",
		owner: DESK,
	},
	"com.yenchat.yen.windowBorder.auraColor": {
		carry: "must-carry",
		format: "string: hex color",
		owner: DESK,
	},
	"com.yenchat.yen.windowBorder.auraPulse": {
		carry: "must-carry",
		format: "string",
		owner: DESK,
	},
	"com.yenchat.yen.windowBorder.colorMode": {
		carry: "must-carry",
		format: "string",
		owner: DESK,
	},
	"com.yenchat.yen.windowBorder.enabled": {
		carry: "must-carry",
		format: "bool",
		owner: DESK,
	},
	"com.yenchat.yen.windowBorder.focusedPalette": {
		carry: "must-carry",
		format: "string",
		owner: DESK,
	},
	"com.yenchat.yen.windowBorder.radius": {
		carry: "must-carry",
		format: "double",
		owner: DESK,
	},
	"com.yenchat.yen.windowBorder.scope": {
		carry: "must-carry",
		format: "string",
		owner: DESK,
	},
	"com.yenchat.yen.windowBorder.spark": {
		carry: "must-carry",
		format: "bool",
		owner: DESK,
	},
	"com.yenchat.yen.windowBorder.sparkSpeed": {
		carry: "must-carry",
		format: "string",
		owner: DESK,
	},
	"com.yenchat.yen.windowBorder.unfocusedPalette": {
		carry: "must-carry",
		format: "string",
		owner: DESK,
	},
	"com.yenchat.yen.windowBorder.width": {
		carry: "must-carry",
		format: "double",
		owner: DESK,
	},
};

/** Tokens that name no persisted state, each with the reason. */
export const EXCLUSIONS: Record<string, string> = {
	"cacheDir:test": "an engine test block's argument, not a runtime path",
	"path:.cache":
		"a folder name the command palette skips while indexing a project",
	"path:.git": "the repository marker the palette checks in a project",
	"path:/System/Library/Sounds": "a system resource, read only",
	"path:bin":
		"a bundle-relative folder (Contents/Resources/bin) or the zmx bin folder named by session.binaries",
	"path:bin/yen": "the bundled CLI path inside Contents/Resources",
	"path:bin/zmx": "the bundled daemon path inside Contents/Resources",
	"path:lib/list-pane-sessions.sh":
		"a bundled helper inside Contents/Resources",
	"pref-registered:ApplePressAndHoldEnabled":
		"registration domain only: register(defaults:) is never written to disk",
	"pref-registered:NSAutoFillHeuristicControllerEnabled":
		"registration domain only: register(defaults:) is never written to disk",
	"pref-registered:NSFullScreenMenuItemEverywhere":
		"registration domain only: register(defaults:) is never written to disk",
	"pref:_cornerRadius":
		"key-value coding on an AppKit window, not a defaults key",
	"pref:titlebarView": "key-value coding on an AppKit view, not a defaults key",
	"pref:_displayVersionString":
		"key-value coding on a Sparkle appcast item in the update simulator",
	[`pref-dynamic:${M}Features/Terminal/BaseTerminalController.swift#surface`]:
		"an NSMapTable lookup, not a defaults key",
	[`pref-dynamic:${O}Features/Terminal/TerminalBackgroundImageLoader.swift#cacheKey as NSString`]:
		"an in-memory NSCache, not a defaults key",
	[`pref-dynamic:${O}Features/Settings/StoredPreference.swift#key`]:
		"the Settings table helper; each caller's key is extracted as its own preference",
	[`pref-dynamic:${O}Features/TokenUsage/TokenLimitAlerts.swift#key`]:
		"a reset loop over limitAlerts and firedLimitAlerts, which have their own rows",
	"name:com.yenchat.yen.agentWorkingDirectory":
		"a distributed notification name (EPR-ipc), not stored",
	"name:com.yenchat.yen.buildNotification":
		"a distributed notification name (EPR-ipc), not stored",
	"name:com.yenchat.yen.webCommand":
		"a distributed notification name (EPR-ipc), not stored",
	"name:com.yenchat.yen.frame": "a userInfo key of an in-process notification",
	"name:com.yenchat.yen.newSurfaceConfig":
		"a userInfo key of an in-process notification",
	"name:com.yenchat.yen.quickTerminal":
		"a window identifier, not stored by YEN",
	"name:com.yenchat.yen.scratchpad": "a panel identifier, not stored by YEN",
	"name:com.yenchat.yen.tabSidebar": "a panel identifier, not stored by YEN",
	"name:com.yenchat.yen.selection": "a named pasteboard, cleared by the system",
	"name:com.yenchat.yen.userNotification": "a notification category identifier",
	"name:com.yenchat.yen.userNotification.Show":
		"a notification action identifier",
};
