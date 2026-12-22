// The candidate's vendor, license and bundle gates (`_docs/16-rebuild.md` →
// Candidate root → Candidate gates). The first part runs the release gates on
// small fixture bundles, one change at a time. The second part breaks one
// field of a valid record at a time and expects `08 --check` to name it.
// Offline: no native build beyond a C stub, no launch, no signing identity.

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
	chmodSync,
	copyFileSync,
	existsSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	realpathSync,
	rmSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { canonicalJson, sha256 } from "../scripts/lib/rebuild-data";
import {
	currentArchive,
	stageInputs,
	unpack,
} from "../scripts/rebuild/08-candidate-gates";
import { commitVendorPins } from "../scripts/rebuild/lib/build-root";
import { PACK_RECORD } from "../scripts/rebuild/lib/candidate-builds";
import {
	type CandidateArchive,
	type ControlRun,
	candidateArchive,
	checkFindings,
	controlFindings,
	type GatesRecord,
	PROPERTIES,
	type Property,
	propertyResult,
	RECORD_PATH,
	ROWS_PATH,
	reasonDifferences,
	rowsText,
	sourceDigests,
	tableFindings,
	unclassifiedScripts,
} from "../scripts/rebuild/lib/candidate-gates";
import {
	CONTROLS,
	type Control,
	overwriteString,
	regionOf,
} from "../scripts/rebuild/lib/candidate-gates-controls";
import { namedControls } from "../scripts/rebuild/lib/candidate-gates-lanes";
import {
	blockOf,
	detectProgram,
	GATES,
	type Gate,
	type GateContext,
	sandboxed,
	verdict,
} from "../scripts/rebuild/lib/candidate-gates-run";
import {
	changedPaths,
	type StrippedFile,
	type StripRecord,
	stripCopy,
	stripFindings,
	stripList,
} from "../scripts/rebuild/lib/candidate-gates-strip";
import {
	ENGINE_LIBRARY,
	ENGINE_STRUCTURE,
	libraryStructure,
} from "../scripts/rebuild/lib/candidate-root";
import { CANDIDATE_AUDIT } from "../scripts/rebuild/lib/candidate-root-audit";
import { bundleManifest } from "../scripts/rebuild/lib/candidate-root-build";
import { requireGeneratedPath } from "../scripts/rebuild/lib/generated-tree";
import { REPO_ROOT } from "../scripts/rebuild/lib/host";
import { ENGINE_MARKERS } from "../scripts/rebuild/lib/linked-engines";
import { recordTree } from "../scripts/rebuild/lib/record-tree";
import { engineOnDisk } from "../scripts/rebuild/lib/tracked-host";

// One audit starts lipo for every file, which takes seconds on a busy Mac.
setDefaultTimeout(30_000);

const NOTICES = "yen-terminal/customizations/notices";
const VENDOR = "yen-terminal/customizations/vendor";
const temps: string[] = [];
afterAll(() => {
	for (const t of temps) rmSync(t, { recursive: true, force: true });
});

function tempDir(label: string): string {
	const dir = realpathSync(mkdtempSync(join(tmpdir(), `yen-gates-${label}-`)));
	temps.push(dir);
	mkdirSync(join(dir, "tmp"));
	return dir;
}

function put(path: string, data: string | Uint8Array): void {
	mkdirSync(dirname(path), { recursive: true });
	writeFileSync(path, data);
}

function must(cmd: string, args: string[], input?: string): void {
	const r = spawnSync(cmd, args, { encoding: "utf8", input });
	expect(r.status, `${cmd}: ${r.stderr}`).toBe(0);
}

function contextFor(scratch: string, app: string): GateContext {
	return {
		root: REPO_ROOT,
		scratch,
		app,
		built: join(scratch, "as-built/YEN.app"),
		inputs: join(scratch, "inputs"),
		allowlist: join(REPO_ROOT, "scripts/lib/fingerprint-allowlist.txt"),
	};
}

function runGate(id: string, ctx: GateContext): string[] {
	const gate = GATES.find((g) => g.id === id);
	if (!gate) throw new Error(`no gate ${id}`);
	const run = gate.run(ctx, gate);
	expect(run.passed).toBe(run.issues.length === 0);
	return run.issues;
}

// ------------------------------------------------------------ vendor audit

/** The pinned tools: baseline, binary name and the field that pins it. */
const PINNED = [
	["yazi", "yazi", "output_sha256"],
	["zmx", "zmx", "output_sha256"],
] as const;
const HELPERS = ["yen-vidthumb", "yen-pdfthumb", "yen-svgthumb"];
const SPARKLE = "Contents/Frameworks/Sparkle.framework/Versions/B";
const OTHER_MACHO = [
	"Contents/MacOS/yen",
	`${SPARKLE}/Autoupdate`,
	`${SPARKLE}/Sparkle`,
	`${SPARKLE}/Updater.app/Contents/MacOS/Updater`,
	`${SPARKLE}/XPCServices/Downloader.xpc/Contents/MacOS/Downloader`,
	`${SPARKLE}/XPCServices/Installer.xpc/Contents/MacOS/Installer`,
];
const MARK = "fixture-code-marker";

/**
 * A checkout with the real audit script, library and doc, baselines that pin
 * a compiled stub, and a bundle with every declared Mach-O file.
 */
class AuditFixture {
	readonly dir = tempDir("audit");
	readonly app = join(this.dir, "YEN.app");
	readonly bin = join(this.app, "Contents/Resources/bin");

	constructor(stub: string) {
		mkdirSync(join(this.dir, "scripts"));
		copyFileSync(
			join(REPO_ROOT, "scripts/12-verify-vendor-audit.sh"),
			join(this.dir, "scripts/12-verify-vendor-audit.sh"),
		);
		symlinkSync(join(REPO_ROOT, "scripts/lib"), join(this.dir, "scripts/lib"));
		mkdirSync(join(this.dir, "_docs"));
		copyFileSync(
			join(REPO_ROOT, "_docs/04-security.md"),
			join(this.dir, "_docs/04-security.md"),
		);
		mkdirSync(join(this.dir, "yen-terminal"));
		for (const v of new Set(["ghostty", ...PINNED.map((p) => p[0])])) {
			const name = `yen-terminal/.${v}-baseline`;
			copyFileSync(join(REPO_ROOT, name), join(this.dir, name));
		}
		const digest = sha256(readFileSync(stub));
		for (const [vendor, name, field] of PINNED) {
			this.copy(stub, this.vendored(vendor, name));
			this.copy(stub, join(this.bin, name));
			this.pin(vendor, field, digest);
		}
		for (const name of HELPERS) this.copy(stub, join(this.bin, name));
		for (const rel of OTHER_MACHO) this.copy(stub, join(this.app, rel));
		put(join(this.app, "Contents/Resources/lib/common.sh"), "#!/bin/bash\n");
		mkdirSync(join(this.dir, "scripts/release"));
		const tool = "scripts/release/macho-code.py";
		copyFileSync(join(REPO_ROOT, tool), join(this.dir, tool));
		const framework = join(this.app, dirname(dirname(SPARKLE)));
		const r = spawnSync("python3", [tool, "pins", framework], {
			cwd: this.dir,
			encoding: "utf8",
		});
		expect(r.status, r.stdout).toBe(0);
		writeFileSync(this.sparklePins, `{"files": ${r.stdout}}`);
	}

	get sparklePins(): string {
		return join(this.dir, "scripts/release/sparkle-pins.json");
	}

	copy(from: string, to: string): void {
		mkdirSync(dirname(to), { recursive: true });
		copyFileSync(from, to);
		chmodSync(to, 0o755);
	}

	vendored(vendor: string, name: string): string {
		return join(this.dir, "yen-terminal/customizations/vendor", vendor, name);
	}

