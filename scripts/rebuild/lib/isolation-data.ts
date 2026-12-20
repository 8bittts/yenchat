// The reviewed state isolation design (`_docs/16-rebuild.md` → State
// isolation): for every persisted location of the 1.313 reference and every
// other state class the Phase 2 plan lists, how each candidate host keeps a
// run away from the operator's real state. `14-state-isolation.ts` turns these
// profiles into `ISO` rows and re-checks every citation on every run.
//
// A cell is one of:
//   - host: the host itself keeps the state apart (a guest's own disk, another
//     account's own home or per-user service);
//   - override: a named environment variable, launch argument, bundle
//     identifier, config key or fixture rule moves it, with the source line
//     that reads the override;
//   - not-isolated: the run reaches the operator's state, with the reason;
//   - unverified: neither the sources nor a run show the answer.

import type { Proof } from "../72-baseline-defects";

export type Mode = "host" | "override" | "not-isolated" | "unverified";
export const MODES: Mode[] = ["host", "override", "not-isolated", "unverified"];

export interface Override {
	kind: "bundle-id" | "config-key" | "env" | "fixture";
	name: string;
	value: string;
}

export interface Cell {
	mode: Mode;
	how: string;
	overrides?: Override[];
	cites?: Proof[];
	reason?: string;
	/** On an override cell: what the overrides leave unredirected, and why. */
	unredirected?: string;
}

export const HOSTS = ["vm", "second_user", "shared_mac"] as const;
export type Host = (typeof HOSTS)[number];

export interface HashPlan {
	/** `$HOME`-relative roots the shared-Mac before-and-after check must hash. */
	roots: string[];
	/** Locations a digest cannot judge, each with the reason. */
	skipped: { what: string; reason: string }[];
}

export interface Profile {
	key: string;
	class: string;
	/** UPS IDs this profile covers; empty for a state class with no UPS row. */
	ups: string[];
	/** Also cover every unclaimed UPS row whose ID and identity match. */
	match?: { idPrefix: string; identityPrefix: string };
	owner: string;
	cells: Record<Host, Cell>;
	hash: HashPlan;
	vm_requirement: string | null;
	notes?: string;
}

export interface Rule {
	key: string;
	owner: string;
	fixture: string;
	expected: string;
	negative_control: string;
	notes?: string;
	/**
	 * What the run guards that cite this rule (`RGD` rows) do not prove yet,
	 * or absent when they prove all of it.
	 */
	remains?: string;
}

/** The state classes the Phase 2 plan names; each needs at least one row. */
export const PLAN_CLASSES = [
	"app-lookups",
	"clipboard",
	"configuration",
	"fixed-paths",
	"keychain",
	"notifications",
	"preferences",
	"privacy-grants",
	"saved-windows",
	"session-sockets",
	"shell-startup",
	"ssh-configuration",
	"token-stores",
	"update-feed",
];

/** Every allowed `class`: the plan's classes, the others the UPS rows hold, and the harness rules. */
export const CLASSES = [
	...PLAN_CLASSES,
	"app-support",
	"caches",
	"cli-state",
	"crash-records",
	"external-tools",
	"harness",
	"launch-services",
	"system-settings",
	"temporary-files",
].sort();

// ---- Citations -----------------------------------------------------------

const O = "yen-terminal/overlays/macos/Sources";
const CAPTURE = "rebuild/captures/reference-runtime.json";

function app(path: string, line: number, text: string): Proof {
	return { kind: "line", root: "app", path, line, text };
}

function mirror(path: string, line: number, text: string): Proof {
	return { kind: "line", root: "mirror", path, line, text };
}

function checkout(path: string, line: number, text: string): Proof {
	return { kind: "line", root: "checkout", path, line, text };
}

function capture(keys: (string | number)[], equals: unknown): Proof {
	return { kind: "field", path: CAPTURE, keys, equals };
}

/** The same field in both guest isolation records, reference and candidate (101-guest-isolation.ts). */
function guestRuns(keys: (string | number)[], equals: unknown): Proof[] {
	return ["reference", "candidate"].map((app) => ({
		kind: "field",
		path: `rebuild/guest/isolation/${app}.json`,
		keys,
		equals,
	}));
}

const FOUNDATION_PROBE: Proof = {
	kind: "command",
	command:
		'env -i PATH=/usr/bin:/bin CFFIXED_USER_HOME=<fixture-home> HOME=/var/empty TMPDIR=<scratch>/faketmp /usr/bin/osascript -l JavaScript -e \'ObjC.import("Foundation");var m=$.NSFileManager.defaultManager;["NSHomeDirectory="+$.NSHomeDirectory().js,"homeDirectoryForCurrentUser="+m.homeDirectoryForCurrentUser.path.js,"applicationSupport="+m.URLsForDirectoryInDomains(14,1).objectAtIndex(0).path.js,"caches="+m.URLsForDirectoryInDomains(13,1).objectAtIndex(0).path.js,"temporaryDirectory="+m.temporaryDirectory.path.js].join("\\n")\'',
	output:
		"macOS 27.2.1, exit 0:\nNSHomeDirectory=<fixture-home>\nhomeDirectoryForCurrentUser=<fixture-home>\napplicationSupport=<fixture-home>/Library/Application Support\ncaches=<fixture-home>/Library/Caches\ntemporaryDirectory=<the account's per-user temporary folder, not TMPDIR>",
};

// The form the engine uses (`loginBinary`): login(1) resets HOME from the
// directory service and keeps CFFIXED_USER_HOME. The output names no path.
const LOGIN_PROBE: Proof = {
	kind: "command",
	command:
		'env -i PATH=/usr/bin:/bin HOME=/var/empty CFFIXED_USER_HOME=/var/empty TERM=dumb /usr/bin/login -flp "$USER" /bin/sh -c \'printf "%s|%s" "$HOME" "${CFFIXED_USER_HOME:-unset}"\', then HOME compared with the NFSHomeDirectory that dscl reads for the account',
	output:
		"macOS 27.2.1, exit 0: HOME equal to the passwd home; CFFIXED_USER_HOME kept (/var/empty)",
};

