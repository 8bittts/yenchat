// The synthetic 1.313 home for upgrade acceptance (`_docs/16-rebuild.md` →
// Upgrade from 1.313). Every value is invented. The builder writes each
// must-carry and must-not-touch location the inventory can reproduce as
// files, and names the Phase 2 capture for each one it cannot write faithfully.
//
// A file that holds the fixture's own absolute home path (a session record, a
// background image line) is digested with that path written as `$HOME`, so two
// builds in different folders give the same manifest.

import {
	chmodSync,
	mkdirSync,
	readdirSync,
	readFileSync,
	statSync,
	writeFileSync,
} from "node:fs";
import { dirname, join, relative } from "node:path";
import { sha256 } from "../../lib/rebuild-data";
import { type PlistValue, xmlPlist } from "./upgrade-plist";

export const FIXTURE_PANE = "0F1E2D3C-4B5A-4978-8695-A4B3C2D1E0F9";
const ZMX_DIGEST = "0".repeat(64);
const SUPPORT = "Library/Application Support/com.yenchat.yen";
const PREFS = "Library/Preferences/com.yenchat.yen.plist";
const TRUSTED_ROOT = "/Users/dev/src/fixture-project";

/** One coverage decision for a UPS row. */
export interface Coverage {
	status: "written" | "partial" | "phase2";
	files: string[];
	/** For `partial` and `phase2`: the exact Phase 2 capture steps. */
	steps: string[];
}

const b = (bool: boolean): PlistValue => ({ bool });
const s = (string: string): PlistValue => ({ string });
const r = (real: number): PlistValue => ({ real });
const STREAMS = ["General", "Build", "Usage"];
const perStream = (prefix: string, values: PlistValue[]) =>
	Object.fromEntries(
		STREAMS.map((name, i) => [`${prefix}${name}`, values[i] as PlistValue]),
	);