	pin(vendor: string, field: string, value: string): void {
		const path = join(this.dir, `yen-terminal/.${vendor}-baseline`);
		const text = readFileSync(path, "utf8");
		const line = new RegExp(`^${field}=.*$`, "m");
		expect(text).toMatch(line);
		writeFileSync(path, text.replace(line, `${field}=${value}`));
	}

	/** Change one byte of a file's constant data. */
	flip(path: string): void {
		const data = readFileSync(path);
		const at = data.indexOf(MARK);
		expect(at).toBeGreaterThan(0);
		data[at] = (data[at] as number) ^ 1;
		writeFileSync(path, data);
	}

	run(): { status: number | null; out: string; errors: string[] } {
		const r = spawnSync(
			"/bin/bash",
			[join(this.dir, "scripts/12-verify-vendor-audit.sh"), "--app", this.app],
			{
				encoding: "utf8",
				// lipo itself, not the shim that looks it up again on every call.
				env: { ...process.env, PATH: `${toolFolder}:${process.env.PATH}` },
			},
		);
		const out = `${r.stdout}${r.stderr}`;
		return {
			status: r.status,
			out,
			errors: out.split("\n").filter((l) => l.startsWith("ERROR: ")),
		};
	}
}

let toolFolder = "/usr/bin";

describe.skipIf(process.platform !== "darwin")("the vendor audit", () => {
	let stub = "";
	beforeAll(() => {
		const lipo = spawnSync("xcrun", ["-f", "lipo"], { encoding: "utf8" });
		expect(lipo.status, lipo.stderr).toBe(0);
		toolFolder = dirname(lipo.stdout.trim());
		const dir = tempDir("stub");
		stub = join(dir, "stub");
		must(
			"xcrun",
			["clang", "-arch", "arm64", "-x", "c", "-", "-o", stub],
			`#include <stdio.h>
int main(int c, char **v) { char p[4096]; snprintf(p, sizeof p, "%s.ran", v[0]); FILE *f = fopen(p, "w"); return f && fputs("${MARK}", f) >= 0 ? 0 : 1; }
`,
		);
	});

	test("passes a bundle whose tools are the pinned files, and counts them", () => {
		const r = new AuditFixture(stub).run();
		expect(r.errors).toEqual([]);
		expect(r.status).toBe(0);
		expect(r.out).toContain(
			"verified_bins=5/5 pinned_bins=2 macho=11 sparkle_files=5 sparkle_slices=5",
		);
	});

	test("executes no tool of the bundle", () => {
		// The stub leaves a file beside itself when it runs; the audit tests
		// every tool's mode, so the gate sandbox cannot refuse it for this gate.
		const f = new AuditFixture(stub);
		const fd = join(f.bin, "zmx");
		must(fd, []);
		expect(existsSync(`${fd}.ran`)).toBe(true);
		rmSync(`${fd}.ran`);
		expect(f.run().status).toBe(0);
		const ran = readdirSync(f.app, { recursive: true, encoding: "utf8" });
		expect(ran.length).toBeGreaterThan(18);
		expect(ran.filter((p) => p.endsWith(".ran"))).toEqual([]);
	});

	test.each(["yazi", "zmx"])("fails on one changed byte in %s", (name) => {
		const f = new AuditFixture(stub);
		f.flip(join(f.bin, name));
		const r = f.run();
		expect(r.errors).toEqual([
			`ERROR: Bundled binary differs from its baseline pin: ${name}`,
		]);
		expect(r.status).toBe(1);
	});

	test("passes a tool the signer signed again", () => {
		const f = new AuditFixture(stub);
		const fd = join(f.bin, "zmx");
		must("codesign", ["--force", "--options", "runtime", "-s", "-", fd]);
		expect(sha256(readFileSync(fd))).not.toBe(sha256(readFileSync(stub)));
		expect(f.run().errors).toEqual([]);
	});

	test("passes a tool whose new signature needs more memory pages", () => {
		const f = new AuditFixture(stub);
		const fd = join(f.bin, "zmx");
		const entitlements = join(f.dir, "large.plist");
		put(
			entitlements,
			`<plist version="1.0"><dict><key>com.example.large</key><string>${"x".repeat(40_000)}</string></dict></plist>`,
		);
		must("codesign", ["-f", "-s", "-", "--entitlements", entitlements, fd]);
		// More than two 16 KiB pages, so the size of __LINKEDIT in memory grows too.
		expect(readFileSync(fd).length - readFileSync(stub).length).toBeGreaterThan(
			32_768,
		);
		expect(f.run().errors).toEqual([]);
	});

	test("fails on a changed byte that a new signature covers", () => {
		const f = new AuditFixture(stub);
		const fd = join(f.bin, "zmx");
		f.flip(fd);
		must("codesign", ["--force", "-s", "-", fd]);
		expect(f.run().errors).toEqual([
			"ERROR: Bundled binary differs from its baseline pin: zmx",
		]);
	});

	test("fails on bytes after the signature", () => {
		const f = new AuditFixture(stub);
		const fd = join(f.bin, "zmx");
		writeFileSync(fd, Buffer.concat([readFileSync(fd), Buffer.from("more")]));
		expect(f.run().errors).toEqual([
			"ERROR: Cannot read the code of the bundled binary: zmx",
		]);
	});

	test("fails when the vendored file a signed tool is compared with is not the pinned one", () => {
		const f = new AuditFixture(stub);
		must("codesign", ["--force", "-s", "-", join(f.bin, "zmx")]);
		f.flip(f.vendored("zmx", "zmx"));
		expect(f.run().errors).toEqual([
			"ERROR: Vendored binary is missing or differs from its baseline pin: zmx",
		]);
	});

	test("fails when the vendored file a signed tool is compared with is gone", () => {
		const f = new AuditFixture(stub);
		must("codesign", ["--force", "-s", "-", join(f.bin, "zmx")]);
		rmSync(f.vendored("zmx", "zmx"));
		expect(f.run().errors).toEqual([
			"ERROR: Vendored binary is missing or differs from its baseline pin: zmx",
		]);
	});

	test("fails on one changed byte in each Sparkle executable", () => {
		const f = new AuditFixture(stub);
		const files = OTHER_MACHO.filter((p) => p.startsWith(SPARKLE));
		for (const file of files) f.flip(join(f.app, file));
		const r = f.run();
		expect(r.errors).toEqual(
			files.map(
				(p) =>
					`ERROR: Sparkle's ${p.slice(p.indexOf("Versions/"))} differs from its package pin (arm64)`,
			),
		);
		expect(r.out).toContain("bun scripts/gen-sparkle-pins.ts");
		expect(r.status).toBe(1);
	});

	test("passes a Sparkle executable the signer signed again", () => {
		const f = new AuditFixture(stub);
		const file = join(f.app, SPARKLE, "Autoupdate");
		must("codesign", ["--force", "--options", "runtime", "-s", "-", file]);
		expect(sha256(readFileSync(file))).not.toBe(sha256(readFileSync(stub)));
		expect(f.run().errors).toEqual([]);
	});

	test("fails when the Sparkle pins are gone or empty", () => {
		const f = new AuditFixture(stub);
		writeFileSync(f.sparklePins, '{"files": {}}');
		expect(f.run().errors).toEqual([
			"ERROR: Refused: no Sparkle executable is pinned",
		]);
		rmSync(f.sparklePins);
		const r = f.run();
		expect(r.errors).toEqual([expect.stringContaining("sparkle-pins.json")]);
		expect(r.status).toBe(1);
	});

	test("fails when a baseline pins no digest", () => {
		const f = new AuditFixture(stub);
		f.pin("zmx", "output_sha256", "none");
		expect(f.run().errors).toEqual([
			"ERROR: Baseline pins no digest for bundled binary: zmx",
		]);
	});

	test("fails on a Mach-O file no list declares, wherever it lies", () => {
		const f = new AuditFixture(stub);
		f.copy(stub, join(f.app, "Contents/Resources/lib/extra"));
		expect(f.run().errors).toEqual([
			"ERROR: Undeclared Mach-O file in the bundle: Contents/Resources/lib/extra",
		]);
	});

	test("fails on a Mach-O file that has a declared tool's name in another folder", () => {
		const f = new AuditFixture(stub);
		f.copy(stub, join(f.app, "Contents/Resources/lib/zmx"));
		expect(f.run().errors).toEqual([
			"ERROR: Undeclared Mach-O file in the bundle: Contents/Resources/lib/zmx",
		]);
	});
});

