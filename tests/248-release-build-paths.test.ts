// A release ships no build path in YEN's own executables, keeps its dSYMs in a
// private archive, and fails when a path comes back
// (`_docs/05-infrastructure.md` → Signing and Notarization).
//
// Each test changes one condition of a small compiled bundle. Offline: no
// native app build, no launch, no signing identity, and every archive lies in
// this test's own temporary folder.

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
	copyFileSync,
	cpSync,
	existsSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	realpathSync,
	renameSync,
	rmSync,
	statSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { sha256 } from "../scripts/lib/rebuild-data";
import { overwriteString } from "../scripts/rebuild/lib/candidate-gates-controls";
import { REPO_ROOT } from "../scripts/rebuild/lib/host";

// Each scan starts strings, nm and otool for every file, which takes seconds on a busy Mac.
setDefaultTimeout(30_000);

const LIBRARY = join(REPO_ROOT, "scripts/lib/build-paths.sh");
const SCAN = join(REPO_ROOT, "scripts/13-scan-artifact-fingerprints.sh");
const APP = "Contents/MacOS/yen";
const BIN = "Contents/Resources/bin";
const HELPERS = ["yen-pdfthumb", "yen-svgthumb", "yen-vidthumb"].map(
	(n) => `${BIN}/${n}`,
);
const OWN = [APP, ...HELPERS];
const VENDORED = `${BIN}/zmx`;
const SPARKLE = "Contents/Frameworks/Sparkle.framework/Versions/B/Autoupdate";
const DSYMS: [string, string][] = [[APP, "YEN.app.dSYM"]];
/**
 * A second stripped executable that only these tests add to the list, to prove
 * the strip checks every file before it changes one.
 */
const SECOND = "Contents/MacOS/second";
const WITH_SECOND = `STRIPPED_EXECUTABLES+=("${SECOND}|second.dSYM")`;
// Joined at run time, so no tracked line holds a home folder path.
const HOME_PATH = ["", "Users", "dev", "src"].join("/");

const mac = describe.skipIf(process.platform !== "darwin");

// ---------------------------------------------------------------- fixtures

const temps: string[] = [];
afterAll(() => {
	for (const t of temps) rmSync(t, { recursive: true, force: true });
});

function tempDir(): string {
	const dir = realpathSync(mkdtempSync(join(tmpdir(), "yen-build-paths-")));
	temps.push(dir);
	return dir;
}

function put(path: string, text: string, mode = 0o644): void {
	mkdirSync(dirname(path), { recursive: true });
	writeFileSync(path, text);
	chmodSync(path, mode);
}

/** The tools themselves come first in PATH, not the shims that look each one up on every call. */
let toolPath = process.env.PATH ?? "";
let sdkRoot = "";

interface Ran {
	status: number | null;
	out: string;
}

function run(cmd: string[], env: Record<string, string> = {}): Ran {
	const r = spawnSync(cmd[0] as string, cmd.slice(1), {
		encoding: "utf8",
		env: {
			...process.env,
			NODE_ENV: "test",
			PATH: toolPath,
			SDKROOT: sdkRoot,
			...env,
		},
	});
	return { status: r.status, out: `${r.stdout}${r.stderr}` };
}

function must(cmd: string[]): string {
	const r = run(cmd);
	expect(r.status, `${cmd.join(" ")}: ${r.out}`).toBe(0);
	return r.out;
}

/** Call a function of the library, after `setup` in the same shell. */
function call(args: string[], env = {}, setup = ":"): Ran {
	const program = `set -euo pipefail; source "${LIBRARY}"; ${setup}; "$@"`;
	return run(["/bin/bash", "-c", program, "test", ...args], env);
}

/** Link one executable in `dir`; with `-g` its debug map names that folder. */
function link(
	dir: string,
	name: string,
	flags: string[],
	text: string,
): string {
	const source = join(dir, `${name}.c`);
	const object = join(dir, `${name}.o`);
	const out = join(dir, name);
	put(
		source,
		`#include <stdio.h>
static __attribute__((noinline)) int kept_local(int c) { return printf("${text}", c); }
int kept_global(int c) { return kept_local(c) + 1; }
int main(int c, char **v) { return kept_global(c); }
`,
	);
	const arch = ["-arch", "arm64", "-O1"];
	must(["clang", ...arch, ...flags, "-c", source, "-o", object]);
	must(["clang", ...arch, ...flags, object, "-o", out]);
	return out;
}

const LONG = "a literal that is long enough to write a path over it %d";

interface Build {
	app: string;
	symbols: string;
}

let original: Build = { app: "", symbols: "" };

