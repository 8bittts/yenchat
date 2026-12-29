// The host build stops before xcodebuild when an input it checks the engine
// with is gone, requires the receipts 54-tracked-build.ts prints, and a
// release takes an already built app only when it is the build of the commit.

import { afterEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { spawnSync } from "node:child_process";
import {
	chmodSync,
	existsSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import {
	buildDeclaredEngine,
	hostOptions,
	hostScript,
	keepTrace,
	stampLine,
} from "../scripts/rebuild/86-candidate-root";
import {
	CANDIDATE_HOST_TOOLS,
	HOST_BUNDLE,
	HOST_WORK,
} from "../scripts/rebuild/lib/candidate-root-build";

setDefaultTimeout(120_000);

const root = join(import.meta.dir, "..");
const LIBRARY = join(root, "scripts/lib/host-app.sh");
const dirs: string[] = [];
afterEach(() => {
	for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

function put(path: string, text = "x", mode = 0o644) {
	mkdirSync(dirname(path), { recursive: true });
	writeFileSync(path, text);
	chmodSync(path, mode);
}

/** Lines that each whole log of a clean app build holds. */
const compiled =
	"SwiftCompile normal arm64 /src/A.swift (in target 'YEN' from project 'YEN')";
const extracted =
	"ExtractAppIntentsMetadata (in target 'YEN' from project 'YEN')";
const ended = "** BUILD SUCCEEDED **";
const NO_END = "build log does not end in a finished build: ";
const METADATA =
	"work/dd/Build/Products/ReleaseLocal/YEN.app/Contents/Resources/Metadata.appintents";

/** A checkout with the host inputs and a `bun` stand-in that records its call, leaves this app log (null: none) and prints what 54 prints. */
function checkout(
	bunOutput: string,
	bunStatus = 0,
	log: string[] | null = [compiled, extracted, ended],
): string {
	const dir = mkdtempSync(join(tmpdir(), "yen-host-build-"));
	dirs.push(dir);
	put(join(dir, "yen-app/YEN.xcodeproj/project.pbxproj"));
	put(join(dir, "yen-app/engine.json"), "{}\n");
	put(join(dir, "yen-app/share.json"), "{}\n");
	put(join(dir, "scripts/lib/host-app.sh"), readFileSync(LIBRARY, "utf8"));
	if (log) put(join(dir, "app.log"), log.map((l) => `${l}\n`).join(""));
	mkdirSync(join(dir, METADATA), { recursive: true });
	put(
		join(dir, "bin/zig"),
		`#!/bin/bash\necho "$*" > "${dir}/zig-called"\n`,
		0o755,
	);
	put(
		join(dir, "bin/bun"),
		`#!/bin/bash\necho "$*" > "${dir}/bun-called"\nprintf '%s' "${bunOutput.replace(/"/g, '\\"')}"\nmkdir -p "${dir}/work/logs"\n[ ! -f "${dir}/app.log" ] || cp "${dir}/app.log" "${dir}/work/logs/ReleaseLocal-build.log"\nexit ${bunStatus}\n`,
		0o755,
	);
	return dir;
}

function bash(dir: string, script: string) {
	return spawnSync("/bin/bash", ["-c", script, "fixture", dir], {
		encoding: "utf8",
		env: { ...process.env, PATH: `${dir}/bin:/usr/bin:/bin` },
	});
}

function buildHost(dir: string, option = "--clean") {
	return bash(
		dir,
		`set -eo pipefail; REPO_ROOT="$1"; source "$REPO_ROOT/scripts/lib/host-app.sh"; yen_build_host "$1/work" ${option}; echo "LOG=$YEN_HOST_BUILD_LOG"`,
	);
}

/** The host step of the candidate build (86), as 86 writes it. */
const buildCandidate = (dir: string) =>
	bash(dir, hostScript(dir, join(dir, "work"), hostOptions(false, null)));

/** The build phase of build-release.sh. */
function buildRelease(dir: string, withoutEngine = false) {
	const intents = "yen-terminal/overlays/macos/Sources/Features/App Intents";
	for (const name of ["KeybindIntent", "GetTerminalDetailsIntent"])
		put(
			join(dir, intents, `${name}.swift`),
			readFileSync(join(root, intents, `${name}.swift`), "utf8"),
		);
	if (!withoutEngine)
		mkdirSync(join(dir, "yen-terminal/ghostty"), { recursive: true });
	mkdirSync(join(dir, "yen-terminal/customizations"), { recursive: true });
	return bash(
		dir,
		`set -eo pipefail
REPO_ROOT="$1" YEN_HOST_WORK="$1/work" SCRIPT_DIR="$1/yen-terminal/customizations"
LOCAL_BUILD=false WITHOUT_ENGINE=${withoutEngine} VERSION=2.000 VERSION_SEMVER=2.0.0
source "$1/scripts/lib/host-app.sh"
zip_notify() { :; }
setup_zig_sdk_workaround() { :; }
teardown_zig_sdk_workaround() { :; }
cd "$1/yen-terminal"
source "${join(root, "scripts/lib/build-release-phases/04-build.sh")}"
echo NEXT_PHASE`,
	);
}

const RECEIPTS =
	"RAN|tracked-build|ReleaseLocal build files=900 marker=** BUILD SUCCEEDED ** errors=0 YEN=1/1\nRAN|tracked-build|unregistered bundles=1\nRAN|tracked-build|stamped host inputs files=1200 scratch=none\n";

describe("the host build", () => {
	const command = (dir: string) =>
		`${dir}/scripts/rebuild/54-tracked-build.ts --work ${dir}/work --config ReleaseLocal --action build --admit-rebuilt-engine --clean`;
	const called = (dir: string, tool: string) =>
		readFileSync(join(dir, `${tool}-called`), "utf8").trim();

	test("builds through 54 and names the xcodebuild log", () => {
		const dir = checkout(RECEIPTS);
		const r = buildHost(dir);
		expect(r.status, r.stderr).toBe(0);
		expect(called(dir, "bun")).toBe(command(dir));
		expect(r.stdout).toContain(`LOG=${dir}/work/logs/ReleaseLocal-build.log`);
	});

	test("the candidate build hands 54 the caller's options", () => {
		const dir = checkout(RECEIPTS);
		expect(buildCandidate(dir).status).toBe(0);
		expect(called(dir, "bun")).toBe(`${command(dir)} --disk-margin-gib 3`);
	});

	test("a release builds the engine without its app, for this Mac's architecture, then the host in the one work folder", () => {
		const dir = checkout(RECEIPTS);
		const r = buildRelease(dir);
		expect(r.status, r.stderr).toBe(0);
		expect(called(dir, "zig")).toBe(
			"build -Doptimize=ReleaseFast -Dstrip=true -Dxcframework-target=native -Dversion-string=2.0.0 -Demit-macos-app=false",
		);
		expect(called(dir, "bun")).toBe(command(dir));
	});

	test("without the engine, builds no engine, admits none and needs no engine tree", () => {
		const own = command("DIR").replace(
			"--admit-rebuilt-engine",
			"--without-engine",
		);
		for (const build of [
			(dir: string) => buildHost(dir, "--without-engine --clean"),
			(dir: string) => buildRelease(dir, true),
			(dir: string) =>
				bash(dir, hostScript(dir, join(dir, "work"), hostOptions(true, null))),
		]) {
			const dir = checkout(RECEIPTS);
			const r = build(dir);
			expect(r.status, r.stderr).toBe(0);
			expect(called(dir, "bun").replace(" --disk-margin-gib 3", "")).toBe(
				own.replaceAll("DIR", dir),
			);
			expect(existsSync(join(dir, "zig-called"))).toBe(false);
			expect(existsSync(join(dir, "yen-terminal/ghostty"))).toBe(false);
		}
	});

	test("the candidate waits for the stamp of the build that it asked for", () => {
		const line = (scratch: string) =>
			`RAN|tracked-build|stamped host inputs files=12 scratch=${scratch}\n`;
		const kinds = [
			[false, null, "none"],
			[false, "/t", "--trace-tools"],
			[true, null, "--without-engine"],
			[true, "/t", "--without-engine --trace-tools"],
		] as const;
		for (const [without, traced, scratch] of kinds)
			for (const [, , other] of kinds)
				expect(
					stampLine(hostOptions(without, traced)).test(line(other)),
					`${scratch} on ${other}`,
				).toBe(scratch === other);
	});

	test("a trace without the engine leaves the pinned host tools, which the engine build needs too", () => {
		const repo = mkdtempSync(join(tmpdir(), "yen-trace-"));
		dirs.push(repo);
		const clean = join(repo, "root");
		mkdirSync(clean);
		const pins = join(repo, CANDIDATE_HOST_TOOLS);
		put(pins, "with msgfmt\n");
		const own = keepTrace(repo, clean, true, "without msgfmt\n");
		expect(readFileSync(pins, "utf8")).toBe("with msgfmt\n");
		expect(own).toBe(join(clean, "host-tools-trace.json"));
		expect(readFileSync(own, "utf8")).toBe("without msgfmt\n");
		expect(keepTrace(repo, clean, false, "whole\n")).toBe(CANDIDATE_HOST_TOOLS);
		expect(readFileSync(pins, "utf8")).toBe("whole\n");
	});

	test("a direct test build makes the app's resources first, and stops without them", () => {
		for (const status of [0, 1]) {
			const dir = checkout("", status);
			const calls = join(dir, "calls");
			for (const tool of ["bun", "xcodebuild"])
				put(
					join(dir, "bin", tool),
					`#!/bin/bash\necho "${tool} $(basename "$1")" >> "${calls}"\n${tool === "bun" ? `case "$1" in *143-app-share.ts) exit ${status};; esac` : ""}\n`,
					0o755,
				);
			const r = bash(
				dir,
				'REPO_ROOT="$1"; source "$REPO_ROOT/scripts/lib/host-app.sh"; yen_build_for_testing -quiet',
			);
			expect(r.status, r.stderr).toBe(status);
			const ran = readFileSync(calls, "utf8").trim().split("\n");
			expect(ran.indexOf("bun 143-app-share.ts")).toBeGreaterThan(-1);
			expect(ran.includes("xcodebuild -quiet")).toBe(status === 0);
			if (status === 0) expect(ran.at(-1)).toBe("xcodebuild -quiet");
		}
	});

	test("stops before xcodebuild without an input it checks the engine with", () => {
		for (const gone of [
			"yen-app/engine.json",
			"yen-app/share.json",
			"yen-app/YEN.xcodeproj/project.pbxproj",
		]) {
			const dir = checkout(RECEIPTS);
			rmSync(join(dir, gone));
			const r = buildHost(dir);
			expect(r.status, gone).not.toBe(0);
			expect(r.stderr).toContain(gone.replace("/project.pbxproj", ""));
			expect(existsSync(join(dir, "bun-called")), gone).toBe(false);
		}
	});

	test("fails when 54 fails, or leaves out one of its receipts", () => {
		for (const [output, status, reason] of [
			[RECEIPTS, 65, "54-tracked-build.ts exited 65"],
			[RECEIPTS.replace(/^.*stamped.*\n/m, ""), 0, "no host-inputs stamp"],
			[
				RECEIPTS.replace("ReleaseLocal build", "Debug build"),
				0,
				"no xcodebuild log",
			],
		] as const) {
			const r = buildHost(checkout(output, status));
			expect(r.stderr).toContain(reason);
			expect(r.status, reason).not.toBe(0);
		}
	});
});

describe.each([
	["86-candidate-root.ts", buildCandidate],
	["build-release.sh", buildRelease],
])("the compiler warnings of the host build in %s", (_caller, build) => {
	test("the build goes on after a warning that the gates do not name", () => {
		const other =
			"/src/A.swift:1:2: warning: 'onChange' was deprecated in macOS 14.0";
		const r = build(checkout(RECEIPTS, 0, [compiled, other, extracted, ended]));
		expect(r.stdout).toContain("macOS concurrency diagnostics gate passed");
		expect(r.stdout).toContain("App Intents build diagnostics gate passed");
		expect(r.status, r.stderr).toBe(0);
	});

	const CONCURRENCY = "macOS concurrency diagnostics";
	const INTENTS = "App Intents build diagnostics";
	test.each([
		[
			"a concurrency warning",
			"/src/A.swift:53:62: warning: main actor-isolated static property 'x' can not be referenced from a nonisolated autoclosure",
			CONCURRENCY,
			"",
		],
		[
			"skipped App Intents metadata",
			"appintentsmetadataprocessor[1:2] warning: Metadata extraction skipped, no AppIntents.framework dependency found",
			INTENTS,
			"",
		],
		[
			"a warning in an App Intents source",
			"/src/macos/Sources/Features/App Intents/KeybindIntent.swift:3:4: warning: 'title' is deprecated",
			INTENTS,
			"",
		],
		["an empty log", [], CONCURRENCY, NO_END],
		[
			"a log cut off before its end",
			[compiled, extracted],
			CONCURRENCY,
			NO_END,
		],
		[
			"a log without a compile step of the app",
			[compiled.replace("target 'YEN'", "target 'Other'"), extracted, ended],
			CONCURRENCY,
			"build log shows no SwiftCompile step of the app: ",
		],
		[
			"a log without the App Intents step of the app",
			[compiled, ended],
			INTENTS,
			"build log shows no ExtractAppIntentsMetadata step of the app: ",
		],
	] as [string, string | string[], string, string][])(
		"%s stops the build",
		(_, log, gate, finding) => {
			const lines =
				typeof log === "string" ? [compiled, log, extracted, ended] : log;
			const r = build(checkout(RECEIPTS, 0, lines));
			expect(r.stdout).toContain(`    ${finding || log}`);
			expect(r.stdout).toContain(`ERROR: ${gate} gate failed`);
			expect(r.status).toBe(1);
		},
	);

	test("a build that left no App Intents metadata, or no app log, stops", () => {
		const dir = checkout(RECEIPTS);
		rmSync(join(dir, METADATA), { recursive: true });
		const bare = build(dir);
		expect(bare.stdout).toContain(
			`    App Intents metadata bundle missing: ${dir}/${METADATA}\n`,
		);
		expect(bare.status).toBe(1);

		const r = build(checkout(RECEIPTS, 0, null));
		expect(r.stderr).toContain("54-tracked-build.ts left no xcodebuild log");
		expect(r.stdout).not.toContain("NEXT_PHASE");
		expect(r.status).toBe(1);
	});
});

describe("an incremental host build", () => {
	test("goes on when it had nothing to compile, and still needs the end of its log", () => {
		const dir = checkout(RECEIPTS, 0, [ended]);
		const unchanged = buildHost(dir, "--incremental");
		expect(unchanged.status, unchanged.stderr).toBe(0);
		expect(readFileSync(join(dir, "bun-called"), "utf8")).not.toContain(
			"--incremental",
		);
		const empty = buildHost(checkout(RECEIPTS, 0, []), "--incremental");
		expect(empty.stdout).toContain(NO_END);
		expect(empty.status).toBe(1);
	});

	test("is never what 86 asks for", () => {
		for (const rel of [
			"scripts/rebuild/86-candidate-root.ts",
			"scripts/rebuild/lib/candidate-root-build.ts",
		])
			expect(readFileSync(join(root, rel), "utf8")).not.toContain(
				"--incremental",
			);
	});
});

describe("the app's commit", () => {
	const FULL = "89092a06114aab6269ec1fc1fb72efe8d3c35c51";
	function check(stamp: string | null, commit: string) {
		const dir = mkdtempSync(join(tmpdir(), "yen-host-commit-"));
		dirs.push(dir);
		const app = join(dir, "YEN.app");
		const entry =
			stamp === null ? "" : `<key>YENCommit</key><string>${stamp}</string>`;
		put(
			join(app, "Contents/Info.plist"),
			`<?xml version="1.0" encoding="UTF-8"?>\n<plist version="1.0"><dict>${entry}</dict></plist>\n`,
		);
		return spawnSync(
			"/bin/bash",
			[
				"-c",
				'REPO_ROOT="$1"; source "$2"; yen_app_commit_matches "$3" "$4"',
				"fixture",
				dir,
				LIBRARY,
				app,
				commit,
			],
			{ encoding: "utf8" },
		);
	}

	test("accepts the short stamp of the commit, and refuses any other stamp", () => {
		const r = check("89092a0", FULL);
		expect(r.status, r.stderr).toBe(0);
		expect(r.stdout).toContain("RAN|host-app-commit|commit=89092a0");
		for (const [stamp, commit] of [
			["1234567", FULL],
			["dev", FULL],
			["89092", FULL],
			[null, FULL],
			["89092a0", "89092a0"],
		] as const) {
			const refused = check(stamp, commit);
			expect([stamp, refused.status]).toEqual([stamp, 1]);
			expect(refused.stderr).toContain(`not of ${commit}`);
		}
	});
});

describe("finalize-build.sh takes an already built app", () => {
	const driver = readFileSync(
		join(root, "yen-terminal/customizations/finalize-build.sh"),
		"utf8",
	);
	test("--app needs --commit, and an unknown argument fails", () => {
		const head = driver.slice(0, driver.indexOf("source "));
		for (const [args, message] of [
			[["--app", "/x/YEN.app"], "--app needs --commit"],
			[["--bogus"], "Unknown argument: --bogus"],
			[["--app"], "--app needs a path"],
		] as const) {
			const r = spawnSync("/bin/bash", ["-c", head, "fixture", ...args], {
				encoding: "utf8",
			});
			expect(r.status).not.toBe(0);
			expect(r.stderr).toContain(message);
		}
	});

	test("checks the commit of the app it signs", () => {
		const preflight = readFileSync(
			join(root, "scripts/lib/finalize-build-phases/01-preflight.sh"),
			"utf8",
		);
		expect(preflight).toContain(
			'yen_app_commit_matches "$BUILD_PATH" "$EXPECTED_COMMIT" || exit 1',
		);
		expect(preflight).toMatch(
			/EXPECTED_COMMIT=\$\(git -C "\$REPO_ROOT" rev-parse --verify "\$\{FINALIZE_COMMIT:-HEAD\}\^\{commit\}"\)/,
		);
	});
});

// The release builds, checks, packages and signs the tracked host app
// (yen-app/YEN.xcodeproj), not the app the engine mirror generates: the engine
// builds without its app, one library file holds the built app's path, and the
// candidate root (86-candidate-root.ts) builds through the same functions.
describe("the host app the release scripts name", () => {
	const read = (rel: string) => readFileSync(join(root, rel), "utf8");
	const BUILD_PHASES = "scripts/lib/build-release-phases";
	const FINALIZE_PHASES = "scripts/lib/finalize-build-phases";
	const phases = (folder: string) =>
		readdirSync(join(root, folder)).map((f) => `${folder}/${f}`);
	/** Lines that are not comments. */
	const code = (rel: string) =>
		read(rel)
			.split("\n")
			.filter((l) => !/^\s*#/.test(l))
			.join("\n");

	test("is the one the candidate build writes, and only the library names its path", () => {
		const r = bash(
			HOST_WORK,
			`REPO_ROOT=/src YEN_HOST_WORK="$1"; source "${LIBRARY}"; printf '%s' "$YEN_HOST_APP"`,
		);
		expect(r.stdout).toBe(HOST_BUNDLE);
		const others = [
			"yen-terminal/customizations/build-release.sh",
			"yen-terminal/customizations/finalize-build.sh",
			"yen-terminal/customizations/clear-app-cache.sh",
			"scripts/03-verify-components.sh",
			"scripts/04-verify-branding.sh",
			"scripts/05-detect-failures.sh",
			"scripts/12-verify-vendor-audit.sh",
			"scripts/13-scan-artifact-fingerprints.sh",
			"scripts/lib/component-xcode-regression.sh",
			"scripts/lib/ghostty-paths.sh",
			"scripts/manual/18-make-verify-copy.sh",
			"scripts/native/01-macos-smoke.sh",
			...phases(BUILD_PHASES),
			...phases(FINALIZE_PHASES),
		].filter((rel) => /^\s*(export\s+)?YEN_HOST_APP=/m.test(code(rel)));
		expect(others).toEqual([]);
	});

	// tests/443 and tests/546 run the gates, the verify copy and the first
	// finalize phase on it; these phases run only in a release.
	test("is what the later phases, the smoke loop and the cache clear read", () => {
		for (const [rel, line] of [
			[`${BUILD_PHASES}/02-prepare.sh`, 'source "$HOST_APP_HELPER"'],
			[`${BUILD_PHASES}/05-verify.sh`, 'BUILT_APP="$YEN_HOST_APP"'],
			[
				`${FINALIZE_PHASES}/01-preflight.sh`,
				'ENTITLEMENTS_PATH="$YEN_HOST_ENTITLEMENTS"',
			],
			[
				`${FINALIZE_PHASES}/01-preflight.sh`,
				'SYMBOLS_PATH="$(dirname "$BUILD_PATH")"',
			],
			[
				`${FINALIZE_PHASES}/03-sign.sh`,
				'prepare_release_app "$BUILD_PATH" "$SYMBOLS_PATH" "$REPO_ROOT"',
			],
			["scripts/native/01-macos-smoke.sh", 'XCODE_PROJECT="$YEN_HOST_PROJECT"'],
			[
				"yen-terminal/customizations/clear-app-cache.sh",
				'LOCAL_BUILD_APP="$YEN_HOST_APP"',
			],
		] as const)
			expect(read(rel), rel).toContain(line);
		expect(code(`${BUILD_PHASES}/06-package.sh`)).not.toMatch(/YEN\.app/);
	});

	// The signing phase and gate 05 compare the app with this whole file.
	test("has the 4 release entitlements", () => {
		const keys = read("yen-app/inherited/macos/YEN.entitlements").matchAll(
			/<key>com\.apple\.security\.([^<]+)<\/key>/g,
		);
		expect([...keys].map(([, key]) => key).sort()).toEqual([
			"automation.apple-events",
			"device.audio-input",
			"personal-information.photos-library",
			"personal-information.speech-recognition",
		]);
	});

	test("links an engine that only the library builds", () => {
		for (const rel of [
			...phases(BUILD_PHASES),
			"scripts/rebuild/86-candidate-root.ts",
			"scripts/rebuild/lib/candidate-root-build.ts",
		])
			expect(`${rel}: ${code(rel)}`).not.toMatch(/zig build -D/);
	});

	test("86 --engine-build prepares and builds the engine with the release's version and a cache in the tree", () => {
		const dir = mkdtempSync(join(tmpdir(), "yen-384-engine-"));
		dirs.push(dir);
		const file = (rel: string, text: string) =>
			put(join(dir, rel), text, 0o755);
		const library =
			"yen-terminal/ghostty/macos/YENKit.xcframework/macos-arm64/libyen-internal.a";
		file("public/stable/version.json", '{ "version": "3.141" }\n');
		file("scripts/lib/version-utils.sh", read("scripts/lib/version-utils.sh"));
		file(
			"scripts/lib/zig-sdk-workaround.sh",
			"setup_zig_sdk_workaround() { :; }\nteardown_zig_sdk_workaround() { :; }\n",
		);
		file(
			"scripts/lib/host-app.sh",
			`yen_build_engine() { [ -f prepared ] || return 3; printf '%s|%s|%s' "$1" "$ZIG_GLOBAL_CACHE_DIR" "\${ZIG_LOCAL_CACHE_DIR:-unset}" > "$REPO_ROOT/${library}"; }\n`,
		);
		file(library, "stale");
		file(
			"yen-terminal/prepare-engine.sh",
			'#!/bin/bash\ntouch "$(dirname "$0")/ghostty/prepared"\n',
		);
		const built = buildDeclaredEngine(dir, {
			...process.env,
			ZIG_LOCAL_CACHE_DIR: "/elsewhere",
		});
		expect(readFileSync(join(dir, library), "utf8")).toBe(
			`3.0.141|${dir}/yen-terminal/ghostty/.yen-zig-global-cache|unset`,
		);
		expect(built.version).toBe("3.0.141");
		file("yen-terminal/prepare-engine.sh", "#!/bin/bash\nexit 4\n");
		expect(() => buildDeclaredEngine(dir)).toThrow("exited 4");
	});
});