// ------------------------------------------------------- the blocks of 05

const IDS: [string, string][] = [
	["Contents", "com.yenchat.yen"],
	[`${SPARKLE}/Resources`, "org.sparkle-project.Sparkle"],
	[`${SPARKLE}/Updater.app/Contents`, "org.sparkle-project.Sparkle.Updater"],
	[
		`${SPARKLE}/XPCServices/Downloader.xpc/Contents`,
		"org.sparkle-project.DownloaderService",
	],
	[
		`${SPARKLE}/XPCServices/Installer.xpc/Contents`,
		"org.sparkle-project.InstallerLauncher",
	],
];

function plist(id: string): string {
	return `<plist version="1.0"><dict><key>CFBundleIdentifier</key><string>${id}</string></dict></plist>`;
}

function plistBundle(): GateContext {
	const dir = tempDir("ids");
	const app = join(dir, "YEN.app");
	for (const [folder, id] of IDS)
		put(join(app, folder, "Info.plist"), plist(id));
	return contextFor(dir, app);
}

describe.skipIf(process.platform !== "darwin")("bundle identifiers", () => {
	test("pass when each bundle has its own", () => {
		expect(runGate("bundle-identifiers", plistBundle())).toEqual([]);
	});

	test.each(IDS.slice(1))("fail on another identifier in %s", (folder, id) => {
		const ctx = plistBundle();
		put(join(ctx.app, folder, "Info.plist"), plist("com.example.other"));
		expect(runGate("bundle-identifiers", ctx)).toEqual([
			`Nested bundle ID incorrect: com.example.other (expected ${id}) in ${folder}/Info.plist`,
		]);
	});

	test("fail on a nested bundle with no Info.plist", () => {
		const ctx = plistBundle();
		rmSync(join(ctx.app, `${SPARKLE}/Resources/Info.plist`));
		expect(runGate("bundle-identifiers", ctx)).toEqual([
			`Nested bundle ID incorrect: missing (expected org.sparkle-project.Sparkle) in ${SPARKLE}/Resources/Info.plist`,
		]);
	});

	test("fail on another app identifier", () => {
		const ctx = plistBundle();
		put(join(ctx.app, "Contents/Info.plist"), plist("com.example.other"));
		expect(runGate("bundle-identifiers", ctx)).toEqual([
			"Bundle ID incorrect: com.example.other (expected com.yenchat.yen)",
		]);
	});
});

// Joined at run time, so no line of this file looks like a credential.
const CREDENTIALS: [string, string][] = [
	["GitHub token", ["gh", "p_", "a1".repeat(18)].join("")],
	["GitHub fine-grained token", ["github", "_pat_", "b2".repeat(20)].join("")],
	["AWS key", ["AK", "IA", "Q7".repeat(8)].join("")],
	["Slack token", ["xox", "b-", "1234567890"].join("")],
	["private key", ["-----BEGIN EC", "PRIVATE KEY-----"].join(" ")],
];

describe.skipIf(process.platform !== "darwin")("bundle credentials", () => {
	test.each(CREDENTIALS)(
		"fail on a %s in a text resource, by path only",
		(_, value) => {
			const ctx = plistBundle();
			const rel = "Contents/Resources/lib/common.sh";
			put(join(ctx.app, rel), `#!/bin/bash\nkey=${value}\n`);
			expect(runGate("bundle-credentials", ctx)).toEqual([
				`Credential-shaped value in the app: ${rel}`,
			]);
		},
	);

	test("fail on a value between bytes that are no text", () => {
		const ctx = plistBundle();
		const value = (CREDENTIALS[2] as [string, string])[1];
		put(
			join(ctx.app, "Contents/Resources/blob"),
			Buffer.concat([Buffer.from([0, 255, 254]), Buffer.from(value)]),
		);
		expect(runGate("bundle-credentials", ctx)).toEqual([
			"Credential-shaped value in the app: Contents/Resources/blob",
		]);
	});

	test("pass a bundle with none", () => {
		expect(runGate("bundle-credentials", plistBundle())).toEqual([]);
	});

	test("fail when a file cannot be read", () => {
		const ctx = plistBundle();
		const path = join(ctx.app, "Contents/Resources/locked");
		put(path, "x");
		chmodSync(path, 0);
		expect(runGate("bundle-credentials", ctx)).toEqual([
			"Bundle credential scan could not read every file of the app",
		]);
	});
});

// ------------------------------------------------------- linked engines

describe.skipIf(process.platform !== "darwin")("the linked engines", () => {
	const APP = "Contents/MacOS/yen";
	const ZMX = "Contents/Resources/bin/zmx";
	const HELPER = "Contents/Resources/bin/yen-vidthumb";
	let stubs: Record<string, string> = {};
	beforeAll(() => {
		const dir = tempDir("engines");
		const compile = (name: string, source: string) => {
			const out = join(dir, name);
			must("xcrun", ["clang", "-arch", "arm64", "-xc", "-", "-o", out], source);
			return out;
		};
		const strings = ENGINE_MARKERS.map((m) => `puts(${JSON.stringify(m)});`);
		stubs = {
			[APP]: compile(
				"app",
				"void yen_app_new(void) {}\nint main(void) { yen_app_new(); return 0; }\n",
			),
			[ZMX]: compile(
				"zmx",
				`#include <stdio.h>\nint main(void) { ${strings.join(" ")} return 0; }\n`,
			),
			[HELPER]: compile("helper", "int main(void) { return 0; }\n"),
		};
	});

	/** An app executable with the engine, a zmx with its own copy, and a helper with none. */
	function engineBundle(): GateContext {
		const dir = tempDir("engine-app");
		const app = join(dir, "YEN.app");
		for (const [rel, stub] of Object.entries(stubs)) {
			mkdirSync(dirname(join(app, rel)), { recursive: true });
			copyFileSync(stub, join(app, rel));
		}
		put(
			join(app, "Contents/Info.plist"),
			'<plist version="1.0"><dict><key>CFBundleExecutable</key><string>yen</string></dict></plist>',
		);
		return contextFor(dir, app);
	}

	const changed = (id: string): string[] => {
		const ctx = engineBundle();
		const control = CONTROLS.find((c) => c.id === id);
		expect(control?.paths).toHaveLength(1);
		control?.apply(ctx.app, ctx);
		const issues = runGate("linked-engines", ctx);
		expect(issues).toEqual(control?.expect["linked-engines"] ?? []);
		return issues;
	};

	test("pass with one engine in the app and one in zmx", () => {
		expect(runGate("linked-engines", engineBundle())).toEqual([]);
	});

	test("fail on two engines in one executable", () => {
		expect(changed("second-engine")).toEqual([
			`${APP}: two engines in one executable: internal-framework, release-dynamic`,
		]);
	});

	test.each(["undeclared-tool", "undeclared-macho"])(
		"fail on an engine in another executable (%s)",
		(id) => {
			const [path] = CONTROLS.find((c) => c.id === id)?.paths ?? [];
			expect(changed(id)).toEqual([
				`${path}: duplicate engine outside the app and zmx: zig-module`,
			]);
		},
	);

	test("fail on an app or a zmx without an engine", () => {
		for (const rel of [APP, ZMX]) {
			const ctx = engineBundle();
			copyFileSync(stubs[HELPER] as string, join(ctx.app, rel));
			expect(runGate("linked-engines", ctx)).toEqual([
				`${rel}: missing engine`,
			]);
		}
	});

	test("fail when the bundle cannot be judged", () => {
		const ctx = engineBundle();
		rmSync(join(ctx.app, "Contents/Info.plist"));
		expect(runGate("linked-engines", ctx)).toEqual([
			"the gate returned 1 and gave no reason",
		]);
	});
});

