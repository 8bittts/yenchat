// The plan and the guest side of the config run (`_docs/16-rebuild.md` →
// Config files in the guest): config files a user can have, broken ones
// among them, read by the candidate's own actions and by a launch. Each
// script runs inside the guest through `limactl shell ... /bin/sh -s` and
// prints `key=value` markers, never a path or a line of the output.

import { createHash } from "node:crypto";
import { canonicalJson } from "../../lib/rebuild-data";
import { APP_PATH, REPORTS, RUN_DIR } from "./guest-run";

export const CONFIG_KIND = "guest-config";
const DIR = `${RUN_DIR}/config`;
const FX = `${DIR}/fx`;
const APP_EXE = `${APP_PATH}/Contents/MacOS/yen`;

/** The time limit of one command. */
const COMMAND_LIMIT_SECONDS = 30;
/** How long a launched app must stay alive. */
export const LAUNCH_ALIVE_SECONDS = 20;
const LAUNCH_PID_SECONDS = 30;
/** The process macOS starts when a developer-tool shim runs. */
const INSTALLER = "Install Command Line Developer Tools";

const COMMAND_ENV: Record<string, string> = {
	PATH: "/usr/bin:/bin:/usr/sbin:/sbin",
	LANG: "en_US.UTF-8",
	TERM: "xterm-256color",
	YEN_CLI_SUPPORT_ACTIONS: "1",
};

/** One file of a fixture: text, or bytes given as base64 for the binary ones. */
interface FixtureFile {
	name: string;
	text?: string;
	base64?: string;
	/** A generated file: `font-family = ` and a run of `a` of this many bytes, then a newline. */
	long_line?: number;
}

export interface ConfigFixture {
	id: string;
	/** The config file the app reads. */
	main: "config.yen" | "config";
	files: FixtureFile[];
	/** The mode of the main file, when it is not 0644. */
	mode?: "000";
	why: string;
	/**
	 * What `+validate-config` must do: accept the file, reject it, or either,
	 * where the requirement is only that no reader dies.
	 */
	validate: "accepts" | "rejects" | "either";
	/** What a rejection must name. */
	names?: string;
	/** Lines `+show-config` must print: the values of the good lines. */
	shown: string[];
	/** Whether the file names a theme that loads, so a launch must not write it. */
	theme_loads: boolean;
}

const ascii = (s: string) => [...Buffer.from(s, "ascii")];
const b64 = (bytes: number[]) => Buffer.from(bytes).toString("base64");

const VALID = `theme = Nord
font-family = Menlo
font-size = 13
keybind = cmd+shift+t=new_tab
keybind = ctrl+a>c=new_window
`;

const CUSTOM_THEME = `background = #1d1f21
foreground = #c5c8c6
`;

/**
 * The keys 1.313's Settings writes to config.yen (`managedConfigSettings` in
 * SettingsController.swift), so a 1.313 file can hold each one. Settings in
 * the candidate manages the same keys except `shell-integration-features`,
 * which it leaves as the file has it.
 */
