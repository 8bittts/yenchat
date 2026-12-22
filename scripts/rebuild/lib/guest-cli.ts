// The plan and the guest side of the config and CLI parity run
// (`_docs/16-rebuild.md` → Config and CLI parity in the guest). One clone
// holds the pinned 1.313 release and the candidate; each runs the same fixed
// command list, the same config fixtures and the same preference seed. Each
// function returns a script that runs inside the guest through
// `limactl shell ... /bin/sh -s` and prints `key=value` step markers.
//
// The plan is data: the commands of the app executable and of the bundled
// shell CLI, the commands left out and why, the config fixtures with the fact
// each one comes from, and the preference seed. Its digest is in the record,
// so a record of another plan is refused.

import { createHash } from "node:crypto";
import { canonicalJson } from "../../lib/rebuild-data";
import { APP_PATH, RUN_DIR } from "./guest-run";

export const CLI_KIND = "guest-cli";
export const CLI_DIR = `${RUN_DIR}/cli`;
export const FIXTURE_DIR = `${CLI_DIR}/fx`;
export const APP_EXE = `${APP_PATH}/Contents/MacOS/yen`;
export const BUNDLED_CLI = `${APP_PATH}/Contents/Resources/bin/yen`;
export const APPS = ["release", "candidate"] as const;
export type App = (typeof APPS)[number];

/** The longest one command may run before SIGALRM ends it. */
export const COMMAND_LIMIT_SECONDS = 30;
/** How long a launched app must stay alive with a fixture. */
export const LAUNCH_ALIVE_SECONDS = 20;
/** The longest a launch may take to show a pid. */
export const LAUNCH_PID_SECONDS = 30;

/** The environment every command runs with (`env -i`); HOME and TMPDIR are per app. */
/** The process the developer-tool shims start when the Command Line Tools are not installed. */
const INSTALLER = "Install Command Line Developer Tools";

export const COMMAND_ENV: Record<string, string> = {
	LANG: "en_US.UTF-8",
	PATH: "/usr/bin:/bin:/usr/sbin:/sbin",
	TERM: "dumb",
};

export interface CommandSpec {
	id: string;
	/** `app` is `Contents/MacOS/yen`, `cli` is `Contents/Resources/bin/yen`. */
	exe: "app" | "cli";
	args: string[];
	/** Extra environment for this command only. */
	env?: Record<string, string>;
	/** What the command exercises: an allowed action, a denied one, or an argument error. */
	expect: "allowed" | "denied" | "error";
}

const SUPPORT = { YEN_CLI_SUPPORT_ACTIONS: "1" };

/**
 * Every read-only action of the app executable (`src/cli/yen.zig` → `Action`
 * in the engine mirror) that needs no running app, and every command of the
 * bundled shell CLI (`yen-cli/bin/yen` → `main`) that needs no running app
 * and writes nothing outside the fixture home.
 */