const C = {
	verifyId: app(
		"scripts/manual/18-make-verify-copy.sh",
		29,
		'VERIFY_ID="com.yenchat.yenverify"',
	),
	verifySetId: app(
		"scripts/manual/18-make-verify-copy.sh",
		100,
		'Set :CFBundleIdentifier $VERIFY_ID"',
	),
	capturedId: capture(["copy", "bundle_identifier"], "com.yenchat.yenverify"),
	capturedPrefsRestored: capture(["cleanup", "preferences_restored"], true),
	capturedFixtureHome: capture(
		["shell", "environment_names", 0],
		"CFFIXED_USER_HOME",
	),
	capturedEnvReachesShell: capture(["shell", "environment_names", 9], "P1_OUT"),
	capturedZdotdirProbe: capture(["launch", "probe_completed"], true),
	foundation: FOUNDATION_PROBE,
	loginProbe: LOGIN_PROBE,
	fixtureConfigNoCommand: checkout(
		"scripts/rebuild/lib/fixture-shell.ts",
		11,
		"const CONFIG = `# Synthetic reference-capture config.",
	),
	engineShellFromPasswd: mirror(
		"src/config/Config.zig",
		4931,
		'log.info("default shell src=passwd value={s}", .{sh});',
	),
	capturedZsh: capture(["shell", "zsh_version"], "5.9"),
	laneHostDebugId: mirror(
		"macos/YEN.xcodeproj/project.pbxproj",
		971,
		"PRODUCT_BUNDLE_IDENTIFIER = com.yenchat.yen.debug;",
	),
	laneSharesDebugDomain: checkout(
		"_docs/09-quality.md",
		92,
		"Two worktrees that run the native lane at the same time therefore write the same `com.yenchat.yen.debug` values",
	),
	engineUrlForDirectory: mirror(
		"src/os/macos.zig",
		126,
		'objc.sel("URLForDirectory:inDomain:appropriateForURL:create:error:"),',
	),
	engineBundleIdJoin: mirror(
		"src/os/macos.zig",
		145,
		"&.{ base_dir, build_config.bundle_id, sub_path },",
	),
	appDelegateConfigPath: app(
		`${O}/App/AppDelegate.swift`,
		257,
		'yen = YEN.App(configPath: ProcessInfo.processInfo.environment["YEN_CONFIG_PATH"])',
	),
	appConfigAt: mirror(
		"macos/Sources/YEN/Ghostty.App.swift",
		50,
		"self.config = Config(at: configPath)",
	),
	configLoadFile: mirror(
		"macos/Sources/YEN/Ghostty.Config.swift",
		70,
		"yen_config_load_file(cfg, path)",
	),
	configLoadDefaults: mirror(
		"macos/Sources/YEN/Ghostty.Config.swift",
		72,
		"yen_config_load_default_files(cfg)",
	),
	configRecursive: mirror(
		"macos/Sources/YEN/Ghostty.Config.swift",
		81,
		"yen_config_load_recursive_files(cfg)",
	),
	customIconTilde: mirror(
		"macos/Sources/YEN/Ghostty.Config.swift",
		418,
		'NSString("~/.config/yen/YEN.icns").expandingTildeInPath',
	),
	settingsHome: app(
		`${O}/Features/Settings/SettingsController.swift`,
		40,
		"homeDirectory: FileManager.default.homeDirectoryForCurrentUser.path",
	),
	settingsConfigEnv: app(
		`${O}/Features/Settings/SettingsController.swift`,
		53,
		'if let envPath = environment["YEN_CONFIG_PATH"]?',
	),
	scratchpadSupport: app(
		`${O}/Features/Scratchpad/ScratchpadStorage.swift`,
		24,
		"fileManager.urls(for: .applicationSupportDirectory, in: .userDomainMask).first",
	),
	backgroundsHome: app(
		`${O}/Features/Settings/TerminalBackgroundImageStore.swift`,
		86,
		"let homeURL = fileManager.homeDirectoryForCurrentUser",
	),
	wallpaperRoot: app(
		`${O}/Features/MovingWallpaper/AppPaths.swift`,
		9,
		"URL.applicationSupportDirectory.appending(path: rootName, directoryHint: .isDirectory)",
	),
	tokenCache: app(
		`${O}/Features/TokenUsage/TokenUsageMenu.swift`,
		48,
		"let cache = fm.urls(for: .cachesDirectory, in: .userDomainMask)[0]",
	),
	tokenCacheBundle: app(
		`${O}/Features/TokenUsage/TokenUsageMenu.swift`,
		49,
		'.appendingPathComponent(Bundle.main.bundleIdentifier ?? "com.yenchat.yen")',
	),
	tokenHome: app(
		`${O}/Features/TokenUsage/TokenUsageMenu.swift`,
		51,
		"return TokenUsageIndex(home: fm.homeDirectoryForCurrentUser, directory: cache)",
	),
	webkitNonPersistent: app(
		`${O}/Features/WebPreview/WebPreviewRepresentable.swift`,
		30,
		"configuration.websiteDataStore = .nonPersistent()",
	),
	keychainService: app(
		`${O}/Features/TokenUsage/TokenPlanConnection.swift`,
		90,
		'kSecAttrService as String: (Bundle.main.bundleIdentifier ?? "com.yenchat.yen") + ".token-usage",',
	),
	sessionsHome: app(
		`${O}/Features/Sessions/PersistentSessions.swift`,
		57,
		"nonisolated static func socketDirectory(home: String = NSHomeDirectory()) -> String {",
	),
	desktopExtrasHome: app(
		`${O}/Features/Settings/DesktopExtras.swift`,
		126,
		"private let home = FileManager.default.homeDirectoryForCurrentUser",
	),
	statuslineSettings: app(
		`${O}/Features/TokenUsage/TokenClaudeLimits.swift`,
		23,
		'home.appendingPathComponent(".claude/settings.json")',
	),
	claudeBinKey: app(
		`${O}/Features/TokenUsage/TokenClaudeUsage.swift`,
		19,
		'static let binaryEnvironmentKey = "YEN_CLAUDE_BIN"',
	),
	claudeBinMachinePaths: app(
		`${O}/Features/TokenUsage/TokenClaudeUsage.swift`,
		58,
		'"/opt/homebrew/bin/claude", "/usr/local/bin/claude"]',
	),
	claudeBinOverride: app(
		`${O}/Features/TokenUsage/TokenClaudeUsage.swift`,
		63,
		"if let override = environment[binaryEnvironmentKey], !override.isEmpty {",
	),
	themeCatalogHome: app(
		`${O}/Features/Settings/SettingsThemeCatalogStore.swift`,
		55,
		"let home = FileManager.default.homeDirectoryForCurrentUser.path",
	),
	paletteIdeState: app(
		`${O}/Features/Command Palette/TerminalCommandPaletteTypes.swift`,
		305,
		'environment["YEN_IDE_STATE_DIR"]',
	),
	feedUrl: app(
		`${O}/Features/Update/UpdateDelegate.swift`,
		9,
		'"https://yen.chat/stable/appcast.xml"',
	),
	verifyRefusesInstall: app(
		`${O}/Features/Update/UpdateDelegate.swift`,
		14,
		'if updater.hostBundle.bundleIdentifier == "com.yenchat.yenverify" {',
	),
	autoUpdateConfig: app(
		`${O}/App/AppDelegate.swift`,
		1157,
		"if let autoUpdate = config.autoUpdate {",
	),
	windowSaveNever: app(
		`${O}/App/AppDelegate.swift`,
		1147,
		'case "never": UserDefaults.standard.setValue(false, forKey: "NSQuitAlwaysKeepsWindows")',
	),
	notificationCenter: app(
		`${O}/App/AppDelegate+NotificationSound.swift`,
		217,
		"let center = UNUserNotificationCenter.current()",
	),
	loginItem: app(
		`${O}/Features/Settings/LoginItemService.swift`,
		19,
		"try SMAppService.mainApp.register()",
	),
	accessibility: app(
		`${O}/Features/Dictation/DictationPermissionController.swift`,
		60,
		"guard AXIsProcessTrusted() else {",
	),
	speech: app(
		`${O}/Features/Dictation/DictationPermissionController.swift`,
		91,
		"SFSpeechRecognizer.requestAuthorization { status in",
	),
	microphone: app(
		`${O}/Features/Dictation/DictationPermissionController.swift`,
		114,
		"AVCaptureDevice.requestAccess(for: .audio) { granted in",
	),
	benchmarkKey: app(
		`${O}/App/MemoryFixesBenchmark.swift`,
		26,
		'private static let enableEnvironmentKey = "YEN_MEMORY_FIXES_BENCHMARK"',
	),
	benchmarkTmp: app(
		`${O}/App/MemoryFixesBenchmark.swift`,
		131,
		'private let benchmarkRepoRoot = "/tmp/yen-mem-benchmark-repo"',
	),
	cliUpdateState: app(
		"yen-cli/commands/core/update",
		10,
		'STATE_FILE="${YEN_UPDATE_STATE_FILE:-$HOME/Library/Application Support/com.yenchat.yen/update-seen-version}"',
	),
	cliUpdateOwnBundle: app(
		"yen-cli/commands/core/update",
		30,
		'if [[ -n "${YEN_RESOURCES:-}" && -f "${YEN_RESOURCES}/../Info.plist" ]]; then',
	),
	cliUpdateApplications: app(
		"yen-cli/commands/core/update",
		35,
		'if [[ -f "/Applications/YEN.app/Contents/Info.plist" ]]; then',
	),
	cliSpotlight: app(
		"yen-cli/bin/yen",
		24,
		"results=$(mdfind \"kMDItemCFBundleIdentifier == 'com.yenchat.yen'\" 2>/dev/null)",
	),
	cliOwnBundle: app(
		"yen-cli/bin/yen",
		41,
		'elif [[ -d "${YEN_BIN_DIR}/../lib" ]]; then',
	),
	cliApplications: app(
		"yen-cli/bin/yen",
		44,
		'elif [[ -f "/Applications/YEN.app/Contents/Resources/bin/yen" ]]; then',
	),
	cliAgentsState: app(
		"yen-cli/commands/core/agents",
		15,
		'AGENTS_STATE_DIR="${YEN_AGENTS_STATE_DIR:-$HOME/.config/yen/agents}"',
	),
	cliIdeState: app(
		"yen-cli/commands/core/ide",
		13,
		'IDE_STATE_DIR="${YEN_IDE_STATE_DIR:-$HOME/.config/yen/ide}"',
	),
	cliLspSockets: app(
		"yen-cli/commands/core/ide",
		25,
		'IDE_LSP_SOCKET_DIR="${YEN_IDE_LSP_SOCKET_DIR:-/tmp/yen-lsp-${UID}}"',
	),
	cliSessionsDir: app(
		"yen-cli/commands/core/sessions",
		12,
		'SESSIONS_DIR="${YEN_SESSIONS_DIR:-$HOME/.local/state/yen/zmx}"',
	),
	cliUsageReport: app(
		"yen-cli/commands/core/usage",
		24,
		'REPORT="${YEN_TOKEN_USAGE_REPORT:-$HOME/.local/state/yen/token-usage.json}"',
	),
	cliWebTmp: app(
		"yen-cli/commands/core/web",
		204,
		'mktemp "/tmp/yen-web-command.XXXXXX"',
	),
	sshBin: app(
		"yen-cli/lib/sessions-remote.sh",
		43,
		'readonly REMOTE_SSH_BIN="${YEN_SSH_BIN:-/usr/bin/ssh}"',
	),
	zshRestoresZdotdir: app(
		"yen-terminal/customizations/shell-integration/zsh/.zshenv",
		67,
		"'builtin' 'export' ZDOTDIR=\"$YEN_ZSH_ZDOTDIR\"",
	),
	xdgConfig: mirror("src/os/xdg.zig", 24, '.env = "XDG_CONFIG_HOME",'),
	xdgCache: mirror("src/os/xdg.zig", 33, '.env = "XDG_CACHE_HOME",'),
	xdgState: mirror("src/os/xdg.zig", 42, '.env = "XDG_STATE_HOME",'),
	homeEnv: mirror(
		"src/os/homedir.zig",
		27,
		'if (environ_map.get("HOME")) |result| {',
	),
	themesXdg: mirror(
		"src/config/theme.zig",
		35,
		"break :user internal_os.xdg.config(",
	),
	crashXdg: mirror(
		"src/crash/dir.zig",
		8,
		'internal_os.xdg.state(io, alloc, environ_map, .{ .subdir = "yen/crash" })',
	),
	sshCacheXdg: mirror(
		"src/cli/ssh-cache/DiskCache.zig",
		32,
		"const state_dir: []const u8 = xdg.state(",
	),
	sentryXdg: mirror(
		"src/crash/sentry.zig",
		193,
		'const xdg_cache_home = environ_map.get("XDG_CACHE_HOME") orelse break :macos;',
	),
	loginPasswd: mirror(
		"src/termio/Exec.zig",
		1903,
		"const passwd = passwdpkg.get(alloc) catch |err| {",
	),
	loginBinary: mirror(
		"src/termio/Exec.zig",
		1983,
		'try args.append(alloc, "/usr/bin/login");',
	),
	clipboardImageDir: mirror(
		"macos/Sources/Helpers/Extensions/NSPasteboard+Extension.swift",
		40,
		'opinionatedClipboardImageDirectoryName = "com.yenchat.yen.clipboard-images"',
	),
	clipboardImageTemp: mirror(
		"macos/Sources/Helpers/Extensions/NSPasteboard+Extension.swift",
		111,
		"let url = fileManager.temporaryDirectory",
	),
	clipboardWrite: mirror(
		"macos/Sources/Features/About/CyclingIconView.swift",
		25,
		"NSPasteboard.general.setString(",
	),
	clipboardRead: mirror(
		"macos/Sources/Features/Scratchpad/ScratchpadView.swift",
		117,
		"guard let text = NSPasteboard.general.string(forType: .string) else { return false }",
	),
	dockTileDebugDomain: mirror(
		"macos/Sources/Features/Custom App Icon/DockTilePlugin.swift",
		13,
		'UserDefaults(suiteName: "com.yenchat.yen.debug")',
	),
	dockTileReleaseDomain: mirror(
		"macos/Sources/Features/Custom App Icon/DockTilePlugin.swift",
		15,
		'UserDefaults(suiteName: "com.yenchat.yen")',
	),
	dockTileRemovesKey: mirror(
		"macos/Sources/Features/Custom App Icon/Extensions/UserDefaults+AppIcon.swift",
		11,
		"removeObject(forKey: Self.customIconKeyOld)",
	),
	iconReadsNewKey: mirror(
		"macos/Sources/Features/Custom App Icon/Extensions/UserDefaults+AppIcon.swift",
		15,
		"guard let data = data(forKey: Self.customIconKeyNew) else {",
	),
	iconWritesNewKey: mirror(
		"macos/Sources/Features/Custom App Icon/Extensions/UserDefaults+AppIcon.swift",
		26,
		"set(newData, forKey: Self.customIconKeyNew)",
	),
	appIconUpdaterWrites: mirror(
		"macos/Sources/Features/Custom App Icon/AppIcon.swift",
		92,
		"UserDefaults.yen.appIcon = icon",
	),
	yenDefaultsStandard: mirror(
		"macos/Sources/Helpers/Extensions/UserDefaults+Extension.swift",
		13,
		"yenSuite.flatMap(UserDefaults.init(suiteName:)) ?? .standard",
	),
	bashHistfileHome: mirror(
		"src/termio/shell_integration.zig",
		397,
		"if (try homedir.home(global.io(), &environ_map, &home_buf)) |home| {",
	),
	xdgDefaultsFromHome: mirror(
		"src/os/xdg.zig",
		92,
		"if (try homedir.home(io, environ_map, &buf)) |home| {",
	),
	configExpandHome: mirror(
		"src/config/Config.zig",
		4704,
		"return internal_os.expandHome(",
	),
	configXdgFile: mirror(
		"src/config/file_load.zig",
		15,
		"return try internal_os.xdg.config(",
	),
	configXdgLegacy: mirror(
		"src/config/file_load.zig",
		28,
		"return try internal_os.xdg.config(",
	),
	configTemplateWrite: mirror(
		"src/config/Config.zig",
		4368,
		"writeConfigTemplate(app_support_path) catch |err| {",
	),
	sentryXdgCache: mirror(
		"src/crash/sentry.zig",
		202,
		"return try internal_os.xdg.cache(",
	),
	settingsRuntimeBeside: app(
		`${O}/Features/Settings/SettingsController.swift`,
		64,
		"let configDirectory = (configPath as NSString).deletingLastPathComponent",
	),
	settingsInitRemovesRuntime: app(
		`${O}/Features/Settings/SettingsController.swift`,
		981,
		"removeWholeWindowBackgroundRuntimeConfigIfPresent()",
	),
	settingsRuntimeWrite: app(
		`${O}/Features/Settings/SettingsController.swift`,
		2508,
		"func writeWholeWindowBackgroundRuntimeConfig() throws -> String {",
	),
	themeRepairConfigEnv: app(
		`${O}/Features/Settings/ThemeConfigRepair.swift`,
		30,
		'processEnvironment["YEN_CONFIG_PATH"]',
	),
	intentConfigEnv: app(
		`${O}/Features/App Intents/IntentPermission.swift`,
		91,
		'YEN.Config(at: ProcessInfo.processInfo.environment["YEN_CONFIG_PATH"])',
	),
	scratchpadLoad: app(
		`${O}/Features/Scratchpad/ScratchpadController.swift`,
		89,
		"loadPersistedText()",
	),
	scratchpadQuitWrite: app(
		`${O}/Features/Scratchpad/ScratchpadAnchoring.swift`,
		202,
		"flushPendingSave(blocking: true)",
	),
} satisfies Record<string, Proof>;

