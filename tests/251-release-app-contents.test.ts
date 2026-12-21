// Two checks on the contents of a release app (`_docs/04-security.md` →
// Upstream Name in Text Files, Sparkle Executable Pins). The first part runs
// the fingerprint scan on fixture apps; the second compares universal stubs
// with pins, under new signatures and with one change at a time. The vendor
// audit's own use of the pins is in `tests/245`.
// Offline: no build beyond a C stub, no launch, no signing identity.

import {
	afterAll,
	beforeAll,
	describe,
	expect,
	setDefaultTimeout,
	test,
} from "bun:test";
import { spawnSync } from "node:child_process";
import {
	appendFileSync,
	chmodSync,
	cpSync,
	existsSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import {
	declaredArtifact,
	PINS_PATH,
	pinsOf,
	type SparklePins,
} from "../scripts/gen-sparkle-pins";
import { sha256 } from "../scripts/lib/rebuild-data";
import { spmPin } from "../scripts/lib/third-party-components";
import { addOwnExecutables } from "./fixtures/own-executables";

// Each scan starts strings, nm and otool for every file, which takes seconds on a busy Mac.
setDefaultTimeout(30_000);

const ROOT = process.cwd();
const SCAN = "scripts/13-scan-artifact-fingerprints.sh";
const ALLOWANCES = "scripts/release/text-allowances.json";
const RES = "Contents/Resources";
const NAME = "Ghostty";

const temps: string[] = [];
afterAll(() => {
	for (const t of temps) rmSync(t, { recursive: true, force: true });
});

function tempDir(): string {
	const dir = mkdtempSync(join(tmpdir(), "yen-app-contents-"));
	temps.push(dir);
	return dir;
}

function put(path: string, data: string | Uint8Array): void {
	mkdirSync(dirname(path), { recursive: true });
	writeFileSync(path, data);
}

function must(cmd: string, args: string[]): void {
	const r = spawnSync(cmd, args, { encoding: "utf8" });
	expect(r.status, `${cmd}: ${r.stderr}`).toBe(0);
}

// -------------------------------------------------------------- text files

/** An app with what every scan needs, and one text file. */
function textApp(): string {
	const app = join(tempDir(), "YEN.app");
	addOwnExecutables(app);
	put(join(app, RES, "locale/de/LC_MESSAGES/com.yenchat.yen.mo"), "YEN");
	// A library that no allowance names: an allowance holds its texts in
	// the real lib/common.sh, which this stand-in would not.
	put(join(app, RES, "lib/init.sh"), "#!/bin/bash\n# YEN\n");
	return app;
}

interface Scan {
	status: number | null;
	found: string[];
	out: string;
}

function scan(app: string, root = ROOT): Scan {
	const r = spawnSync("bash", [join(root, SCAN), "--app", app], {
		encoding: "utf8",
	});
	const out = `${r.stdout}${r.stderr}`;
	const found = [...out.matchAll(/^ {2}! (.+)$/gm)].map((m) => m[1] as string);
	return { status: r.status, found, out };
}

/** A checkout with its own copy of the scan, its libraries and the allowances. */
function scanCheckout(): string {
	const dir = tempDir();
	for (const path of ["scripts/lib", "scripts/release", SCAN])
		cpSync(join(ROOT, path), join(dir, path), { recursive: true });
	return dir;
}

/** The app's copy of each tracked file that an allowance names, and of its neighbors. */
function addSources(app: string): void {
	const copies = [
		["yen-cli/lib", "lib"],
		["yen-cli/commands", "commands"],
		["yen-terminal/customizations/notices", "Notices"],
		[
			"yen-terminal/customizations/shell-integration/zsh/.zshenv",
			"yen/shell-integration/zsh/.zshenv",
		],
		[
			"yen-terminal/ghostty/src/shell-integration/bash/bash-preexec.sh",
			"yen/shell-integration/bash/bash-preexec.sh",
		],
	] as const;
	for (const [from, to] of copies)
		cpSync(join(ROOT, from), join(app, RES, to), { recursive: true });
}

describe.skipIf(process.platform !== "darwin")("the text scan", () => {
	test("passes an app without the name and counts the files it read", () => {
		const r = scan(textApp());
		expect(r.found).toEqual([]);
		expect(r.status).toBe(0);
		expect(r.out).toMatch(/^RAN\|payload-scan\|.* text_files=1 /m);
	});

	test.each([
		["a shell library", "lib/init.sh", `x\n# ${NAME}\n`],
		["a file with no extension", "extra", `x\n# ${NAME}\n`],
		["a hidden file", "a/.hidden", `x\n# ${NAME}\n`],
		["a file with binary data", "a.dat", `\x01\x02\n# ${NAME}\n`],
	])("fails on the name in %s", (_, path, text) => {
		const app = textApp();
		put(join(app, RES, path), text);
		const r = scan(app);
		expect(r.found).toEqual([
			`text:ghostty|app:${RES}/${path}:2|${text.split("\n")[1]}`,
		]);
		expect(r.status).toBe(2);
	});

	test.each(["utf16le", "utf16be"])("fails on the name in %s text", (kind) => {
		const app = textApp();
		const data = Buffer.from(`"key" = "${NAME}";`, "utf16le");
		put(join(app, RES, "a.strings"), kind === "utf16be" ? data.swap16() : data);
		const r = scan(app);
		expect(r.found).toEqual([
			`text:ghostty|app:${RES}/a.strings:1|"key" = "${NAME}";`,
		]);
		expect(r.status).toBe(2);
	});

	test("passes the sources that ship, and needs every allowance for them", () => {
		const app = textApp();
		addSources(app);
		expect(scan(app).found).toEqual([]);

		// With no allowance in force, the files that hold the name are the list.
		const root = scanCheckout();
		const { allowances } = JSON.parse(
			readFileSync(join(ROOT, ALLOWANCES), "utf8"),
		) as { allowances: { path: string }[] };
		const other = [{ path: "other", reason: "x", same_as: "other" }];
		put(join(root, ALLOWANCES), JSON.stringify({ allowances: other }));
		const held = scan(app, root).found.map(
			(f) => /^text:[^|]+\|app:(.+?):\d+\|/.exec(f)?.[1] ?? f,
		);
		expect([...new Set(held)].sort()).toEqual(
			allowances.map((a) => a.path).sort(),
		);
	});

	const HELD = `${RES}/lib/common.sh`;
	const HELD_TEXT = '/yen-terminal/ghostty/zig-out/YEN.app/Contents/MacOS/yen"';

	test("fails on the name beside an allowed text", () => {
		const app = textApp();
		addSources(app);
		appendFileSync(join(app, HELD), `# ${NAME}\n`);
		const r = scan(app);
		expect(r.found).toEqual([
			expect.stringMatching(
				/^text:ghostty\|app:.*\/common\.sh:\d+\|# Ghostty$/,
			),
		]);
		expect(r.status).toBe(2);
	});

	test.each([
		["more often", (s: string) => `${s}\n# ${HELD_TEXT}\n`, 2],
		["less often", (s: string) => s.replace(HELD_TEXT, ""), 0],
	])("fails when an allowed text is there %s", (_, edit, count) => {
		const app = textApp();
		addSources(app);
		const path = join(app, HELD);
		writeFileSync(path, edit(readFileSync(path, "utf8")));
		const r = scan(app);
		expect(r.found).toEqual([
			`text:allowance|app:${HELD}|holds an allowed text ${count} times, not 1: ${HELD_TEXT}`,
		]);
		expect(r.status).toBe(2);
	});

	test("fails on a notice that is not the tracked one", () => {
		const app = textApp();
		addSources(app);
		const path = `${RES}/Notices/TerminalEngine.txt`;
		appendFileSync(join(app, path), `${NAME} is a terminal\n`);
		const r = scan(app);
		expect(r.found).toEqual([
			`text:allowance|app:${path}|differs from yen-terminal/customizations/notices/TerminalEngine.txt`,
		]);
		expect(r.status).toBe(2);
	});

	test("fails on an app with no text file", () => {
		const app = textApp();
		rmSync(join(app, RES, "lib"), { recursive: true });
		const r = scan(app);
		expect(r.found).toEqual(["text:missing|app|no text file to scan"]);
		expect(r.status).toBe(2);
	});

	test("fails on a file it cannot read", () => {
		const app = textApp();
		const path = join(app, RES, "lib/locked.sh");
		put(path, "x\n");
		chmodSync(path, 0);
		const r = scan(app);
		chmodSync(path, 0o644);
		expect(r.found).toEqual([
			"text:scan_error|app|the text files could not be scanned",
		]);
		expect(r.status).toBe(2);
	});

	const allowance = (entry: object) =>
		JSON.stringify({ allowances: [{ path: "a", reason: "x", ...entry }] });
	test.each([
		["is missing", null],
		["is empty", ""],
		["holds no entry", '{"allowances": []}'],
		["gives no reason", allowance({ reason: " ", same_as: "a" })],
		["covers a whole file", allowance({})],
		["allows an empty text", allowance({ holds: [{ text: "", count: 1 }] })],
		["allows no copy", allowance({ holds: [{ text: "a", count: 0 }] })],
	])("fails when the allowance list %s", (_, text) => {
		const root = scanCheckout();
		rmSync(join(root, ALLOWANCES));
		if (text !== null) put(join(root, ALLOWANCES), text);
		const r = scan(textApp(), root);
		expect(r.found).toEqual([
			"text:scan_error|app|the text files could not be scanned",
		]);
		expect(r.status).toBe(2);
	});
});

// ----------------------------------------------------------------- Sparkle

const TOOL = join(ROOT, "scripts/release/macho-code.py");
const FRAMEWORK = "Contents/Frameworks/Sparkle.framework";
const MARK = "fixture-code-marker";
const FILES = [
	"Versions/B/Sparkle",
	"Versions/B/Updater.app/Contents/MacOS/Updater",
];

const committedPins = (): SparklePins =>
	JSON.parse(readFileSync(join(ROOT, PINS_PATH), "utf8")) as SparklePins;

describe.skipIf(process.platform !== "darwin")("the Sparkle pins", () => {
	let stub = "";
	let pins = "";

	/** The stubs at the framework's paths, with the links a framework has. */
	function putFramework(dir: string): void {
		for (const name of FILES) {
			mkdirSync(dirname(join(dir, name)), { recursive: true });
			cpSync(stub, join(dir, name));
		}
		put(join(dir, "Versions/B/Resources/Info.plist"), "<plist/>");
		symlinkSync("B", join(dir, "Versions/Current"));
		symlinkSync("Versions/Current/Sparkle", join(dir, "Sparkle"));
	}

	function sparkleApp(): string {
		const app = join(tempDir(), "YEN.app");
		putFramework(join(app, FRAMEWORK));
		return app;
	}

	function check(app: string, list = pins): { status: number; out: string[] } {
		const r = spawnSync("python3", ["-I", TOOL, "sparkle", list, app], {
			encoding: "utf8",
		});
		return { status: r.status ?? -1, out: r.stdout.trim().split("\n") };
	}

	/** Change one byte of the code of one slice; the first slice is x86_64. */
	function flip(path: string, slice: "first" | "last"): void {
		const data = readFileSync(path);
		const at = slice === "first" ? data.indexOf(MARK) : data.lastIndexOf(MARK);
		expect(at).toBeGreaterThan(0);
		data[at] = (data[at] as number) ^ 1;
		writeFileSync(path, data);
	}

	beforeAll(() => {
		const dir = tempDir();
		stub = join(dir, "stub");
		// A file, because clang reads its input once per architecture.
		const source = `${stub}.c`;
		writeFileSync(
			source,
			`#include <stdio.h>\nint main(void) { return puts("${MARK}"); }\n`,
		);
		const arch = ["-arch", "x86_64", "-arch", "arm64"];
		must("xcrun", ["clang", ...arch, source, "-o", stub]);
		must("codesign", ["-f", "-s", "-", stub]);
		putFramework(join(dir, "framework"));
		const r = spawnSync(
			"python3",
			["-I", TOOL, "pins", join(dir, "framework")],
			{ encoding: "utf8" },
		);
		expect(r.status, r.stdout).toBe(0);
		const files = JSON.parse(r.stdout) as SparklePins["files"];
		expect(Object.keys(files)).toEqual(FILES);
		pins = join(dir, "pins.json");
		writeFileSync(pins, JSON.stringify({ files }));
	});

	test("pass the pinned files and count them", () => {
		expect(check(sparkleApp())).toEqual({
			status: 0,
			out: ["sparkle_files=2 sparkle_slices=4"],
		});
	});

	test("pass a file with a longer signature, which moves the second slice", () => {
		const app = sparkleApp();
		const file = join(app, FRAMEWORK, FILES[0] as string);
		const entitlements = join(dirname(app), "large.plist");
		put(
			entitlements,
			`<plist version="1.0"><dict><key>com.example.large</key><string>${"x".repeat(40_000)}</string></dict></plist>`,
		);
		must("codesign", ["-f", "-s", "-", "--entitlements", entitlements, file]);
		const second = (path: string) => readFileSync(path).readUInt32BE(36);
		expect(second(file)).toBeGreaterThan(second(stub));
		expect(check(app).status).toBe(0);
	});

	test.each([
		["first", "x86_64"],
		["last", "arm64"],
	] as const)(
		"fail on a changed byte in the %s slice, also under a new signature",
		(slice, arch) => {
			const app = sparkleApp();
			const file = join(app, FRAMEWORK, FILES[1] as string);
			flip(file, slice);
			const refused = {
				status: 1,
				out: [`Sparkle's ${FILES[1]} differs from its package pin (${arch})`],
			};
			expect(check(app)).toEqual(refused);
			must("codesign", ["-f", "-s", "-", file]);
			expect(check(app)).toEqual(refused);
		},
	);

	test("fail on a file that is gone, replaced by a link or not Mach-O", () => {
		const gone = {
			status: 1,
			out: [`Sparkle executable is missing: ${FILES[0]}`],
		};
		const app = sparkleApp();
		const file = join(app, FRAMEWORK, FILES[0] as string);
		rmSync(file);
		expect(check(app)).toEqual(gone);
		symlinkSync(stub, file);
		expect(check(app)).toEqual(gone);
		rmSync(file);
		writeFileSync(file, "#!/bin/bash\n");
		expect(check(app)).toEqual(gone);
	});

	test("fail on an executable that no pin names", () => {
		const app = sparkleApp();
		cpSync(stub, join(app, FRAMEWORK, "Versions/B/Extra"));
		expect(check(app)).toEqual({
			status: 1,
			out: ["Sparkle executable has no pin: Versions/B/Extra"],
		});
	});

	test("fail on a file that lost a slice", () => {
		const app = sparkleApp();
		const file = join(app, FRAMEWORK, FILES[0] as string);
		must("lipo", [stub, "-thin", "arm64", "-output", file]);
		expect(check(app)).toEqual({
			status: 1,
			out: [`Sparkle's ${FILES[0]} holds arm64, pinned arm64 x86_64`],
		});
	});

	test.each([
		[
			"after the last slice",
			(d: Buffer) => Buffer.concat([d, Buffer.from("more")]),
			"data after the last slice",
		],
		[
			"between two slices",
			(d: Buffer) => {
				// The first slice starts on a page, so the byte before it is padding.
				d[d.readUInt32BE(16) - 1] = 1;
				return d;
			},
			"data between two slices",
		],
	])("fail on data %s, which no digest covers", (_, edit, why) => {
		const app = sparkleApp();
		const file = join(app, FRAMEWORK, FILES[0] as string);
		writeFileSync(file, edit(readFileSync(file)));
		expect(check(app)).toEqual({
			status: 1,
			out: [`Cannot read the code of Sparkle's ${FILES[0]}: ${why}`],
		});
	});

	test("fail without a framework and without pins", () => {
		const app = sparkleApp();
		const list = join(dirname(app), "pins.json");
		expect(check(app, list).status).toBe(1);
		writeFileSync(list, '{"files": {}}');
		expect(check(app, list)).toEqual({
			status: 1,
			out: ["Refused: no Sparkle executable is pinned"],
		});
		writeFileSync(list, `{"files": {"${FILES[0]}": {}}}`);
		expect(check(app, list)).toEqual({
			status: 1,
			out: [`Refused: no digest is pinned for ${FILES[0]}`],
		});
		rmSync(join(app, FRAMEWORK), { recursive: true });
		expect(check(app).status).toBe(1);
	});

	// The shape of Sparkle's own Package.swift.
	const packageSwift = (checksum: string) =>
		[
			'let version = "9.8.7"',
			'let tag = "9.8.7"',
			`let checksum = "${checksum}"`,
			'let url = "https://example.com/\\(tag)/Sparkle.zip"',
			"",
		].join("\n");

	test("come from the artifact the package declares, and from no other", () => {
		const dir = tempDir();
		const inZip = "Sparkle.xcframework/macos-arm64_x86_64/Sparkle.framework";
		putFramework(join(dir, "artifact", inZip));
		const zip = join(dir, "a.zip");
		must("/usr/bin/ditto", ["-c", "-k", join(dir, "artifact"), zip]);
		const archive = readFileSync(zip);
		const pin = { version: "9.8.7", revision: "r" };
		expect(pinsOf(pin, packageSwift(sha256(archive)), archive)).toEqual({
			...pin,
			artifact: {
				url: "https://example.com/9.8.7/Sparkle.zip",
				sha256: sha256(archive),
			},
			files: (JSON.parse(readFileSync(pins, "utf8")) as SparklePins).files,
		});
		expect(() => pinsOf(pin, packageSwift("0".repeat(64)), archive)).toThrow(
			"the artifact is not the one Package.swift declares",
		);
		expect(() => declaredArtifact(packageSwift("none"))).toThrow(
			"a checksum that is no SHA-256",
		);
	});
});

describe("the committed Sparkle pins", () => {
	const RESOLVED =
		"YEN.xcodeproj/project.xcworkspace/xcshareddata/swiftpm/Package.resolved";

	// On a failure, run `bun scripts/gen-sparkle-pins.ts`.
	test.each([
		["the release project", `macos/${RESOLVED}`],
		["the tracked host", `../../yen-app/${RESOLVED}`],
	])("are of the Sparkle that %s resolves", (_, resolved) => {
		const { version, revision, artifact } = committedPins();
		expect(spmPin(ROOT, resolved, "sparkle")).toEqual({ version, revision });
		expect(artifact.url).toContain(`/download/${version}/`);
	});

	test("name the files the architecture policy exempts", () => {
		const policy = readFileSync(
			join(ROOT, "scripts/lib/bundle-arch-policy.sh"),
			"utf8",
		);
		const exempt = [
			...policy.matchAll(
				/^ {4}"Contents\/Frameworks\/Sparkle\.framework\/(.+)"$/gm,
			),
		].map((m) => m[1] as string);
		expect(exempt).toHaveLength(5);
		expect(Object.keys(committedPins().files).sort()).toEqual(exempt.sort());
	});

	test("are not part of the web upload", () => {
		// `scripts/*` leaves the folder out, and no later line may bring it back.
		const lines = readFileSync(join(ROOT, ".vercelignore"), "utf8").split("\n");
		expect(lines).toContain("scripts/*");
		expect(lines.filter((l) => l.startsWith("!scripts/release"))).toEqual([]);
		expect(existsSync(join(ROOT, "scripts/release"))).toBe(true);
	});
});
