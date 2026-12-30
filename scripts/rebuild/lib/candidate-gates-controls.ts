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
import { ENGINE_LIBRARY } from "./candidate-root";
import { REPO_ROOT } from "./host";
import { LIBRARY_INPUT, SLICE } from "./vt-pin";

export interface Control {
	id: string;
	kind: "control" | "gap";
	subject: "bundle" | "inputs";
	/** What the change does, as one clause. */
	change: string;
	/** The paths it touches, from the bundle or the inputs folder. */
	paths: string[];
	/** For a control that takes a file away: that file, from the bundle or the inputs folder. */
	removes?: string;
	/** Make the change under `dir`; a returned allowlist replaces the gate's own. */
	apply: (dir: string, ctx: GateContext) => string | undefined;
	/** The reasons each failing gate must give, and no other; empty for a measured control. */
	expect: Record<string, string[]>;
	staticVT?: Record<string, string[]>;
	/**
	 * For a control that puts back an executable as it was built: that file.
	 * The run measures its reasons from the built file (`unstrippedFingerprints`)
	 * and records them, so no count of one build is typed here.
	 */
	measured?: string;
	/** The change in a candidate without the engine, whose input is the released library. */
	library?: Pick<Control, "change" | "paths" | "removes" | "apply" | "expect">;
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
	["build-path:home_folder", /\/Users\/[^/]/g],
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

/** Give a symbol another name of the same length wherever the file holds it as a whole string. */
function renameSymbol(path: string, from: string, to: string): void {
	const data = readFileSync(path);
	const [old, next] = [from, to].map((n) => Buffer.from(`\0${n}\0`));
	if (!old || !next || old.length !== next.length)
		throw new Error("the new name has another length");
	let at = data.indexOf(old);
	if (at < 0) throw new Error(`no symbol ${from} in the library`);
	for (; at >= 0; at = data.indexOf(old, at + 1)) next.copy(data, at);
	writeFileSync(path, data);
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

type Change = Pick<Control, "apply" | "paths" | "removes">;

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

const remove = (path: string): Change => ({
	...on(path, (full) => rmSync(full)),
	removes: path,
});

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

/** Make an executable load the released engine library where it loaded the system library. */
function linkReleasedEngine(full: string): void {
	tool("/usr/bin/xcrun", [
		"install_name_tool",
		"-change",
		"/usr/lib/libSystem.B.dylib",
		"@rpath/libghostty-vt.dylib",
		full,
	]);
}

// ---------------------------------------------------------------- controls

const RES = "Contents/Resources";
const BIN = `${RES}/bin`;
const SPARKLE = "Contents/Frameworks/Sparkle.framework/Versions/B";
const UPDATER = `${SPARKLE}/Updater.app/Contents/Info.plist`;
const PLIST = "Contents/Info.plist";
const APP_FILE = "Contents/MacOS/yen";
const HELPER = `${BIN}/yen-vidthumb`;
const COMPONENTS = "ThirdPartyComponents.txt";
const SOURCE_NOTICES = "yen-terminal/customizations/notices";
const VENDOR = "yen-terminal/customizations/vendor";
const ENGINE = "yen-terminal/ghostty/macos/YENKit.xcframework";
const ENGINE_HEADER = "macos-arm64/Headers/yen.h";
const LIBRARY = `${LIBRARY_INPUT}/${SLICE}`;
const LIBRARY_ARCHIVE = "libghostty-vt.a";
const LIBRARY_HEADER = "Headers/ghostty/vt.h";
const SPARKLE_PIN =
	/^(Project: https:\/\/sparkle-project\.org.*\nVersion: )\S+/m;

/** A value with a credential's shape, joined at run time and never recorded. */
export const CREDENTIAL = ["AK", "IA", "Q7".repeat(8)].join("");
const UPSTREAM_ID = "com.mitchellh.ghostty";
const CACHE_PATH = "/src/.zig-global-cache/p/x";
const RESOURCE_LIST = "scripts/lib/bundle-required-resources.txt";
const listed = readFileSync(join(REPO_ROOT, RESOURCE_LIST), "utf8")
	.split("\n")
	.filter((line) => /^[^#\s]/.test(line)).length;
/** What the linked-engine gate says of a copy of zmx, which holds an engine of its own. */
const zmxCopy = (path: string): string =>
	`${path}: duplicate engine outside the app and zmx: zig-module`;
const zmxName = (path: string): string =>
	`binary:ghostty|app:${path}|libghostty`;
const listFailure = (failed: number): string =>
	`${failed} of ${listed} required resource entries failed; the list is <repo>/${RESOURCE_LIST}`;

/** The name may stand in a notice only while the notice is the tracked file. */
const noticeAllowance = (name: string): string =>
	`text:allowance|app:${RES}/Notices/${name}|differs from ${SOURCE_NOTICES}/${name}`;

const BUNDLE_CONTROLS: Omit<Control, "kind" | "subject">[] = [
	{
		id: "missing-notice",
		change: "remove the zmx notice",
		...remove(`${RES}/Notices/zmx.txt`),
		expect: {
			"bundled-notices": [`license notice not bundled: ${RES}/Notices/zmx.txt`],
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
		change: "remove the vendored zmx",
		...remove(`${BIN}/zmx`),
		expect: {
			"required-resources": [
				`[bundled-tools] missing file: ${BIN}/zmx`,
				listFailure(1),
			],
			"vendor-audit": ["Bundled app missing binary: zmx"],
			"linked-engines": ["(bundle): expected one zmx executable, found 0"],
		},
	},
	{
		id: "changed-tool",
		change: "change one byte of the code of the vendored zmx",
		...on(`${BIN}/zmx`, flipCode),
		expect: {
			"vendor-audit": ["Bundled binary differs from its baseline pin: zmx"],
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
		...on(`${BIN}/extra-tool`, (f, dir) => copyTo(join(dir, BIN, "zmx"), f)),
		expect: {
			"vendor-audit": [
				`Undeclared Mach-O file in the bundle: ${BIN}/extra-tool`,
			],
			"bin-inventory": [
				"Unexpected Mach-O binary not in REQUIRED_APP_BINS: extra-tool",
			],
			"linked-engines": [zmxCopy(`${BIN}/extra-tool`)],
			fingerprints: [zmxName(`${BIN}/extra-tool`)],
		},
	},
	{
		id: "undeclared-macho",
		change: "add a Mach-O file that no list names to Resources/lib",
		...on(`${RES}/lib/extra-tool`, (f, dir) =>
			copyTo(join(dir, BIN, "zmx"), f),
		),
		expect: {
			"vendor-audit": [
				`Undeclared Mach-O file in the bundle: ${RES}/lib/extra-tool`,
			],
			"linked-engines": [zmxCopy(`${RES}/lib/extra-tool`)],
			fingerprints: [zmxName(`${RES}/lib/extra-tool`)],
		},
	},
	{
		id: "second-engine",
		change: "make the app executable load the released engine library too",
		...on(APP_FILE, linkReleasedEngine),
		expect: {
			"linked-engines": [
				`${APP_FILE}: two engines in one executable: internal-framework, release-dynamic`,
			],
		},
		staticVT: {
			"linked-engines": [
				`${APP_FILE}: two engines in one executable: release-static, release-dynamic`,
			],
		},
	},
	{
		id: "undeclared-architecture",
		change: "add an x86_64 slice to the vendored zmx",
		...on(`${BIN}/zmx`, addIntelSlice),
		expect: {
			"bundle-arch": [
				`Mach-O file is not arm64-only: ${BIN}/zmx (archs: x86_64 arm64)`,
			],
			"vendor-audit": ["Bundled app binary is not arm64-only: zmx"],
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
		change: "remove the allowlist rule for the names in yazi",
		paths: [],
		apply: (_dir, ctx) => {
			const path = join(ctx.scratch, "tmp/allowlist.txt");
			copyFileSync(ctx.allowlist, path);
			replaceIn(path, /^.*Resources\/bin\/yazi:.*\n/m, "");
			return path;
		},
		expect: {
			fingerprints: [`binary:ghostty|app:${BIN}/yazi|<long sample>`],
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
		change: "give Sparkle's updater another bundle identifier",
		...setKey(UPDATER, "CFBundleIdentifier", "com.example.other"),
		expect: {
			"bundle-identifiers": [
				`Nested bundle ID incorrect: com.example.other (expected org.sparkle-project.Sparkle.Updater) in ${UPDATER}`,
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
		change: "remove the zmx notice from the sources",
		...remove(`${SOURCE_NOTICES}/zmx.txt`),
		expect: {
			"source-notices": [
				`license notice missing for a vendored component: ${SOURCE_NOTICES}/zmx.txt`,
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
		change: "remove the vendored zmx from the inputs",
		...remove(`${VENDOR}/zmx/zmx`),
		expect: {
			"vendored-inputs": ["vendored zmx/zmx is missing"],
		},
	},
	{
		id: "input-bad-hash",
		change: "change one byte of the vendored zmx in the inputs",
		...on(`${VENDOR}/zmx/zmx`, flipCode),
		expect: {
			"vendored-inputs": ["vendored zmx/zmx has another digest"],
		},
	},
	{
		id: "input-undeclared",
		change: "add a file that no baseline pins to the inputs",
		...on(`${VENDOR}/zmx/extra-tool`, (f, dir) =>
			copyTo(join(dir, VENDOR, "zmx/zmx"), f),
		),
		expect: { "vendored-inputs": ["vendored zmx/extra-tool has no pin"] },
	},
	{
		id: "engine-missing",
		change: "remove the engine header from the engine artifact",
		...remove(`${ENGINE}/${ENGINE_HEADER}`),
		expect: {
			"engine-artifact": [`engine: missing file ${ENGINE_HEADER}`],
		},
		library: {
			change: "remove a header from the released library",
			...remove(`${LIBRARY}/${LIBRARY_HEADER}`),
			expect: { "engine-artifact": [`library: missing ${LIBRARY_HEADER}`] },
		},
	},
	{
		id: "engine-changed-header",
		change: "add a line to the engine header",
		...on(`${ENGINE}/${ENGINE_HEADER}`, (f) => appendFileSync(f, "\n")),
		expect: {
			"engine-artifact": [
				`engine: digest differs for ${ENGINE_HEADER}, and only the library may`,
			],
		},
		library: {
			change: "add a line to a header of the released library",
			...on(`${LIBRARY}/${LIBRARY_HEADER}`, (f) => appendFileSync(f, "\n")),
			expect: { "engine-artifact": [`library: changed ${LIBRARY_HEADER}`] },
		},
	},
	{
		id: "engine-changed-symbol",
		change: "rename one symbol of the engine library",
		...on(`${ENGINE}/${ENGINE_LIBRARY}`, (f) =>
			renameSymbol(f, "_yen_app_new", "_yen_app_nex"),
		),
		expect: { "engine-artifact": ["engine: the library's symbols differ"] },
		library: {
			change: "rename one symbol of the released library",
			...on(`${LIBRARY}/${LIBRARY_ARCHIVE}`, (f) =>
				renameSymbol(f, "_ghostty_terminal_new", "_ghostty_terminal_nex"),
			),
			expect: { "engine-artifact": [`library: changed ${LIBRARY_ARCHIVE}`] },
		},
	},
	{
		id: "engine-undeclared",
		change: "add a library that is not declared to the engine artifact",
		...on(`${ENGINE}/macos-arm64/extra.a`, (f) => writeFileSync(f, "x")),
		expect: {
			"engine-artifact": ["engine: undeclared file macos-arm64/extra.a"],
		},
		library: {
			change: "add a library that the release does not hold",
			...on(`${LIBRARY}/extra.a`, (f) => writeFileSync(f, "x")),
			expect: { "engine-artifact": ["library: undeclared extra.a"] },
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

/** The changes for a candidate with the engine, or with the released library in its place. */
export const controlsOf = (library: boolean): Control[] =>
	CONTROLS.map((c) => (library && c.library ? { ...c, ...c.library } : c));