// ------------------------------------------------------------- the runner

describe("the gate runner", () => {
	const TEXT = "a\n  start\nb\n    end\nc\n    end\n";

	test("cuts a block from its first line to the next last line", () => {
		expect(blockOf(TEXT, "start", "    end")).toBe("  start\nb\n    end");
	});

	test("refuses a first line that is absent or not unique", () => {
		expect(() => blockOf(TEXT, "begin", "    end")).toThrow("0 lines read");
		expect(() => blockOf(`${TEXT}start\n`, "start", "    end")).toThrow(
			"2 lines read",
		);
	});

	test("refuses a block that never ends", () => {
		expect(() => blockOf(TEXT, "start", "fin")).toThrow('no line "fin"');
	});

	const ctx = contextFor("/scratch", "/scratch/YEN.app");
	const read = (out: string) =>
		verdict({ status: 0, out }, /^ERROR: (.+)$/, ctx);

	test("passes a gate only when it reached its end, returned 0 and gave no reason", () => {
		expect(read("fine\nYEN-GATE-END 0\n")).toEqual({
			passed: true,
			issues: [],
		});
		expect(read("fine\n")).toEqual({
			passed: false,
			issues: ["the gate stopped before its end"],
		});
		expect(read("YEN-GATE-END 2\n")).toEqual({
			passed: false,
			issues: ["the gate returned 2 and gave no reason"],
		});
		expect(read("ERROR: no /scratch/YEN.app/x\nYEN-GATE-END 0\n")).toEqual({
			passed: false,
			issues: ["no <app>/x"],
		});
	});

	test("takes fail from 05 itself", () => {
		const text = readFileSync(
			join(REPO_ROOT, "scripts/05-detect-failures.sh"),
			"utf8",
		);
		expect(detectProgram(text, [], ":")).toContain(
			'DETAILS="$DETAILS\\n    X $1"',
		);
	});

	test.skipIf(process.platform !== "darwin")(
		"lets a gate execute no file in the scratch folder and write none outside it",
		() => {
			const dir = tempDir("sandbox");
			const outside = tempDir("outside");
			const tool = join(dir, "YEN.app/Contents/Resources/bin/tool");
			put(tool, "#!/bin/bash\necho ran\n");
			chmodSync(tool, 0o755);
			const bash = (program: string) =>
				sandboxed(dir, ["/bin/bash", "-c", program]).out;
			const refused = bash(`"${tool}"; echo "status $?"`);
			expect(refused).toContain("status 126");
			expect(refused).toContain("Operation not permitted");
			expect(bash(`echo x > "${outside}/f"; echo "status $?"`)).toContain(
				"status 1",
			);
			expect(bash(`echo x > "${dir}/f"; echo "status $?"`)).toContain(
				"status 0",
			);
		},
	);
});

// --------------------------------------------------------------- the strip

describe.skipIf(process.platform !== "darwin")("the strip of the copy", () => {
	test("reads the release's own list", () => {
		expect(stripList(REPO_ROOT)).toEqual(STRIPPED);
	});

	/** A bundle of the stripped file, linked with a debug map or without one. */
	function copyWith(flags: string[]): { dir: string; app: string } {
		const dir = tempDir("strip");
		const app = join(dir, "YEN.app");
		for (const rel of STRIPPED) {
			const object = join(dir, "main.o");
			const code =
				"int f(int c) { return c; } int main(int c) { return f(c); }";
			must("clang", [...flags, "-c", "-x", "c", "-", "-o", object], code);
			mkdirSync(dirname(join(app, rel)), { recursive: true });
			must("clang", [...flags, object, "-o", join(app, rel)]);
		}
		put(join(app, "Contents/Resources/other"), "x");
		return { dir, app };
	}

	test("records the facts before and after, and the changed paths", () => {
		const { dir, app } = copyWith(["-g"]);
		const strip = stripCopy(REPO_ROOT, dir, app);
		expect(strip.changed).toEqual(STRIPPED);
		for (const f of strip.files) {
			expect(f.before.paths).toBeGreaterThan(0);
			expect(f.after.paths).toBe(0);
			expect(f.before.functions).toBe(2);
			expect(f.after.functions).toBe(2);
			expect(f.after.uuid).toBe(f.before.uuid);
			expect(f.after.sha256).toBe(sha256(readFileSync(join(app, f.path))));
		}
		expect(stripFindings({ ...validStrip(), ...strip }, REPO_ROOT)).toEqual([]);
	});

	test("throws when the release's function fails", () => {
		const { dir, app } = copyWith(["-g"]);
		// The slice of a system tool that a certificate signed.
		must("lipo", [
			"/usr/bin/true",
			"-thin",
			"arm64e",
			"-output",
			join(app, STRIPPED[0] as string),
		]);
		expect(() => stripCopy(REPO_ROOT, dir, app)).toThrow("the strip failed");
	});

	test("names a path that was added, removed or changed", () => {
		const file = (path: string, sha: string) =>
			({ path, type: "file", size: 1, sha256: sha }) as const;
		expect(
			changedPaths(
				[file("a", "1"), file("b", "1"), file("c", "1")],
				[file("a", "1"), file("b", "2"), file("d", "1")],
			),
		).toEqual(["b", "c", "d"]);
	});
});

// -------------------------------------------------------------- the tables