// ---- Overrides -----------------------------------------------------------

const FIXTURE = "<fixture-home>";
const RELEASE_PLIST_CHANGED =
	"FAIL|run-guard|after|operator root changed: $HOME/Library/Preferences/com.yenchat.yen.plist";
const SUPPORT = `${FIXTURE}/Library/Application Support/com.yenchat.yen`;

const V = {
	bundleId: {
		kind: "bundle-id",
		name: "CFBundleIdentifier",
		value: "com.yenchat.yenverify",
	},
	fixedHome: { kind: "env", name: "CFFIXED_USER_HOME", value: FIXTURE },
	home: { kind: "env", name: "HOME", value: FIXTURE },
	configPath: {
		kind: "env",
		name: "YEN_CONFIG_PATH",
		value: `${SUPPORT}/config.yen`,
	},
	xdgConfig: {
		kind: "env",
		name: "XDG_CONFIG_HOME",
		value: `${FIXTURE}/.config`,
	},
	xdgState: {
		kind: "env",
		name: "XDG_STATE_HOME",
		value: `${FIXTURE}/.local/state`,
	},
	xdgCache: { kind: "env", name: "XDG_CACHE_HOME", value: `${FIXTURE}/.cache` },
	zdotdir: { kind: "env", name: "ZDOTDIR", value: `${FIXTURE}/zdot` },
	zshShell: {
		kind: "fixture",
		name: "shell",
		value:
			"zsh, the account's passwd shell: the fixture config sets no command",
	},
	updateState: {
		kind: "env",
		name: "YEN_UPDATE_STATE_FILE",
		value: `${SUPPORT}/update-seen-version`,
	},
	agentsState: {
		kind: "env",
		name: "YEN_AGENTS_STATE_DIR",
		value: `${FIXTURE}/.config/yen/agents`,
	},
	ideState: {
		kind: "env",
		name: "YEN_IDE_STATE_DIR",
		value: `${FIXTURE}/.config/yen/ide`,
	},
	lspSockets: {
		kind: "env",
		name: "YEN_IDE_LSP_SOCKET_DIR",
		value: `${FIXTURE}/lsp`,
	},
	sessionsDir: {
		kind: "env",
		name: "YEN_SESSIONS_DIR",
		value: `${FIXTURE}/.local/state/yen/zmx`,
	},
	usageReport: {
		kind: "env",
		name: "YEN_TOKEN_USAGE_REPORT",
		value: `${FIXTURE}/.local/state/yen/token-usage.json`,
	},
	claudeBin: {
		kind: "env",
		name: "YEN_CLAUDE_BIN",
		value: `${FIXTURE}/no-claude`,
	},
	windowSaveNever: {
		kind: "config-key",
		name: "window-save-state",
		value: "never",
	},
	autoUpdateOff: { kind: "config-key", name: "auto-update", value: "off" },
	noIncludes: {
		kind: "fixture",
		name: "config-file",
		value: "only paths inside the fixture home",
	},
} satisfies Record<string, Override>;

// ---- Common cells --------------------------------------------------------

const GUEST: Cell = {
	mode: "host",
	how: "A fresh macOS guest is a separate install with its own disk, accounts and system stores, so none of the operator's state is present.",
};

const OWN_HOME: Cell = {
	mode: "host",
	how: "Another account has its own home folder, so this location is a different file there.",
};