/** Inventory preference key → the defaults keys and invented values written for it. */
export function preferenceValues(
	home: string,
): Record<string, Record<string, PlistValue>> {
	const media = `${home}/${SUPPORT}/MovingWallpaper/YouTube/fixture.1080p.mp4`;
	const one = (key: string, value: PlistValue) => ({ [key]: value });
	const y = "com.yenchat.yen.";
	return {
		NSWindowLastPosition: one("NSWindowLastPosition", {
			array: [r(120), r(80), r(960), r(640)],
		}),
		SecureInput: one("SecureInput", b(true)),
		YENNotificationBannerWhenFocused: one(
			"YENNotificationBannerWhenFocused",
			b(true),
		),
		"YENNotificationDelivery*": perStream("YENNotificationDelivery", [
			s("banner_sound"),
			s("sound_only"),
			s("off"),
		]),
		"YENNotificationSound*": perStream("YENNotificationSound", [
			s("system:Glass"),
			s("yen:jp-the-cat"),
			s("none"),
		]),
		YENNotificationSoundWhenFocused: one(
			"YENNotificationSoundWhenFocused",
			b(false),
		),
		"YENNotificationVolume*": perStream("YENNotificationVolume", [
			r(0.5),
			r(0.8),
			r(1),
		]),
		[`${y}backgroundImage.scope`]: one(
			`${y}backgroundImage.scope`,
			s("whole-window"),
		),
		[`${y}browser.splitEnabled`]: one(`${y}browser.splitEnabled`, b(false)),
		[`${y}browser.terminalLinkCaptureEnabled`]: one(
			`${y}browser.terminalLinkCaptureEnabled`,
			b(false),
		),
		[`${y}dictationLiveTranscriptPreviewEnabled`]: one(
			`${y}dictationLiveTranscriptPreviewEnabled`,
			b(false),
		),
		[`${y}dictationPaused`]: one(`${y}dictationPaused`, b(true)),
		[`${y}dictationSelectedInputDeviceUID`]: one(
			`${y}dictationSelectedInputDeviceUID`,
			s("FixtureMicrophoneUID"),
		),
		[`${y}dictationTranslateTargetLanguage`]: one(
			`${y}dictationTranslateTargetLanguage`,
			s("fr"),
		),
		[`${y}hasCompletedSetup`]: one(`${y}hasCompletedSetup`, b(true)),
		[`${y}hasDismissedSetup`]: one(`${y}hasDismissedSetup`, b(true)),
		[`${y}movingWallpaper.desktopFiles`]: one(
			`${y}movingWallpaper.desktopFiles`,
			{
				array: [
					{
						dict: {
							displayID: { integer: 1 },
							displayUUID: s("00000000-0000-4000-8000-000000000001"),
							path: s(media),
							spaceID: { integer: 3 },
							spaceIndex: { integer: 1 },
							youtubeURL: s("https://www.youtube.com/watch?v=fixture0001"),
						},
					},
				],
			},
		),
		[`${y}movingWallpaper.enabled`]: one(
			`${y}movingWallpaper.enabled`,
			b(true),
		),
		[`${y}movingWallpaper.isMuted`]: one(
			`${y}movingWallpaper.isMuted`,
			b(true),
		),
		[`${y}movingWallpaper.persistenceSchemaVersion`]: one(
			`${y}movingWallpaper.persistenceSchemaVersion`,
			{ integer: 3 },
		),
		[`${y}movingWallpaper.wallpaperMode`]: one(
			`${y}movingWallpaper.wallpaperMode`,
			s("perDesktop"),
		),
		[`${y}paneStyle`]: one(`${y}paneStyle`, s("compact")),
		[`${y}persistentSessionOrphanGraceSeconds`]: one(
			`${y}persistentSessionOrphanGraceSeconds`,
			r(7200),
		),
		[`${y}persistentSessionReaperIntervalSeconds`]: one(
			`${y}persistentSessionReaperIntervalSeconds`,
			r(900),
		),
		[`${y}persistentSessions`]: one(`${y}persistentSessions`, b(true)),
		[`${y}scratchpadEnabled`]: one(`${y}scratchpadEnabled`, b(true)),
		[`${y}scratchpadSize`]: one(`${y}scratchpadSize`, {
			dict: { height: r(360), width: r(480) },
		}),
		[`${y}showTokenUsage`]: one(`${y}showTokenUsage`, b(true)),
		[`${y}splitPaneLabelsEnabled`]: one(`${y}splitPaneLabelsEnabled`, b(true)),
		[`${y}splitPaneLabelsWorktreeNamingEnabled`]: one(
			`${y}splitPaneLabelsWorktreeNamingEnabled`,
			b(false),
		),
		[`${y}tabSidebarEnabled`]: one(`${y}tabSidebarEnabled`, b(true)),
		[`${y}tabSidebarPersistentVisible`]: one(
			`${y}tabSidebarPersistentVisible`,
			b(true),
		),
		[`${y}tabSidebarPresentationMode`]: one(
			`${y}tabSidebarPresentationMode`,
			s("persistent"),
		),
		[`${y}tokenUsage.cursorPlan`]: one(`${y}tokenUsage.cursorPlan`, b(false)),
		[`${y}tokenUsage.display`]: one(
			`${y}tokenUsage.display`,
			s("Top provider"),
		),
		[`${y}tokenUsage.firedLimitAlerts`]: one(
			`${y}tokenUsage.firedLimitAlerts`,
			{
				array: [s("claude|Session|80|1767225600")],
			},
		),
		[`${y}tokenUsage.limitAlerts`]: one(`${y}tokenUsage.limitAlerts`, b(true)),
		[`${y}tokenUsage.twoColumns`]: one(`${y}tokenUsage.twoColumns`, b(true)),
		[`${y}translateOnDictateEnabled`]: one(
			`${y}translateOnDictateEnabled`,
			b(true),
		),
		[`${y}windowBorder.aura`]: one(`${y}windowBorder.aura`, b(true)),
		[`${y}windowBorder.auraColor`]: one(
			`${y}windowBorder.auraColor`,
			s("#3A7BD5"),
		),
		[`${y}windowBorder.auraPulse`]: one(
			`${y}windowBorder.auraPulse`,
			s("slow"),
		),
		[`${y}windowBorder.colorMode`]: one(
			`${y}windowBorder.colorMode`,
			s("manual"),
		),
		[`${y}windowBorder.enabled`]: one(`${y}windowBorder.enabled`, b(true)),
		[`${y}windowBorder.focusedPalette`]: one(
			`${y}windowBorder.focusedPalette`,
			s("ocean"),
		),
		[`${y}windowBorder.radius`]: one(`${y}windowBorder.radius`, r(12)),
		[`${y}windowBorder.scope`]: one(
			`${y}windowBorder.scope`,
			s("focused-split"),
		),
		[`${y}windowBorder.spark`]: one(`${y}windowBorder.spark`, b(true)),
		[`${y}windowBorder.sparkSpeed`]: one(
			`${y}windowBorder.sparkSpeed`,
			s("superSlow"),
		),
		[`${y}windowBorder.unfocusedPalette`]: one(
			`${y}windowBorder.unfocusedPalette`,
			s("graphite"),
		),
		[`${y}windowBorder.width`]: one(`${y}windowBorder.width`, r(3)),
	};
}