export const COMMANDS: CommandSpec[] = [
	{ id: "app-version", exe: "app", args: ["+version"], expect: "allowed" },
	{
		id: "app-version-flag",
		exe: "app",
		args: ["--version"],
		expect: "allowed",
	},
	{ id: "app-help", exe: "app", args: ["+help"], expect: "allowed" },
	{ id: "app-help-flag", exe: "app", args: ["--help"], expect: "allowed" },
	{
		id: "app-validate-help",
		exe: "app",
		args: ["+validate-config", "--help"],
		expect: "allowed",
	},
	{
		id: "app-list-themes",
		exe: "app",
		args: ["+list-themes", "--plain"],
		expect: "allowed",
	},
	{
		id: "app-list-themes-path",
		exe: "app",
		args: ["+list-themes", "--plain", "--path"],
		expect: "allowed",
	},
	{
		id: "app-list-keybinds",
		exe: "app",
		args: ["+list-keybinds", "--plain"],
		expect: "allowed",
	},
	{
		id: "app-list-keybinds-default",
		exe: "app",
		args: ["+list-keybinds", "--default", "--plain"],
		expect: "allowed",
	},
	{
		id: "app-list-actions",
		exe: "app",
		args: ["+list-actions"],
		expect: "allowed",
	},
	{
		id: "app-list-actions-docs",
		exe: "app",
		args: ["+list-actions", "--docs"],
		expect: "allowed",
	},
	{
		id: "app-list-colors",
		exe: "app",
		args: ["+list-colors", "--plain"],
		expect: "allowed",
	},
	{
		id: "app-list-fonts",
		exe: "app",
		args: ["+list-fonts"],
		expect: "allowed",
	},
	{
		id: "app-explain-option",
		exe: "app",
		args: ["+explain-config", "--option=font-size"],
		expect: "allowed",
	},
	{
		id: "app-explain-keybind",
		exe: "app",
		args: ["+explain-config", "--keybind=copy_to_clipboard"],
		expect: "allowed",
	},
	{
		id: "app-explain-unknown",
		exe: "app",
		args: ["+explain-config", "--option=no-such-option"],
		expect: "error",
	},
	{
		id: "app-show-face",
		exe: "app",
		args: ["+show-face", "--string=A"],
		expect: "allowed",
	},
	{ id: "app-ssh-cache", exe: "app", args: ["+ssh-cache"], expect: "allowed" },
	{
		id: "app-validate-none",
		exe: "app",
		args: ["+validate-config"],
		expect: "allowed",
	},
	{
		id: "app-validate-missing-file",
		exe: "app",
		args: ["+validate-config", "--config-file=/nonexistent/config.yen"],
		expect: "error",
	},
	{
		id: "app-show-config-denied",
		exe: "app",
		args: ["+show-config"],
		expect: "denied",
	},
	{
		id: "app-show-config",
		exe: "app",
		args: ["+show-config", "--no-pager"],
		env: SUPPORT,
		expect: "allowed",
	},
	{
		id: "app-show-config-default",
		exe: "app",
		args: ["+show-config", "--default", "--no-pager"],
		env: SUPPORT,
		expect: "allowed",
	},
	{
		id: "app-show-config-docs",
		exe: "app",
		args: ["+show-config", "--default", "--docs", "--no-pager"],
		env: SUPPORT,
		expect: "allowed",
	},
	{
		id: "app-crash-report-denied",
		exe: "app",
		args: ["+crash-report"],
		expect: "denied",
	},
	{
		id: "app-crash-report",
		exe: "app",
		args: ["+crash-report"],
		env: SUPPORT,
		expect: "allowed",
	},
	{ id: "app-boo-denied", exe: "app", args: ["+boo"], expect: "denied" },
	{
		id: "app-unknown-action",
		exe: "app",
		args: ["+no-such-action"],
		expect: "error",
	},
	{
		id: "app-unknown-flag",
		exe: "app",
		args: ["+version", "--no-such-flag"],
		expect: "error",
	},
	{ id: "cli-none", exe: "cli", args: [], expect: "allowed" },
	{ id: "cli-help", exe: "cli", args: ["help"], expect: "allowed" },
	{ id: "cli-help-flag", exe: "cli", args: ["--help"], expect: "allowed" },
	{ id: "cli-help-ide", exe: "cli", args: ["help", "ide"], expect: "allowed" },
	{
		id: "cli-help-unknown",
		exe: "cli",
		args: ["help", "no-such-command"],
		expect: "error",
	},
	{ id: "cli-commands", exe: "cli", args: ["commands"], expect: "allowed" },
	{ id: "cli-version", exe: "cli", args: ["version"], expect: "allowed" },
	{
		id: "cli-version-flag",
		exe: "cli",
		args: ["--version"],
		expect: "allowed",
	},
	{ id: "cli-init", exe: "cli", args: ["init"], expect: "allowed" },
	{ id: "cli-init-zsh", exe: "cli", args: ["init", "zsh"], expect: "allowed" },
	{
		id: "cli-init-bash",
		exe: "cli",
		args: ["init", "bash"],
		expect: "allowed",
	},
	{
		id: "cli-init-unknown",
		exe: "cli",
		args: ["init", "no-such-shell"],
		expect: "error",
	},
	{
		id: "cli-suggest",
		exe: "cli",
		args: ["suggest", "gti"],
		expect: "allowed",
	},
	{ id: "cli-unknown", exe: "cli", args: ["no-such-command"], expect: "error" },
	{ id: "cli-config", exe: "cli", args: ["config"], expect: "allowed" },
	{
		id: "cli-config-unknown",
		exe: "cli",
		args: ["config", "no-such-sub"],
		expect: "error",
	},
	{ id: "cli-ide", exe: "cli", args: ["ide"], expect: "allowed" },
	{
		id: "cli-ide-unknown",
		exe: "cli",
		args: ["ide", "no-such-sub"],
		expect: "error",
	},
	{
		id: "cli-ide-ast-unknown",
		exe: "cli",
		args: ["ide", "ast", "no-such-sub"],
		expect: "error",
	},
	{
		id: "cli-sessions-unknown",
		exe: "cli",
		args: ["sessions", "no-such-sub"],
		expect: "error",
	},
	{ id: "cli-usage", exe: "cli", args: ["usage"], expect: "allowed" },
	{
		id: "cli-usage-help",
		exe: "cli",
		args: ["usage", "--help"],
		expect: "allowed",
	},
	{
		id: "cli-usage-unknown",
		exe: "cli",
		args: ["usage", "--no-such-option"],
		expect: "error",
	},
];

/** The commands left out of the plan, and why each one is. */
export const LEFT_OUT: Record<string, string> = {
	"app +ssh": "reaches the network through the system ssh",
	"app +edit-config": "opens an editor and writes the config file",
	"app +new-window, +new-tab, +toggle-quick-terminal":
		"send a message to a running app, which starts one",
	"app +boo with YEN_CLI_SUPPORT_ACTIONS or YEN_CLI_INTERNAL_ACTIONS":
		"runs an animation that needs a terminal; the denied form is in the plan",
	"app +ssh-cache --add, --remove, --clear, --prune": "write the cache",
	"app -e <command>":
		"launches the terminal, which macOS does not support from the command line",
	"cli update": "reaches the network",
	"cli reload, web, pane, agents":
		"send Apple events to the running app or start it",
	"cli browse, files, fm, btop, monitor, resources, fastfetch, fetch, fast, bios, yengit, lazygit, gitlazy, gityen":
		"run a bundled tool that needs a terminal",
	"cli config reset": "deletes the config file",
	"cli sessions list, attach, kill":
		"start zmx or reach another Mac with --host",
	"cli ide detect and the other ide subcommands":
		"run project tools; 1.313's detect starts the python3 shim, which the fix-ide-detect probes cover",
};

/** One file of a config fixture: text, or bytes given as base64 for the binary ones. */
export interface FixtureFile {
	name: string;
	text?: string;
	base64?: string;
	/** A generated file: `font-family = ` and a run of `a` of this many bytes, then a newline. */
	long_line?: number;
}