/** A bundle as the build leaves it: a debug map in the Xcode product, and its dSYM beside it. */
function makeBuild(dir: string, text: string): Build {
	const app = join(dir, "YEN.app");
	const symbols = join(dir, "products");
	const place = (from: string, rel: string) => {
		mkdirSync(dirname(join(app, rel)), { recursive: true });
		cpSync(from, join(app, rel));
	};
	for (const [rel, name] of DSYMS) {
		const work = join(dir, "objects", basename(rel));
		const file = link(work, basename(rel), ["-g"], `${text} ${name}`);
		must(["dsymutil", file, "-o", join(symbols, name)]);
		place(file, rel);
	}
	const plain = link(join(dir, "objects/plain"), "helper", [], LONG);
	for (const rel of HELPERS) place(plain, rel);
	// A vendored tool and a Sparkle file that also hold a debug map.
	const other = link(join(dir, "objects/other"), "other", ["-g"], "other");
	for (const rel of [VENDORED, SPARKLE]) place(other, rel);
	put(join(app, "Contents/Resources/locale/de/LC_MESSAGES/a.mo"), "YEN");
	put(
		join(app, "Contents/Info.plist"),
		'<plist version="1.0"><dict><key>CFBundleShortVersionString</key><string>9.001</string><key>CFBundleVersion</key><string>9001</string></dict></plist>',
	);
	return { app, symbols };
}

/** A copy of the build that a test may change. */
function fresh(): Build & { dir: string; archive: string } {
	const dir = tempDir();
	must(["cp", "-cRp", original.app, original.symbols, dir]);
	return {
		dir,
		app: join(dir, "YEN.app"),
		symbols: join(dir, "products"),
		archive: join(dir, "archive"),
	};
}

beforeAll(() => {
	if (process.platform !== "darwin") return;
	const sdk = ["xcrun", "--sdk", "macosx", "--show-sdk-path"];
	sdkRoot = must(sdk).trim();
	toolPath = `${dirname(must(["xcrun", "-f", "clang"]).trim())}:${toolPath}`;
	original = makeBuild(tempDir(), LONG);
});

const digest = (path: string): string => sha256(readFileSync(path));
const uuidOf = (path: string): string =>
	/UUID: (\S+)/.exec(must(["dwarfdump", "--uuid", path]))?.[1] ?? "";
const symbolsOf = (path: string): string => must(["nm", "-ap", path]);
const hasDebugMap = (path: string): boolean => / OSO \//.test(symbolsOf(path));

/** A folder for PATH in which `name` is the given script. */
function shim(dir: string, name: string, body: string): Record<string, string> {
	put(join(dir, "shim", name), `#!/bin/bash\n${body}\n`, 0o755);
	return { PATH: `${join(dir, "shim")}:${toolPath}` };
}

const BUILD_ROOT = "/no/such/build/root";
const strip = (app: string, env = {}, setup = ":") =>
	call(["strip_build_paths", app, BUILD_ROOT], env, setup);

// ------------------------------------------------------------------- strip