const IMPORT_PREFS = [
	"On a disposable macOS user with 1.313 installed and quit, run `defaults import com.yenchat.yen <fixture-home>/Library/Preferences/com.yenchat.yen.plist`; CFPreferences ignores $HOME, so the file is never copied into place.",
];

/** Preference keys the fixture cannot write faithfully, with the capture steps. */
export const PHASE2_PREFS: Record<string, string[]> = {
	TerminalDefaultLevel: [
		"In 1.313 on a disposable user, choose Window > Float on Top, then Use as Default.",
		"Quit YEN and run `defaults export com.yenchat.yen -`, then record the type and bytes stored under TerminalDefaultLevel.",
		"Add the captured value to the fixture builder with its exact plist type.",
	],
};

const TRUST_FILES = [
	"workflow",
	"share",
	"lsp",
	"env",
	"devcontainer",
	"debug",
].map((name) => `.config/yen/ide/trusted-${name}-projects`);

/** Coverage of every must-carry and must-not-touch location row. */
export const LOCATION_COVERAGE: Record<string, Coverage> = {
	"UPS-app-support.backgrounds": {
		status: "written",
		files: [`${SUPPORT}/backgrounds/fixture.png`],
		steps: [],
	},
	"UPS-app-support.scratchpad": {
		status: "written",
		files: [`${SUPPORT}/scratchpad.txt`],
		steps: [],
	},
	"UPS-app-support.wallpaper-media": {
		status: "partial",
		files: [`${SUPPORT}/MovingWallpaper/YouTube/fixture.1080p.mp4`],
		steps: [
			"The fixture file is a placeholder, not a playable video; to check playback, replace it with any short H.264 clip of your own under the same name before the run.",
			"A Photos or Finder wallpaper needs bookmark data, which only macOS can create: in 1.313 pick a local video for one desktop, quit, and export the desktopFiles array with `defaults export com.yenchat.yen -`.",
		],
	},
	"UPS-config.app-support": {
		status: "written",
		files: [`${SUPPORT}/config.yen`],
		steps: [],
	},
	"UPS-config.custom-icon": {
		status: "written",
		files: [".config/yen/YEN.icns"],
		steps: [],
	},
	"UPS-config.includes": {
		status: "written",
		files: [`${SUPPORT}/fixture-extra.yen`],
		steps: [],
	},
	"UPS-config.themes": {
		status: "written",
		files: [".config/yen/themes/fixture-theme"],
		steps: [],
	},
	"UPS-config.xdg": {
		status: "written",
		files: [".config/yen/config.yen"],
		steps: [],
	},
	"UPS-config.legacy": {
		status: "written",
		files: [`${SUPPORT}/config`, ".config/yen/config"],
		steps: [],
	},
	"UPS-home.agents": {
		status: "partial",
		files: [".config/yen/agents/timeline.log"],
		steps: [
			"With HOME set to the fixture home, run the 1.313 bundle's `Contents/Resources/bin/yen agents start` and `yen agents note` once in a scratch repository.",
			"Copy the files it writes under .config/yen/agents/{sessions,notes,workspaces} into the fixture with invented names.",
		],
	},
	"UPS-home.claude-statusline-block": {
		status: "written",
		files: [".claude/settings.json", ".claude/statusline.sh"],
		steps: [],
	},
	"UPS-home.ide-records": {
		status: "partial",
		files: [".config/yen/ide/timeline.log"],
		steps: [
			"With HOME set to the fixture home, run the 1.313 bundle's `yen ide verify`, `yen ide history` and `yen ide profile` once in a scratch repository.",
			"Copy the files written under .config/yen/ide/{history,profiles,evidence,verify} into the fixture with invented names.",
		],
	},
	"UPS-home.ide-trust": { status: "written", files: TRUST_FILES, steps: [] },
	"UPS-home.shell-startup": {
		status: "written",
		files: [".zshrc", ".bashrc"],
		steps: [],
	},
	"UPS-external.ai-tool-logs": {
		status: "written",
		files: [
			".claude/projects/fixture-project/fixture-session.jsonl",
			".codex/sessions/fixture.jsonl",
		],
		steps: [],
	},
	"UPS-external.ssh-config": {
		status: "written",
		files: [".ssh/config"],
		steps: [],
	},
	"UPS-state.crash": {
		status: "written",
		files: [".local/state/yen/crash/fixture.yencrash"],
		steps: [],
	},
	"UPS-prefs.debug-domain": {
		status: "written",
		files: ["Library/Preferences/com.yenchat.yen.debug.plist"],
		steps: [
			"Import it with `defaults import com.yenchat.yen.debug <file>` on the disposable user.",
		],
	},
	"UPS-prefs.domain": {
		status: "written",
		files: [PREFS],
		steps: IMPORT_PREFS,
	},
	"UPS-session.records": {
		status: "partial",
		files: [
			`.local/state/yen/zmx/${FIXTURE_PANE}.owner`,
			`.local/state/yen/zmx/${FIXTURE_PANE}.zmx`,
		],
		steps: [
			"The `.tty` record is written by the zmx daemon while a session runs; capture it with the live session (UPG-live-session).",
		],
	},
	"UPS-session.socket-dir": {
		status: "phase2",
		files: [".local/state/yen/zmx"],
		steps: [
			"A socket exists only while a zmx daemon runs; the live-session check (UPG-live-session) starts one under 1.313.",
		],
	},
	"UPS-session.binaries": {
		status: "phase2",
		files: [],
		steps: [
			"Open one pane with Keep Sessions Running on in 1.313, then list .local/state/yen/zmx/bin and record the zmx-<sha256> name and the bundled zmx digest.",
		],
	},
	"UPS-restoration.saved-state": {
		status: "phase2",
		files: [],
		steps: [
			"In 1.313 on a disposable user with `window-save-state = always`, open two windows, one with a vertical split and a pane label, one Quick Terminal and one remote pane.",
			"Quit with Cmd+Q, then copy $HOME/Library/Saved Application State/com.yenchat.yen.savedState into the capture folder outside the repository; AppKit encrypts data.data, so only its digest and size are recorded.",
		],
	},
	"UPS-keychain.cursor-plan": {
		status: "phase2",
		files: [],
		steps: [
			"On a disposable user, connect an invented Cursor key in 1.313's token menu, then check `security find-generic-password -s com.yenchat.yen.token-usage -a cursor-plan` finds the item without printing it.",
		],
	},
	"UPS-system.grants": {
		status: "phase2",
		files: [],
		steps: [
			"On a disposable user, grant 1.313 microphone, speech recognition, accessibility and notifications and turn on Launch at Login, then list them with `tccutil` and `sfltool dumpbtm` before and after the upgrade.",
		],
	},
	"UPS-system.delivered-notifications": {
		status: "phase2",
		files: [],
		steps: [
			"In 1.313, post a notification from a pane with `printf '\\e]9;fixture\\a'`, leave it in Notification Center, upgrade, then click it.",
		],
	},
	"UPS-home.install-location": {
		status: "phase2",
		files: [],
		steps: [
			"Install the signed 1.313 DMG into /Applications on the disposable user before the upgrade.",
		],
	},
	"UPS-home.remote-terminfo": {
		status: "phase2",
		files: [],
		steps: [
			"Written on a remote Mac; the second-Mac remote attach run checks it.",
		],
	},
	"UPS-external.claude-binary": {
		status: "phase2",
		files: [],
		steps: [
			"Executable of another tool; the fixture places none, and the check is that the upgrade writes nothing under .claude/local or .local/bin.",
		],
	},
	"UPS-external.file-browser": {
		status: "phase2",
		files: [],
		steps: [
			"Run the bundled file browser once in 1.313 and list where Yazi writes its state before and after the upgrade.",
		],
	},
	"UPS-prefs.system-screencapture": {
		status: "phase2",
		files: [],
		steps: [
			"Record `defaults export com.apple.screencapture -` digests before and after the upgrade.",
		],
	},
	"UPS-prefs.system-hotkeys": {
		status: "phase2",
		files: [],
		steps: [
			"Record `defaults export com.apple.symbolichotkeys -` digests before and after the upgrade.",
		],
	},
	"UPS-prefs.system-dock-trackpad": {
		status: "phase2",
		files: [],
		steps: [
			"Record `defaults export com.apple.dock -` and the global domain digests before and after the upgrade.",
		],
	},
};