export interface ConfigFixture {
	id: string;
	/** The config file the app reads, or null for no config. */
	main: string | null;
	files: FixtureFile[];
	/** The mode of the main file, when it is not 0644. */
	mode?: "000";
	/** The fact the fixture comes from. */
	source: string;
}

const FX = FIXTURE_DIR;
const b64 = (bytes: number[]) => Buffer.from(bytes).toString("base64");
const ascii = (s: string) => [...Buffer.from(s, "utf8")];

const VALID = `theme = Nord
font-family = Menlo
font-size = 13
keybind = cmd+shift+t=new_tab
keybind = ctrl+a>c=new_window
`;

const CUSTOM_THEME = `palette = 0=#1d1f21
palette = 1=#cc6666
palette = 2=#b5bd68
palette = 3=#f0c674
palette = 4=#81a2be
palette = 5=#b294bb
palette = 6=#8abeb7
palette = 7=#c5c8c6
background = #1d1f21
foreground = #c5c8c6
cursor-color = #c5c8c6
selection-background = #373b41
selection-foreground = #c5c8c6
`;

/**
 * The config fixtures, the same for both apps. `older-keys` holds keys that
 * the engine's `compatibility` table (`src/config/Config.zig`) names as
 * renamed or replaced, the copy-on-select value whose meaning changed
 * (`lib/release-notes/release-notes-copy.ts`), and the YEN key the managed
 * config drops (`ManagedConfigDocument`, `SettingsConfigMergeTests`).
 */
export const CONFIG_FIXTURES: ConfigFixture[] = [
	{ id: "none", main: null, files: [], source: "no config file" },
	{
		id: "valid",
		main: "config.yen",
		files: [{ name: "config.yen", text: VALID }],
		source: "a bundled theme, a font, a size and two keybindings",
	},
	{
		id: "custom-theme",
		main: "config.yen",
		files: [
			{
				name: "config.yen",
				text: `theme = ${FX}/custom-theme/custom-theme\nfont-size = 13\n`,
			},
			{ name: "custom-theme", text: CUSTOM_THEME },
		],
		source: "a theme file named by absolute path",
	},
	{
		id: "missing-theme",
		main: "config.yen",
		files: [
			{ name: "config.yen", text: "theme = No Such Theme\nfont-size = 13\n" },
		],
		source:
			"a theme neither bundle holds; the release notes say such a config opens with YEN",
	},
	{
		id: "ghostty-theme",
		main: "config.yen",
		files: [
			{ name: "config.yen", text: "theme = Adventure\nfont-size = 13\n" },
		],
		source: "a theme Ghostty bundles and 1.313 does not",
	},
	{
		id: "renamed-theme",
		main: "config.yen",
		files: [
			{
				name: "config.yen",
				text: "theme = Ghostty Default Style Dark\nfont-size = 13\n",
			},
		],
		source:
			"the Ghostty name of the theme that YEN bundles under another name, which 1.313 does not bundle",
	},
	{
		id: "unknown-key",
		main: "config.yen",
		files: [{ name: "config.yen", text: "no-such-key = 1\nfont-size = 13\n" }],
		source: "an unknown key",
	},
	{
		id: "wrong-type",
		main: "config.yen",
		files: [{ name: "config.yen", text: "font-size = big\n" }],
		source: "a value of the wrong type",
	},
	{
		id: "nan-size",
		main: "config.yen",
		files: [{ name: "config.yen", text: "font-size = nan\n" }],
		source:
			"font-size = nan, which the release notes say no longer stops YEN at launch",
	},
	{
		id: "bad-action",
		main: "config.yen",
		files: [{ name: "config.yen", text: "keybind = cmd+t=no_such_action\n" }],
		source: "an invalid keybinding action",
	},
	{
		id: "bad-key-name",
		main: "config.yen",
		files: [
			{ name: "config.yen", text: "keybind = cmd+no_such_key=new_tab\n" },
		],
		source: "an unknown key name in a binding",
	},
	{
		id: "no-equals",
		main: "config.yen",
		files: [
			{ name: "config.yen", text: "font-size 13\nfont-family = Menlo\n" },
		],
		source: "a line with no =",
	},
	{
		id: "invalid-utf8",
		main: "config.yen",
		files: [
			{
				name: "config.yen",
				base64: b64([
					...ascii("font-family = Men"),
					0xff,
					0xfe,
					...ascii("lo\n"),
				]),
			},
		],
		source: "invalid UTF-8 in a value",
	},
	{
		id: "nul-byte",
		main: "config.yen",
		files: [
			{
				name: "config.yen",
				base64: b64([
					...ascii("font-family = Men"),
					0x00,
					...ascii("lo\nfont-size = 13\n"),
				]),
			},
		],
		source: "a NUL byte in a value",
	},
	{
		id: "long-line",
		main: "config.yen",
		files: [{ name: "config.yen", long_line: 1024 * 1024 }],
		source: "a 1 MiB line",
	},
	{
		id: "cut-line",
		main: "config.yen",
		files: [{ name: "config.yen", text: "font-size = 13\nkeybind = cmd+shif" }],
		source:
			"a file cut in the middle of a line, as an interrupted write leaves it",
	},
	{
		id: "empty",
		main: "config.yen",
		files: [{ name: "config.yen", text: "" }],
		source: "a zero-length file",
	},
	{
		id: "leftover-temp",
		main: "config.yen",
		files: [
			{ name: "config.yen", text: VALID },
			{ name: "config.yen.tmp", text: "theme = Nord\nfont-si" },
		],
		source:
			"a valid config with a cut temporary copy beside it; the name of the app's own temporary file is not established",
	},
	{
		id: "include-missing",
		main: "config.yen",
		files: [
			{
				name: "config.yen",
				text: `config-file = ${FX}/include-missing/absent.yen\nfont-size = 13\n`,
			},
		],
		source: "a config-file include of a missing file",
	},
	{
		id: "unreadable",
		main: "config.yen",
		files: [{ name: "config.yen", text: VALID }],
		mode: "000",
		source: "a config file with mode 000",
	},
	{
		id: "older-keys",
		main: "config.yen",
		files: [
			{
				name: "config.yen",
				text: `scrollback-limit = 10000000
background-blur-radius = 20
bold-is-bright = true
cursor-invert-fg-bg = true
selection-invert-fg-bg = true
macos-dock-drop-behavior = window
copy-on-select = true
tab-sidebar-enabled = true
`,
			},
		],
		source:
			"keys Config.zig's compatibility table renames or replaces, copy-on-select = true from the release notes, and tab-sidebar-enabled from ManagedConfigDocument",
	},
	{
		id: "older-file-name",
		main: "config",
		files: [{ name: "config", text: VALID }],
		source:
			"the file name before 1.3.0 (`legacyDefaultAppSupportPath` in src/config/file_load.zig)",
	},
];