const OWN_SERVICE: Cell = {
	mode: "host",
	how: "The store is per account: another account's login session has its own copy.",
};

const LOGIN_RESETS_HOME =
	"The engine starts the shell through /usr/bin/login with the account's passwd entry, and login(1) sets HOME from that entry and keeps CFFIXED_USER_HOME (measured), so a CLI or tool in the fixture shell sees the account's real home unless its own variable moves it, while Foundation code started from that shell still sees the fixture home.";

function host(how: string): Cell {
	return { mode: "host", how };
}

function override(how: string, overrides: Override[], cites: Proof[]): Cell {
	return { mode: "override", how, overrides, cites };
}

function notIsolated(how: string, reason: string, cites: Proof[] = []): Cell {
	return { mode: "not-isolated", how, reason, cites };
}

function unverified(how: string, reason: string, cites: Proof[] = []): Cell {
	return { mode: "unverified", how, reason, cites };
}

function hashRoots(...roots: string[]): HashPlan {
	return { roots, skipped: [] };
}

function hashSkipped(what: string, reason: string): HashPlan {
	return { roots: [], skipped: [{ what, reason }] };
}

const OPERATOR_APP_WRITES =
	"The operator's installed YEN, which runs during any shared-Mac run, writes it at any time, so a digest difference would not show that the run wrote it.";

// ---- Profiles ------------------------------------------------------------

const PREF_SHARED = override(
	"The verify copy carries its own bundle identifier, and UserDefaults follows the running bundle, so the copy reads and writes com.yenchat.yenverify, never the release domain; CFFIXED_USER_HOME does not move preferences.",
	[V.bundleId],
	[C.verifyId, C.verifySetId, C.capturedId, C.capturedPrefsRestored],
);