// A 1x1 transparent PNG.
const PNG = Buffer.from(
	"iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGNgYGD4DwABBAEAwS2OUAAAAABJRU5ErkJggg==",
	"base64",
);

function icns(png: Buffer): Buffer {
	const chunk = Buffer.alloc(8);
	chunk.write("ic07", 0, "ascii");
	chunk.writeUInt32BE(8 + png.length, 4);
	const head = Buffer.alloc(8);
	head.write("icns", 0, "ascii");
	head.writeUInt32BE(16 + png.length, 4);
	return Buffer.concat([head, chunk, png]);
}

/** The statusline block 1.313 installs, taken from its Swift source. */
export function statuslineBlock(swiftSource: string, variable: string): string {
	const start = swiftSource.indexOf('#"""\n');
	const end = swiftSource.indexOf('"""#', start);
	if (start < 0 || end < 0)
		throw new Error("statusline block template not found");
	const body = swiftSource.slice(start + 5, end);
	const indent = /\n([ \t]*)$/.exec(body)?.[1] ?? "";
	const lines = body.slice(0, body.length - indent.length - 1).split("\n");
	// The template's last line is empty, so the block ends with one newline.
	return lines
		.map((line) => (line.startsWith(indent) ? line.slice(indent.length) : line))
		.join("\n")
		.replace("\\#(begin)", "# BEGIN YEN-CLAUDE-LIMITS")
		.replace("\\#(end)", "# END YEN-CLAUDE-LIMITS")
		.replaceAll("\\#(variable)", variable);
}