mac("the strip", () => {
	test("removes the debug map and keeps the UUID, the function names and the mode", () => {
		const b = fresh();
		for (const rel of [APP]) {
			const file = join(b.app, rel);
			chmodSync(file, 0o755);
			expect(hasDebugMap(file)).toBe(true);
			expect(readFileSync(file).includes(dirname(original.app))).toBe(true);
		}
		const r = strip(b.app);
		expect(r.status, r.out).toBe(0);
		expect(r.out).toContain("RAN|strip-build-paths|files=1");
		for (const rel of [APP]) {
			const file = join(b.app, rel);
			expect(readFileSync(file).includes(dirname(original.app))).toBe(false);
			expect(uuidOf(file)).toBe(uuidOf(join(original.app, rel)));
			for (const name of ["_main", "_kept_global", "_kept_local"])
				expect(symbolsOf(file)).toMatch(new RegExp(` [tT] ${name}$`, "m"));
			expect(statSync(file).mode & 0o777).toBe(0o755);
		}
	});

	test("changes no other file, whatever its symbol table holds", () => {
		const b = fresh();
		expect(strip(b.app).status).toBe(0);
		for (const rel of [VENDORED, SPARKLE, ...HELPERS])
			expect(digest(join(b.app, rel))).toBe(digest(join(original.app, rel)));
		expect(hasDebugMap(join(b.app, VENDORED))).toBe(true);
	});

	/** The strip must fail for `reason` and leave the app executable as it was. */
	function refused(b: Build, r: Ran, reason: string): void {
		expect(r.out).toContain(`ERROR: ${reason}`);
		expect(r.out).not.toContain("RAN|");
		expect(r.status).toBe(1);
		expect(digest(join(b.app, APP))).toBe(digest(join(original.app, APP)));
	}

	test("refuses a link to an executable", () => {
		const b = fresh();
		const real = join(b.dir, "elsewhere");
		cpSync(join(b.app, APP), real);
		rmSync(join(b.app, APP));
		symlinkSync(real, join(b.app, APP));
		refused(b, strip(b.app), `executable missing: ${APP}`);
	});

	test("fails on a missing executable before it changes another", () => {
		const b = fresh();
		refused(b, strip(b.app, {}, WITH_SECOND), `executable missing: ${SECOND}`);
	});

	test("refuses a file that a certificate signed, before it changes another", () => {
		// A system tool has a certificate signature, and no identity is needed.
		const b = fresh();
		cpSync("/usr/bin/true", join(b.app, SECOND));
		refused(
			b,
			strip(b.app, {}, WITH_SECOND),
			`${SECOND} has a certificate signature`,
		);
	});

	test("refuses a file whose signature cannot be read", () => {
		const b = fresh();
		const env = shim(b.dir, "codesign", "echo broken; exit 1");
		refused(b, strip(b.app, env), `${APP} has a certificate signature`);
	});

	test("fails on an empty list", () => {
		const b = fresh();
		const r = strip(b.app, {}, "STRIPPED_EXECUTABLES=()");
		refused(b, r, "the strip list is empty");
	});

	test("fails when strip fails", () => {
		const b = fresh();
		const env = shim(b.dir, "strip", "echo no; exit 1");
		refused(b, strip(b.app, env), `strip failed on ${APP}: no`);
	});

	test("fails when strip wrote nothing", () => {
		const b = fresh();
		refused(
			b,
			strip(b.app, shim(b.dir, "strip", "exit 0")),
			`strip failed on ${APP}`,
		);
	});

	test("fails when the UUID is another one", () => {
		const b = fresh();
		const other = join(b.app, HELPERS[0] as string);
		const env = shim(b.dir, "strip", `cp "${other}" "$3"`);
		refused(b, strip(b.app, env), `the strip changed the UUID of ${APP}`);
	});

	test("fails when function names are gone", () => {
		const b = fresh();
		const env = shim(b.dir, "strip", '/usr/bin/strip -S -x -o "$3" "$4"');
		refused(
			b,
			strip(b.app, env),
			`the strip did not keep the function names of ${APP}`,
		);
	});

	test("fails on a file with no function name, where only the linker's header symbol is left", () => {
		const b = fresh();
		must(["strip", join(b.app, APP)]);
		const before = digest(join(b.app, APP));
		expect(symbolsOf(join(b.app, APP))).toContain("__mh_execute_header");
		expect(symbolsOf(join(b.app, APP))).not.toContain("_main");
		const r = strip(b.app);
		expect(r.out).toContain("the strip did not keep the function names");
		expect(r.status).toBe(1);
		expect(digest(join(b.app, APP))).toBe(before);
	});

	test("fails when the paths are still there, and prints none", () => {
		const b = fresh();
		const r = strip(b.app, shim(b.dir, "strip", 'cp "$4" "$3"'));
		refused(b, r, `${APP} still holds a build path: build-path:symbol_table`);
		expect(r.out).not.toContain(dirname(original.app));
	});

	test.each([
		["a home folder path", HOME_PATH, "build-path:home_folder|count=1"],
		["the build root", BUILD_ROOT, "build-path:build_root|count=1"],
	])("fails on %s outside the symbol table", (_, path, finding) => {
		const b = fresh();
		overwriteString(join(b.app, APP), "__cstring", path);
		const r = strip(b.app);
		expect(r.out).toContain(`${APP} still holds a build path: ${finding}`);
		expect(r.status).toBe(1);
	});
});

// ----------------------------------------------------------------- archive

// These archives lie in temporary storage; `the archive location` tests that rule.
const archive = (b: ReturnType<typeof fresh>, env = {}, setup = ANYWHERE) =>
	call(["archive_symbols", b.app, b.symbols, b.archive], env, setup);
const ANYWHERE = "check_archive_location() { :; }";
const folderOf = (b: ReturnType<typeof fresh>) =>
	join(b.archive, "9.001-9001", uuidOf(join(b.app, APP)));