export const PROFILES: Profile[] = [
	{
		key: "prefs",
		class: "preferences",
		ups: [
			"UPS-prefs.appkit",
			"UPS-prefs.intent-permissions",
			"UPS-prefs.sparkle",
		],
		match: {
			idPrefix: "UPS-pref.",
			identityPrefix: "bundle-id: the running copy's identifier",
		},
		owner: "_docs/16-rebuild.md",
		cells: { vm: GUEST, second_user: OWN_HOME, shared_mac: PREF_SHARED },
		hash: hashRoots("Library/Preferences/com.yenchat.yen.plist"),
		vm_requirement: null,
		notes:
			"The copy's own domain com.yenchat.yenverify changes during a run; the harness exports it before and restores it after, as 04-capture-runtime.ts does.",
	},
	{
		key: "prefs-release-domain",
		class: "preferences",
		ups: ["UPS-prefs.domain", "UPS-pref.CustomYENIcon"],
		owner: "_docs/16-rebuild.md",
		cells: {
			vm: GUEST,
			second_user: OWN_HOME,
			shared_mac: notIsolated(
				"The app's own reads and writes follow the verify copy's identifier, because UserDefaults.yen is the standard domain in a release build, but the Dock tile plug-in opens the release domain com.yenchat.yen by name.",
				"In a guest with each app's verify copy running, and again kept in the Dock, the Dock's tile extension loaded the copy's plug-in, CustomYENIcon went from present to absent, and the write guard failed on the release plist; the only observed write is the removal of the legacy key CustomYENIcon, which the release app's own plug-in removes at every read.",
				[
					C.dockTileReleaseDomain,
					C.dockTileRemovesKey,
					C.yenDefaultsStandard,
					C.verifySetId,
					...guestRuns(
						["facts", "phases", "running", "after", 0],
						RELEASE_PLIST_CHANGED,
					),
					...guestRuns(
						["facts", "phases", "docked", "after", 0],
						RELEASE_PLIST_CHANGED,
					),
					...guestRuns(
						["facts", "phases", "running", "keys", "CustomYENIcon"],
						["present", "absent"],
					),
					...guestRuns(
						["facts", "phases", "docked", "keys", "CustomYENIcon"],
						["present", "absent"],
					),
				],
			),
		},
		hash: hashRoots("Library/Preferences/com.yenchat.yen.plist"),
		vm_requirement: null,
	},
	{
		key: "prefs-release-icon2",
		class: "preferences",
		ups: ["UPS-pref.CustomYENIcon2"],
		owner: "_docs/16-rebuild.md",
		cells: {
			vm: GUEST,
			second_user: OWN_HOME,
			shared_mac: override(
				"Isolation here is of writes. The app writes CustomYENIcon2 only through UserDefaults.yen (AppIconUpdater.update), which is the verify copy's own domain; the Dock tile plug-in reads the release domain's CustomYENIcon2 and never writes it, so the verify copy's Dock tile follows the operator's release icon. Its value was unchanged across both verify phases in both guest runs.",
				[V.bundleId],
				[
					C.appIconUpdaterWrites,
					C.iconWritesNewKey,
					C.yenDefaultsStandard,
					C.dockTileReleaseDomain,
					C.iconReadsNewKey,
					C.verifySetId,
					...guestRuns(["judgment", "icon2"], "isolated"),
				],
			),
		},
		hash: hashRoots("Library/Preferences/com.yenchat.yen.plist"),
		vm_requirement: null,
	},
	{
		key: "prefs-debug-domain",
		class: "preferences",
		ups: ["UPS-prefs.debug-domain"],
		owner: "_docs/16-rebuild.md",
		cells: {
			vm: GUEST,
			second_user: OWN_HOME,
			shared_mac: override(
				"Only a Debug build opens com.yenchat.yen.debug; the release build under test, and the verify copy made from it, open the release domain instead. A native lane's test host is that Debug build, so a lane is not isolated from this domain.",
				[V.bundleId],
				[
					C.dockTileDebugDomain,
					C.dockTileReleaseDomain,
					C.verifySetId,
					C.laneHostDebugId,
					C.laneSharesDebugDomain,
				],
			),
		},
		hash: hashRoots("Library/Preferences/com.yenchat.yen.debug.plist"),
		vm_requirement: null,
		notes:
			"The native test host is the Debug bundle, so on a shared Mac a native lane writes this domain, which the operator's own Debug runs share, and no override isolates it. The capture hashes it, so a concurrent test run fails the capture; the lane tool (`50-native-lanes.ts`) records its own domain's change without failing on it.",
	},
	{
		key: "saved-windows",
		class: "saved-windows",
		ups: ["UPS-restoration.saved-state"],
		owner: "_docs/16-rebuild.md",
		cells: {
			vm: GUEST,
			second_user: OWN_HOME,
			shared_mac: override(
				"macOS keys saved application state by bundle identifier, so the verify copy saves com.yenchat.yenverify.savedState; window-save-state = never in the fixture config stops a restore of an earlier run's windows.",
				[V.bundleId, V.windowSaveNever],
				[C.verifySetId, C.capturedId, C.windowSaveNever],
			),
		},
		hash: hashRoots(
			"Library/Saved Application State/com.yenchat.yen.savedState",
		),
		vm_requirement:
			"A capture of saved windows needs window-save-state left at its default in that run, so it runs in the guest, where no operator windows exist.",
	},
	{
		key: "engine-config",
		class: "configuration",
		ups: [
			"UPS-config.app-support",
			"UPS-config.legacy",
			"UPS-config.runtime-background",
		],
		owner: "_docs/16-rebuild.md",
		cells: {
			vm: GUEST,
			second_user: OWN_HOME,
			shared_mac: override(
				"YEN_CONFIG_PATH makes AppDelegate hand the engine one file, which it loads instead of the default files, and Settings reads and writes the same file; CFFIXED_USER_HOME also moves the Application Support folder the engine and Settings would use, and XDG_CONFIG_HOME moves the legacy XDG file.",
				[V.configPath, V.fixedHome, V.xdgConfig, V.home],
				[
					C.appDelegateConfigPath,
					C.appConfigAt,
					C.configLoadFile,
					C.configLoadDefaults,
					C.settingsConfigEnv,
					C.engineUrlForDirectory,
					C.engineBundleIdJoin,
					C.settingsHome,
					C.xdgConfig,
					C.foundation,
				],
			),
		},
		hash: hashRoots(
			"Library/Application Support/com.yenchat.yen",
			".config/yen",
		),
		vm_requirement: null,
		notes:
			"The bundle identifier does not move this folder: the engine joins the constant build_config.bundle_id (BDF-app.copies-share-release-folder). _docs/05-infrastructure.md records that a theme line in a YEN_CONFIG_PATH file did not change the appearance while the same line under CFFIXED_USER_HOME did, so some reader still takes the default path; a harness sets both.",
	},
	{
		key: "app-support-swift",
		class: "app-support",
		ups: ["UPS-app-support.scratchpad", "UPS-app-support.backgrounds"],
		owner: "_docs/16-rebuild.md",
		cells: {
			vm: GUEST,
			second_user: OWN_HOME,
			shared_mac: override(
				"The Scratchpad and the background image store build the fixed com.yenchat.yen folder from Foundation's home and Application Support APIs, which follow CFFIXED_USER_HOME; YEN_CONFIG_PATH does not move them. The Scratchpad loads scratchpad.txt at setup and writes it again at every quit, so a copy that shares the folder rewrites the text it read at launch over any later edit; the background store writes only when an image is chosen.",
				[V.fixedHome],
				[
					C.scratchpadSupport,
					C.scratchpadLoad,
					C.scratchpadQuitWrite,
					C.backgroundsHome,
					C.foundation,
				],
			),
		},
		hash: hashRoots("Library/Application Support/com.yenchat.yen"),
		vm_requirement: null,
	},
	{
		key: "cli-update-seen",
		class: "cli-state",
		ups: ["UPS-app-support.update-seen"],
		owner: "_docs/16-rebuild.md",
		cells: {
			vm: GUEST,
			second_user: OWN_HOME,
			shared_mac: override(
				`\`yen update\` runs in the fixture shell, where CFFIXED_USER_HOME does not reach $HOME; YEN_UPDATE_STATE_FILE names its file. ${LOGIN_RESETS_HOME}`,
				[V.updateState],
				[
					C.cliUpdateState,
					C.loginBinary,
					C.loginProbe,
					C.capturedEnvReachesShell,
				],
			),
		},
		hash: hashRoots("Library/Application Support/com.yenchat.yen"),
		vm_requirement: null,
	},
	{
		key: "wallpaper",
		class: "app-support",
		ups: ["UPS-app-support.wallpaper-media", "UPS-app-support.wallpaper-ytdlp"],
		owner: "_docs/16-rebuild.md",
		cells: {
			vm: GUEST,
			second_user: OWN_HOME,
			shared_mac: override(
				"The wallpaper folder is the running bundle's identifier under Foundation's Application Support folder, so the verify copy uses its own name, and CFFIXED_USER_HOME moves the parent.",
				[V.bundleId, V.fixedHome],
				[C.wallpaperRoot, C.verifySetId, C.foundation],
			),
		},
		hash: hashRoots("Library/Application Support/com.yenchat.yen"),
		vm_requirement: null,
	},
	{
		key: "caches",
		class: "caches",
		ups: ["UPS-cache.app", "UPS-cache.token-index", "UPS-browser.webkit"],
		owner: "_docs/16-rebuild.md",
		cells: {
			vm: GUEST,
			second_user: OWN_HOME,
			shared_mac: override(
				"The engine's cache folder and the token index come from Foundation's Caches folder, which follows CFFIXED_USER_HOME; the token index and WebKit name the running bundle's identifier, and the browser preview keeps no website data.",
				[V.fixedHome, V.bundleId],
				[
					C.engineUrlForDirectory,
					C.tokenCache,
					C.tokenCacheBundle,
					C.webkitNonPersistent,
					C.foundation,
				],
			),
		},
		hash: hashSkipped(
			"Library/Caches/com.yenchat.yen, Library/WebKit/com.yenchat.yen and Library/HTTPStorages/com.yenchat.yen",
			OPERATOR_APP_WRITES,
		),
		vm_requirement: null,
	},
	{
		key: "xdg-config",
		class: "configuration",
		ups: ["UPS-config.xdg", "UPS-config.themes", "UPS-config.custom-icon"],
		owner: "_docs/16-rebuild.md",
		cells: {
			vm: GUEST,
			second_user: OWN_HOME,
			shared_mac: override(
				"The engine resolves the XDG config folder from XDG_CONFIG_HOME, else HOME, of the app process; Settings' theme catalog and the custom icon default use Foundation's home, which follows CFFIXED_USER_HOME. The app's HOME is the account's unless the harness sets it, so both variables are needed.",
				[V.xdgConfig, V.fixedHome, V.home],
				[
					C.xdgConfig,
					C.homeEnv,
					C.themesXdg,
					C.themeCatalogHome,
					C.customIconTilde,
					C.foundation,
				],
			),
		},
		hash: hashRoots(".config/yen"),
		vm_requirement: null,
	},
	{
		key: "config-includes",
		class: "configuration",
		ups: ["UPS-config.includes"],
		owner: "_docs/16-rebuild.md",
		cells: {
			vm: GUEST,
			second_user: override(
				"The plan guard refuses a fixture config whose config-file line resolves outside the fixture home (rule plan.config-include); the guest runs saw it refuse /Users/Shared/yen-iso-include, which the engine would have read.",
				[V.noIncludes],
				[C.configRecursive, ...guestRuns(["judgment", "includes"], "refused")],
			),
			shared_mac: override(
				"The engine loads the files a config-file line names after the main file; the fixture config names only files inside the fixture home.",
				[V.noIncludes],
				[C.configRecursive],
			),
		},
		hash: hashSkipped(
			"files a config-file line names",
			"An include can name any file; the fixture names none outside itself, so there is no operator path to hash.",
		),
		vm_requirement: null,
	},
	{
		key: "crash",
		class: "crash-records",
		ups: ["UPS-state.crash"],
		owner: "_docs/16-rebuild.md",
		cells: {
			vm: GUEST,
			second_user: OWN_HOME,
			shared_mac: override(
				"The engine resolves the crash folder from XDG_STATE_HOME, else HOME, of the app process.",
				[V.xdgState, V.home],
				[C.crashXdg, C.xdgState, C.homeEnv],
			),
		},
		hash: hashRoots(".local/state/yen/crash"),
		vm_requirement: null,
	},
	{
		key: "ssh-cache",
		class: "ssh-configuration",
		ups: ["UPS-cache.ssh-terminfo"],
		owner: "_docs/16-rebuild.md",
		cells: {
			vm: GUEST,
			second_user: OWN_HOME,
			shared_mac: override(
				"The terminfo install cache resolves from XDG_STATE_HOME, else HOME; the variable reaches the fixture shell, where the ssh wrapper runs the cache action.",
				[V.xdgState, V.home],
				[C.sshCacheXdg, C.xdgState, C.capturedEnvReachesShell],
			),
		},
		hash: hashRoots(".local/state/yen/ssh_cache"),
		vm_requirement: null,
	},
	{
		key: "sentry",
		class: "crash-records",
		ups: ["UPS-cache.sentry"],
		owner: "_docs/16-rebuild.md",
		cells: {
			vm: GUEST,
			second_user: OWN_HOME,
			shared_mac: override(
				"Sentry uses XDG_CACHE_HOME when set, else the engine's Caches folder, which follows CFFIXED_USER_HOME.",
				[V.xdgCache, V.fixedHome, V.home],
				[C.sentryXdg, C.engineUrlForDirectory, C.foundation],
			),
		},
		hash: hashSkipped(
			"Library/Caches/com.yenchat.yen/sentry",
			OPERATOR_APP_WRITES,
		),
		vm_requirement: null,
	},
	{
		key: "claude-limits",
		class: "token-stores",
		ups: ["UPS-state.claude-limits"],
		owner: "_docs/16-rebuild.md",
		cells: {
			vm: GUEST,
			second_user: OWN_HOME,
			shared_mac: override(
				"The app reads the capture under Foundation's home, which follows CFFIXED_USER_HOME.",
				[V.fixedHome],
				[C.desktopExtrasHome, C.foundation],
			),
		},
		hash: hashSkipped(
			".local/state/yen/claude-limits.json",
			"The operator's Claude Code statusline rewrites it on every statusline run, so a digest difference would not show that the run wrote it.",
		),
		vm_requirement: null,
	},
	{
		key: "token-usage-report",
		class: "token-stores",
		ups: ["UPS-state.token-usage-report"],
		owner: "_docs/16-rebuild.md",
		cells: {
			vm: GUEST,
			second_user: OWN_HOME,
			shared_mac: override(
				"`yen usage` writes the report under $HOME unless YEN_TOKEN_USAGE_REPORT names it, and the app's $HOME is the account's.",
				[V.usageReport],
				[C.cliUsageReport],
			),
		},
		hash: hashSkipped(".local/state/yen/token-usage.json", OPERATOR_APP_WRITES),
		vm_requirement: null,
	},
	{
		key: "provider-logs",
		class: "token-stores",
		ups: ["UPS-external.ai-tool-logs", "UPS-external.claude-binary"],
		owner: "_docs/16-rebuild.md",
		cells: {
			vm: host(
				"A fresh guest holds no provider logs and no Claude Code install unless the fixture puts them there.",
			),
			second_user: OWN_HOME,
			shared_mac: override(
				"The token readers take Foundation's home, which follows CFFIXED_USER_HOME; the Claude Code runner also tries two machine-wide paths, so YEN_CLAUDE_BIN must name a missing file, which makes the runner find nothing.",
				[V.fixedHome, V.claudeBin],
				[
					C.tokenHome,
					C.claudeBinMachinePaths,
					C.claudeBinKey,
					C.claudeBinOverride,
					C.foundation,
				],
			),
		},
		hash: hashSkipped(
			"$HOME/.claude, $HOME/.codex, $HOME/.grok, $HOME/.local/share/opencode",
			"Claude Code, Codex and the other tools write these at any time, and a read leaves no digest change; ISO-rule.no-real-provider-logs checks reads instead.",
		),
		vm_requirement: null,
	},
	{
		key: "claude-statusline",
		class: "token-stores",
		ups: ["UPS-home.claude-statusline-block"],
		owner: "_docs/16-rebuild.md",
		cells: {
			vm: GUEST,
			second_user: OWN_HOME,
			shared_mac: override(
				"Settings finds the statusline script through .claude/settings.json under Foundation's home, which follows CFFIXED_USER_HOME.",
				[V.fixedHome],
				[C.desktopExtrasHome, C.statuslineSettings, C.foundation],
			),
		},
		hash: hashSkipped(
			"the script statusLine.command names",
			"Its path is in the operator's Claude Code settings, which the harness does not read.",
		),
		vm_requirement: null,
	},
	{
		key: "sessions",
		class: "session-sockets",
		ups: [
			"UPS-session.binaries",
			"UPS-session.logs",
			"UPS-session.records",
			"UPS-session.socket-dir",
		],
		owner: "_docs/16-rebuild.md",
		cells: {
			vm: GUEST,
			second_user: OWN_HOME,
			shared_mac: override(
				`The app's session folder comes from NSHomeDirectory, which follows CFFIXED_USER_HOME; \`yen sessions\` in the fixture shell uses $HOME unless YEN_SESSIONS_DIR names the folder. ${LOGIN_RESETS_HOME}`,
				[V.fixedHome, V.sessionsDir],
				[
					C.sessionsHome,
					C.cliSessionsDir,
					C.loginBinary,
					C.loginProbe,
					C.foundation,
				],
			),
		},
		hash: hashRoots(".local/state/yen/zmx"),
		vm_requirement:
			"The fixture home path stays short: a socket path over 103 bytes keeps a pane ephemeral.",
	},
	{
		key: "cli-home",
		class: "cli-state",
		ups: ["UPS-home.agents", "UPS-home.ide-records", "UPS-home.ide-trust"],
		owner: "_docs/16-rebuild.md",
		cells: {
			vm: GUEST,
			second_user: OWN_HOME,
			shared_mac: override(
				`The CLI and the command palette read YEN_AGENTS_STATE_DIR and YEN_IDE_STATE_DIR before $HOME. ${LOGIN_RESETS_HOME}`,
				[V.agentsState, V.ideState],
				[
					C.cliAgentsState,
					C.cliIdeState,
					C.paletteIdeState,
					C.loginBinary,
					C.loginProbe,
				],
			),
		},
		hash: hashRoots(".config/yen"),
		vm_requirement: null,
	},
	{
		key: "file-browser",
		class: "external-tools",
		ups: ["UPS-external.file-browser"],
		owner: "_docs/16-rebuild.md",
		cells: {
			vm: GUEST,
			second_user: OWN_HOME,
			shared_mac: notIsolated(
				"Yazi, lazygit and btop run in the fixture shell and keep their state where upstream puts it.",
				`No YEN override moves their state. ${LOGIN_RESETS_HOME}`,
				[C.loginPasswd, C.loginBinary, C.loginProbe],
			),
		},
		hash: hashSkipped(
			"$HOME/.local/state/yazi and the other tools' state",
			"The operator's own use of these tools writes it at any time.",
		),
		vm_requirement: null,
	},
	{
		key: "ssh-config",
		class: "ssh-configuration",
		ups: ["UPS-external.ssh-config"],
		owner: "_docs/16-rebuild.md",
		cells: {
			vm: GUEST,
			second_user: OWN_HOME,
			shared_mac: notIsolated(
				"Remote attach runs the system ssh, which finds ~/.ssh through the account's passwd entry, not HOME.",
				"YEN_SSH_BIN can name another client, but no fixture client exists, so the operator's ssh config, known_hosts and keys are reachable.",
				[C.sshBin],
			),
		},
		hash: {
			roots: [".ssh/config"],
			skipped: [
				{
					what: ".ssh/known_hosts",
					reason:
						"The operator's own ssh sessions append to it during any run.",
				},
			],
		},
		vm_requirement: null,
	},
	{
		key: "remote-terminfo",
		class: "ssh-configuration",
		ups: ["UPS-home.remote-terminfo"],
		owner: "_docs/16-rebuild.md",
		cells: {
			vm: notIsolated(
				"The terminfo entry is written on the remote Mac.",
				"No local host choice isolates another machine; a remote-attach run needs a disposable remote as well.",
			),
			second_user: notIsolated(
				"The terminfo entry is written on the remote Mac.",
				"No local host choice isolates another machine; a remote-attach run needs a disposable remote as well.",
			),
			shared_mac: notIsolated(
				"The terminfo entry is written on the remote Mac.",
				"No local host choice isolates another machine; a remote-attach run needs a disposable remote as well.",
			),
		},
		hash: hashSkipped(
			"$HOME/.terminfo on the remote",
			"It is on another machine.",
		),
		vm_requirement:
			"A remote-attach capture needs a second disposable guest as the remote.",
	},
	{
		key: "shell-startup",
		class: "shell-startup",
		ups: ["UPS-home.shell-startup"],
		owner: "_docs/16-rebuild.md",
		cells: {
			vm: GUEST,
			second_user: OWN_HOME,
			shared_mac: {
				...override(
					"zsh reads its startup files from ZDOTDIR, which reaches the shell and which YEN's integration restores after injection; the Phase 1 capture ran its probe from a fixture ZDOTDIR under zsh. The fixture config sets no command, so the engine runs the account's passwd shell; the fixture is isolated only while that shell is zsh, and the command config key is the line that would force it.",
					[V.zdotdir, V.zshShell],
					[
						C.zshRestoresZdotdir,
						C.capturedZdotdirProbe,
						C.capturedZsh,
						C.fixtureConfigNoCommand,
						C.engineShellFromPasswd,
					],
				),
				unredirected:
					"bash startup files (.bash_profile, .bash_login, .profile, .bashrc): login -flp resets HOME to the passwd home, so no variable moves them.",
			},
		},
		hash: hashRoots(
			".bash_login",
			".bash_profile",
			".bashrc",
			".profile",
			".zlogin",
			".zprofile",
			".zshenv",
			".zshrc",
		),
		vm_requirement: null,
		notes: `A bash fixture is not isolated on a shared Mac: ${LOGIN_RESETS_HOME}`,
	},
	{
		key: "keychain",
		class: "keychain",
		ups: ["UPS-keychain.cursor-plan"],
		owner: "_docs/16-rebuild.md",
		cells: {
			vm: GUEST,
			second_user: OWN_SERVICE,
			shared_mac: notIsolated(
				"The service name follows the bundle identifier, so the verify copy never reads the release item.",
				"A saved key still goes into the operator's login keychain, which the harness must not touch and cannot hash.",
				[C.keychainService],
			),
		},
		hash: hashSkipped(
			"the login keychain",
			"The harness must not read the operator's keychain.",
		),
		vm_requirement: null,
	},
	{
		key: "install-location",
		class: "app-lookups",
		ups: ["UPS-home.install-location"],
		owner: "_docs/16-rebuild.md",
		cells: {
			vm: host(
				"The guest's /Applications holds only the copies the run installs.",
			),
			second_user: notIsolated(
				"Every account shares /Applications.",
				"An in-place update of 1.313 replaces the bundle in /Applications, and the CLI outside a bundle falls back to /Applications/YEN.app and a Spotlight search for com.yenchat.yen.",
				[C.cliApplications, C.cliSpotlight, C.cliUpdateApplications],
			),
			shared_mac: notIsolated(
				"The operator's installed YEN is /Applications/YEN.app.",
				"An in-place update of 1.313 replaces the bundle in /Applications, and the CLI outside a bundle falls back to /Applications/YEN.app and a Spotlight search for com.yenchat.yen; inside a bundle it resolves its own resources first.",
				[
					C.cliOwnBundle,
					C.cliApplications,
					C.cliSpotlight,
					C.cliUpdateOwnBundle,
					C.cliUpdateApplications,
				],
			),
		},
		hash: hashSkipped(
			"/Applications/YEN.app",
			"It is outside the home folder and is the operator's running app.",
		),
		vm_requirement:
			"The guest has no YEN installed before the run, and a host folder is never mounted at its /Applications.",
	},
	{
		key: "system-settings",
		class: "system-settings",
		ups: [
			"UPS-prefs.system-dock-trackpad",
			"UPS-prefs.system-hotkeys",
			"UPS-prefs.system-screencapture",
		],
		owner: "_docs/16-rebuild.md",
		cells: {
			vm: GUEST,
			second_user: OWN_SERVICE,
			shared_mac: notIsolated(
				"The app reads the operator's own Dock, trackpad, hot-key and screenshot settings.",
				"The reads write nothing, but a result that depends on them differs between the operator's account and a fixture; a screenshot action writes where the operator's setting says.",
			),
		},
		hash: hashSkipped(
			"com.apple.dock, the global domain, com.apple.symbolichotkeys and com.apple.screencapture",
			"macOS rewrites these domains itself.",
		),
		vm_requirement: null,
	},
	{
		key: "grants",
		class: "privacy-grants",
		ups: ["UPS-system.grants"],
		owner: "_docs/16-rebuild.md",
		cells: {
			vm: host(
				"The guest has its own privacy and login-item databases; the operator gives each grant in the guest's own System Settings.",
			),
			second_user: unverified(
				"Microphone and speech recognition are asked per account; accessibility and the login item are recorded by the system.",
				"The plan says a second account does not isolate system-scope grants; no run here observed which records another account shares.",
				[C.accessibility, C.loginItem],
			),
			shared_mac: notIsolated(
				"The verify copy's identifier gives it records separate from the release's.",
				"Each prompt and grant still writes the operator's privacy and Background Task Management databases, which the harness cannot hash, and a person must answer each prompt.",
				[C.accessibility, C.speech, C.microphone, C.loginItem, C.verifySetId],
			),
		},
		hash: hashSkipped(
			"the privacy and Background Task Management databases",
			"They are system databases the harness cannot read.",
		),
		vm_requirement:
			"The guest shows its own System Settings to the operator so each grant can be given there.",
	},
	{
		key: "notifications",
		class: "notifications",
		ups: ["UPS-system.delivered-notifications"],
		owner: "_docs/16-rebuild.md",
		cells: {
			vm: GUEST,
			second_user: OWN_SERVICE,
			shared_mac: override(
				"Notification Center keys delivered notifications by bundle identifier, so the verify copy's entries are its own; its banners still appear on the operator's screen.",
				[V.bundleId],
				[C.notificationCenter, C.verifySetId],
			),
		},
		hash: hashSkipped(
			"Notification Center's store",
			"It is a system store the harness cannot read.",
		),
		vm_requirement: null,
		notes:
			"A copy delivers under com.yenchat.yenverify, while the upgrade reads entries the release identifier delivered; only a guest running the release identity captures the real form.",
	},
	{
		key: "clipboard-images",
		class: "temporary-files",
		ups: ["UPS-temp.clipboard-images"],
		owner: "_docs/16-rebuild.md",
		cells: {
			vm: GUEST,
			second_user: host("Each account has its own per-user temporary folder."),
			shared_mac: notIsolated(
				"Pasted images go to com.yenchat.yen.clipboard-images in Foundation's temporary folder.",
				"Foundation's temporary folder ignores TMPDIR and CFFIXED_USER_HOME, so the copy uses the operator's per-user folder and the same fixed name the installed app uses.",
				[C.clipboardImageDir, C.clipboardImageTemp, C.foundation],
			),
		},
		hash: hashSkipped(
			"<per-user temporary folder>/com.yenchat.yen.clipboard-images",
			"It is outside the home folder, and the operator's installed YEN writes it.",
		),
		vm_requirement: null,
	},
	{
		key: "class.clipboard",
		class: "clipboard",
		ups: [],
		owner: "_docs/16-rebuild.md",
		cells: {
			vm: {
				...host(
					"The guest's pasteboard is its own while clipboard sharing with the host is off.",
				),
				cites: guestRuns(["judgment", "clipboard"], "own"),
			},
			second_user: unverified(
				"The general pasteboard belongs to a login session.",
				"Whether two accounts' sessions share it was not observed.",
			),
			shared_mac: notIsolated(
				"The app reads and writes the general pasteboard.",
				"The general pasteboard is the operator's clipboard, so a copy or paste in the run reads or replaces it.",
				[C.clipboardWrite, C.clipboardRead],
			),
		},
		hash: hashSkipped("the general pasteboard", "It is not a file."),
		vm_requirement: "Clipboard sharing between the guest and the host is off.",
	},
	{
		key: "class.fixed-tmp",
		class: "fixed-paths",
		ups: [],
		owner: "_docs/16-rebuild.md",
		cells: {
			vm: GUEST,
			second_user: host(
				"Each product /tmp path is random (mktemp) or carries the user ID, so another account gets other names; the one fixed name belongs to a memory benchmark that runs only when YEN_MEMORY_FIXES_BENCHMARK is set.",
			),
			shared_mac: override(
				"`yen ide` keeps its language-server sockets in /tmp/yen-lsp-<uid>, the same folder the operator's own `yen ide` uses, unless YEN_IDE_LSP_SOCKET_DIR names another.",
				[V.lspSockets],
				[C.cliLspSockets, C.cliWebTmp, C.benchmarkKey, C.benchmarkTmp],
			),
		},
		hash: hashSkipped(
			"/tmp/yen-lsp-<uid>",
			"It holds the operator's live sockets, outside the home folder.",
		),
		vm_requirement: null,
		notes:
			"The fixture home itself sits under /tmp so its socket paths stay short; each run gets a new random name.",
	},
	{
		key: "class.update-feed",
		class: "update-feed",
		ups: [],
		owner: "_docs/16-rebuild.md",
		cells: {
			vm: override(
				"The feed URL is fixed in the app, so the guest reaches the public feed whenever it has network; auto-update = off stops automatic checks.",
				[V.autoUpdateOff],
				[C.feedUrl, C.autoUpdateConfig],
			),
			second_user: override(
				"The feed URL is fixed in the app; auto-update = off stops automatic checks, and the verify copy refuses to install an update.",
				[V.autoUpdateOff, V.bundleId],
				[C.feedUrl, C.autoUpdateConfig, C.verifyRefusesInstall],
			),
			shared_mac: override(
				"The feed URL is fixed in the app; auto-update = off stops automatic checks, and the verify copy refuses to install an update.",
				[V.autoUpdateOff, V.bundleId],
				[C.feedUrl, C.autoUpdateConfig, C.verifyRefusesInstall],
			),
		},
		hash: hashSkipped(
			"https://yen.chat/stable/appcast.xml",
			"It is a public URL.",
		),
		vm_requirement:
			"An update test serves its own feed, which needs the guest's name resolution and trust store to point the fixed feed host at it.",
	},
	{
		key: "class.launch-services",
		class: "launch-services",
		ups: [],
		owner: "_docs/16-rebuild.md",
		cells: {
			vm: GUEST,
			second_user: OWN_SERVICE,
			shared_mac: notIsolated(
				"Launching a copy registers it in the operator's Launch Services database.",
				"Spotlight and `tell application id` then find the copy beside the installed app, and the CLI's Spotlight fallback can pick either.",
				[C.cliSpotlight],
			),
		},
		hash: hashSkipped(
			"the Launch Services database",
			"It is a system database the harness cannot read.",
		),
		vm_requirement: null,
	},
];