/** Relative path → content and mode for every fixture file. */
function fixtureFiles(
	home: string,
	blockSwift: string,
): Map<string, { bytes: Buffer; mode: number }> {
	const files = new Map<string, { bytes: Buffer; mode: number }>();
	const put = (path: string, content: string | Buffer, mode = 0o644) =>
		files.set(path, { bytes: Buffer.from(content), mode });
	const prefs = Object.assign({}, ...Object.values(preferenceValues(home)));
	put(PREFS, xmlPlist(prefs), 0o600);
	put(
		"Library/Preferences/com.yenchat.yen.debug.plist",
		xmlPlist({ "com.yenchat.yen.paneStyle": s("comfortable") }),
		0o600,
	);
	put(
		`${SUPPORT}/config.yen`,
		[
			"# YEN upgrade fixture: invented values",
			"font-size = 15",
			"font-family = Menlo",
			"font-family = Monaco",
			"theme = fixture-theme",
			`background-image = ${home}/${SUPPORT}/backgrounds/fixture.png`,
			"keybind = cmd+shift+k=clear_screen",
			"window-save-state = always",
			"auto-update = check",
			"config-file = ?fixture-extra.yen",
			"",
		].join("\n"),
	);
	put(`${SUPPORT}/fixture-extra.yen`, "cursor-style = bar\n");
	put(
		`${SUPPORT}/config`,
		"# legacy-named file 1.313 ignores while config.yen exists\nfont-size = 9\n",
	);
	put(".config/yen/config", "# legacy-named file\nfont-size = 9\n");
	put(
		".config/yen/config.yen",
		"mouse-hide-while-typing = true\ncopy-on-select = clipboard\n",
	);
	put(
		".config/yen/themes/fixture-theme",
		"background = #101418\nforeground = #e6e1cf\npalette = 0=#101418\npalette = 1=#f07178\ncursor-color = #ffcc66\n",
	);
	put(".config/yen/YEN.icns", icns(PNG));
	put(`${SUPPORT}/backgrounds/fixture.png`, PNG);
	put(`${SUPPORT}/scratchpad.txt`, "Fixture scratchpad\n- invented note\n");
	put(
		`${SUPPORT}/MovingWallpaper/YouTube/fixture.1080p.mp4`,
		"placeholder: not a video\n",
	);
	put(
		`.local/state/yen/zmx/${FIXTURE_PANE}.owner`,
		"com.yenchat.yen\n/Applications/YEN.app\n4242\n",
		0o600,
	);
	put(
		`.local/state/yen/zmx/${FIXTURE_PANE}.zmx`,
		`${home}/.local/state/yen/zmx/bin/zmx-${ZMX_DIGEST}`,
		0o600,
	);
	put(
		".claude/settings.json",
		'{\n  "statusLine": {\n    "type": "command",\n    "command": "bash ~/.claude/statusline.sh"\n  }\n}\n',
	);
	put(
		".claude/statusline.sh",
		`#!/bin/bash\ninput=$(cat)\nprintf 'fixture statusline\\n'\n\n${statuslineBlock(blockSwift, "input")}`,
		0o755,
	);
	for (const path of TRUST_FILES) put(path, `${TRUSTED_ROOT}\n`);
	const line = `2026-01-02T03:04:05Z\tverify\t${TRUSTED_ROOT}\tok\tfixture\n`;
	put(".config/yen/ide/timeline.log", line);
	put(".config/yen/agents/timeline.log", line.replace("verify", "session"));
	put(".zshrc", "# fixture zshrc\nexport FIXTURE_ZSH=1\n");
	put(".bashrc", "# fixture bashrc\nexport FIXTURE_BASH=1\n");
	put(
		".ssh/config",
		"Host fixture-host\n  HostName 192.0.2.10\n  User dev\n",
		0o600,
	);
	put(
		".claude/projects/fixture-project/fixture-session.jsonl",
		'{"type":"fixture","usage":{"input_tokens":1}}\n',
	);
	put(".codex/sessions/fixture.jsonl", '{"type":"fixture"}\n');
	put(
		".local/state/yen/crash/fixture.yencrash",
		"fixture crash envelope\n",
		0o600,
	);
	return files;
}

