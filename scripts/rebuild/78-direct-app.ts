// Build the direct pane app (`_docs/16-rebuild.md` → Direct pane app): verify
// the pinned libghostty-vt release as 93-vt-pane-run.ts does, stage yen-vt
// and yen-direct in scratch with the verified XCFramework linked in, build
// with `swift build -c release`, assemble an ad hoc signed bundle, and judge
// it: 68-linked-engines.ts in direct mode, no framework, one engine, arm64
// only, and no local path outside the listed debug-map entries. Build the
// negative control the same way against a header that names another version.
// Every build folder, home, temporary folder and cache is inside the work
// folder; the LaunchServices records under it go on every exit path. Nothing
// here runs the app or any file inside a bundle.
//
// Usage: bun scripts/rebuild/78-direct-app.ts --work <empty scratch dir> --keep <scratch dir>
//        bun scripts/rebuild/78-direct-app.ts --check

import { spawnSync } from "node:child_process";
import {
	chmodSync,
	copyFileSync,
	cpSync,
	existsSync,
	lstatSync,
	mkdirSync,
	readdirSync,
	readFileSync,
	realpathSync,
	statSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { dirname, isAbsolute, join, relative } from "node:path";
import {
	canonicalJson,
	machinePrivacyContext,
	privacyFindings,
	sha256,
} from "../lib/rebuild-data";
import { bundleFacts, surfaces } from "./68-linked-engines";
import { fetchVerified } from "./93-vt-pane-run";
import { diskFreeKb } from "./lib/budget-host";
import { unregisterAfter } from "./lib/build-unregister";
import { writeChecked } from "./lib/checked-write";
import {
	APP_ARCHIVE,
	APP_PACKAGE,
	BUILD_RECEIPT,
	BUNDLE_NAME,
	BUNDLE_TEMPLATE,
	type BuildReceipt,
	type BundleFile,
	EXECUTABLE,
	EXECUTABLE_PATH,
	NEGATIVE_ARCHIVE,
	NEGATIVE_HEADER_VERSION,
	type PathScan,
	packageDigests,
	patchHeaderVersion,
	receiptFindings,
	scanPaths,
	stabNames,
} from "./lib/direct-app";
import { argValue, mustRun, REPO_ROOT, run } from "./lib/host";
import { judge } from "./lib/linked-engines";
import { checkEmptyWork, headerVersion } from "./lib/official-release";
import {
	inputProblems,
	PACKAGE_DIR,
	PACKAGE_LOCAL_ONLY,
	readInputs,
	type VtInputs,
} from "./lib/vt-pane-run";

/** The brief's floor for a Swift build on this Mac. */
const BUILD_DISK_FLOOR_KB = 12 * 1024 * 1024;
const BUILD_PATTERN = "xcodebuild |zig build|swift-build|swift-frontend";
const HEADER_SLICES = [
	"macos-arm64_x86_64",
	"ios-arm64",
	"ios-arm64-simulator",
];

function requireDisk(work: string): void {
	const free = diskFreeKb(work);
	if (free < BUILD_DISK_FLOOR_KB)
		throw new Error(
			`disk floor: ${free} KiB free, ${BUILD_DISK_FLOOR_KB} KiB required`,
		);
}

/** One build at a time on this Mac: wait while another build runs. */
function waitForOtherBuilds(): void {
	for (let waited = 0; ; waited += 30) {
		const found = spawnSync("pgrep", ["-f", BUILD_PATTERN], {
			encoding: "utf8",
		});
		if (found.status === 1) return;
		if (found.status !== 0) throw new Error(`pgrep exited ${found.status}`);
		if (waited >= 4 * 3600)
			throw new Error("another build ran for four hours; giving up");
		if (waited % 300 === 0)
			console.log(`WAIT|direct-app|another build is running`);
		Bun.sleepSync(30_000);
	}
}

function buildEnv(root: string): NodeJS.ProcessEnv {
	return {
		NODE_ENV: "production",
		PATH: "/usr/bin:/bin:/usr/sbin:/sbin",
		HOME: join(root, "home"),
		CFFIXED_USER_HOME: join(root, "home"),
		TMPDIR: `${join(root, "tmp")}/`,
		CLANG_MODULE_CACHE_PATH: join(root, "cache/clang"),
		SWIFTPM_MODULECACHE_OVERRIDE: join(root, "cache/swiftpm"),
	};
}

/** Copy yen-vt and yen-direct into `root` and link the XCFramework into yen-vt. */
function stage(root: string, xcframework: string, inputs: VtInputs): void {
	mkdirSync(root);
	for (const sub of ["home", "tmp", "cache"]) mkdirSync(join(root, sub));
	const skip = (base: string) => (src: string) => {
		const rel = relative(base, src);
		return !PACKAGE_LOCAL_ONLY.some(
			(n) => rel === n || rel.startsWith(`${n}/`),
		);
	};
	for (const pkg of [PACKAGE_DIR, APP_PACKAGE]) {
		const source = join(REPO_ROOT, pkg);
		cpSync(source, join(root, pkg), { recursive: true, filter: skip(source) });
	}
	symlinkSync(xcframework, join(root, PACKAGE_DIR, inputs.xcframework.link_as));
}

/** `swift build -c release` of the staged app; returns the executable. */
function swiftBuild(root: string, log: string): string {
	waitForOtherBuilds();
	requireDisk(root);
	const result = spawnSync(
		"swift",
		[
			"build",
			"-c",
			"release",
			"--product",
			EXECUTABLE,
			"--scratch-path",
			join(root, "build"),
			"--cache-path",
			join(root, "cache/pkg"),
			"--disable-sandbox",
		],
		{
			cwd: join(root, APP_PACKAGE),
			env: buildEnv(root),
			encoding: "utf8",
			maxBuffer: 256 * 1024 * 1024,
		},
	);
	if (result.error) throw result.error;
	writeFileSync(
		log,
		`${result.stdout ?? ""}${result.stderr ?? ""}\nexit=${result.status}\n`,
	);
	if (result.status !== 0)
		throw new Error(`swift build exited ${result.status} (${log})`);
	const exe = join(root, "build/release", EXECUTABLE);
	if (!existsSync(exe)) throw new Error(`the build left no ${EXECUTABLE}`);
	return exe;
}

/** The bundle: the executable, the staged Info.plist template, an ad hoc signature. */
function assemble(root: string, exe: string, out: string): string {
	const app = join(out, BUNDLE_NAME);
	mkdirSync(join(app, "Contents/MacOS"), { recursive: true });
	copyFileSync(exe, join(app, EXECUTABLE_PATH));
	chmodSync(join(app, EXECUTABLE_PATH), 0o755);
	copyFileSync(
		join(root, APP_PACKAGE, BUNDLE_TEMPLATE),
		join(app, "Contents/Info.plist"),
	);
	const env: NodeJS.ProcessEnv = {
		NODE_ENV: "production",
		PATH: "/usr/bin:/bin",
	};
	mustRun("codesign", ["--force", "--sign", "-", "--timestamp=none", app], {
		env,
	});
	mustRun("codesign", ["--verify", "--strict", app], { env });
	return app;
}

function signatureOf(app: string): string {
	const r = run("codesign", ["-dv", app]);
	return /^Signature=adhoc$/m.test(r.stderr) ? "adhoc" : "other";
}

function walk(root: string, dir = ""): { files: string[]; dirs: string[] } {
	const files: string[] = [];
	const dirs: string[] = [];
	for (const name of readdirSync(join(root, dir)).sort()) {
		const rel = dir ? `${dir}/${name}` : name;
		const st = lstatSync(join(root, rel));
		if (st.isDirectory()) {
			dirs.push(rel);
			const sub = walk(root, rel);
			files.push(...sub.files);
			dirs.push(...sub.dirs);
		} else files.push(rel);
	}
	return { files, dirs };
}

function isMachO(path: string): boolean {
	const head = readFileSync(path).subarray(0, 4).toString("hex");
	return ["feedfacf", "cffaedfe", "cafebabe", "bebafeca"].includes(head);
}

function bundleFiles(app: string): BundleFile[] {
	return walk(app).files.map((rel) => {
		const full = join(app, rel);
		const bytes = readFileSync(full);
		return {
			path: rel,
			sha256: sha256(bytes),
			size: statSync(full).size,
			macho_archs: isMachO(full)
				? mustRun("lipo", ["-archs", full]).trim().split(/\s+/).sort()
				: null,
		};
	});
}

/** The absolute prefixes no bundle file may hold, with the label the record keeps. */
function forbiddenPrefixes(work: string): { label: string; prefix: string }[] {
	const raw = mustRun("git", ["rev-parse", "--git-common-dir"]).trim();
	const common = realpathSync(isAbsolute(raw) ? raw : join(REPO_ROOT, raw));
	const out = [
		{ label: "work folder", prefix: work },
		{ label: "checkout", prefix: REPO_ROOT },
		{ label: "canonical checkout", prefix: dirname(common) },
		{ label: "home folder", prefix: realpathSync(homedir()) },
	];
	if (work.startsWith("/private/"))
		out.push({ label: "work folder", prefix: work.slice("/private".length) });
	return out;
}

function pathScan(app: string, files: BundleFile[], work: string): PathScan {
	const scan: PathScan = { rules: {}, findings: [] };
	const prefixes = forbiddenPrefixes(work);
	for (const f of files) {
		const full = join(app, f.path);
		const stabs = f.macho_archs
			? stabNames(mustRun("nm", ["-ap", full]))
			: new Map<string, string>();
		scanPaths(f.path, readFileSync(full), prefixes, stabs, scan);
	}
	return scan;
}

function judgeBundle(app: string, files: BundleFile[], work: string) {
	const verdicts = judge(bundleFacts(app), surfaces(), "direct");
	return {
		engine_files: verdicts.filter((v) => v.families.length > 0).length,
		frameworks: walk(app).dirs.filter((d) => d.endsWith(".framework")),
		linked_engines: {
			families: Object.fromEntries(
				verdicts
					.filter((v) => v.path !== "(bundle)")
					.map((v) => [v.path, v.families]),
			),
			files: verdicts.filter((v) => v.path !== "(bundle)").length,
			mode: "direct",
			problems: verdicts.flatMap((v) =>
				v.problems.map((p) => `${v.path}: ${p}`),
			),
		},
		non_arm64: files
			.filter((f) => f.macho_archs && f.macho_archs.join(",") !== "arm64")
			.map((f) => f.path),
		paths: pathScan(app, files, work),
	};
}

/** A copy of the verified XCFramework whose headers name another version. */
function mismatchXcframework(work: string, xcframework: string): string {
	const copy = join(work, "mismatch-xcf", "ghostty-vt.xcframework");
	mkdirSync(dirname(copy));
	cpSync(realpathSync(xcframework), copy, { recursive: true });
	for (const slice of HEADER_SLICES) {
		const header = join(copy, slice, "Headers/ghostty/vt/version.h");
		chmodSync(header, 0o644);
		writeFileSync(
			header,
			patchHeaderVersion(readFileSync(header, "utf8"), NEGATIVE_HEADER_VERSION),
		);
	}
	const named = headerVersion(join(copy, "macos-arm64_x86_64/Headers"));
	if (named !== NEGATIVE_HEADER_VERSION)
		throw new Error(`the patched header names ${named}`);
	return copy;
}

function pack(app: string, archive: string): { name: string; sha256: string } {
	const packed = spawnSync(
		"tar",
		[
			"--no-mac-metadata",
			"--no-xattrs",
			"-czf",
			archive,
			"-C",
			dirname(app),
			BUNDLE_NAME,
		],
		{
			env: {
				COPYFILE_DISABLE: "1",
				NODE_ENV: "production",
				PATH: "/usr/bin:/bin",
			},
		},
	);
	if (packed.status !== 0) throw new Error(`tar exited ${packed.status}`);
	return {
		name: archive.split("/").pop() as string,
		sha256: sha256(readFileSync(archive)),
	};
}

function keepDir(arg: string | undefined): string {
	if (!arg) throw new Error("--keep <scratch dir> is required");
	mkdirSync(arg, { recursive: true });
	const real = realpathSync(arg);
	if (!relative(REPO_ROOT, real).startsWith(".."))
		throw new Error("--keep must be outside the repository");
	return real;
}

function build(
	work: string,
	keep: string,
	inputs: VtInputs,
): Omit<BuildReceipt, "unregister"> & Record<string, unknown> {
	const verified = fetchVerified(work, inputs);
	stage(join(work, "app"), verified.xcframework, inputs);
	// The staged copies are the bytes the build compiles and bundles.
	const sources = packageDigests(join(work, "app"));
	const exe = swiftBuild(join(work, "app"), join(work, "app-build.log"));
	const app = assemble(join(work, "app"), exe, join(work, "out"));
	const files = bundleFiles(app);
	const checks = judgeBundle(app, files, work);
	const negXcf = mismatchXcframework(work, verified.xcframework);
	stage(join(work, "mismatch"), negXcf, inputs);
	const negExe = swiftBuild(
		join(work, "mismatch"),
		join(work, "mismatch-build.log"),
	);
	const negApp = assemble(
		join(work, "mismatch"),
		negExe,
		join(work, "out-mismatch"),
	);
	const negFiles = bundleFiles(negApp);
	return {
		app: {
			archive: pack(app, join(keep, APP_ARCHIVE)),
			bundle_id: mustRun("plutil", [
				"-extract",
				"CFBundleIdentifier",
				"raw",
				join(app, "Contents/Info.plist"),
			]).trim(),
			executable: EXECUTABLE_PATH,
			files,
			header_version: verified.headerVersion,
			signature: signatureOf(app),
		},
		artifact: {
			header_version: verified.headerVersion,
			sha256sums_sha256: inputs.sha256sums_sha256,
			version: inputs.version,
			xcframework: inputs.xcframework.name,
			xcframework_sha256: inputs.xcframework.sha256,
		},
		checks,
		evidence: "executed",
		generator: "scripts/rebuild/78-direct-app.ts",
		sources,
		negative: {
			archive: pack(negApp, join(keep, NEGATIVE_ARCHIVE)),
			executable_sha256: negFiles.find((f) => f.path === EXECUTABLE_PATH)
				?.sha256 as string,
			header_version: NEGATIVE_HEADER_VERSION,
		},
		swift: swiftVersion(),
		timing_claims: "none",
	};
}

function swiftVersion(): string {
	const line = mustRun("swift", ["--version"], {
		env: { NODE_ENV: "production", PATH: "/usr/bin:/bin" },
	})
		.split("\n")
		.find((l) => l.includes("Swift version"));
	return line?.replace(/\s*\(.*$/, "").trim() ?? "unknown";
}

function pinnedInputs(): VtInputs {
	const inputs = readInputs();
	const pin = JSON.parse(
		readFileSync(join(REPO_ROOT, "rebuild/reference.json"), "utf8"),
	).libghostty_vt;
	const problems = inputProblems(inputs, pin);
	if (problems.length > 0)
		throw new Error(`yen-vt/vt-inputs.json: ${problems.join("; ")}`);
	return inputs;
}

/** Judge the committed receipt offline. */
function check(): void {
	const text = readFileSync(join(REPO_ROOT, BUILD_RECEIPT), "utf8");
	const receipt = JSON.parse(text) as BuildReceipt;
	const findings = [
		...receiptFindings(receipt, pinnedInputs(), packageDigests(REPO_ROOT)),
		...privacyFindings(text, BUILD_RECEIPT, machinePrivacyContext()).map(
			(f) => `private token: ${f.problem}`,
		),
	];
	for (const f of findings) console.error(`FAIL ${f}`);
	if (findings.length > 0) {
		console.error(`FAIL|direct-app|findings=${findings.length}`);
		process.exit(1);
	}
	console.log(
		`RAN|direct-app|check files=${receipt.app.files.length} engine_files=${receipt.checks.engine_files} linked_engine_problems=0 path_findings=0 findings=0`,
	);
}

function main(): void {
	if (process.argv.includes("--check")) {
		check();
		return;
	}
	const work = checkEmptyWork(argValue("--work"));
	const keep = keepDir(argValue("--keep"));
	requireDisk(work);
	const inputs = pinnedInputs();
	const { value, field } = unregisterAfter(work, () =>
		build(work, keep, inputs),
	);
	const m = /^unregistered=(\d+) remaining=(\d+)$/.exec(field);
	const receipt = {
		...value,
		unregister: { remaining: Number(m?.[2]), unregistered: Number(m?.[1]) },
	} as BuildReceipt;
	const findings = receiptFindings(receipt, inputs, packageDigests(REPO_ROOT));
	for (const f of findings) console.error(`FAIL ${f}`);
	writeChecked(BUILD_RECEIPT, canonicalJson(receipt));
	if (findings.length > 0) {
		console.error(`FAIL|direct-app|findings=${findings.length} ${field}`);
		process.exit(1);
	}
	console.log(
		`RAN|direct-app|files=${receipt.app.files.length} engine_files=${receipt.checks.engine_files} linked_engine_problems=0 debug_map_entries=${Object.values(receipt.checks.paths.rules).reduce((a, b) => a + b, 0)} path_findings=0 ${field}`,
	);
}

if (import.meta.main) main();