export interface Access {
	key: string;
	what: string;
	access: "delete" | "read" | "write";
	when: string;
	/** Whether YEN_CONFIG_PATH alone moves it. */
	yen_config_path_covers: boolean;
	/** The variables that move it on a shared Mac; empty when none does. */
	redirected_by: string[];
	cites: Proof[];
}

/**
 * Each read and write of the fixed Application Support/com.yenchat.yen folder
 * and of the engine's HOME and XDG paths, with what redirects it. The
 * generator re-checks every citation and fails when an entry names a variable
 * the shared-Mac harness does not set.
 */
export const ACCESSES: Access[] = [
	{
		key: "engine-config-load",
		what: "The engine's configuration: one file when YEN_CONFIG_PATH is set, else the default files",
		access: "read",
		when: "launch and every reload",
		yen_config_path_covers: true,
		redirected_by: ["YEN_CONFIG_PATH"],
		cites: [
			C.appDelegateConfigPath,
			C.appConfigAt,
			C.configLoadFile,
			C.configLoadDefaults,
		],
	},
	{
		key: "engine-default-app-support",
		what: "Application Support/com.yenchat.yen/config.yen and the legacy config, read only without YEN_CONFIG_PATH",
		access: "read",
		when: "launch and every reload without YEN_CONFIG_PATH",
		yen_config_path_covers: true,
		redirected_by: ["YEN_CONFIG_PATH", "CFFIXED_USER_HOME"],
		cites: [
			C.configLoadDefaults,
			C.engineUrlForDirectory,
			C.engineBundleIdJoin,
			C.foundation,
		],
	},
	{
		key: "engine-default-xdg",
		what: "$XDG_CONFIG_HOME/yen/config.yen and the legacy $XDG_CONFIG_HOME/yen/config, XDG_CONFIG_HOME defaulting to $HOME/.config",
		access: "read",
		when: "launch and every reload without YEN_CONFIG_PATH",
		yen_config_path_covers: true,
		redirected_by: ["YEN_CONFIG_PATH", "XDG_CONFIG_HOME", "HOME"],
		cites: [
			C.configLoadDefaults,
			C.configXdgFile,
			C.configXdgLegacy,
			C.xdgConfig,
			C.xdgDefaultsFromHome,
			C.homeEnv,
		],
	},
	{
		key: "engine-config-template",
		what: "A template config.yen in Application Support/com.yenchat.yen when no default file exists",
		access: "write",
		when: "launch without YEN_CONFIG_PATH and with no config file",
		yen_config_path_covers: true,
		redirected_by: ["YEN_CONFIG_PATH", "CFFIXED_USER_HOME"],
		cites: [
			C.configLoadDefaults,
			C.configTemplateWrite,
			C.engineUrlForDirectory,
		],
	},
	{
		key: "engine-themes",
		what: "User themes under $XDG_CONFIG_HOME/yen/themes",
		access: "read",
		when: "a theme line is resolved",
		yen_config_path_covers: false,
		redirected_by: ["XDG_CONFIG_HOME", "HOME"],
		cites: [C.themesXdg, C.xdgConfig, C.xdgDefaultsFromHome],
	},
	{
		key: "engine-tilde-paths",
		what: "Any ~/ path in a config value, such as a background image",
		access: "read",
		when: "a config value starting with ~/ is used",
		yen_config_path_covers: false,
		redirected_by: ["HOME"],
		cites: [C.configExpandHome, C.homeEnv],
	},
	{
		key: "engine-crash-records",
		what: "$XDG_STATE_HOME/yen/crash, XDG_STATE_HOME defaulting to $HOME/.local/state",
		access: "write",
		when: "the engine crashes",
		yen_config_path_covers: false,
		redirected_by: ["XDG_STATE_HOME", "HOME"],
		cites: [C.crashXdg, C.xdgState, C.xdgDefaultsFromHome],
	},
	{
		key: "engine-ssh-cache",
		what: "$XDG_STATE_HOME/yen/ssh_cache",
		access: "write",
		when: "the ssh wrapper installs terminfo on a host",
		yen_config_path_covers: false,
		redirected_by: ["XDG_STATE_HOME", "HOME"],
		cites: [C.sshCacheXdg, C.xdgState, C.xdgDefaultsFromHome],
	},
	{
		key: "engine-sentry",
		what: "Sentry's cache: $XDG_CACHE_HOME when set, else Caches/com.yenchat.yen",
		access: "write",
		when: "crash reporting starts",
		yen_config_path_covers: false,
		redirected_by: ["XDG_CACHE_HOME", "CFFIXED_USER_HOME"],
		cites: [C.sentryXdg, C.sentryXdgCache, C.engineUrlForDirectory],
	},
	{
		key: "engine-bash-history",
		what: "HISTFILE=$HOME/.bash_history for a bash shell",
		access: "write",
		when: "a bash shell starts and later writes history",
		yen_config_path_covers: false,
		redirected_by: ["HOME"],
		cites: [C.bashHistfileHome, C.homeEnv],
	},
	{
		key: "settings-config",
		what: "Settings' config.yen",
		access: "write",
		when: "a setting changes",
		yen_config_path_covers: true,
		redirected_by: ["YEN_CONFIG_PATH", "CFFIXED_USER_HOME"],
		cites: [C.settingsConfigEnv, C.settingsHome],
	},
	{
		key: "settings-runtime-delete",
		what: ".yen-whole-window-background-runtime.yen beside Settings' config file",
		access: "delete",
		when: "Settings' shared controller starts",
		yen_config_path_covers: true,
		redirected_by: ["YEN_CONFIG_PATH", "CFFIXED_USER_HOME"],
		cites: [
			C.settingsInitRemovesRuntime,
			C.settingsRuntimeBeside,
			C.settingsConfigEnv,
			C.settingsHome,
		],
	},
	{
		key: "settings-runtime-write",
		what: ".yen-whole-window-background-runtime.yen beside Settings' config file",
		access: "write",
		when: "the config has a whole-window background image",
		yen_config_path_covers: true,
		redirected_by: ["YEN_CONFIG_PATH", "CFFIXED_USER_HOME"],
		cites: [
			C.settingsRuntimeWrite,
			C.settingsRuntimeBeside,
			C.settingsConfigEnv,
		],
	},
	{
		key: "theme-repair-and-intents",
		what: "The config the theme repair and the App Intents permission check read",
		access: "read",
		when: "a theme repair or an intent runs",
		yen_config_path_covers: true,
		redirected_by: ["YEN_CONFIG_PATH"],
		cites: [C.themeRepairConfigEnv, C.intentConfigEnv],
	},
	{
		key: "scratchpad",
		what: "Application Support/com.yenchat.yen/scratchpad.txt",
		access: "write",
		when: "loaded at setup and written at every quit",
		yen_config_path_covers: false,
		redirected_by: ["CFFIXED_USER_HOME"],
		cites: [
			C.scratchpadSupport,
			C.scratchpadLoad,
			C.scratchpadQuitWrite,
			C.foundation,
		],
	},
	{
		key: "backgrounds",
		what: "Application Support/com.yenchat.yen/backgrounds/",
		access: "write",
		when: "an image is chosen in Settings",
		yen_config_path_covers: false,
		redirected_by: ["CFFIXED_USER_HOME"],
		cites: [C.backgroundsHome, C.foundation],
	},
	{
		key: "update-seen",
		what: "Application Support/com.yenchat.yen/update-seen-version",
		access: "write",
		when: "yen update reports a version",
		yen_config_path_covers: false,
		redirected_by: ["YEN_UPDATE_STATE_FILE"],
		cites: [C.cliUpdateState, C.loginBinary, C.loginProbe],
	},
	{
		key: "wallpaper",
		what: "Application Support/<bundle-id>/MovingWallpaper",
		access: "write",
		when: "the Moving Wallpaper stores media",
		yen_config_path_covers: false,
		redirected_by: ["CFFIXED_USER_HOME"],
		cites: [C.wallpaperRoot, C.foundation],
	},
];