/**
 * The preference seed of the `prefs-older` launch, the same for both apps:
 * the global volume key the app migrates and removes
 * (`NotificationSoundManager.migrateGlobalVolume`), a retired custom sound
 * selection (`NotificationSoundImportTests`), a known key with a value of the
 * wrong type, and an unknown key.
 */
export const PREF_SEED: {
	key: string;
	type: "float" | "string";
	value: string;
	why: string;
}[] = [
	{
		key: "YENNotificationVolume",
		type: "float",
		value: "0.4",
		why: "older global volume key",
	},
	{
		key: "YENNotificationSoundGeneral",
		type: "string",
		value: "custom:yen-retired-custom",
		why: "retired custom sound selection",
	},
	{
		key: "YENNotificationVolumeBuild",
		type: "string",
		value: "loud",
		why: "a known key with a value of the wrong type",
	},
	{
		key: "YENCliParityUnknownKey",
		type: "string",
		value: "x",
		why: "an unknown key",
	},
];

/** The preference keys every launch starts with: no update check and no persistent sessions, so launches stay independent. */
export const PREF_BASE: { key: string; value: boolean }[] = [
	{ key: "SUEnableAutomaticChecks", value: false },
	{ key: "com.yenchat.yen.persistentSessions", value: false },
];

/** The launches: one per config fixture, and the preference seed with no config. */
export const LAUNCHES: string[] = [
	...CONFIG_FIXTURES.map((f) => f.id),
	"prefs-older",
];

/** What one guest run executes: its commands, its config fixtures and its launches. */
export interface CliPlan {
	commands: CommandSpec[];
	fixtures: ConfigFixture[];
	launches: string[];
}

/** The parity plan: `cli-parity.json` and `cli-reverse.json`. */
export const PARITY_PLAN: CliPlan = {
	commands: COMMANDS,
	fixtures: CONFIG_FIXTURES,
	launches: LAUNCHES,
};

/**
 * The keys 1.313's Settings writes to config.yen (`managedConfigSettings` in
 * SettingsController.swift), so a 1.313 file can hold each one. Settings in
 * the candidate manages the same keys except `shell-integration-features`,
 * which it leaves as the file has it (`tests/333-guest-cli-compat.test.ts`).
 */
export const COMPAT_MANAGED_KEYS = [
	"background-image",
	"background-image-fit",
	"background-image-opacity",
	"background-image-repeat",
	"background-opacity",
	"copy-on-select",
	"cursor-style",
	"cursor-style-blink",
	"font-family",
	"font-size",
	"notify-on-command-finish",
	"notify-on-command-finish-action",
	"notify-on-command-finish-after",
	"scrollbar",
	"shell-integration-features",
	"window-padding-x",
	"window-padding-y",
	"window-save-state",
];

export const COMPAT_FIXTURE = "settings-1313";
/** The one line of the compat fixture that no engine knows. */
export const INVALID_KEY = "no-such-setting";
/**
 * Lines `+show-config` must print for the compat fixture on both apps, in the
 * form the parity run shows for the same kind of value: the font and the
 * theme, the fixture's own binding, and the value only the include sets.
 */
export const COMPAT_SHOWN = [
	"font-family = Menlo",
	"theme = Nord",
	"keybind = ctrl+a>c=new_window",
	"click-repeat-interval = 300",
];

/** A 1x1 PNG, the background image the compat fixture names. */
const PNG_1X1 =
	"iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";

const COMPAT_CONFIG = `font-family = Menlo
font-size = 15
cursor-style = bar
cursor-style-blink = false
copy-on-select = false
scrollbar = never
notify-on-command-finish = always
notify-on-command-finish-action = no-bell,notify
notify-on-command-finish-after = 30s
shell-integration-features = no-cursor,sudo,no-title
background-opacity = 0.90
window-padding-x = 6
window-padding-y = 4
window-save-state = always
background-image = ${FX}/${COMPAT_FIXTURE}/wallpaper.png
background-image-fit = cover
background-image-opacity = 1.0
background-image-repeat = false
theme = Nord
${INVALID_KEY} = 1
keybind = cmd+shift+t=new_tab
keybind = ctrl+a>c=new_window
keybind = cmd+d=new_split:right
keybind = cmd+shift+k=clear_screen
config-file = ${FX}/${COMPAT_FIXTURE}/extra.yen
`;