describe("the authored tables", () => {
	// The properties of the Phase 6 release-candidate box, by hand.
	const REQUIRED = [
		"architecture",
		"bundle-identifiers",
		"dependency-identifiers",
		"engine-attribution",
		"entitlements",
		"fingerprints",
		"hardened-runtime",
		"helper-inventory",
		"linked-engines",
		"macos-floor",
		"nested-signatures",
		"notarization",
		"notices",
		"paths",
		"required-resources",
		"secret-values",
		"shell-cli",
		"user-facing-branding",
		"vendor-bad-hash",
		"vendor-missing-input",
		"vendor-undeclared",
	];

	test("hold every property of the box", () => {
		expect(PROPERTIES.map((p) => p.id).sort()).toEqual(REQUIRED);
	});

	test("never let an unsigned build show a property of the signature", () => {
		const record = validRecord();
		for (const id of [
			"entitlements",
			"hardened-runtime",
			"nested-signatures",
			"notarization",
		]) {
			const p = PROPERTIES.find((x) => x.id === id) as Property;
			expect(propertyResult(p, record)).toBe("needs-signed-build");
		}
	});

	test("use every gate, control and gap", () => {
		expect(tableFindings()).toEqual([]);
	});

	test("refuse a control that no property uses", () => {
		const rest = PROPERTIES.map((p) => ({
			...p,
			controls: p.controls.filter((c) => c !== "changed-tool"),
		}));
		expect(tableFindings(rest)).toEqual([
			"no property uses the control changed-tool",
		]);
	});

	test("refuse a name that does not exist", () => {
		const first = PROPERTIES[0] as Property;
		const extra = { ...first, gaps: ["no-such-gap"] };
		expect(tableFindings([...PROPERTIES, extra])).toEqual([
			"a property names the unknown gap no-such-gap",
		]);
	});

	test("refuse a control that expects no failure", () => {
		const edited = CONTROLS.map((c) =>
			c.id === "changed-tool" ? { ...c, expect: {} } : c,
		);
		expect(tableFindings(PROPERTIES, edited)).toEqual([
			"changed-tool: a control that expects no failure",
		]);
	});

	test("name every release script from 01 to 13", () => {
		expect(unclassifiedScripts(REPO_ROOT)).toEqual([]);
		const dir = tempDir("scripts");
		mkdirSync(join(dir, "scripts"));
		expect(unclassifiedScripts(dir)).toEqual(["no release script was found"]);
		put(join(dir, "scripts/09-new-gate.sh"), "");
		expect(unclassifiedScripts(dir)).toEqual(["scripts/09-new-gate.sh"]);
	});

	test("list each shell file a gate sources", () => {
		const missing: string[] = [];
		let read = 0;
		for (const g of GATES.filter((x) => x.file.endsWith(".sh"))) {
			// The blocks of 05 run without that file's own source lines.
			if (g.file === "scripts/05-detect-failures.sh") continue;
			const text = readFileSync(join(REPO_ROOT, g.file), "utf8");
			for (const m of text.matchAll(/^\s*source "[^\n]*\/([\w-]+\.sh)\)?"/gm)) {
				read += 1;
				if (!g.reads.some((r) => r.endsWith(`/${m[1]}`)))
					missing.push(`${g.id}: ${m[1]}`);
			}
		}
		expect(read).toBeGreaterThan(8);
		expect(missing).toEqual([]);
	});

	test("change only files that ship, or add one", () => {
		const read = (p: string) => readFileSync(join(REPO_ROOT, p), "utf8");
		const shipped = read("scripts/lib/bundle-entries.txt").split("\n");
		const absent = CONTROLS.flatMap((c) => c.paths)
			.filter((p) => !p.endsWith("/extra-tool"))
			.filter((p) => {
				if (p.startsWith("Contents/Resources/bin/"))
					return !shipped.includes(p);
				if (p.startsWith("Contents/Resources/Notices/"))
					return !existsSync(join(REPO_ROOT, NOTICES, basename(p)));
				if (p.startsWith(`${VENDOR}/`))
					return !commitVendorPins(REPO_ROOT, "HEAD").some(
						([tool]) => p === `${VENDOR}/${tool}`,
					);
				return p.startsWith(NOTICES) && !existsSync(join(REPO_ROOT, p));
			});
		expect(absent).toEqual([]);
	});
});