const PRIVATE_DIRS = [".local/state/yen/zmx", ".ssh"];

export interface ManifestEntry {
	path: string;
	kind: "file" | "directory";
	mode: string;
	size: number;
	sha256: string;
}

/** Write the fixture into `home`, which must be empty or absent. */
export function buildFixture(home: string, blockSwift: string): void {
	mkdirSync(home, { recursive: true });
	if (readdirSync(home).length > 0) throw new Error(`${home} is not empty`);
	for (const [path, file] of fixtureFiles(home, blockSwift)) {
		const full = join(home, path);
		mkdirSync(dirname(full), { recursive: true, mode: 0o755 });
		writeFileSync(full, file.bytes);
		chmodSync(full, file.mode);
	}
	// Folder modes must not depend on the caller's umask.
	const paths: string[] = [];
	walk(home, home, paths);
	for (const path of paths) {
		if (statSync(join(home, path)).isDirectory())
			chmodSync(join(home, path), 0o755);
	}
	for (const dir of PRIVATE_DIRS) chmodSync(join(home, dir), 0o700);
}

function walk(root: string, dir: string, out: string[]): void {
	for (const name of readdirSync(dir).sort()) {
		const full = join(dir, name);
		out.push(relative(root, full));
		if (statSync(full).isDirectory()) walk(root, full, out);
	}
}