/**
 * The compat fixture (`IAC-config-file-compat`): a config.yen in the 1.313
 * format with every Settings-managed key set as Settings writes it, a theme,
 * a keybind table, an include of a present file and one invalid line. The
 * include and two bindings follow the invalid line, so a reader that stops
 * there loses them.
 */
export const COMPAT_FIXTURES: ConfigFixture[] = [
	{
		id: COMPAT_FIXTURE,
		main: "config.yen",
		files: [
			{ name: "config.yen", text: COMPAT_CONFIG },
			{ name: "extra.yen", text: "click-repeat-interval = 300\n" },
			{ name: "wallpaper.png", base64: PNG_1X1 },
		],
		source:
			"a 1.313 config.yen with every Settings-managed key, a theme, a keybind table, an include and one invalid line",
	},
];

/** The compat plan: no command, the compat fixture and its launch (`cli-compat.json`). */
export const COMPAT_PLAN: CliPlan = {
	commands: [],
	fixtures: COMPAT_FIXTURES,
	launches: [COMPAT_FIXTURE],
};

const ALL_FIXTURES = [...CONFIG_FIXTURES, ...COMPAT_FIXTURES];
const ALL_LAUNCHES = [...LAUNCHES, ...COMPAT_PLAN.launches];

/** The bytes of one fixture file. */
export function fixtureBytes(file: FixtureFile): Buffer {
	if (file.long_line !== undefined)
		return Buffer.concat([
			Buffer.from("font-family = "),
			Buffer.alloc(file.long_line, "a"),
			Buffer.from("\n"),
		]);
	if (file.base64 !== undefined) return Buffer.from(file.base64, "base64");
	return Buffer.from(file.text ?? "", "utf8");
}

const sha = (b: Buffer | string) =>
	createHash("sha256").update(b).digest("hex");

/** Every fixture file with its size and SHA-256, the manifest the record and the committed folder are checked against. */
export function fixtureManifest(fixtures: ConfigFixture[] = CONFIG_FIXTURES): {
	fixture: string;
	name: string;
	size: number;
	sha256: string;
}[] {
	return fixtures.flatMap((f) =>
		f.files.map((file) => {
			const bytes = fixtureBytes(file);
			return {
				fixture: f.id,
				name: file.name,
				size: bytes.length,
				sha256: sha(bytes),
			};
		}),
	);
}

/** The digest of a whole plan: commands, left-out list, fixtures, seeds, limits and environment. */
export function planSha256(plan: CliPlan = PARITY_PLAN): string {
	return sha(
		canonicalJson({
			alive: LAUNCH_ALIVE_SECONDS,
			commands: plan.commands,
			env: COMMAND_ENV,
			fixtures: fixtureManifest(plan.fixtures),
			fixture_specs: plan.fixtures.map((f) => ({
				id: f.id,
				main: f.main,
				mode: f.mode ?? null,
			})),
			launches: plan.launches,
			left_out: LEFT_OUT,
			limit: COMMAND_LIMIT_SECONDS,
			pref_base: PREF_BASE,
			pref_seed: PREF_SEED,
		}),
	);
}

// ---- guest scripts ----

const SAFE_ARG = /^[A-Za-z0-9+=._,/:>-]*$/;
const SAFE_ID = /^[a-z0-9-]{1,40}$/;

function need(ok: boolean, what: string): void {
	if (!ok) throw new Error(`unsafe ${what}`);
}

/** The marker key of an id: dashes become underscores. */
export const markerKey = (prefix: string, id: string) =>
	`${prefix}_${id.replaceAll("-", "_")}`;

/** Check the pushed fixture archive, unpack it and prove every file by digest. */
export function fixturesScript(
	archiveSha256: string,
	fixtures: ConfigFixture[] = CONFIG_FIXTURES,
): string {
	need(/^[0-9a-f]{64}$/.test(archiveSha256), "fixture digest");
	const checks = fixtureManifest(fixtures).map((f) => {
		need(SAFE_ID.test(f.fixture) && /^[a-z.-]+$/.test(f.name), "fixture name");
		return `test "$(shasum -a 256 "${FX}/${f.fixture}/${f.name}" | cut -d' ' -f1)" = "${f.sha256}"`;
	});
	return `set -e
test "$(shasum -a 256 "${RUN_DIR}/fx.tgz" | cut -d' ' -f1)" = "${archiveSha256}"
echo "fx_archive=verified"
mkdir -p "${FX}"
tar -xzf "${RUN_DIR}/fx.tgz" -C "${FX}"
${checks.join("\n")}
echo "fx_files_checked=${checks.length}"
echo "marker=cli-fixtures"
`;
}

/** The pane shell's `.zshrc`: the first-prompt detect runs the checkout's CLI, so the release's python3 call cannot open the developer-tools dialog. */
export function cliHomeScript(): string {
	return `set -e
test -x "${RUN_DIR}/cli/yen-cli/bin/yen"
mkdir -p "${CLI_DIR}/clibin" "${CLI_DIR}/out"
cat > "${CLI_DIR}/clibin/yen" <<'YEN_WRAP'
#!/bin/sh
exec "${RUN_DIR}/cli/yen-cli/bin/yen" "$@"
YEN_WRAP
chmod 755 "${CLI_DIR}/clibin/yen"
printf '%s\\n' 'export YEN_BIN_DIR="${CLI_DIR}/clibin"' >> "$HOME/.zshrc"
echo "zshrc_lines=$(grep -c . "$HOME/.zshrc" | tr -d ' ')"
echo "marker=cli-home"
`;
}