mac("the symbol archive", () => {
	test("holds the dSYM of each stripped executable with its digests, for the owner only", () => {
		const b = fresh();
		const r = archive(b);
		expect(r.status, r.out).toBe(0);
		const folder = folderOf(b);
		for (const [rel, name] of DSYMS) {
			const dwarf = join("Contents/Resources/DWARF", basename(rel));
			expect(digest(join(folder, name, dwarf))).toBe(
				digest(join(b.symbols, name, dwarf)),
			);
		}
		const check = spawnSync("shasum", ["-c", "SHA256SUMS"], { cwd: folder });
		expect(check.status).toBe(0);
		const files = readdirSync(folder, { recursive: true, encoding: "utf8" })
			.filter((f) => statSync(join(folder, f)).isFile())
			.filter((f) => f !== "SHA256SUMS");
		expect(r.out).toContain(`files=${files.length}`);
		expect(statSync(folder).mode & 0o077).toBe(0);
	});

	test("gives file and line for an address of the stripped app", () => {
		const b = fresh();
		expect(archive(b).status).toBe(0);
		expect(strip(b.app).status).toBe(0);
		const address = /^(\S+) t _kept_local$/m.exec(
			must(["nm", "-p", join(b.app, APP)]),
		)?.[1];
		const dwarf = join(
			folderOf(b),
			"YEN.app.dSYM/Contents/Resources/DWARF/yen",
		);
		expect(
			must(["atos", "-arch", "arm64", "-o", dwarf, `0x${address}`]),
		).toMatch(/^kept_local \(in yen\) \(yen\.c:2\)/);
	});

	/** The archive must fail for `reason` and keep nothing. */
	function refused(b: ReturnType<typeof fresh>, r: Ran, reason: string): void {
		expect(r.out).toContain(`ERROR: ${reason}`);
		expect(r.out).not.toContain("RAN|");
		expect(r.status).toBe(1);
		expect(existsSync(folderOf(b))).toBe(false);
	}

	test("fails on a missing dSYM", () => {
		const b = fresh();
		rmSync(join(b.symbols, "YEN.app.dSYM"), { recursive: true });
		refused(b, archive(b), `no dSYM for ${APP}: YEN.app.dSYM`);
	});

	test("fails on a dSYM of another build", () => {
		const b = fresh();
		const dwarf = "Contents/Resources/DWARF";
		const other = link(join(b.dir, "o"), "yen", ["-g"], "another build");
		must(["dsymutil", other, "-o", join(b.dir, "other.dSYM")]);
		cpSync(
			join(b.dir, "other.dSYM", dwarf, "yen"),
			join(b.symbols, "YEN.app.dSYM", dwarf, "yen"),
		);
		refused(b, archive(b), `YEN.app.dSYM is of another build than ${APP}`);
	});

	test("fails on a dSYM with no line table", () => {
		const b = fresh();
		// The stripped file has the UUID and no DWARF at all.
		const dwarf = join(b.symbols, "YEN.app.dSYM/Contents/Resources/DWARF/yen");
		must(["strip", "-S", "-o", dwarf, join(b.app, APP)]);
		refused(b, archive(b), "YEN.app.dSYM holds no line table");
	});

	test("fails on an app that names no version", () => {
		const b = fresh();
		put(
			join(b.app, "Contents/Info.plist"),
			'<plist version="1.0"><dict/></plist>',
		);
		refused(b, archive(b), "the app names no version and build");
	});

	test("fails when a copy is not whole", () => {
		const b = fresh();
		const env = shim(
			b.dir,
			"cp",
			'/bin/cp "$@"; echo x >> "$3/Contents/Info.plist"',
		);
		refused(b, archive(b, env), "the symbols could not be archived");
	});

	test("fails when it cannot write", () => {
		const b = fresh();
		mkdirSync(b.archive);
		chmodSync(b.archive, 0o500);
		refused(b, archive(b), "the symbols could not be archived");
	});

	test("accepts its own earlier copy and refuses one that changed", () => {
		const b = fresh();
		expect(archive(b).status).toBe(0);
		expect(archive(b).status).toBe(0);
		appendFileSync(join(folderOf(b), "YEN.app.dSYM/Contents/Info.plist"), "x");
		const r = archive(b);
		expect(r.out).toContain("the archived symbols differ from their digests");
		expect(r.status).toBe(1);
	});

	test("refuses a folder with no digests", () => {
		const b = fresh();
		expect(archive(b).status).toBe(0);
		rmSync(join(folderOf(b), "SHA256SUMS"));
		const r = archive(b);
		expect(r.out).toContain("no archived symbols for this build");
		expect(r.status).toBe(1);
	});

	test("keeps the symbols of two builds of one version", () => {
		const b = fresh();
		expect(archive(b).status).toBe(0);
		const second = { ...b, ...makeBuild(join(b.dir, "second"), "another") };
		expect(archive(second).status).toBe(0);
		expect(folderOf(second)).not.toBe(folderOf(b));
		expect(readdirSync(join(b.archive, "9.001-9001")).length).toBe(2);
	});
});

mac("the archive location", () => {
	const check = (root: string, env = {}) =>
		call(["check_archive_location", root], env);

	test("is checked before anything is written", () => {
		const b = fresh();
		const r = archive(b, {}, ":");
		expect(r.out).toBe("ERROR: the symbol archive is in temporary storage\n");
		expect(r.status).toBe(1);
		expect(existsSync(b.archive)).toBe(false);
	});

	test("defaults to Application Support and follows the variable", () => {
		const root = (env: Record<string, string>) =>
			call(["symbol_archive_root"], { HOME: "/h", ...env }).out.trim();
		expect(root({ YEN_SYMBOL_ARCHIVE_DIR: "" })).toBe(
			"/h/Library/Application Support/YEN Release Symbols",
		);
		expect(root({ YEN_SYMBOL_ARCHIVE_DIR: "/x/y" })).toBe("/x/y");
	});

	test("may be a folder that does not exist outside a checkout", () => {
		expect(check("/Library/no-such-folder/symbols")).toEqual({
			status: 0,
			out: "",
		});
	});

	test("is not in a checkout, also through a link or a folder to create", () => {
		const reason = "ERROR: the symbol archive is in a git checkout\n";
		expect(check(join(REPO_ROOT, "public/stable/new")).out).toBe(reason);
		const link = join(tempDir(), "link");
		symlinkSync(REPO_ROOT, link);
		expect(check(join(link, "symbols"))).toEqual({
			status: 1,
			out: reason,
		});
	});

	test.each(["/tmp/symbols", "/private/var/tmp/x", `${tmpdir()}/symbols`])(
		"is not in temporary storage: %s",
		(root) => {
			expect(check(root)).toEqual({
				status: 1,
				out: "ERROR: the symbol archive is in temporary storage\n",
			});
		},
	);

	test("is absolute and has no relative part", () => {
		expect(check("symbols").out).toContain("needs an absolute path");
		expect(check("/Library/../symbols").out).toContain("holds a relative part");
	});

	test("is refused when git cannot answer", () => {
		const env = shim(tempDir(), "git", "echo broken; exit 1");
		const r = check("/Library/symbols", env);
		expect(r.out).toContain("git could not say");
		expect(r.status).toBe(1);
	});
});