export const RELEASE_MANAGED_KEYS = [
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

export const RELEASE_FIXTURE = "settings-1313";

/** A 1x1 PNG, the background image the 1.313 fixture names. */
const PNG_1X1 =
	"iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";

/**
 * A 1.313 config.yen with every Settings-managed key as Settings writes it.
 * The include and two bindings follow the one invalid line, so a reader that
 * stops there loses them.
 */
const RELEASE_CONFIG = `font-family = Menlo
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
background-image = ${FX}/${RELEASE_FIXTURE}/wallpaper.png
background-image-fit = cover
background-image-opacity = 1.0
background-image-repeat = false
theme = Nord
no-such-setting = 1
keybind = cmd+shift+t=new_tab
keybind = ctrl+a>c=new_window
keybind = cmd+d=new_split:right
keybind = cmd+shift+k=clear_screen
config-file = ${FX}/${RELEASE_FIXTURE}/extra.yen
`;

type Rules = Pick<ConfigFixture, "validate" | "names"> &
	Partial<Pick<ConfigFixture, "shown" | "theme_loads">>;

/** A fixture of one text config.yen. */
const text = (
	id: string,
	body: string,
	why: string,
	rules: Rules,
): ConfigFixture => ({
	id,
	main: "config.yen",
	files: [{ name: "config.yen", text: body }],
	why,
	shown: [],
	theme_loads: false,
	...rules,
});

const GOOD_LINES = ["font-family = Menlo", "theme = Nord"];

export const CONFIG_FIXTURES: ConfigFixture[] = [
	{
		id: RELEASE_FIXTURE,
		main: "config.yen",
		files: [
			{ name: "config.yen", text: RELEASE_CONFIG },
			{ name: "extra.yen", text: "click-repeat-interval = 300\n" },
			{ name: "wallpaper.png", base64: PNG_1X1 },
		],
		why: "a 1.313 file: every Settings-managed key, a theme, keybindings, an include and one invalid line",
		validate: "rejects",
		// With a theme that loads, the engine replays the file's values over the theme's and names no file or line.
		names: "no-such-setting: unknown field",
		shown: [
			...GOOD_LINES,
			"keybind = ctrl+a>c=new_window",
			"click-repeat-interval = 300",
		],
		theme_loads: true,
	},
	text("valid", VALID, "a bundled theme, a font, a size and 2 keybindings", {
		validate: "accepts",
		shown: [...GOOD_LINES, "keybind = ctrl+a>c=new_window"],
		theme_loads: true,
	}),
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
		why: "a theme file named by absolute path",
		validate: "accepts",
		shown: ["background = #1d1f21", "foreground = #c5c8c6"],
		theme_loads: true,
	},
	text(
		"missing-theme",
		"theme = No Such Theme\nfont-size = 13\n",
		"a theme the bundle does not hold",
		{ validate: "rejects", names: 'theme "No Such Theme" not found' },
	),
	text(
		"unknown-key",
		"no-such-key = 1\nfont-family = Menlo\n",
		"an unknown key",
		{
			validate: "rejects",
			names: ":no-such-key: unknown field",
			shown: ["font-family = Menlo"],
		},
	),
	text("wrong-type", "font-size = big\n", "a value of the wrong type", {
		validate: "rejects",
		names: ':font-size: invalid value "big"',
	}),
	text(
		"nan-size",
		"font-size = nan\n",
		"a font size that is not a number, which once stopped YEN at launch",
		{ validate: "either" },
	),
	text(
		"bad-action",
		"keybind = cmd+t=no_such_action\n",
		"an invalid keybinding action",
		{ validate: "rejects", names: ":keybind:" },
	),
	text(
		"no-equals",
		"font-size 13\nfont-family = Menlo\n",
		"a line with no equals sign",
		{
			validate: "rejects",
			names: ":font-size 13: unknown field",
			shown: ["font-family = Menlo"],
		},
	),
	{
		...text("invalid-utf8", "", "invalid UTF-8 in a font name", {
			validate: "rejects",
			names: ":font-family: invalid value",
		}),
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
	},
	{
		...text("nul-byte", "", "a NUL byte in a value", { validate: "either" }),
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
	},
	{
		...text("long-line", "", "a 1 MiB line", { validate: "either" }),
		files: [{ name: "config.yen", long_line: 1024 * 1024 }],
	},
	text(
		"cut-line",
		"font-family = Menlo\nkeybind = cmd+shif",
		"a file cut in the middle of a line, as an interrupted write leaves it",
		{
			validate: "rejects",
			names: ":keybind:",
			shown: ["font-family = Menlo"],
		},
	),
	text("empty", "", "a zero-length file", { validate: "either" }),
	text(
		"include-missing",
		`config-file = ${FX}/include-missing/absent.yen\nfont-family = Menlo\n`,
		"an include of a missing file",
		{
			validate: "rejects",
			names: "absent.yen: error.FileNotFound",
			shown: ["font-family = Menlo"],
		},
	),
	{
		...text("unreadable", VALID, "a config file with mode 000", {
			validate: "rejects",
		}),
		mode: "000",
	},
	text(
		"older-keys",
		`scrollback-limit = 10000000
background-blur-radius = 20
bold-is-bright = true
macos-dock-drop-behavior = window
tab-sidebar-enabled = true
`,
		"keys the engine renamed or replaced, and a YEN key that no engine knows",
		{
			validate: "rejects",
			names: ":tab-sidebar-enabled: unknown field",
			shown: [
				"scrollback-limit-bytes = 10000000",
				"background-blur = 20",
				"bold-color = bright",
				"macos-dock-drop-behavior = new-window",
			],
		},
	),
	{
		id: "older-file-name",
		main: "config",
		files: [{ name: "config", text: VALID }],
		why: "the file name before 1.3.0",
		validate: "accepts",
		shown: GOOD_LINES,
		theme_loads: true,
	},
];