function envArgs(
	home: string,
	tmp: string,
	extra: Record<string, string> = {},
): string {
	const all = { ...COMMAND_ENV, ...extra };
	for (const [k, v] of Object.entries(all))
		need(/^[A-Z_]+$/.test(k) && SAFE_ARG.test(v), "environment");
	return [
		`HOME="${home}"`,
		`TMPDIR="${tmp}/"`,
		...Object.entries(all).map(([k, v]) => `${k}=${v}`),
	].join(" ");
}

/** The shell function every command step uses: run under SIGALRM, keep both streams, print one marker. */
const RUN_FN = `run() {
  key=$1; out=$2; shift 2
  t0=$(perl -MTime::HiRes=time -e 'printf "%.2f", time')
  set +e
  perl -e 'alarm shift; exec @ARGV' ${COMMAND_LIMIT_SECONDS} /usr/bin/env -i "$@" < /dev/null > "$out.out" 2> "$out.err"
  s=$?
  set -e
  t=$(perl -MTime::HiRes=time -e "printf '%.2f', time - $t0")
  inst=no; pgrep -f '${INSTALLER}' > /dev/null && inst=yes
  echo "$key=$s|$(stat -f %z "$out.out")|$(shasum -a 256 "$out.out" | cut -d' ' -f1)|$(stat -f %z "$out.err")|$(shasum -a 256 "$out.err" | cut -d' ' -f1)|$t|$inst"
}`;

function exePath(exe: "app" | "cli"): string {
	return exe === "app" ? APP_EXE : BUNDLED_CLI;
}

/** Run every planned command against the installed app, with a fresh fixture home and temporary folder for this app. */
export function commandsScript(
	app: App,
	commands: CommandSpec[] = COMMANDS,
): string {
	need((APPS as readonly string[]).includes(app), "app");
	const H = `${CLI_DIR}/home-${app}`;
	const T = `${CLI_DIR}/tmp-${app}`;
	const O = `${CLI_DIR}/out/${app}/cmd`;
	const lines = commands.map((c) => {
		need(SAFE_ID.test(c.id), "command id");
		for (const a of c.args) need(SAFE_ARG.test(a), "argument");
		return `run ${markerKey("c", c.id)} "${O}/${c.id}" ${envArgs(H, T, c.env)} "${exePath(c.exe)}" ${c.args.join(" ")}`;
	});
	return `set -e
${RUN_FN}
if pgrep -x yen > /dev/null; then echo "app_running=yes"; exit 1; fi
test ! -e "$HOME/Library/Application Support/com.yenchat.yen" || /bin/rm -R "$HOME/Library/Application Support/com.yenchat.yen"
mkdir -p "${H}" "${T}" "${O}"
echo "installed_exe_sha256=$(shasum -a 256 "${APP_EXE}" | cut -d' ' -f1)"
${lines.join("\n")}
(cd "${H}" && find . -type f | sed 's|^\\./||' | sort) > "${CLI_DIR}/out/${app}/home-files.txt"
echo "home_files=$(wc -l < "${CLI_DIR}/out/${app}/home-files.txt" | tr -d ' ')"
echo "marker=cli-commands-${app}"
`;
}

/** Copy one fixture into `dest` and set the main file's mode. */
function placeFixture(f: ConfigFixture, dest: string): string {
	const copies = f.files.map(
		(file) => `cp "${FX}/${f.id}/${file.name}" "${dest}/${file.name}"`,
	);
	const mode =
		f.mode === "000" && f.main ? [`chmod 000 "${dest}/${f.main}"`] : [];
	return [`mkdir -p "${dest}"`, ...copies, ...mode].join("\n");
}

/**
 * The validate action on each fixture (`--config-file`, or the default paths
 * for `none`) and the effective config the show action prints with the
 * fixture at the XDG path of its own home. The real home's Application
 * Support folder is absent, so no other config loads.
 */
export function configScript(
	app: App,
	fixtures: ConfigFixture[] = CONFIG_FIXTURES,
): string {
	need((APPS as readonly string[]).includes(app), "app");
	const O = `${CLI_DIR}/out/${app}/cfg`;
	const T = `${CLI_DIR}/tmp-${app}`;
	const lines = fixtures.flatMap((f) => {
		need(SAFE_ID.test(f.id), "fixture id");
		const H = `${CLI_DIR}/hv-${app}-${f.id}`;
		const dir = `${H}/.config/yen`;
		const file = f.main ? [`--config-file=${dir}/${f.main}`] : [];
		return [
			placeFixture(f, dir),
			`run ${markerKey("v", f.id)} "${O}/validate-${f.id}" ${envArgs(H, T)} "${APP_EXE}" +validate-config ${file.join(" ")}`,
			`run ${markerKey("s", f.id)} "${O}/show-${f.id}" ${envArgs(H, T, SUPPORT)} "${APP_EXE}" +show-config --no-pager`,
		];
	});
	return `set -e
${RUN_FN}
if pgrep -x yen > /dev/null; then echo "app_running=yes"; exit 1; fi
test ! -e "$HOME/Library/Application Support/com.yenchat.yen" || /bin/rm -R "$HOME/Library/Application Support/com.yenchat.yen"
mkdir -p "${O}" "${T}"
${lines.join("\n")}
echo "marker=cli-config-${app}"
`;
}