/** What every guest must provide before any row's `vm` cell holds; the per-row needs are each row's `vm_requirement`. */
export const GUEST_BASELINE = [
	"The guest is a fresh install of the supported macOS with no YEN, no Apple account and no saved state from an earlier run.",
	"No host folder is mounted at or under the guest's home, /tmp or /Applications.",
	"The guest is reset to its fresh state after each capture, so no run starts from another run's state.",
	"Each app identity runs from its own copy inside the guest, and the harness addresses it by path and PID.",
];

// ---- Harness rules -------------------------------------------------------

export const RULES: Rule[] = [
	{
		key: "target-bundle-pid",
		owner: "_docs/16-rebuild.md",
		fixture:
			"A run of one app identity with automation: Apple Events, accessibility actions and quit requests.",
		expected:
			"Every automation step names the copy's bundle path and the PID the harness launched, and the harness refuses a step addressed by name or bundle identifier alone.",
		negative_control:
			"Aim a step at a decoy bundle and a decoy PID the harness did not launch; the run fails before the step is sent.",
		remains:
			"The guards are proven on stub processes only: no real app has received the guarded path tell or the JXA quit by pid.",
	},
	{
		key: "single-pty-writer",
		owner: "_docs/16-rebuild.md",
		fixture:
			"A comparison that drives the reference and the candidate on the same input.",
		expected:
			"Each backend owns its own PTY; no PTY ever has writers from both backends.",
		negative_control:
			"Attach the second backend as a writer to the first backend's PTY; the harness refuses and the run fails.",
		remains:
			"The plan guard refuses a plan that declares a shared PTY, session socket or session folder; a writer the plan does not declare is not observed during the run.",
	},
	{
		key: "no-real-provider-logs",
		owner: "_docs/16-rebuild.md",
		fixture:
			"A comparison with the token menu on, a fixture home holding canary provider logs, and the overrides of ISO-external.ai-tool-logs.",
		expected:
			"The app counts only the fixture's canary logs, and no process of the run opens a provider log outside the fixture.",
		negative_control:
			"Place a canary log with a unique token outside the fixture; the run fails if any count or output of the run contains that token.",
		remains:
			"The plan guard refuses provider and token-reader paths that resolve into the operator's home; a read of a provider log cannot be seen, so the canary-log check of a real run is still to do.",
	},
	{
		key: "control-fixture",
		owner: "_docs/16-rebuild.md",
		fixture:
			"An untouched control copy of the fixture home, hashed before and after each run.",
		expected: "The control copy hashes the same after every run.",
		negative_control:
			"Write one byte into the control copy during a run; the comparison fails and names the file.",
	},
	{
		key: "operator-state-hash",
		owner: "_docs/16-rebuild.md",
		fixture:
			"A shared-Mac run with the hash list of rebuild/isolation/state-isolation.json, which operator-state.ts hashes before and after the run.",
		expected:
			"Every listed path hashes the same after the run, and the record names each path it hashed.",
		negative_control:
			"Write one byte to a canary file under a hashed root but outside the fixture; the comparison fails and names the canary.",
		remains:
			"On a shared Mac the operator's own YEN writes its zmx folder and preference file while the operator works; the quiet window lowers the chance, but a difference cannot be attributed to the run or to the operator.",
	},
	{
		key: "processes-sockets",
		owner: "_docs/16-rebuild.md",
		fixture: "Any run that launched an app copy or a session.",
		expected:
			"After the run no process the run started is alive, and no socket remains in the fixture, in /tmp/yen-lsp-<uid> or in the session folder.",
		negative_control:
			"Leave one child process and one listening socket behind; the post-run inspection fails and names both.",
	},
	{
		key: "clean-launch-environment",
		owner: "_docs/16-rebuild.md",
		fixture:
			"A launch from an empty environment with only the variables the isolation record lists.",
		expected:
			"The fixture shell sees no variable the harness did not pass, and no credential-shaped name.",
		negative_control:
			"Set a canary variable in the harness only; the run fails if the fixture shell sees it.",
		notes:
			"04-capture-runtime.ts already runs this check with YEN_P1_HARNESS_CANARY.",
		remains:
			"The plan guard checks the declared environment; the fixture shell's view of it is checked only inside a real 04-capture-runtime.ts run.",
	},
];