// ------------------------------------------------------- the signing phase

const PHASES = "scripts/lib/finalize-build-phases";
const signPhase = (): string =>
	readFileSync(join(REPO_ROOT, PHASES, "03-sign.sh"), "utf8");
const ENTITLEMENTS = join(
	REPO_ROOT,
	"yen-app/inherited/macos/YEN.entitlements",
);

interface Phase extends ReturnType<typeof fresh> {
	run: (text?: string) => Ran;
	/** One line for each signature and scan, in order, with what the app held then. */
	log: () => string[];
}

/**
 * A checkout in which the real signing phase runs on a fresh build. Stand-ins
 * take the place of the signer, the signature reads and the scan; each writes
 * whether the app still has its debug map and whether its symbols are archived.
 */
function phaseCheckout(scanStatus = 0): Phase {
	const b = fresh();
	// The host's products folder: the app with its dSYMs beside it.
	const products = join(b.dir, "host/dd/Build/Products/ReleaseLocal");
	mkdirSync(join(b.dir, "yen-terminal"), { recursive: true });
	mkdirSync(dirname(products), { recursive: true });
	renameSync(b.symbols, products);
	renameSync(b.app, join(products, "YEN.app"));
	b.app = join(products, "YEN.app");
	b.symbols = products;
	mkdirSync(join(b.dir, "scripts/lib"), { recursive: true });
	// The test's archive lies in temporary storage; `the archive location` tests that rule.
	const library = existsSync(LIBRARY) ? readFileSync(LIBRARY, "utf8") : "";
	put(
		join(b.dir, "scripts/lib/build-paths.sh"),
		`${library}\ncheck_archive_location() { :; }\n`,
	);
	for (const name of ["verify-decomposed-paths.py", "signature-utils.sh"])
		copyFileSync(
			join(REPO_ROOT, "scripts/lib", name),
			join(b.dir, "scripts/lib", name),
		);
	const log = join(b.dir, "log");
	const note = `note() { echo "$1 map=$(/usr/bin/nm -ap "${b.app}/${APP}" | grep -c ' OSO /') archive=$(find "${b.archive}" -name SHA256SUMS 2>/dev/null | wc -l | tr -d ' ')" >> "${log}"; }`;
	put(
		join(b.dir, "scripts/13-scan-artifact-fingerprints.sh"),
		`${note}\nnote "scan $*"\nexit ${scanStatus}\n`,
	);
	const env = {
		...shim(
			b.dir,
			"codesign",
			`case "$*" in *--entitlements*) cat "${ENTITLEMENTS}" ;; --verify*) ;; *) [ -s "${log}" ] && echo TeamIdentifier=TEAM || exec /usr/bin/codesign "$@" ;; esac`,
		),
		YEN_SYMBOL_ARCHIVE_DIR: b.archive,
	};
	const run1 = (text = signPhase()): Ran => {
		put(join(b.dir, "phase.sh"), text);
		const program = [
			"set -eo pipefail",
			`cd "${b.dir}/yen-terminal"; REPO_ROOT="${b.dir}"; TEAM_ID=TEAM`,
			`BUILD_PATH="${b.app}"; SYMBOLS_PATH="${b.symbols}"; ENTITLEMENTS_PATH="${ENTITLEMENTS}"`,
			'require_finalize_source() { [ -f "$1" ] || exit 1; }',
			note,
			'sign_with_retry() { note "sign $(basename "$1")"; }',
			'source "$REPO_ROOT/phase.sh"',
			"echo PHASE-END",
		].join("\n");
		return run(["/bin/bash", "-c", program], env);
	};
	return {
		...b,
		run: run1,
		log: () =>
			existsSync(log) ? readFileSync(log, "utf8").trim().split("\n") : [],
	};
}

/** What the log must show: every signature after the archive and the strip, then the scan. */
function orderFindings(log: string[]): string[] {
	const signs = log.filter((l) => l.startsWith("sign "));
	const out: string[] = [];
	if (!signs.some((l) => l.startsWith("sign YEN.app ")))
		out.push("the app was not signed");
	if (signs.some((l) => !l.includes(" map=0 ")))
		out.push("signed with a debug map");
	if (signs.some((l) => !l.endsWith(" archive=1")))
		out.push("signed without archived symbols");
	if (!log.at(-1)?.startsWith("scan ")) out.push("no scan after the signature");
	return out;
}