/** Preferences of an older version, with a value of the wrong type and an unknown key; they start with no config file. */
const PREF_SEED = [
	["YENNotificationVolume", "float", "0.4"],
	["YENNotificationSoundGeneral", "string", "custom:yen-retired-custom"],
	["YENNotificationVolumeBuild", "string", "loud"],
	["YENConfigRunUnknownKey", "string", "x"],
] as const;
export const PREFS_LAUNCH = "prefs-older";

/** Every launch starts with no update check and no persistent sessions, so launches stay independent. */
const PREF_BASE = [
	["SUEnableAutomaticChecks", "bool", "false"],
	["com.yenchat.yen.persistentSessions", "bool", "false"],
] as const;

export const LAUNCHES: string[] = [
	...CONFIG_FIXTURES.map((f) => f.id),
	PREFS_LAUNCH,
];

/** The bytes of one fixture file. */
export function fixtureBytes(file: FixtureFile): Buffer {
	if (file.long_line !== undefined)
		return Buffer.from(`font-family = ${"a".repeat(file.long_line)}\n`);
	return file.base64 !== undefined
		? Buffer.from(file.base64, "base64")
		: Buffer.from(file.text ?? "", "utf8");
}

const sha = (b: Buffer | string) =>
	createHash("sha256").update(b).digest("hex");

/** Every fixture file by its path in the archive, with its digest. */
export const fixtureDigests = (): [string, string][] =>
	CONFIG_FIXTURES.flatMap((f) =>
		f.files.map((file): [string, string] => [
			`${f.id}/${file.name}`,
			sha(fixtureBytes(file)),
		]),
	);

// ---- guest scripts ----

const key = (prefix: string, id: string) =>
	`${prefix}_${id.replaceAll("-", "_")}`;
const quoted = (s: string) => `'${s.replaceAll("'", `'\\''`)}'`;

const NOT_RUNNING = `if pgrep -x yen > /dev/null; then echo "app_running=yes"; exit 1; fi`;
const SUPPORT = "$HOME/Library/Application Support/com.yenchat.yen";
const SAVED =
	"$HOME/Library/Saved Application State/com.yenchat.yen.savedState";

/** Check the pushed fixture archive, unpack it and prove every file by digest. */
export function fixturesScript(archiveSha256: string): string {
	if (!/^[0-9a-f]{64}$/.test(archiveSha256))
		throw new Error("unsafe fixture digest");
	const files = fixtureDigests();
	return `set -e
test "$(shasum -a 256 "${RUN_DIR}/fx.tgz" | cut -d' ' -f1)" = "${archiveSha256}"
mkdir -p "${FX}"
tar -xzf "${RUN_DIR}/fx.tgz" -C "${FX}"
${files.map(([path, digest]) => `test "$(shasum -a 256 "${FX}/${path}" | cut -d' ' -f1)" = "${digest}"`).join("\n")}
echo "files_checked=${files.length}"
echo "marker=cf-fixtures"
`;
}

/** Copy one fixture into `dest` and set the main file's mode. */
const place = (f: ConfigFixture, dest: string): string =>
	[
		`mkdir -p "${dest}"`,
		...f.files.map((x) => `cp "${FX}/${f.id}/${x.name}" "${dest}/${x.name}"`),
		...(f.mode ? [`chmod ${f.mode} "${dest}/${f.main}"`] : []),
	].join("\n");

/**
 * `+validate-config` on each fixture, and `+show-config` with the fixture at
 * the XDG path of a home of its own. The real home's support folder is
 * absent, so no other config loads. A marker holds the exit, then whether the
 * output names what it must, or the numbers of the expected lines it lacks.
 */
export function readScript(): string {
	const env = Object.entries(COMMAND_ENV)
		.map(([k, v]) => `${k}=${v}`)
		.join(" ");
	const one = (f: ConfigFixture) => {
		const home = `${DIR}/home-${f.id}`;
		const dir = `${home}/.config/yen`;
		const run = `run "${home}" "${APP_EXE}"`;
		return `${place(f, dir)}