/** Every file and folder under `home`, digested with `home` written as `$HOME`. */
export function manifestOf(home: string): ManifestEntry[] {
	const paths: string[] = [];
	walk(home, home, paths);
	return paths.sort().map((path) => {
		const info = statSync(join(home, path));
		const mode = (info.mode & 0o777).toString(8).padStart(4, "0");
		if (info.isDirectory()) {
			return { path, kind: "directory", mode, size: 0, sha256: "" };
		}
		const normalized = Buffer.from(
			readFileSync(join(home, path))
				.toString("latin1")
				.replaceAll(home, "$HOME"),
			"latin1",
		);
		return {
			path,
			kind: "file",
			mode,
			size: normalized.length,
			sha256: sha256(normalized),
		};
	});
}

export interface CoverageResult {
	coverage: Record<string, Coverage & { keys: string[] }>;
	findings: { where: string; problem: string }[];
}

function preferenceCoverage(
	row: { id: string; inventoryKey: string },
	values: Record<string, Record<string, PlistValue>>,
): (Coverage & { keys: string[] }) | null {
	const written = values[row.inventoryKey];
	if (written) {
		return {
			status: "written",
			files: [PREFS],
			steps: IMPORT_PREFS,
			keys: Object.keys(written).sort(),
		};
	}
	const steps = PHASE2_PREFS[row.inventoryKey];
	return steps ? { status: "phase2", files: [], steps, keys: [] } : null;
}

function coverageFor(
	id: string,
	prefKeys: Map<string, string>,
	values: Record<string, Record<string, PlistValue>>,
): (Coverage & { keys: string[] }) | null {
	const inventoryKey = prefKeys.get(id);
	if (inventoryKey) return preferenceCoverage({ id, inventoryKey }, values);
	const location = LOCATION_COVERAGE[id];
	return location ? { ...location, keys: [] } : null;
}

/**
 * The coverage of every must-carry and must-not-touch UPS row. `prefKeys`
 * maps a preference row ID to its inventory key. A row without coverage, a
 * coverage entry for no row, and a covered file the manifest lacks all fail.
 */
export function fixtureCoverage(
	rows: { id: string; carry: string }[],
	prefKeys: Map<string, string>,
	manifestPaths: Set<string>,
): CoverageResult {
	const values = preferenceValues("$HOME");
	const coverage: CoverageResult["coverage"] = {};
	const findings: CoverageResult["findings"] = [];
	const ids = new Set(rows.map((row) => row.id));
	for (const row of rows) {
		if (row.carry === "may-rebuild") continue;
		const entry = coverageFor(row.id, prefKeys, values);
		if (!entry) {
			findings.push({
				where: row.id,
				problem: `${row.carry} row without fixture coverage`,
			});
			continue;
		}
		for (const file of entry.files) {
			if (!manifestPaths.has(file))
				findings.push({ where: row.id, problem: `fixture lacks ${file}` });
		}
		coverage[row.id] = entry;
	}
	for (const id of Object.keys(LOCATION_COVERAGE)) {
		if (!ids.has(id))
			findings.push({ where: id, problem: "coverage for an unknown row" });
	}
	return { coverage, findings };
}