mac("the signing phase", () => {
	test("archives and strips before the first signature, and scans after the last", () => {
		const p = phaseCheckout();
		const r = p.run();
		expect(r.status, r.out).toBe(0);
		expect(r.out).toContain("PHASE-END");
		expect(r.out).toContain("RAN|release-build-paths|executables=4 findings=0");
		expect(r.out).toMatch(
			/^RAN\|strip-receipts\|receipts=3 uuid=[0-9A-F-]{36}$/m,
		);
		expect(orderFindings(p.log())).toEqual([]);
		expect(p.log().length).toBeGreaterThan(4);
		expect(p.log().at(-1)).toContain(
			`scan --app ${p.app} --gate-mode enforce `,
		);
	});

	const CALL = /^if ! prepare_release_app [\s\S]*?^fi\n/m;

	test("is refused by this test when the strip is missing", () => {
		const text = signPhase();
		expect(text).toMatch(CALL);
		const p = phaseCheckout();
		p.run(text.replace(CALL, ""));
		expect(orderFindings(p.log())).toEqual([
			"signed with a debug map",
			"signed without archived symbols",
		]);
	});

	test("is refused by this test when the strip comes after a signature", () => {
		const text = signPhase();
		expect(text).toMatch(CALL);
		const step = CALL.exec(text)?.[0] as string;
		const tools = /^# Sign Sparkle framework first/m;
		expect(text).toMatch(tools);
		const p = phaseCheckout();
		p.run(text.replace(CALL, "").replace(tools, () => `${step}\n# Sparkle`));
		expect(orderFindings(p.log())).toContain("signed with a debug map");
	});

	test("signs nothing without a dSYM", () => {
		const p = phaseCheckout();
		rmSync(join(p.symbols, "YEN.app.dSYM"), { recursive: true });
		const r = p.run();
		expect(r.out).toContain(`no dSYM for ${APP}`);
		expect(r.out).not.toContain("PHASE-END");
		expect(r.status).toBe(1);
		expect(p.log()).toEqual([]);
		expect(hasDebugMap(join(p.app, APP))).toBe(true);
	});

	test("signs nothing with a path in a helper, which nothing strips", () => {
		const p = phaseCheckout();
		overwriteString(join(p.app, HELPERS[0] as string), "__cstring", HOME_PATH);
		const r = p.run();
		expect(r.out).toContain(`build-path:home_folder|${HELPERS[0]}|count=1`);
		expect(r.status).toBe(1);
		expect(p.log()).toEqual([]);
	});

	test("signs nothing with a composed path name, which breaks on the release image", () => {
		const p = phaseCheckout();
		put(join(p.app, "Contents/Resources", "é".normalize("NFC")), "x");
		const r = p.run();
		expect(r.out).toContain("ERROR: 1 composed path names");
		expect(r.out).not.toContain("PHASE-END");
		expect(r.status).toBe(1);
		expect(p.log()).toEqual([]);
	});

	test("fails when the scan refuses the signed app", () => {
		const r = phaseCheckout(2).run();
		expect(r.out).toContain("ERROR: Fingerprint scan refused the signed app");
		expect(r.out).not.toContain("PHASE-END");
		expect(r.status).toBe(1);
	});

	test("can run again on the app it signed, and strips nothing then", () => {
		// `/update-yen` runs finalize-build.sh again after a failed upload.
		const p = phaseCheckout();
		expect(p.run().status).toBe(0);
		const before = digest(join(p.app, APP));
		const r = p.run();
		expect(r.status, r.out).toBe(0);
		expect(r.out).toContain("RAN|strip-build-paths|files=0 already_stripped=1");
		expect(digest(join(p.app, APP))).toBe(before);
	});

	test("comes before every step that sends a file away", () => {
		const driver = readFileSync(
			join(REPO_ROOT, "yen-terminal/customizations/finalize-build.sh"),
			"utf8",
		);
		const order = [...driver.matchAll(/^ {4}"(\d\d-[a-z]+\.sh)"$/gm)].map(
			(m) => m[1] as string,
		);
		// --publish has its own first phase, after which gate 05 has judged the files.
		const all = readdirSync(join(REPO_ROOT, PHASES)).sort();
		expect([...order, "01-publish.sh"].sort()).toEqual(all);
		const sends =
			/^(?!\s*#)(?!.*\(\) \{).*(ensure_github_release|upload_github_release_asset_retry|notarytool submit|gh release)/m;
		const senders = all.filter((n) => {
			// 02 only defines the functions; what calls them is a later phase.
			const text = readFileSync(join(REPO_ROOT, PHASES, n), "utf8");
			return sends.test(text.replace(/^\w+\(\) \{[\s\S]*?^\}$/gm, ""));
		});
		expect(senders).toEqual(["04-dmg.sh", "07-upload.sh"]);
		for (const n of senders)
			expect(order.indexOf(n)).toBeGreaterThan(order.indexOf("03-sign.sh"));
	});
});

// --------------------------------------------------- the fingerprint scan

mac("the fingerprint scan", () => {
	const scan = (app: string) =>
		run(["/bin/bash", SCAN, "--app", app, "--gate-mode", "enforce"]);
	const found = (r: Ran) =>
		r.out
			.split("\n")
			.filter((l) => l.startsWith("  ! "))
			.map((l) => l.slice(4));

	function stripped(): ReturnType<typeof fresh> {
		const b = fresh();
		expect(strip(b.app).status).toBe(0);
		return b;
	}

	test("passes a stripped app and counts the symbol tables it read", () => {
		const r = scan(stripped().app);
		expect(found(r)).toEqual([]);
		expect(r.out).toContain("symbol_tables=4 ");
		expect(r.status).toBe(0);
	});

	test("fails on a debug map, by file and count and never by path", () => {
		const r = scan(fresh().app);
		expect(r.status).toBe(2);
		for (const rel of [APP]) {
			const paths = symbolsOf(join(original.app, rel))
				.split("\n")
				.filter((l) => / \//.test(l)).length;
			expect(paths).toBeGreaterThan(0);
			expect(found(r)).toContain(
				`build-path:symbol_table|app:${rel}|count=${paths}`,
			);
		}
		expect(r.out).not.toContain(dirname(original.app));
	});

	test("fails on a home folder path in each own executable", () => {
		const b = stripped();
		for (const rel of OWN)
			overwriteString(join(b.app, rel), "__cstring", HOME_PATH);
		const r = scan(b.app);
		expect(found(r)).toEqual(
			OWN.map((rel) => `build-path:home_folder|app:${rel}|count=1`).sort(),
		);
		expect(r.out).not.toContain(HOME_PATH);
		expect(r.status).toBe(2);
	});

	test("fails when a search does not run", () => {
		const b = stripped();
		const body = '[ "$2" = -o ] && exit 2; exec /usr/bin/grep "$@"';
		const r = run(
			["/bin/bash", SCAN, "--app", b.app],
			shim(b.dir, "grep", body),
		);
		expect(found(r)).toContain(
			`symbols:unreadable|app:${APP}|the search for build-path:home_folder failed`,
		);
		expect(r.status).toBe(2);
	});

	/** A checkout with its own copy of the scan and the library. */
	function scanCheckout(): { dir: string; own: string } {
		const dir = tempDir();
		const own = join(dir, "scripts/13-scan-artifact-fingerprints.sh");
		mkdirSync(join(dir, "scripts"));
		for (const folder of ["scripts/lib", "scripts/release"])
			cpSync(join(REPO_ROOT, folder), join(dir, folder), { recursive: true });
		cpSync(SCAN, own);
		return { dir, own };
	}

	test("fails when the list of own executables is empty", () => {
		const { dir, own } = scanCheckout();
		appendFileSync(
			join(dir, "scripts/lib/build-paths.sh"),
			"HELPER_EXECUTABLES=()\n",
		);
		const r = run(["/bin/bash", own, "--app", stripped().app]);
		expect(found(r)).toEqual([
			"symbols:scan_error|app|YEN's own executables could not be scanned",
		]);
		expect(r.status).toBe(2);
	});

	test("fails on the path of its own checkout, wherever that lies", () => {
		const { dir, own } = scanCheckout();
		const b = fresh();
		const file = link(join(b.dir, "o"), "yen", [], `built in ${dir}/x`);
		cpSync(file, join(b.app, APP));
		expect(found(run(["/bin/bash", own, "--app", b.app]))).toEqual([
			`build-path:build_root|app:${APP}|count=1`,
		]);
		expect(found(scan(b.app))).toEqual([]);
	});

	test("fails on a forbidden name in a symbol table", () => {
		const b = fresh();
		const file = link(
			join(b.dir, "o"),
			"yen",
			["-Dkept_global=ghostty_x"],
			"y",
		);
		cpSync(file, join(b.app, HELPERS[0] as string));
		must(["strip", "-S", join(b.app, APP)]);
		expect(found(scan(b.app))).toEqual([
			`symbols:ghostty|app:${HELPERS[0]}|count=1`,
		]);
	});

	test("fails on a symbol table it cannot read", () => {
		const b = stripped();
		writeFileSync(join(b.app, APP), "no Mach-O file");
		const r = scan(b.app);
		expect(found(r)).toEqual([
			`symbols:unreadable|app:${APP}|the symbol table could not be read`,
		]);
		expect(r.out).toContain("symbol_tables=3 ");
		expect(r.status).toBe(2);
	});

	test.each(["nm", "otool", "tail"])("fails when %s does not run", (name) => {
		const b = stripped();
		const r = run(
			["/bin/bash", SCAN, "--app", b.app],
			shim(b.dir, name, "exit 1"),
		);
		expect(found(r).length).toBe(4);
		expect(r.out).toContain("symbol_tables=0 ");
		expect(r.status).toBe(2);
	});

	test("fails without each own executable", () => {
		const b = stripped();
		for (const rel of OWN) rmSync(join(b.app, rel));
		const r = scan(b.app);
		expect(found(r)).toEqual(
			OWN.map(
				(rel) => `symbols:missing|app:${rel}|no executable to read`,
			).sort(),
		);
		expect(r.status).toBe(2);
	});

	test("fails on debug symbols inside the app", () => {
		const b = stripped();
		mkdirSync(join(b.app, "Contents/Resources/yen.dSYM"));
		expect(found(scan(b.app))).toEqual([
			"build-path:dsym|app:Contents/Resources/yen.dSYM|debug symbols in the app",
		]);
	});

	test("does not judge the symbol table of a vendored tool", () => {
		const b = stripped();
		expect(hasDebugMap(join(b.app, VENDORED))).toBe(true);
		expect(scan(b.app).status).toBe(0);
	});
});

// --------------------------------------------------------------- the lists

/** The bundle paths of every Mach-O file the release declares, from its own lists. */
function declaredMachO(): string[] {
	const program = `source "${REPO_ROOT}/scripts/lib/bundle-arch-policy.sh"; source "${REPO_ROOT}/scripts/lib/required-app-bins.sh"; set_required_app_bins; printf '%s\\n' "\${ARM64_REQUIRED_APP_EXECUTABLES[@]}" "\${REQUIRED_APP_BINS[@]/#/${BIN}/}"`;
	return must(["/bin/bash", "-c", program]).trim().split("\n");
}

const vendorRoster = (): string =>
	readFileSync(join(REPO_ROOT, "scripts/lib/vendor-manifest.sh"), "utf8");

mac("the list of YEN's own executables", () => {
	test("holds every declared executable that no vendor supplies", () => {
		const vendored = (rel: string) =>
			new RegExp(`\\|${basename(rel)}\\|`).test(vendorRoster());
		const declared = declaredMachO();
		expect(declared.filter(vendored).length).toBe(2);
		const own = call(["own_executables"]).out.trim().split("\n").sort();
		expect(own).toEqual(declared.filter((rel) => !vendored(rel)).sort());
	});

	test("fails when it is empty", () => {
		for (const list of ["STRIPPED_EXECUTABLES", "HELPER_EXECUTABLES"]) {
			const r = call(["own_executables"], {}, `${list}=()`);
			expect(r.out).toContain("the list of YEN's own executables is empty");
			expect(r.status).toBe(1);
		}
	});
});

describe("debug symbols", () => {
	const shellFiles = (): string[] => {
		const r = spawnSync("git", ["ls-files", "*.sh"], {
			cwd: REPO_ROOT,
			encoding: "utf8",
		});
		expect(r.status).toBe(0);
		return r.stdout.trim().split("\n");
	};
	/** Each command line of a tracked shell file that matches, without its indentation. */
	const commands = (pattern: RegExp): string[] =>
		shellFiles().flatMap((path) =>
			readFileSync(join(REPO_ROOT, path), "utf8")
				.replace(/\\\n\s*/g, "")
				.split("\n")
				.filter((l) => pattern.test(l) && !/^\s*(#|echo )/.test(l))
				.map((l) => l.trim()),
		);

	test("are in no upload: a release takes the DMG, its checksum and the deltas", () => {
		const uploads = commands(/\bgh release (upload|create)\b/);
		expect(uploads.length).toBe(2);
		expect(uploads.join("\n")).toContain(
			'gh release upload "$tag" "$local_path"',
		);
		const assets = commands(/upload_github_release_asset_retry (?!\()/).map(
			(l) => /asset_retry "([^"]+)"\s*("[^"]+")/.exec(l)?.[2],
		);
		expect(assets.sort()).toEqual([
			'"$DELTA_FILE"',
			'"$DMG_PATH"',
			'"$RELEASE_DIR/${DMG_FILENAME}.sha256"',
		]);
	});

	test("are in no package: the DMG takes the app, a link and the background", () => {
		const staged = commands(/^\s*(cp|ln|mv|ditto|rsync|touch)\b.*STAGING_DIR/);
		expect(staged.map((l) => l.replace(/\s+/g, " "))).toEqual([
			'cp -R "$BUILD_PATH" "$STAGING_DIR/YEN.app"',
			'ln -s /Applications "$STAGING_DIR/Applications"',
			'cp "$BG_DIR/background.png" "$STAGING_DIR/.background/"',
			'cp "$BG_DIR/background@2x.png" "$STAGING_DIR/.background/"',
			'touch "$STAGING_DIR/.metadata_never_index"',
		]);
	});

	test("leave the archive with no command", () => {
		const readers = shellFiles().filter((path) =>
			/YEN_SYMBOL_ARCHIVE_DIR:|symbol_archive_root/.test(
				readFileSync(join(REPO_ROOT, path), "utf8"),
			),
		);
		expect(readers).toEqual(["scripts/lib/build-paths.sh"]);
	});
});