${run} +validate-config "--config-file=${dir}/${f.main}"
named=yes${f.names ? `; grep -qF -- ${quoted(f.names)} "$OUT" || named=no` : ""}
echo "${key("v", f.id)}=$code|$named"
${run} +show-config --no-pager
missing=""
${f.shown.map((line, i) => `grep -qxF -- ${quoted(line)} "$OUT" || missing="$missing ${i + 1}"`).join("\n")}
echo "${key("s", f.id)}=$code|\${missing# }"`;
	};
	return `set -e
${NOT_RUNNING}
test ! -e "${SUPPORT}" || /bin/rm -R "${SUPPORT}"
mkdir -p "${DIR}/tmp"
OUT="${DIR}/out.txt"
run() {
  home=$1; shift
  code=0
  perl -e 'alarm shift; exec @ARGV' ${COMMAND_LIMIT_SECONDS} /usr/bin/env -i HOME="$home" TMPDIR="${DIR}/tmp/" ${env} "$@" < /dev/null > "$OUT" 2>&1 || code=$?
}
echo "installed_exe_sha256=$(shasum -a 256 "${APP_EXE}" | cut -d' ' -f1)"
${CONFIG_FIXTURES.map(one).join("\n")}
echo "marker=cf-read"
`;
}

/** Whether the lines other than the theme are the same in two files; a launch may add or replace that one line. */
const KEPT = `perl -e 'local $/; my @t = map { open(my $f, "<:raw", $_) or die; my $x = <$f> // ""; $x =~ s/^theme = [^\\n]*\\n?//mg; $x =~ s/\\n+\\z//; $x } @ARGV; print $t[0] eq $t[1] ? "yes" : "no"'`;

/**
 * Reset the app's state, place the fixture where the app reads it, launch the
 * installed app by path, watch it for LAUNCH_ALIVE_SECONDS, end it by its
 * pid, and compare the config file with the one placed.
 */
export function launchScript(launch: string): string {
	if (!LAUNCHES.includes(launch)) throw new Error("unsafe launch");
	const f = CONFIG_FIXTURES.find((x) => x.id === launch);
	const prefs = [...PREF_BASE, ...(f ? [] : PREF_SEED)].map(
		([k, type, value]) =>
			`defaults write com.yenchat.yen ${k} -${type} ${quoted(value)}`,
	);
	const live = `${SUPPORT}/${f?.main ?? "config.yen"}`;
	const original = `${FX}/${f?.id}/${f?.main}`;
	const compare = f
		? `chmod 644 "${live}"
echo "same_bytes=$(cmp -s "${original}" "${live}" && echo yes || echo no)"
echo "lines_kept=$(${KEPT} "${original}" "${live}")"
echo "same_mtime=$([ "$mtime" = "$(stat -f %Fm "${live}")" ] && echo yes || echo no)"`
		: "";
	return `set -e