// A tool that becomes a required resource changes what its removal must give.
// The gate itself says so here, on a bundle that holds the tracked list alone.
describe("a control that removes a file of the app", () => {
	const REMOVALS = CONTROLS.filter((c) => c.subject === "bundle" && c.removes);
	const list = readFileSync(
		join(REPO_ROOT, "scripts/lib/bundle-required-resources.txt"),
		"utf8",
	);

	function listedApp(also: string): GateContext {
		const scratch = tempDir("listed");
		const app = join(scratch, "YEN.app");
		for (const line of list.split("\n").filter((l) => /^[^#\s]/.test(l))) {
			const [, kind, path, min] = line.split(/\s+/) as string[];
			if (kind === "file") put(join(app, path as string), "x\n");
			for (let i = 0; i < Number(min ?? 0); i++)
				put(join(app, path as string, `file-${i}`), "x\n");
		}
		put(join(app, also), "x\n");
		return {
			root: REPO_ROOT,
			scratch,
			app,
			built: app,
			inputs: scratch,
			allowlist: "",
		};
	}

	test("is known for the CLI, a tool, a notice and a resource", () => {
		expect(REMOVALS.map((c) => c.id).sort()).toEqual([
			"missing-cli",
			"missing-notice",
			"missing-resource",
			"missing-tool",
		]);
	});

	test.each(REMOVALS.map((c) => [c.id, c] as const))(
		"%s expects what the required resource list gives",
		(_, control) => {
			const gate = GATES.find((g) => g.id === "required-resources") as Gate;
			const ctx = listedApp(control.removes as string);
			expect(gate.run(ctx, gate)).toEqual({ passed: true, issues: [] });
			control.apply(ctx.app, ctx);
			expect(gate.run(ctx, gate).issues).toEqual(
				control.expect["required-resources"] ?? [],
			);
		},
	);
});

describe("the engine artifact", () => {
	const HEADER = "macos-arm64/Headers/yen.h";
	const SOURCE =
		"const char *yen_file(void) { return __FILE__; }\nint yen_one(void) { return 1; }\n";

	/** An artifact whose library is built from `source` in its own folder. */
	function artifact(dir: string, source: string): string {
		const build = join(dir, "build");
		put(join(build, "a.c"), source);
		must("/usr/bin/xcrun", [
			"clang",
			"-arch",
			"arm64",
			"-c",
			join(build, "a.c"),
			"-o",
			join(build, "a.o"),
		]);
		const engine = join(dir, "yen-terminal/ghostty/macos/YENKit.xcframework");
		put(join(engine, "Info.plist"), "plist\n");
		put(join(engine, HEADER), "int yen_one(void);\n");
		must("/usr/bin/ar", [
			"-crs",
			join(engine, ENGINE_LIBRARY),
			join(build, "a.o"),
		]);
		return engine;
	}

	/** The gate on a tree that declares one build and an inputs folder that holds another. */
	function judged(
		source: string,
		change: (engine: string) => void = () => undefined,
	): { issues: string[]; sameBytes: boolean } {
		const scratch = tempDir("engine");
		const root = join(scratch, "root");
		const declared = artifact(root, SOURCE);
		put(join(root, "yen-app/engine.json"), canonicalJson(engineOnDisk(root)));
		put(
			join(root, ENGINE_STRUCTURE),
			canonicalJson({
				declaration: "yen-app/engine.json",
				evidence: "executed",
				library: libraryStructure(join(declared, ENGINE_LIBRARY)),
			}),
		);
		const ctx = { ...contextFor(scratch, join(scratch, "YEN.app")), root };
		const built = artifact(ctx.inputs, source);
		change(built);
		const bytes = (dir: string) => readFileSync(join(dir, ENGINE_LIBRARY));
		return {
			issues: runGate("engine-artifact", ctx),
			sameBytes: bytes(declared).equals(bytes(built)),
		};
	}

	test("a library of the same source built in another folder passes", () => {
		expect(judged(SOURCE)).toEqual({ issues: [], sameBytes: false });
	});

	test("a library with another symbol, or one more member, fails", () => {
		expect(judged(SOURCE.replace("yen_one", "yen_two")).issues).toEqual([
			"engine: the library's symbols differ",
		]);
		const more = judged(SOURCE, (engine) => {
			const extra = join(engine, "../b.o");
			copyFileSync(join(engine, "../../../../build/a.o"), extra);
			must("/usr/bin/ar", ["-q", join(engine, ENGINE_LIBRARY), extra]);
		});
		expect(more.issues).toContain(
			"engine: the library's archive members differ",
		);
	});

	test("a changed header, a missing file and an added file fail", () => {
		const at = (path: string, edit: (full: string) => void) =>
			judged(SOURCE, (engine) => edit(join(engine, path))).issues;
		expect(at(HEADER, (f) => writeFileSync(f, "int yen_two(void);\n"))).toEqual(
			[`engine: digest differs for ${HEADER}, and only the library may`],
		);
		expect(at("Info.plist", (f) => rmSync(f))).toEqual([
			"engine: missing file Info.plist",
		]);
		expect(at("macos-arm64/extra.a", (f) => put(f, "x"))).toEqual([
			"engine: undeclared file macos-arm64/extra.a",
		]);
	});
});

describe("the inputs a run stages", () => {
	test("hold what the notice and pin gates read", () => {
		const engine = "yen-terminal/ghostty/macos/YENKit.xcframework";
		if (
			!requireGeneratedPath(
				join(REPO_ROOT, engine),
				"the staged inputs of the candidate gates",
				"run scripts/10-update-ghostty.sh",
			)
		)
			return;
		const scratch = tempDir("inputs");
		const ctx = contextFor(scratch, join(scratch, "YEN.app"));
		stageInputs(ctx.inputs);
		expect(runGate("notice-pins", ctx)).toEqual([]);
		expect(runGate("source-notices", ctx)).toEqual([]);
	});
});

// -------------------------------------------------------------- the record

const INPUTS = `sha256:${"7".repeat(64)}`;

/** The archive fields a gates record names. */
const archiveOf = (a: CandidateArchive) => ({
	sha256: a.sha256,
	manifest_sha256: a.manifest_sha256,
});
const PRIVACY = { userNames: ["fixtureuser"], hostNames: ["fixture-host"] };

const STRIPPED = ["Contents/MacOS/yen"];

/** A strip that removed the paths of the app executable and kept all else. */
function validStrip(): StripRecord {
	const facts = { uuid: "U", functions: 3 };
	return {
		files: STRIPPED.map((path) => ({
			path,
			before: { ...facts, sha256: "a", paths: 2 },
			after: { ...facts, sha256: "b", paths: 0 },
		})),
		changed: [...STRIPPED],
		as_built: {
			passed: false,
			issues: STRIPPED.map((p) => `build-path:symbol_table|app:${p}|count=2`),
		},
	};
}

/** A record in which every gate and control did what the tables ask. */
function validRecord(): GatesRecord {
	const pass = { passed: true, issues: [] };
	return {
		evidence: "executed",
		archive: archiveOf(candidateArchive(REPO_ROOT)),
		host_inputs: INPUTS,
		sources: sourceDigests(REPO_ROOT),
		strip: validStrip(),
		unchanged: {
			...Object.fromEntries(GATES.map((g) => [g.id, { ...pass }])),
			signature: { passed: false, issues: ["No timestamp on signature"] },
		},
		controls: CONTROLS.map((c) => {
			// A measured control's reasons come from its run (tests/274).
			const measured = c.measured
				? {
						fingerprints: [`build-path:symbol_table|app:${c.measured}|count=3`],
					}
				: undefined;
			return {
				id: c.id,
				ran: GATES.filter((g) => g.subject === c.subject).map((g) => g.id),
				failed: structuredClone(measured ?? c.expect),
				restored: true,
				...(measured ? { expected: measured } : {}),
			};
		}),
		sandbox: { exec_refused: true, script_refused: true, write_refused: true },
		launch_services: { unregistered: 0, remaining: 0 },
	};
}

function without<T>(from: Record<string, T>, key: string): Record<string, T> {
	expect(Object.keys(from)).toContain(key);
	return Object.fromEntries(Object.entries(from).filter(([k]) => k !== key));
}

function findingsAfter(edit?: (r: GatesRecord) => void): string[] {
	const record = validRecord();
	edit?.(record);
	return checkFindings(
		REPO_ROOT,
		canonicalJson(record),
		rowsText(record),
		PRIVACY,
		INPUTS,
	);
}

const controlRun = (r: GatesRecord, id: string): ControlRun =>
	r.controls.find((c) => c.id === id) as ControlRun;

describe("the record check", () => {
	test("accepts a record that did what the tables ask", () => {
		expect(findingsAfter()).toEqual([]);
	});

	test("refuses a missing record", () => {
		expect(checkFindings(REPO_ROOT, null, null, PRIVACY, INPUTS)).toEqual([
			"rebuild/build/gates/candidate-gates.json is missing",
		]);
	});

	test.each(["sha256", "manifest_sha256"] as const)(
		"refuses another archive %s",
		(field) => {
			expect(
				findingsAfter((r) => {
					r.archive[field] = "0".repeat(64);
				}),
			).toEqual(["the record names another candidate archive"]);
		},
	);

	test("refuses a record that is not of an executed run", () => {
		expect(
			findingsAfter((r) => {
				(r as { evidence: string }).evidence = "source-inspected";
			}),
		).toEqual(["the record is not of an executed run"]);
	});

	test("refuses a candidate of other host inputs", () => {
		expect(
			findingsAfter((r) => {
				r.host_inputs = `sha256:${"8".repeat(64)}`;
			}),
		).toEqual([
			"the candidate was built from other host inputs than this tree",
		]);
	});

	const APP_FILE = STRIPPED[0] as string;
	const STRIP_CASES: [string, (s: StripRecord) => void, string[]][] = [
		[
			"no path before it",
			(s) => {
				(s.files[0] as StrippedFile).before.paths = 0;
			},
			[`${APP_FILE}: the strip had no path to remove`],
		],
		[
			"a path after it",
			(s) => {
				(s.files[0] as StrippedFile).after.paths = 1;
			},
			[`${APP_FILE}: a path is left after the strip`],
		],
		[
			"another UUID",
			(s) => {
				(s.files[0] as StrippedFile).after.uuid = "V";
			},
			[`${APP_FILE}: the strip did not keep the UUID`],
		],
		[
			"fewer function names",
			(s) => {
				(s.files[0] as StrippedFile).after.functions = 2;
			},
			[`${APP_FILE}: the strip did not keep the function names`],
		],
		[
			"a file of the list left out",
			(s) => {
				s.files.pop();
			},
			["the stripped files are not the release's list"],
		],
		[
			"another changed file",
			(s) => {
				s.changed.push("Contents/Resources/bin/fd");
			},
			["the strip changed other files than the release's list"],
		],
		[
			"a scan that passed the candidate as built",
			(s) => {
				s.as_built = { passed: true, issues: [] };
			},
			STRIPPED.map((p) => `the scan did not refuse ${p} as it was built`),
		],
		[
			"a scan that gave its reasons and passed",
			(s) => {
				s.as_built.passed = true;
			},
			STRIPPED.map((p) => `the scan did not refuse ${p} as it was built`),
		],
		[
			"a scan that did not see the file",
			(s) => {
				s.as_built.issues.pop();
			},
			[`the scan did not refuse ${STRIPPED[0]} as it was built`],
		],
	];

	test.each(STRIP_CASES)("refuses a strip with %s", (_, edit, findings) => {
		expect(findingsAfter((r) => edit(r.strip as StripRecord))).toEqual(
			findings,
		);
	});

	test("refuses a record made without the strip", () => {
		expect(
			findingsAfter((r) => {
				r.strip = undefined;
			}),
		).toEqual([
			"the record is of a candidate that was not stripped; run again",
		]);
	});

	test("refuses a library that names no file to strip", () => {
		const dir = tempDir("no-list");
		const none = ["scripts/lib/build-paths.sh names no file to strip"];
		expect(stripFindings(validStrip(), dir)).toEqual(none);
		put(join(dir, "scripts/lib/build-paths.sh"), "X=()\n");
		expect(stripFindings(validStrip(), dir)).toEqual(none);
	});

	test.each([
		"scripts/05-detect-failures.sh",
		"scripts/12-verify-vendor-audit.sh",
		"scripts/13-scan-artifact-fingerprints.sh",
		"scripts/lib/build-paths.sh",
		"scripts/lib/third-party-notices.sh",
		"scripts/lib/fingerprint-allowlist.txt",
		"scripts/release/macho-code.py",
		"scripts/release/scan-text.py",
		"scripts/release/sparkle-pins.json",
		"scripts/release/text-allowances.json",
		"yen-terminal/.zmx-baseline",
		"scripts/rebuild/lib/candidate-gates-controls.ts",
	])("is stale once %s changes", (path) => {
		expect(
			findingsAfter((r) => {
				expect(r.sources[path]).toStartWith("sha256:");
				r.sources[path] = `sha256:${"0".repeat(64)}`;
			}),
		).toEqual([`${path} is not the file the record was made with; run again`]);
	});

	test("refuses a record that names no digest for a gate", () => {
		expect(
			findingsAfter((r) => {
				r.sources = without(r.sources, "scripts/lib/bundle-arch-policy.sh");
			}),
		).toEqual([
			"scripts/lib/bundle-arch-policy.sh is not the file the record was made with; run again",
		]);
	});

	test("refuses a gate that refuses the unchanged candidate", () => {
		expect(
			findingsAfter((r) => {
				r.unchanged["macos-floor"] = { passed: false, issues: ["why"] };
			}),
		).toEqual([
			"macos-floor refuses the unchanged candidate: why",
			"property macos-floor does not hold",
		]);
	});

	test("refuses a pass that came with a reason", () => {
		expect(
			findingsAfter((r) => {
				r.unchanged["bundle-arch"] = { passed: true, issues: ["why"] };
			}),
		).toEqual(["bundle-arch refuses the unchanged candidate: why"]);
	});

	test("refuses a record without one of the gates", () => {
		expect(
			findingsAfter((r) => {
				r.unchanged = without(r.unchanged, "plist-urls");
			}),
		).toEqual([
			"the unchanged candidate was not judged by exactly the gate list",
			"property secret-values does not hold",
		]);
	});

	const SIGNATURE =
		"the signature gate did not refuse the ad hoc candidate for its missing timestamp alone";

	test("refuses a signature gate that passes the ad hoc candidate", () => {
		expect(
			findingsAfter((r) => {
				r.unchanged.signature = {
					passed: true,
					issues: ["No timestamp on signature"],
				};
			}),
		).toEqual([SIGNATURE]);
	});

	test("refuses a signature gate with another reason", () => {
		expect(
			findingsAfter((r) => {
				r.unchanged.signature = {
					passed: false,
					issues: ["App signature invalid"],
				};
			}),
		).toEqual([SIGNATURE]);
	});

	test("refuses a control that did not run", () => {
		expect(
			findingsAfter((r) => {
				r.controls = r.controls.filter((c) => c.id !== "raised-plist-floor");
			}),
		).toEqual([
			"raised-plist-floor: 0 runs, expected one",
			"property macos-floor does not hold",
		]);
	});

	test("refuses a control that ran twice", () => {
		expect(
			findingsAfter((r) => {
				r.controls.push(controlRun(r, "missing-notice"));
			}),
		).toEqual(["missing-notice: 2 runs, expected one"]);
	});

	test("refuses a run of an unknown control", () => {
		expect(
			findingsAfter((r) => {
				r.controls.push({ ...controlRun(r, "missing-notice"), id: "other" });
			}),
		).toEqual(["other: a run of an unknown control"]);
	});

	const failsOnlyFor = (edit: (failed: ControlRun["failed"]) => void) =>
		findingsAfter((r) => edit(controlRun(r, "raised-plist-floor").failed));
	const NOT_EXACT = [
		"raised-plist-floor: the gates did not fail for exactly its reasons",
		"property macos-floor does not hold",
	];

	test("refuses a control that every gate passed", () => {
		expect(
			findingsAfter((r) => {
				controlRun(r, "raised-plist-floor").failed = {};
			}),
		).toEqual(NOT_EXACT);
	});

	test("refuses a control that failed for another reason", () => {
		expect(
			failsOnlyFor((f) => {
				f["macos-floor"] = ["the gate stopped before its end"];
			}),
		).toEqual(NOT_EXACT);
	});

	test("refuses a control that failed for one reason more", () => {
		expect(
			failsOnlyFor((f) => {
				f["macos-floor"]?.push("more");
			}),
		).toEqual(NOT_EXACT);
	});

	test("refuses a control that made another gate fail too", () => {
		expect(
			failsOnlyFor((f) => {
				f["bundle-arch"] = ["why"];
			}),
		).toEqual(NOT_EXACT);
	});

	test("a control with other reasons names each one it gave and missed", () => {
		const control = CONTROLS.find(
			(c) => c.id === "raised-plist-floor",
		) as Control;
		const run = controlRun(validRecord(), control.id);
		expect(reasonDifferences(control, run)).toEqual([]);
		const want = run.failed["macos-floor"]?.[0];
		run.failed = { "bundle-arch": ["why"], "macos-floor": ["other"] };
		expect(reasonDifferences(control, run)).toEqual([
			"bundle-arch gave: why",
			"macos-floor gave: other",
			`macos-floor did not give: ${want}`,
		]);
	});

	test("refuses a control that not every gate of its subject judged", () => {
		expect(
			findingsAfter((r) => {
				controlRun(r, "missing-notice").ran.pop();
			}),
		).toEqual(["missing-notice: not every bundle gate ran"]);
	});

	test("refuses a change that was not undone", () => {
		expect(
			findingsAfter((r) => {
				controlRun(r, "missing-notice").restored = false;
			}),
		).toEqual(["missing-notice: the change was not undone"]);
	});

	test("refuses a gap that a gate sees", () => {
		const gap: Control = {
			...(CONTROLS.find((c) => c.id === "name-in-text") as Control),
			kind: "gap",
			expect: {},
			needs: "a scan",
		};
		const seen = { ...controlRun(validRecord(), "name-in-text") };
		expect(controlFindings(gap, [{ ...seen, failed: {} }])).toEqual([]);
		seen.failed = { fingerprints: ["why"] };
		expect(controlFindings(gap, [seen])).toEqual([
			"name-in-text: a gate now sees this gap; make it a control",
		]);
	});

	test.each([
		[
			"exec_refused",
			"the sandbox did not refuse to execute a file of the bundle",
		],
		["script_refused", "the script rule did not refuse to execute a script"],
		[
			"write_refused",
			"the sandbox did not refuse a write outside the scratch folder",
		],
	] as const)("refuses a run whose sandbox has no %s", (field, finding) => {
		expect(
			findingsAfter((r) => {
				r.sandbox[field] = false;
			}),
		).toEqual([finding]);
	});

	test("refuses a LaunchServices record that remains", () => {
		expect(
			findingsAfter((r) => {
				r.launch_services.remaining = 1;
			}),
		).toEqual(["a LaunchServices record of the scratch folder remains"]);
	});

	test("refuses rows that are not the record's", () => {
		const text = canonicalJson(validRecord());
		expect(checkFindings(REPO_ROOT, text, "", PRIVACY, INPUTS)).toEqual([
			"rebuild/rows/candidate-gates.jsonl is stale",
		]);
	});

	test("refuses a record that is not canonical", () => {
		const record = validRecord();
		expect(
			checkFindings(
				REPO_ROOT,
				JSON.stringify(record),
				rowsText(record),
				PRIVACY,
				INPUTS,
			),
		).toEqual(["rebuild/build/gates/candidate-gates.json is not canonical"]);
	});

	test("refuses a private name", () => {
		const out = findingsAfter((r) => {
			r.controls[0] = { ...(r.controls[0] as ControlRun) };
			r.sandbox = { ...r.sandbox, ...{ note: "fixture-host" } };
		});
		expect(out).toHaveLength(1);
		expect(out[0]).toStartWith("rebuild/build/gates/candidate-gates.json");
	});

	test("holds for the committed record", () => {
		using tree = recordTree(REPO_ROOT, [
			PACK_RECORD,
			CANDIDATE_AUDIT,
			RECORD_PATH,
			ROWS_PATH,
		]);
		const read = (path: string) => readFileSync(join(tree.root, path), "utf8");
		expect(
			checkFindings(tree.root, read(RECORD_PATH), read(ROWS_PATH), PRIVACY),
		).toEqual([]);
	});
});

// ------------------------------------------------------- the byte changes

test.skipIf(process.platform !== "darwin")(
	"a string goes into the named part of a Mach-O file and nowhere else",
	() => {
		const dir = tempDir("macho");
		const file = join(dir, "stub");
		must(
			"xcrun",
			["clang", "-arch", "arm64", "-x", "c", "-", "-o", file],
			'#include <stdio.h>\nint a_symbol_name_that_is_long_enough(void) { return puts("a constant that is long enough"); }\nint main(void) { return a_symbol_name_that_is_long_enough(); }\n',
		);
		const before = readFileSync(file);
		for (const part of ["__cstring", "symbols"]) {
			writeFileSync(file, before);
			overwriteString(file, part, "inserted-text");
			const after = readFileSync(file);
			const { offset, size } = regionOf(before, part);
			const at = after.indexOf("inserted-text");
			expect(at).toBeGreaterThanOrEqual(offset);
			expect(at).toBeLessThan(offset + size);
			expect(after.length).toBe(before.length);
			expect(after.subarray(0, offset)).toEqual(before.subarray(0, offset));
			expect(after.subarray(offset + size)).toEqual(
				before.subarray(offset + size),
			);
		}
		expect(() => overwriteString(file, "__cstring", "x".repeat(99))).toThrow(
			"no string of 99 characters",
		);
	},
);

describe("the archive the gates judge comes from generated records", () => {
	const RECEIPT = "rebuild/build/candidate/root.json";
	const receipt = {
		commit: "c".repeat(40),
		host_inputs: { sha256: `sha256:${"1".repeat(64)}` },
		bundle: { manifest_sha256: "2".repeat(64), files: 2 },
	};
	const pack = {
		commit: "c".repeat(40),
		files: 2,
		host_inputs: `sha256:${"1".repeat(64)}`,
		manifest_sha256: "2".repeat(64),
		tar_sha256: "3".repeat(64),
	};
	const audit = { bundle_manifest_sha256: "2".repeat(64) };
	function rootWith(records: {
		pack?: object;
		receipt?: object;
		audit?: object;
	}): string {
		const dir = mkdtempSync(join(tmpdir(), "yen-245-pack-"));
		const write = (path: string, value: object) => {
			mkdirSync(dirname(join(dir, path)), { recursive: true });
			writeFileSync(join(dir, path), canonicalJson(value));
		};
		if (records.pack) write(PACK_RECORD, records.pack);
		if (records.receipt) write(RECEIPT, records.receipt);
		if (records.audit) write(CANDIDATE_AUDIT, records.audit);
		return dir;
	}

	test("the pack record proven against the receipt names the archive", () => {
		const dir = rootWith({ pack, receipt });
		try {
			expect(candidateArchive(dir)).toEqual({
				sha256: pack.tar_sha256,
				manifest_sha256: pack.manifest_sha256,
				host_inputs: pack.host_inputs,
			});
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	});

	test("08 refuses an archive whose bundle 87 did not audit", () => {
		for (const [other, message] of [
			[
				{ audit: { bundle_manifest_sha256: "4".repeat(64) } },
				"of another bundle",
			],
			[{ audit: {} }, "of another bundle"],
			[{}, `${CANDIDATE_AUDIT} is missing`],
		] as const) {
			const dir = rootWith({ pack, receipt, ...other });
			try {
				expect(() => currentArchive(dir, pack.host_inputs)).toThrow(message);
			} finally {
				rmSync(dir, { recursive: true, force: true });
			}
		}
	});

	test("08 refuses a candidate of other host inputs before it runs a gate", () => {
		const dir = rootWith({ pack, receipt, audit });
		try {
			expect(currentArchive(dir, pack.host_inputs).sha256).toBe(
				pack.tar_sha256,
			);
			expect(() => currentArchive(dir, `sha256:${"4".repeat(64)}`)).toThrow(
				"the candidate was built from other host inputs than this tree holds",
			);
			const text = readFileSync(
				join(import.meta.dir, "../scripts/rebuild/08-candidate-gates.ts"),
				"utf8",
			);
			const run = text.slice(text.indexOf("function openStage("));
			expect(run.indexOf("currentArchive(REPO_ROOT)")).toBeGreaterThan(0);
			expect(run.indexOf("currentArchive(REPO_ROOT)")).toBeLessThan(
				run.indexOf("unpack("),
			);
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	});

	test("--control takes the names of known controls, and no other mode", () => {
		expect(
			namedControls("missing-tool,input-missing").map((c) => c.id),
		).toEqual(["missing-tool", "input-missing"]);
		const script = join(REPO_ROOT, "scripts/rebuild/08-candidate-gates.ts");
		const fails = (...args: string[]) => {
			const r = spawnSync(process.execPath, [script, ...args], {
				cwd: REPO_ROOT,
				encoding: "utf8",
			});
			expect(r.status).toBe(1);
			return r.stderr;
		};
		expect(fails("--control", "no-such")).toContain(
			'no control is named "no-such"',
		);
		expect(fails("--control")).toContain('no control is named ""');
		expect(fails("--control", "missing-tool", "--run")).toContain(
			"--control goes with neither --run nor --check",
		);
	});

	test("a missing pack record fails closed", () => {
		const dir = rootWith({ receipt });
		try {
			expect(() => candidateArchive(dir)).toThrow(`${PACK_RECORD} is missing`);
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	});

	test.each([
		["manifest_sha256", "the pack's bundle manifest is not the receipt's"],
		["commit", "the pack is of another commit than the receipt"],
		["host_inputs", "the pack names other host inputs than the receipt"],
		["files", "the pack counts other bundle files than the receipt"],
	] as const)(
		"a pack whose %s differs from the receipt fails",
		(field, message) => {
			const dir = rootWith({
				pack: { ...pack, [field]: field === "files" ? 3 : "9".repeat(64) },
				receipt,
			});
			try {
				expect(() => candidateArchive(dir)).toThrow(message);
			} finally {
				rmSync(dir, { recursive: true, force: true });
			}
		},
	);

	test("08 refuses another tar, and a tar whose bundle is not the recorded one", () => {
		const dir = mkdtempSync(join(tmpdir(), "yen-245-tar-"));
		try {
			const app = join(dir, "src/YEN.app");
			mkdirSync(join(app, "Contents"), { recursive: true });
			writeFileSync(join(app, "Contents/Info.plist"), "x\n");
			const tar = join(dir, "YEN-candidate.tar");
			const r = spawnSync("/usr/bin/tar", [
				"--no-mac-metadata",
				"-cf",
				tar,
				"-C",
				join(dir, "src"),
				"YEN.app",
			]);
			expect(r.status).toBe(0);
			const archive = {
				sha256: sha256(readFileSync(tar)),
				manifest_sha256: sha256(canonicalJson(bundleManifest(app))),
			};
			expect(() =>
				unpack(tar, join(dir, "a"), { ...archive, sha256: "0".repeat(64) }),
			).toThrow("the archive is not the candidate the pack record names");
			expect(() =>
				unpack(tar, join(dir, "b"), {
					...archive,
					manifest_sha256: "0".repeat(64),
				}),
			).toThrow("the unpacked bundle is not the one the receipt names");
			expect(unpack(tar, join(dir, "c"), archive)).toBe(join(dir, "c/YEN.app"));
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	});
});
