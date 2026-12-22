// The populated 1.313 home the guest runs start from (`_docs/16-rebuild.md` →
// Upgrade from 1.313): the preferences, config files, session records and
// media a 1.313 install holds. Every value is invented.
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
// 1.313 names its zmx copy zmx-<16 lowercase hex> (a guest run showed
// zmx-a712610bc4cd166f); the reaper treats only that form as a copy.
const ZMX_DIGEST = "0".repeat(16);
const SUPPORT = "Library/Application Support/com.yenchat.yen";
const PREFS = "Library/Preferences/com.yenchat.yen.plist";
const TRUSTED_ROOT = "/Users/dev/src/fixture-project";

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

const TRUST_FILES = [
	"workflow",
	"share",
	"lsp",
	"env",
	"devcontainer",
	"debug",
].map((name) => `.config/yen/ide/trusted-${name}-projects`);

/** The flat preference domain one home holds. */
export function homePreferences(home: string): Record<string, PlistValue> {
	return Object.assign({}, ...Object.values(preferenceValues(home)));
}

// A 1x1 opaque black PNG with valid chunk checksums; 1.313 decodes the
// configured background image before it starts a pane, and a bad checksum
// leaves the window with no terminal (BDF-app.bad-background-no-pane).
const PNG = Buffer.from(
	"iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGNgYGD4DwABBAEAX+XDSwAAAABJRU5ErkJggg==",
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

type FileMap = Map<string, { bytes: Buffer; mode: number }>;

/** Relative path → content and mode for every fixture file of one home. */
function fixtureFiles(home: string, blockSwift: string): FileMap {
	const files: FileMap = new Map();
	const put = (path: string, content: string | Buffer, mode = 0o644) =>
		files.set(path, { bytes: Buffer.from(content), mode });
	put(PREFS, xmlPlist(homePreferences(home)), 0o600);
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
		0o644,
	);
	put(`.local/state/yen/zmx/${FIXTURE_PANE}.tty`, "/dev/ttys004", 0o600);
	put(
		`.local/state/yen/zmx/${FIXTURE_PANE}.zmx`,
		`${home}/.local/state/yen/zmx/bin/zmx-${ZMX_DIGEST}`,
		0o644,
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