const APP_SUPPORT = `$HOME/Library/Application Support/com.yenchat.yen`;
const SAVED = `$HOME/Library/Saved Application State/com.yenchat.yen.savedState`;

/** Reset the app's state, place the fixture where the app reads it, and write the preference base and the seed. */
export function prepareLaunchScript(app: App, launch: string): string {
	need((APPS as readonly string[]).includes(app), "app");
	need(ALL_LAUNCHES.includes(launch), "launch");
	const f = ALL_FIXTURES.find((x) => x.id === launch);
	const seed =
		launch === "prefs-older"
			? PREF_SEED.map(
					(p) =>
						`defaults write com.yenchat.yen ${p.key} -${p.type} '${p.value}'`,
				)
			: [];
	return `set -e
if pgrep -x yen > /dev/null; then echo "app_running=yes"; exit 1; fi
test ! -e "${APP_SUPPORT}" || /bin/rm -R "${APP_SUPPORT}"
test ! -e "${SAVED}" || /bin/rm -R "${SAVED}"
defaults delete com.yenchat.yen > /dev/null 2>&1 || true
${PREF_BASE.map((p) => `defaults write com.yenchat.yen ${p.key} -bool ${p.value}`).join("\n")}
${seed.join("\n")}
${f?.main ? placeFixture(f, APP_SUPPORT) : `mkdir -p "${CLI_DIR}/out"`}
echo "pref_keys=$(defaults read com.yenchat.yen 2> /dev/null | grep -c ' = ' | tr -d ' ')"
echo "marker=cli-prepare-${app}-${launch}"
`;
}

/** The crash records and the paths outside the snapshot roots that the launch wrote, against a marker file touched before it. */
const FIND_NEW = `DARWIN="$(dirname "$(getconf DARWIN_USER_DIR)")"
{ find "$HOME" -type f -newer "$M" 2> /dev/null | sed "s|^$HOME/|HOME/|"
  find /private/tmp -type f -newer "$M" 2> /dev/null | sed 's|^/private/tmp/|TMP/|'
  find "$DARWIN" -type f -newer "$M" 2> /dev/null | sed "s|^$DARWIN/|DARWIN/|"; } | sort > "$N"`;

/**
 * Launch the installed app by path with the prepared state, poll each second
 * that its pid lives for LAUNCH_ALIVE_SECONDS, end it by that pid (SIGTERM,
 * then SIGKILL), and list the crash records and other files written since.
 */
export function launchScript(app: App, launch: string): string {
	need((APPS as readonly string[]).includes(app), "app");
	need(ALL_LAUNCHES.includes(launch), "launch");
	const O = `${CLI_DIR}/out/${app}/launch-${launch}`;
	return `set -e
if pgrep -x yen > /dev/null; then echo "app_running=yes"; exit 1; fi
M="${O}.marker"; N="${O}.new.txt"
mkdir -p "${CLI_DIR}/out/${app}"
: > "$M"
sleep 1
crash_before=$(find "$HOME/.local/state/yen/crash" -type f 2> /dev/null | wc -l | tr -d ' ')
ips_before=$(find "$HOME/Library/Logs/DiagnosticReports" -type f 2> /dev/null | wc -l | tr -d ' ')
pgrep -f '${INSTALLER}' | sort > "${O}.inst-before.txt" || true
open -a "${APP_PATH}" 2> "${O}.open-err.txt" && echo "open_exit=0" || echo "open_exit=$?"
pid=""; i=0
while [ -z "$pid" ] && [ $i -lt ${LAUNCH_PID_SECONDS * 2} ]; do pid=$(pgrep -x yen | head -1 || true); [ -n "$pid" ] || sleep 0.5; i=$((i+1)); done
if [ -z "$pid" ]; then echo "pid_found=no"; else
  echo "pid_found=yes"
  echo "app_executable=$(ps -o comm= -p "$pid" || echo gone)"
  alive=0
  while [ $alive -lt ${LAUNCH_ALIVE_SECONDS} ] && kill -0 "$pid" 2> /dev/null; do sleep 1; alive=$((alive+1)); done
  echo "alive_seconds=$alive"
  if kill -0 "$pid" 2> /dev/null && [ "$(ps -o comm= -p "$pid")" = "${APP_EXE}" ]; then
    echo "alive_at_end=yes"
    kill -TERM "$pid"
    i=0; while kill -0 "$pid" 2> /dev/null && [ $i -lt 40 ]; do sleep 0.5; i=$((i+1)); done
    if kill -0 "$pid" 2> /dev/null; then kill -KILL "$pid"; echo "ended_by=kill"; else echo "ended_by=term"; fi
  else echo "alive_at_end=no"; echo "ended_by=died"; fi
fi
sleep 3
pgrep -f '${INSTALLER}' | sort > "${O}.inst-after.txt" || true
echo "installer_new=$(comm -13 "${O}.inst-before.txt" "${O}.inst-after.txt" | wc -l | tr -d ' ')"
echo "installer_running=$(wc -l < "${O}.inst-after.txt" | tr -d ' ')"
echo "yen_after=$(pgrep -x yen | wc -l | tr -d ' ')"
echo "crash_new=$(( $(find "$HOME/.local/state/yen/crash" -type f 2> /dev/null | wc -l | tr -d ' ') - crash_before ))"
echo "ips_new=$(( $(find "$HOME/Library/Logs/DiagnosticReports" -type f 2> /dev/null | wc -l | tr -d ' ') - ips_before ))"
${FIND_NEW}
echo "new_files=$(wc -l < "$N" | tr -d ' ')"
f="${APP_SUPPORT}/config.yen"
if [ -f "$f" ]; then echo "config_after=$(stat -f %z "$f")|$(shasum -a 256 "$f" | cut -d' ' -f1)"; else echo "config_after=none"; fi
echo "marker=cli-launch-${app}-${launch}"
`;
}