${NOT_RUNNING}
test ! -e "${SUPPORT}" || /bin/rm -R "${SUPPORT}"
test ! -e "${SAVED}" || /bin/rm -R "${SAVED}"
defaults delete com.yenchat.yen > /dev/null 2>&1 || true
${prefs.join("\n")}
${f ? `${place(f, SUPPORT)}\nmtime=$(stat -f %Fm "${live}")` : ""}
${REPORTS}
installers() { pgrep -f '${INSTALLER}' | wc -l | tr -d ' '; }
panes() { pgrep -x login | wc -l | tr -d ' '; }
own=$(reports "$OWN_REPORTS"); system=$(reports "$SYSTEM_REPORTS"); crash_before=$((own + system)); inst_before=$(installers); panes_before=$(panes)
sleep 1
open -a "${APP_PATH}"
pid=""; i=0
while [ -z "$pid" ] && [ $i -lt ${LAUNCH_PID_SECONDS * 2} ]; do pid=$(pgrep -x yen | head -1 || true); [ -n "$pid" ] || sleep 0.5; i=$((i+1)); done
alive=0; at_end=no; ended=died; panes_open=0
if [ -n "$pid" ]; then
  echo "app_executable=$(ps -o comm= -p "$pid" || echo gone)"
  while [ $alive -lt ${LAUNCH_ALIVE_SECONDS} ] && kill -0 "$pid" 2> /dev/null; do sleep 1; alive=$((alive+1)); done
  panes_open=$(( $(panes) - panes_before ))
  if [ "$(ps -o comm= -p "$pid" || true)" = "${APP_EXE}" ]; then
    at_end=yes
    kill -TERM "$pid"
    i=0; while kill -0 "$pid" 2> /dev/null && [ $i -lt 40 ]; do sleep 0.5; i=$((i+1)); done
    if kill -0 "$pid" 2> /dev/null; then kill -KILL "$pid"; ended=kill; else ended=term; fi
  fi
fi
sleep 3
echo "alive_seconds=$alive"
echo "alive_at_end=$at_end"
echo "ended_by=$ended"
echo "panes=$panes_open"
own=$(reports "$OWN_REPORTS"); system=$(reports "$SYSTEM_REPORTS")
echo "crash_new=$((own + system - crash_before))"
echo "installer_new=$(( $(installers) - inst_before ))"
${compare}
echo "marker=cf-launch-${launch}"
`;
}

// ---- host-side parsing ----

export interface Read {
	validate_exit: number;
	named: boolean;
	show_exit: number;
	/** The numbers, from 1, of the expected lines `+show-config` did not print. */
	missing: number[];
}

export interface Launch {
	from_installed: boolean;
	alive_seconds: number;
	alive_at_end: boolean;
	ended_by: string;
	/** The panes that were open at the end of the watch. */
	panes: number;
	crash_new: number;
	installer_new: number;
	/** The config file after the launch against the one placed; null with no config file. */
	config: {
		same_bytes: boolean;
		same_mtime: boolean;
		lines_kept: boolean;
	} | null;
}

type KV = Map<string, string>;

function whole(value: string | undefined, name: string): number {
	if (!/^-?\d+$/.test(value ?? "")) throw new Error(`no ${name} was printed`);
	return Number(value);
}

function yes(kv: KV, name: string): boolean {
	const value = kv.get(name);
	if (value !== "yes" && value !== "no")
		throw new Error(`no ${name} was printed`);
	return value === "yes";
}

export function readOf(kv: KV, id: string): Read {
	const [validate, named] = (kv.get(key("v", id)) ?? "").split("|");
	const [show, missing] = (kv.get(key("s", id)) ?? "").split("|");
	if (missing === undefined) throw new Error(`no result of ${id} was printed`);
	return {
		validate_exit: whole(validate, `${id} exit`),
		named: named === "yes",
		show_exit: whole(show, `${id} exit`),
		missing: missing.split(" ").filter(Boolean).map(Number),
	};
}

export const launchOf = (kv: KV, id: string): Launch => ({
	from_installed: kv.get("app_executable") === APP_EXE,
	alive_seconds: whole(kv.get("alive_seconds"), "alive_seconds"),
	alive_at_end: yes(kv, "alive_at_end"),
	ended_by: kv.get("ended_by") ?? "none",
	panes: whole(kv.get("panes"), "panes"),
	crash_new: whole(kv.get("crash_new"), "crash_new"),
	installer_new: whole(kv.get("installer_new"), "installer_new"),
	config:
		id === PREFS_LAUNCH
			? null
			: {
					same_bytes: yes(kv, "same_bytes"),
					same_mtime: yes(kv, "same_mtime"),
					lines_kept: yes(kv, "lines_kept"),
				},
});

/** The digest of the plan: the fixtures and every script the guest runs. */
export const planSha256 = (): string =>
	sha(
		canonicalJson({
			fixtures: fixtureDigests(),
			scripts: [
				fixturesScript("0".repeat(64)),
				readScript(),
				...LAUNCHES.map(launchScript),
			].map(sha),
		}),
	);
