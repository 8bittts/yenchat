// The changes `08-candidate-gates.ts` makes to a copy of the candidate and of
// its inputs, one at a time (`_docs/16-rebuild.md` → Candidate root →
// Candidate gates). A control names every gate that must fail and the exact
// reasons it must give; every other gate of its subject must pass. A gap is a
// change that every gate passes, with what a gate would need to catch it.

import { spawnSync } from "node:child_process";
import {
	appendFileSync,
	copyFileSync,
	mkdirSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import type { GateContext } from "./candidate-gates-run";

export interface Control {
	id: string;
	kind: "control" | "gap";
	subject: "bundle" | "inputs";
	/** What the change does, as one clause. */
	change: string;
	/** The paths it touches, from the bundle or the inputs folder. */
	paths: string[];
	/** Make the change under `dir`; a returned allowlist replaces the gate's own. */
	apply: (dir: string, ctx: GateContext) => string | undefined;
	/** The reasons each failing gate must give, and no other; empty for a measured control. */
	expect: Record<string, string[]>;
	/**
	 * For a control that puts back an executable as it was built: that file.
	 * The run measures its reasons from the built file (`unstrippedFingerprints`)
	 * and records them, so no count of one build is typed here.
	 */
	measured?: string;
	/** For a gap: why no gate sees it and what one would need. */
	needs?: string;
}

// ------------------------------------------------------------------ Mach-O

const THIN = 0xfeedfacf;
const FAT = 0xcafebabe;
const ARM64 = 0x0100000c;

interface Region {
	offset: number;
	size: number;
}

/** The offset of the arm64 slice of a thin or universal file. */
function sliceOf(data: Buffer): number {
	if (data.readUInt32LE(0) === THIN) return 0;
	if (data.readUInt32BE(0) !== FAT) throw new Error("not a Mach-O file");
	for (let i = 0; i < data.readUInt32BE(4); i++) {
		const at = 8 + i * 20;
		if (data.readUInt32BE(at) === ARM64) return data.readUInt32BE(at + 8);
	}
	throw new Error("no arm64 slice");
}

const nameAt = (data: Buffer, at: number): string =>
	data.toString("latin1", at, at + 16).replace(/\0+$/, "");

function sectionIn(data: Buffer, at: number, name: string): Region | null {
	for (let i = 0; i < data.readUInt32LE(at + 64); i++) {
		const s = at + 72 + i * 80;
		if (nameAt(data, s) === name)
			return {
				size: Number(data.readBigUInt64LE(s + 40)),
				offset: data.readUInt32LE(s + 48),
			};
	}
	return null;
}

/** A named section, or the symbol table's strings as `symbols`, as a file range. */
export function regionOf(data: Buffer, name: string): Region {
	const slice = sliceOf(data);
	let at = slice + 32;
	for (let i = 0; i < data.readUInt32LE(slice + 16); i++) {
		const command = data.readUInt32LE(at);
		const found =
			command === 0x19
				? sectionIn(data, at, name)
				: command === 0x2 && name === "symbols"
					? {
							offset: data.readUInt32LE(at + 16),
							size: data.readUInt32LE(at + 20),
						}
					: null;
		if (found) return { offset: slice + found.offset, size: found.size };
		at += data.readUInt32LE(at + 4);
	}
	throw new Error(`no ${name} in the file`);
}

/**
 * The classes of the release scanner's symbol-table rules
 * (`scripts/lib/build-paths.sh` → `executable_findings`) that a file as built
 * holds: a name that is an absolute path, and the two names of the scanner's
 * pattern list that a YEN build writes into its own symbols.
 */
export const MEASURED_CLASSES: readonly (readonly [string, RegExp])[] = [
	["build-path:symbol_table", /^\//g],
	["symbols:ghostty", /ghostty/gi],
	["symbols:release_local", /ReleaseLocal/g],
];

/**
 * The fingerprints the scanner must give for an executable put back as it
 * was built, measured from the file itself: the strings of its symbol table,
 * read from the LC_SYMTAB string table by this reader and not by the
 * scanner's tools. A class the file does not hold gives no line. A file that
 * is not thin, has no symbol table, or names no build path fails closed,
 * because the control would then test nothing.
 */
export function unstrippedFingerprints(
	built: string,
	file: string,
): Record<string, string[]> {
	const data = readFileSync(join(built, file));
	if (data.length < 32 || data.readUInt32LE(0) !== THIN)
		throw new Error(`${file} as built is not a thin 64-bit Mach-O file`);
	const { offset, size } = regionOf(data, "symbols");
	if (size === 0 || offset + size > data.length)
		throw new Error(`${file} as built has no symbol table to read`);
	const names = data.toString("latin1", offset, offset + size).split("\0");
	const lines: string[] = [];
	for (const [kind, pattern] of MEASURED_CLASSES) {
		const count = names.reduce(
			(n, name) => n + (name.match(pattern)?.length ?? 0),
			0,
		);
		if (count > 0) lines.push(`${kind}|app:${file}|count=${count}`);
	}
	if (!lines[0]?.startsWith("build-path:symbol_table|"))
		throw new Error(
			`${file} as built has no build path in its symbol table; the control would test nothing`,
		);
	return { fingerprints: lines.sort() };
}

/** Change the byte in the middle of a Mach-O file's code. */
function flipCode(path: string): void {
	const data = readFileSync(path);
	const { offset, size } = regionOf(data, "__text");
	const at = offset + Math.floor(size / 2);
	data[at] = (data[at] as number) ^ 1;
	writeFileSync(path, data);
}

/** Write `text` over the first string of a region that is long enough, filled with spaces. */
export function overwriteString(
	path: string,
	region: string,
	text: string,
): void {
	const data = readFileSync(path);
	const { offset, size } = regionOf(data, region);
	let start = offset;
	for (let i = offset; i < offset + size; i++) {
		const byte = data[i] as number;
		if (byte >= 0x20 && byte < 0x7f) continue;
		if (i - start >= text.length) {
			data.write(text.padEnd(i - start), start, "latin1");
			writeFileSync(path, data);
			return;
		}
		start = i + 1;
	}
	throw new Error(`no string of ${text.length} characters in ${region}`);
}

// ----------------------------------------------------------------- changes

function tool(cmd: string, args: string[]): void {
	const r = spawnSync(cmd, args, {
		encoding: "utf8",
		env: { NODE_ENV: "test", PATH: "/usr/bin:/bin" },
	});
	if (r.status !== 0) throw new Error(`${cmd} ${args[0]}: ${r.stderr}`);
}

function replaceIn(path: string, from: string | RegExp, to: string): void {
	const text = readFileSync(path, "utf8");
	const next = text.replace(from, to);
	if (next === text) throw new Error(`${path}: nothing to change`);
	writeFileSync(path, next);
}

function copyTo(from: string, to: string): void {
	mkdirSync(dirname(to), { recursive: true });
	copyFileSync(from, to);
}

type Change = Pick<Control, "apply" | "paths">;

const on = (
	path: string,
	edit: (full: string, dir: string, ctx: GateContext) => void,
): Change => ({
	paths: [path],
	apply: (dir, ctx) => {
		edit(join(dir, path), dir, ctx);
		return undefined;
	},
});

const remove = (path: string): Change => on(path, (full) => rmSync(full));

const setKey = (plist: string, key: string, value: string): Change =>
	on(plist, (full) =>
		tool("/usr/bin/plutil", ["-replace", key, "-string", value, full]),
	);

/** A universal copy of a tool, with the x86_64 slice of a Sparkle file. */
function addIntelSlice(full: string, dir: string, ctx: GateContext): void {
	const intel = join(ctx.scratch, "tmp/intel");
	const both = join(ctx.scratch, "tmp/both");
	const source = join(dir, SPARKLE, "Autoupdate");
	tool("/usr/bin/lipo", [source, "-thin", "x86_64", "-output", intel]);
	tool("/usr/bin/lipo", ["-create", full, intel, "-output", both]);
	copyFileSync(both, full);
}

function raiseBinaryFloor(full: string, _dir: string, ctx: GateContext): void {
	const out = join(ctx.scratch, "tmp/raised");
	tool("/usr/bin/xcrun", [
		"vtool",
		"-set-build-version",
		"macos",
		"28.0",
		"28.0",
		"-replace",
		"-output",
		out,
		full,
	]);
	copyFileSync(out, full);
}

// ---------------------------------------------------------------- controls

const RES = "Contents/Resources";
const BIN = `${RES}/bin`;
const SPARKLE = "Contents/Frameworks/Sparkle.framework/Versions/B";
const DOCK = "Contents/PlugIns/DockTilePlugin.plugin/Contents/Info.plist";
const PLIST = "Contents/Info.plist";
const APP_FILE = "Contents/MacOS/yen";
const DOCK_FILE =
	"Contents/PlugIns/DockTilePlugin.plugin/Contents/MacOS/DockTilePlugin";
const HELPER = `${BIN}/yen-vidthumb`;
const COMPONENTS = "ThirdPartyComponents.txt";
const SOURCE_NOTICES = "yen-terminal/customizations/notices";
const VENDOR = "yen-terminal/customizations/vendor";
const ENGINE = "yen-terminal/ghostty/macos/YENKit.xcframework";
const SPARKLE_PIN =
	/^(Project: https:\/\/sparkle-project\.org.*\nVersion: )\S+/m;

/** A value with a credential's shape, joined at run time and never recorded. */
export const CREDENTIAL = ["AK", "IA", "Q7".repeat(8)].join("");
const UPSTREAM_ID = "com.mitchellh.ghostty";
const CACHE_PATH = "/src/.zig-global-cache/p/x";
const listFailure = (failed: number): string =>
	`${failed} of 37 required resource entries failed; the list is <repo>/scripts/lib/bundle-required-resources.txt`;

/** The name may stand in a notice only while the notice is the tracked file. */
const noticeAllowance = (name: string): string =>
	`text:allowance|app:${RES}/Notices/${name}|differs from ${SOURCE_NOTICES}/${name}`;

const BUNDLE_CONTROLS: Omit<Control, "kind" | "subject">[] = [
	{
		id: "missing-notice",
		change: "remove the fd notice",
		...remove(`${RES}/Notices/fd.txt`),
		expect: {
			"bundled-notices": [`license notice not bundled: ${RES}/Notices/fd.txt`],
		},
	},
	{
		id: "notice-other-pin",
		change: "name another Sparkle version in the component notice",
		...on(`${RES}/Notices/${COMPONENTS}`, (f) =>
			replaceIn(f, SPARKLE_PIN, "$10.0.0"),
		),
		expect: {
			"bundled-notices": [
				`bundled license notice differs from its source: ${RES}/Notices/${COMPONENTS}`,
			],
			fingerprints: [noticeAllowance(COMPONENTS)],
		},
	},
	{
		id: "engine-attribution",
		change: "remove the copyright line from the engine notice",
		...on(`${RES}/Notices/TerminalEngine.txt`, (f) =>
			replaceIn(f, /^Copyright \(c\).*\n/m, ""),
		),
		expect: {
			"bundled-notices": [
				`bundled license notice differs from its source: ${RES}/Notices/TerminalEngine.txt`,
			],
			fingerprints: [noticeAllowance("TerminalEngine.txt")],
		},
	},
	{
		id: "missing-tool",
		change: "remove the vendored fd",
		...remove(`${BIN}/fd`),
		expect: { "vendor-audit": ["Bundled app missing binary: fd"] },
	},
	{
		id: "changed-tool",
		change: "change one byte of the code of the vendored fd",
		...on(`${BIN}/fd`, flipCode),
		expect: {
			"vendor-audit": ["Bundled binary differs from its baseline pin: fd"],
		},
	},
	{
		id: "changed-sparkle",
		change: "change one byte of the code of Sparkle's Autoupdate",
		...on(`${SPARKLE}/Autoupdate`, flipCode),
		expect: {
			"vendor-audit": [
				"Sparkle's Versions/B/Autoupdate differs from its package pin (arm64)",
			],
		},
	},
	{
		id: "undeclared-tool",
		change: "add a Mach-O file that no list names to Resources/bin",
		...on(`${BIN}/extra-tool`, (f, dir) => copyTo(join(dir, BIN, "fd"), f)),
		expect: {
			"vendor-audit": [
				`Undeclared Mach-O file in the bundle: ${BIN}/extra-tool`,
			],
			"bin-inventory": [
				"Unexpected Mach-O binary not in REQUIRED_APP_BINS: extra-tool",
			],
		},
	},
	{
		id: "undeclared-macho",
		change: "add a Mach-O file that no list names to Resources/lib",
		...on(`${RES}/lib/extra-tool`, (f, dir) => copyTo(join(dir, BIN, "fd"), f)),
		expect: {
			"vendor-audit": [
				`Undeclared Mach-O file in the bundle: ${RES}/lib/extra-tool`,
			],
		},
	},
	{
		id: "undeclared-architecture",
		change: "add an x86_64 slice to the vendored fd",
		...on(`${BIN}/fd`, addIntelSlice),
		expect: {
			"bundle-arch": [
				`Mach-O file is not arm64-only: ${BIN}/fd (archs: x86_64 arm64)`,
			],
			"vendor-audit": ["Bundled app binary is not arm64-only: fd"],
		},
	},
	{
		id: "missing-resource",
		change: "remove the xterm-yen terminfo entry",
		...remove(`${RES}/terminfo/78/xterm-yen`),
		expect: {
			"required-resources": [
				`[terminfo] missing file: ${RES}/terminfo/78/xterm-yen`,
				listFailure(1),
			],
		},
	},
	{
		id: "composed-name",
		change: "add a file with a composed accented name",
		...on(`${RES}/${"é".normalize("NFC")}.txt`, (f) => writeFileSync(f, "x\n")),
		expect: {
			"path-names": [
				"1 composed path names; a copy from the release image would break the signature",
			],
		},
	},
	{
		id: "name-in-cli",
		change: "add a comment with the upstream name to the bundled shell CLI",
		...on(`${BIN}/yen`, (f) => appendFileSync(f, "# Ghostty\n")),
		expect: {
			fingerprints: [`binary:ghostty|app:${BIN}/yen|# Ghostty`],
		},
	},
	{
		id: "name-in-text",
		change: "add a comment with the upstream name to a bundled shell library",
		...on(`${RES}/lib/common.sh`, (f) => appendFileSync(f, "# Ghostty\n")),
		expect: {
			fingerprints: [`text:ghostty|app:${RES}/lib/common.sh|# Ghostty`],
		},
	},
	{
		id: "name-in-allowed-text",
		change:
			"add a comment with the upstream name to a file that has an allowance",
		...on(`${RES}/yen/shell-integration/bash/bash-preexec.sh`, (f) =>
			appendFileSync(f, "# Ghostty\n"),
		),
		expect: {
			fingerprints: [
				`text:ghostty|app:${RES}/yen/shell-integration/bash/bash-preexec.sh|# Ghostty`,
			],
		},
	},
	{
		id: "name-in-path",
		change: "add a file with the upstream name",
		...on(`${RES}/ghostty.txt`, (f) => writeFileSync(f, "x\n")),
		expect: {
			fingerprints: [`path:ghostty|app:${RES}/ghostty.txt|${RES}/ghostty.txt`],
		},
	},
	{
		id: "name-in-binary",
		change: "put the upstream identifier in a helper's string section",
		...on(HELPER, (f) => overwriteString(f, "__cstring", UPSTREAM_ID)),
		expect: {
			fingerprints: [
				`binary:com_mitchellh_ghostty|app:${HELPER}|${UPSTREAM_ID}`,
				`binary:ghostty|app:${HELPER}|${UPSTREAM_ID}`,
			],
		},
	},
	{
		id: "name-in-symbols",
		change: "put the upstream identifier in a helper's symbol table",
		...on(HELPER, (f) => overwriteString(f, "symbols", UPSTREAM_ID)),
		expect: {
			fingerprints: [
				`symbols:com_mitchellh_ghostty|app:${HELPER}|count=1`,
				`symbols:ghostty|app:${HELPER}|count=1`,
			],
		},
	},
	{
		id: "home-path-in-binary",
		change: "put a home folder path in a helper's string section",
		...on(HELPER, (f) =>
			overwriteString(f, "__cstring", ["", "Users", "dev", "src"].join("/")),
		),
		expect: {
			fingerprints: [`build-path:home_folder|app:${HELPER}|count=1`],
		},
	},
	{
		id: "unstripped-app",
		change: "put back the app executable as it was built",
		...on(APP_FILE, (f, _dir, ctx) => copyTo(join(ctx.built, APP_FILE), f)),
		expect: {},
		measured: APP_FILE,
	},
	{
		id: "unstripped-dock-tile",
		change: "put back the Dock tile plug-in as it was built",
		...on(DOCK_FILE, (f, _dir, ctx) => copyTo(join(ctx.built, DOCK_FILE), f)),
		expect: {},
		measured: DOCK_FILE,
	},
	{
		id: "debug-symbols",
		change: "add an entry with a dSYM's name to the app",
		...on(`${RES}/YEN.app.dSYM`, (f) => writeFileSync(f, "x\n")),
		expect: {
			fingerprints: [
				`build-path:dsym|app:${RES}/YEN.app.dSYM|debug symbols in the app`,
			],
		},
	},
	{
		id: "path-in-binary",
		change: "put a compiler cache path in a helper's string section",
		...on(HELPER, (f) => overwriteString(f, "__cstring", CACHE_PATH)),
		expect: {
			fingerprints: [`binary:zig_global_cache|app:${HELPER}|${CACHE_PATH}`],
		},
	},
	{
		id: "unapproved-identifier",
		change: "remove the allowlist rule for the names in ya",
		paths: [],
		apply: (_dir, ctx) => {
			const path = join(ctx.scratch, "tmp/allowlist.txt");
			copyFileSync(ctx.allowlist, path);
			replaceIn(path, /^.*Resources\/bin\/ya:.*\n/m, "");
			return path;
		},
		expect: {
			fingerprints: [`binary:ghostty|app:${BIN}/ya|<long sample>`],
		},
	},
	{
		id: "raised-plist-floor",
		change: "raise the app's LSMinimumSystemVersion to 28.0",
		...setKey(PLIST, "LSMinimumSystemVersion", "28.0"),
		expect: {
			"macos-floor": [`<app>/${PLIST} requires 28.0, expected 27.0`],
		},
	},
	{
		id: "raised-binary-floor",
		change: "raise a helper's deployment target to 28.0",
		...on(HELPER, raiseBinaryFloor),
		expect: {
			"macos-floor": [
				`<app>/${HELPER} (arm64) targets 'MACOS 28.0', expected MACOS 27.0`,
			],
		},
	},
	{
		id: "other-app-identifier",
		change: "give the app another bundle identifier",
		...setKey(PLIST, "CFBundleIdentifier", "com.example.other"),
		expect: {
			"bundle-identifiers": [
				"Bundle ID incorrect: com.example.other (expected com.yenchat.yen)",
			],
		},
	},
	{
		id: "other-nested-identifier",
		change: "give the Dock tile plug-in another bundle identifier",
		...setKey(DOCK, "CFBundleIdentifier", "com.example.other"),
		expect: {
			"bundle-identifiers": [
				`Nested bundle ID incorrect: com.example.other (expected com.yenchat.yen-dock-tile) in ${DOCK}`,
			],
		},
	},
	{
		id: "missing-cli",
		change: "remove the bundled shell CLI",
		...remove(`${BIN}/yen`),
		expect: {
			"bundled-cli": ["CLI not bundled"],
			"required-resources": [
				`[cli-resources] missing file: ${BIN}/yen`,
				listFailure(1),
			],
		},
	},
	{
		id: "credential-in-plist",
		change: "add a credential-shaped value to Info.plist",
		...on(PLIST, (f) =>
			tool("/usr/bin/plutil", ["-insert", "Extra", "-string", CREDENTIAL, f]),
		),
		expect: {
			"plist-urls": [`credential-pattern|<app>/${PLIST}|<line with the value>`],
			"bundle-credentials": [`Credential-shaped value in the app: ${PLIST}`],
		},
	},
	{
		id: "credential-in-text",
		change: "add a credential-shaped value to a bundled shell library",
		...on(`${RES}/lib/common.sh`, (f) =>
			appendFileSync(f, `# ${CREDENTIAL}\n`),
		),
		expect: {
			"bundle-credentials": [
				`Credential-shaped value in the app: ${RES}/lib/common.sh`,
			],
		},
	},
];

const INPUT_CONTROLS: Omit<Control, "kind" | "subject">[] = [
	{
		id: "source-missing-notice",
		change: "remove the fd notice from the sources",
		...remove(`${SOURCE_NOTICES}/fd.txt`),
		expect: {
			"source-notices": [
				`license notice missing for a vendored component: ${SOURCE_NOTICES}/fd.txt`,
			],
		},
	},
	{
		id: "source-notice-other-pin",
		change: "name another Sparkle version in the source component notice",
		...on(`${SOURCE_NOTICES}/${COMPONENTS}`, (f) =>
			replaceIn(f, SPARKLE_PIN, "$10.0.0"),
		),
		expect: { "notice-pins": ["notice section at another pin: sparkle"] },
	},
	{
		id: "input-missing",
		change: "remove the vendored fd from the inputs",
		...remove(`${VENDOR}/fd/fd`),
		expect: {
			"vendored-inputs": ["declared input vendor/fd/fd was not provided"],
		},
	},
	{
		id: "input-bad-hash",
		change: "change one byte of the vendored fd in the inputs",
		...on(`${VENDOR}/fd/fd`, flipCode),
		expect: {
			"vendored-inputs": ["input vendor/fd/fd has another digest"],
		},
	},
	{
		id: "input-undeclared",
		change: "add a tool that the manifest does not declare to the inputs",
		...on(`${VENDOR}/fd/extra-tool`, (f, dir) =>
			copyTo(join(dir, VENDOR, "fd/fd"), f),
		),
		expect: { "vendored-inputs": ["undeclared input vendor/fd/extra-tool"] },
	},
	{
		id: "engine-missing",
		change: "remove the engine header from the engine artifact",
		...remove(`${ENGINE}/macos-arm64/Headers/yen.h`),
		expect: {
			"engine-artifact": ["engine: missing file macos-arm64/Headers/yen.h"],
		},
	},
	{
		id: "engine-bad-hash",
		change: "change the last byte of the engine library",
		...on(`${ENGINE}/macos-arm64/libyen-internal.a`, (f) => {
			const data = readFileSync(f);
			data[data.length - 1] = (data[data.length - 1] as number) ^ 1;
			writeFileSync(f, data);
		}),
		expect: {
			"engine-artifact": [
				"engine: digest differs for macos-arm64/libyen-internal.a",
			],
		},
	},
	{
		id: "engine-undeclared",
		change: "add a library that is not declared to the engine artifact",
		...on(`${ENGINE}/macos-arm64/extra.a`, (f) => writeFileSync(f, "x")),
		expect: {
			"engine-artifact": ["engine: undeclared file macos-arm64/extra.a"],
		},
	},
];

/** Every change a gate must see and none sees; empty when each has its gate. */
const GAPS: Omit<Control, "kind" | "subject" | "expect">[] = [];

export const CONTROLS: Control[] = [
	...BUNDLE_CONTROLS.map(
		(c): Control => ({ ...c, kind: "control", subject: "bundle" }),
	),
	...INPUT_CONTROLS.map(
		(c): Control => ({ ...c, kind: "control", subject: "inputs" }),
	),
	...GAPS.map(
		(c): Control => ({ ...c, kind: "gap", subject: "bundle", expect: {} }),
	),
];