/** The output folder, packed to standard output as a gzipped tar, for local scratch only. */
export function collectCliScript(): string {
	return `set -e
find "$HOME/.local/state/yen/crash" "$HOME/Library/Logs/DiagnosticReports" -type f > "${CLI_DIR}/out/crash-names.txt" 2> /dev/null || true
tar -czf - -C "${CLI_DIR}" out
`;
}

// ---- host-side parsing ----

export interface StreamFacts {
	size: number;
	sha256: string;
	/** The SHA-256 of the text with the run's folders and the guest's home written as placeholders; the two apps are compared by it. */
	normalized_sha256: string;
	/** The normalized text, or null when it is too long, not UTF-8, or holds a path, user or host name. */
	text: string | null;
	text_omitted: string | null;
}

export interface CommandResult {
	exit: number;
	timed_out: boolean;
	seconds: number;
	installer_seen: boolean;
	stdout: StreamFacts;
	stderr: StreamFacts;
}

/** One `run` marker: exit, sizes and digests of both streams, seconds and the installer sighting. */
export function commandMarker(value: string | undefined): Omit<
	CommandResult,
	"stdout" | "stderr"
> & {
	out: { size: number; sha256: string };
	err: { size: number; sha256: string };
} {
	const p = (value ?? "").split("|");
	if (p.length !== 7) throw new Error("a command printed no complete marker");
	const [exit, os, osha, es, esha, secs, inst] = p as [
		string,
		string,
		string,
		string,
		string,
		string,
		string,
	];
	if (!/^[0-9a-f]{64}$/.test(osha) || !/^[0-9a-f]{64}$/.test(esha))
		throw new Error("a command marker holds no digest");
	const code = Number(exit);
	return {
		exit: code,
		// perl's alarm ends the command with SIGALRM, which the shell reports as 142.
		timed_out: code === 142,
		seconds: Number(secs),
		installer_seen: inst === "yes",
		out: { size: Number(os), sha256: osha },
		err: { size: Number(es), sha256: esha },
	};
}

export interface LaunchResult {
	pid_found: boolean;
	alive_seconds: number | null;
	alive_at_end: boolean;
	ended_by: string;
	crash_new: number;
	ips_new: number;
	/** The app's own files outside the snapshot roots, normalized. */
	outside: string[];
	/** How many other files changed during the launch (system services); a count only. */
	other_changed: number;
	config_after: { size: number; sha256: string } | null;
	/** Installer dialog processes (the developer-tool shim's) that started during the launch, and how many ran at its end. */
	installer_new: number;
	installer_running: number;
	/** died, crashed or lived. */
	outcome: "lived" | "died" | "crashed" | "no-pid";
}

/** The outcome a launch's facts give; a crash record wins over a death. */
export function launchOutcome(
	l: Pick<LaunchResult, "pid_found" | "alive_at_end" | "crash_new" | "ips_new">,
): LaunchResult["outcome"] {
	if (!l.pid_found) return "no-pid";
	if (l.crash_new > 0 || l.ips_new > 0) return "crashed";
	return l.alive_at_end ? "lived" : "died";
}

/** The snapshot roots of `39`'s `stateScript`, as the new-file list writes them. */
export const STATE_ROOTS = [
	"HOME/Library/Preferences/com.yenchat.yen.plist",
	"HOME/Library/Saved Application State/com.yenchat.yen.savedState/",
	"HOME/Library/Application Support/com.yenchat.yen/",
	"HOME/.local/state/yen/",
];

/** A path that belongs to the app, by its name: yen, zmx or the crash reporter's folder. */
const APP_OWNED = /yen|zmx|sentry/i;
const SYSTEM_CACHE = /\/com\.apple\.metal\//;

/**
 * A first-prompt detect file whose random part `mktemp` (8 characters) or the
 * fallback (15 digits) filled. 1.313's name holds `XXXXXX.env` and no random part.
 */
const DETECT_RANDOM =
	/(yen-ide-detect-)\d+(-\d+\.)(?!X+$)(?:[A-Za-z0-9]{8}|\d{15})$/;

/** Normalize a new-file path: a detect file's random part, long digit runs, hex runs and UUIDs become placeholders. */
export function normalizePath(path: string): string {
	return path
		.replace(DETECT_RANDOM, "$1<n>$2<r>")
		.replace(
			/[0-9A-Fa-f]{8}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{12}/g,
			"<uuid>",
		)
		.replace(/[0-9a-f]{16,}/g, "<hex>")
		.replace(/[0-9]{4,}/g, "<n>");
}

/** Split the new-file list into the app's paths outside the snapshot roots and a count of the rest. */
export function outsideOf(lines: string[]): {
	outside: string[];
	other: number;
} {
	const outside = new Set<string>();
	let other = 0;
	for (const line of lines.filter(Boolean)) {
		if (STATE_ROOTS.some((r) => line === r || line.startsWith(r))) continue;
		// The Metal shader cache is written by the system's compiler service, lazily, under the app's name.
		if (SYSTEM_CACHE.test(line) || !APP_OWNED.test(line)) {
			other++;
			continue;
		}
		outside.add(normalizePath(line));
	}
	return { outside: [...outside].sort(), other };
}
