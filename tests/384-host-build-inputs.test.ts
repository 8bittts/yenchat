// The host build stops before xcodebuild when an input it checks the engine
// with is gone, requires the receipts 54-tracked-build.ts prints, and a
// release takes an already built app only when it is the build of the commit.

import { afterEach, describe, expect, test } from "bun:test";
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
	engineScript,
	hostScript,
} from "../scripts/rebuild/86-candidate-root";
import {
	HOST_BUNDLE,
	HOST_WORK,
} from "../scripts/rebuild/lib/candidate-root-build";

const root = process.cwd();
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
	put(join(dir, "yen-app/engine-share.json"), "{}\n");
	put(join(dir, "scripts/lib/host-app.sh"), readFileSync(LIBRARY, "utf8"));
	if (log) put(join(dir, "app.log"), log.map((l) => `${l}\n`).join(""));
	mkdirSync(
		join(
			dir,
			"work/dd/Build/Products/ReleaseLocal/YEN.app/Contents/Resources/Metadata.appintents",
		),
		{ recursive: true },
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
	bash(dir, hostScript(dir, join(dir, "work"), ["--clean"]));

/** The build phase of build-release.sh, with the engine step stubbed. */
function buildRelease(dir: string) {
	const intents = "yen-terminal/overlays/macos/Sources/Features/App Intents";
	for (const name of ["KeybindIntent", "GetTerminalDetailsIntent"])
		put(
			join(dir, intents, `${name}.swift`),
			readFileSync(join(root, intents, `${name}.swift`), "utf8"),
		);
	mkdirSync(join(dir, "yen-terminal/ghostty"), { recursive: true });
	mkdirSync(join(dir, "yen-terminal/customizations"), { recursive: true });
	return bash(
		dir,
		`set -eo pipefail
REPO_ROOT="$1" YEN_HOST_WORK="$1/work" SCRIPT_DIR="$1/yen-terminal/customizations"
LOCAL_BUILD=false VERSION=2.000 VERSION_SEMVER=2.0.0
source "$1/scripts/lib/host-app.sh"
zip_notify() { :; }
setup_zig_sdk_workaround() { :; }
teardown_zig_sdk_workaround() { :; }
yen_build_engine() { :; }
cd "$1/yen-terminal"
source "${join(root, "scripts/lib/build-release-phases/04-build.sh")}"
echo NEXT_PHASE`,
	);
}

const RECEIPTS =
	"RAN|tracked-build|ReleaseLocal build files=900 marker=** BUILD SUCCEEDED ** errors=0 YEN=1/1\nRAN|tracked-build|unregistered bundles=1\nRAN|tracked-build|stamped host inputs files=1200 scratch=none\n";

describe("the host build", () => {
	test("builds through 54 and names the xcodebuild log", () => {
		const dir = checkout(RECEIPTS);
		const r = buildHost(dir);
		expect(r.status, r.stderr).toBe(0);
		expect(readFileSync(join(dir, "bun-called"), "utf8").trim()).toBe(
			`${dir}/scripts/rebuild/54-tracked-build.ts --work ${dir}/work --config ReleaseLocal --action build --admit-rebuilt-engine --clean`,
		);
		expect(r.stdout).toContain(`LOG=${dir}/work/logs/ReleaseLocal-build.log`);
	});

	for (const gone of [
		"yen-app/engine.json",
		"yen-app/engine-share.json",
		"yen-app/YEN.xcodeproj/project.pbxproj",
	])
		test(`stops before xcodebuild without ${gone}`, () => {
			const dir = checkout(RECEIPTS);
			rmSync(join(dir, gone));
			const r = buildHost(dir);
			expect(r.status).not.toBe(0);
			expect(r.stderr).toContain(gone.replace("/project.pbxproj", ""));
			expect(existsSync(join(dir, "bun-called"))).toBe(false);
		});

	test("fails when 54 fails", () => {
		const r = buildHost(checkout(RECEIPTS, 65));
		expect(r.status).not.toBe(0);
		expect(r.stderr).toContain("54-tracked-build.ts exited 65");
	});

	test("fails when 54 exits 0 without its host-inputs stamp", () => {
		const r = buildHost(checkout(RECEIPTS.replace(/^.*stamped.*\n/m, "")));
		expect(r.status).not.toBe(0);
		expect(r.stderr).toContain("no host-inputs stamp");
	});

	test("fails when 54 reports no ReleaseLocal build", () => {
		const r = buildHost(
			checkout(RECEIPTS.replace("ReleaseLocal build", "Debug build")),
		);
		expect(r.status).not.toBe(0);
		expect(r.stderr).toContain("no xcodebuild log");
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

	test.each([
		[
			"macOS concurrency diagnostics",
			"/src/A.swift:53:62: warning: main actor-isolated static property 'x' can not be referenced from a nonisolated autoclosure",
		],
		[
			"App Intents build diagnostics",
			"appintentsmetadataprocessor[1:2] warning: Metadata extraction skipped, no AppIntents.framework dependency found",
		],
		[
			"App Intents build diagnostics",
			"/src/macos/Sources/Features/App Intents/KeybindIntent.swift:3:4: warning: 'title' is deprecated",
		],
	])("one warning stops the build: %s: %s", (gate, warning) => {
		const r = build(
			checkout(RECEIPTS, 0, [compiled, warning, extracted, ended]),
		);
		expect(r.stdout).toContain(`    ${warning}\n`);
		expect(r.stdout).toContain(`ERROR: ${gate} gate failed`);
		expect(r.status).toBe(1);
	});

	test.each([
		["empty", [], "macOS concurrency", NO_END],
		[
			"cut off before its end",
			[compiled, extracted],
			"macOS concurrency",
			NO_END,
		],
		[
			"without a compile step of the app",
			[compiled.replace("target 'YEN'", "target 'Other'"), extracted, ended],
			"macOS concurrency",
			"build log shows no SwiftCompile step of the app: ",
		],
		[
			"without the App Intents step of the app",
			[compiled, ended],
			"App Intents build",
			"build log shows no ExtractAppIntentsMetadata step of the app: ",
		],
	])("an app log that is %s stops the build", (_, log, gate, finding) => {
		const r = build(checkout(RECEIPTS, 0, log));
		expect(r.stdout).toContain(`    ${finding}`);
		expect(r.stdout).toContain(`ERROR: ${gate} diagnostics gate failed`);
		expect(r.status).toBe(1);
	});

	test("an app without App Intents metadata in the work folder that was built stops the build", () => {
		const dir = checkout(RECEIPTS);
		const metadata = `${dir}/work/dd/Build/Products/ReleaseLocal/YEN.app/Contents/Resources/Metadata.appintents`;
		rmSync(metadata, { recursive: true });
		const r = build(dir);
		expect(r.stdout).toContain(
			`    App Intents metadata bundle missing: ${metadata}\n`,
		);
		expect(r.status).toBe(1);
	});

	test("a build that left no app log stops", () => {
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

	test("accepts the short stamp of the commit", () => {
		const r = check("89092a0", FULL);
		expect(r.status, r.stderr).toBe(0);
		expect(r.stdout).toContain("RAN|host-app-commit|commit=89092a0");
	});

	test.each([
		["another commit", "1234567"],
		["a local build", "dev"],
		["a stamp too short to name a commit", "89092"],
		["no stamp", null],
	])("refuses %s", (_, stamp) => {
		const r = check(stamp, FULL);
		expect(r.status).not.toBe(0);
		expect(r.stderr).toContain(`not of ${FULL}`);
	});

	test("refuses a commit that is not a full object name", () => {
		const r = check("89092a0", "89092a0");
		expect(r.status).not.toBe(0);
	});
});

describe("finalize-build.sh takes an already built app", () => {
	const driver = readFileSync(
		join(root, "yen-terminal/customizations/finalize-build.sh"),
		"utf8",
	);
	test("--app needs --commit, and an unknown argument fails", () => {
		expect(driver).toContain("--app)");
		expect(driver).toContain("--commit)");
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
	const root = process.cwd();
	const read = (rel: string) => readFileSync(join(root, rel), "utf8");
	const LIBRARY = "scripts/lib/host-app.sh";
	const BUILD_PHASES = "scripts/lib/build-release-phases";
	const FINALIZE_PHASES = "scripts/lib/finalize-build-phases";

	const releaseScripts = [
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
		LIBRARY,
		...readdirSync(join(root, BUILD_PHASES)).map((f) => `${BUILD_PHASES}/${f}`),
		...readdirSync(join(root, FINALIZE_PHASES)).map(
			(f) => `${FINALIZE_PHASES}/${f}`,
		),
	];

	/** Lines that are not comments. */
	const code = (text: string) =>
		text
			.split("\n")
			.filter((l) => !/^\s*#/.test(l))
			.join("\n");

	describe("the release scripts name the host app", () => {
		test("one library line defines the app path, and it is the products folder 54-tracked-build.ts writes", () => {
			const definitions = releaseScripts.flatMap((rel) =>
				code(read(rel))
					.split("\n")
					.filter((l) => /^\s*(export\s+)?YEN_HOST_APP=/.test(l))
					.map((l) => `${rel}: ${l.trim()}`),
			);
			expect(definitions).toEqual([
				`${LIBRARY}: YEN_HOST_APP="$YEN_HOST_PRODUCTS/YEN.app"`,
			]);
			const products = code(read(LIBRARY))
				.split("\n")
				.find((l) => l.startsWith("YEN_HOST_PRODUCTS="));
			expect(products).toBe(
				'YEN_HOST_PRODUCTS="$YEN_HOST_WORK/dd/Build/Products/ReleaseLocal"',
			);
			expect(`${HOST_WORK}/dd/Build/Products/ReleaseLocal/YEN.app`).toBe(
				HOST_BUNDLE,
			);
		});

		test("the build, verify, package and finalize phases read the one path", () => {
			const prepare = read(`${BUILD_PHASES}/02-prepare.sh`);
			expect(prepare).toContain(
				'HOST_APP_HELPER="$REPO_ROOT/scripts/lib/host-app.sh"',
			);
			expect(prepare).toContain('source "$HOST_APP_HELPER"');
			expect(read(`${BUILD_PHASES}/05-verify.sh`)).toContain(
				'BUILT_APP="$YEN_HOST_APP"',
			);
			expect(code(read(`${BUILD_PHASES}/06-package.sh`))).not.toMatch(
				/YEN\.app/,
			);
			const preflight = read(`${FINALIZE_PHASES}/01-preflight.sh`);
			expect(preflight).toContain(
				'source "$REPO_ROOT/scripts/lib/host-app.sh"',
			);
			expect(preflight).toContain(
				'BUILD_PATH="${FINALIZE_APP:-$YEN_HOST_APP}"',
			);
			expect(preflight).toContain('ENTITLEMENTS_PATH="$YEN_HOST_ENTITLEMENTS"');
			expect(preflight).toContain('SYMBOLS_PATH="$(dirname "$BUILD_PATH")"');
			expect(read(`${FINALIZE_PHASES}/03-sign.sh`)).toContain(
				'prepare_release_app "$BUILD_PATH" "$SYMBOLS_PATH" "$REPO_ROOT"',
			);
		});

		test("the library names the host project, the release entitlements and the engine declarations", () => {
			const lib = code(read(LIBRARY));
			expect(lib).toContain(
				'YEN_HOST_PROJECT="$REPO_ROOT/yen-app/YEN.xcodeproj"',
			);
			expect(lib).toContain(
				'YEN_HOST_ENTITLEMENTS="$REPO_ROOT/yen-app/inherited/macos/YEN.entitlements"',
			);
			expect(lib).toContain(
				'YEN_HOST_INFO_PLIST="$REPO_ROOT/yen-app/inherited/macos/YEN-Info.plist"',
			);
			expect(lib).toContain(
				'YEN_HOST_ENGINE_DECLARATIONS=("yen-app/engine.json" "yen-app/engine-share.json")',
			);
		});

		// The signing phase and gate 05 compare the app with this whole file.
		test.each([
			"device.audio-input",
			"personal-information.speech-recognition",
			"personal-information.photos-library",
			"automation.apple-events",
		])("the release entitlements hold %s", (key) => {
			expect(read("yen-app/inherited/macos/YEN.entitlements")).toContain(
				`<key>com.apple.security.${key}</key>`,
			);
		});

		test("the verify copy, the smoke loop and the cache clear take the host paths", () => {
			const copy = read("scripts/manual/18-make-verify-copy.sh");
			expect(copy).toContain('SOURCE_APP="$YEN_HOST_APP"');
			expect(copy).toContain('ENTITLEMENTS="$YEN_HOST_ENTITLEMENTS"');
			expect(read("scripts/native/01-macos-smoke.sh")).toContain(
				'XCODE_PROJECT="$YEN_HOST_PROJECT"',
			);
			expect(read("yen-terminal/customizations/clear-app-cache.sh")).toContain(
				'LOCAL_BUILD_APP="$YEN_HOST_APP"',
			);
		});
	});

	describe("one engine line and one host build", () => {
		test("the library builds the engine without its app, for this Mac's architecture only", () => {
			const lines = code(read(LIBRARY))
				.split("\n")
				.filter((l) => /\bzig build\b/.test(l));
			expect(lines.length).toBe(1);
			const line = lines[0] as string;
			for (const flag of [
				"-Doptimize=ReleaseFast",
				"-Dstrip=true",
				"-Dxcframework-target=native",
				"-Demit-macos-app=false",
				'-Dversion-string="$1"',
			])
				expect(line).toContain(flag);
		});

		test("no build phase and no candidate-root script keeps a second engine line", () => {
			for (const rel of [
				...readdirSync(join(root, BUILD_PHASES)).map(
					(f) => `${BUILD_PHASES}/${f}`,
				),
				"scripts/rebuild/86-candidate-root.ts",
				"scripts/rebuild/lib/candidate-root-build.ts",
			])
				expect(`${rel}: ${code(read(rel))}`).not.toMatch(/zig build -D/);
			expect(read(`${BUILD_PHASES}/04-build.sh`)).toContain(
				'yen_build_engine "$VERSION_SEMVER"',
			);
		});

		test("the library builds the host through 54-tracked-build.ts, ReleaseLocal, on the engine it built", () => {
			const lib = code(read(LIBRARY));
			expect(lib).toContain(
				'bun "$REPO_ROOT/scripts/rebuild/54-tracked-build.ts" --work "$work" --config ReleaseLocal --action build --admit-rebuilt-engine "$@"',
			);
			expect(read(`${BUILD_PHASES}/04-build.sh`)).toMatch(
				/yen_build_host "\$YEN_HOST_WORK"/,
			);
		});

		test("the candidate root builds the engine and the host through the same functions", () => {
			const engine = engineScript("/root/src");
			expect(engine).toContain('source "/root/src/scripts/lib/host-app.sh"');
			expect(engine).toContain('yen_build_engine "$VERSION_SEMVER"');
			expect(engine).not.toMatch(/zig build/);
			const host = hostScript("/root/src", "/root/host", [
				"--clean",
				"--disk-margin-gib",
				"3",
			]);
			expect(host).toContain('source "/root/src/scripts/lib/host-app.sh"');
			expect(host).toContain(
				"yen_build_host '/root/host' '--clean' '--disk-margin-gib' '3'",
			);
		});

		test("86 --engine-build prepares and builds the engine with the release's version and a cache in the tree", () => {
			const dir = mkdtempSync(join(tmpdir(), "yen-384-engine-"));
			const put = (rel: string, text: string) => {
				mkdirSync(dirname(join(dir, rel)), { recursive: true });
				writeFileSync(join(dir, rel), text, { mode: 0o755 });
			};
			const library =
				"yen-terminal/ghostty/macos/YENKit.xcframework/macos-arm64/libyen-internal.a";
			try {
				put("public/stable/version.json", '{ "version": "3.141" }\n');
				put(
					"scripts/lib/version-utils.sh",
					read("scripts/lib/version-utils.sh"),
				);
				put(
					"scripts/lib/zig-sdk-workaround.sh",
					"setup_zig_sdk_workaround() { :; }\nteardown_zig_sdk_workaround() { :; }\n",
				);
				put(
					"scripts/lib/host-app.sh",
					`yen_build_engine() { [ -f prepared ] || return 3; printf '%s|%s|%s' "$1" "$ZIG_GLOBAL_CACHE_DIR" "\${ZIG_LOCAL_CACHE_DIR:-unset}" > "$REPO_ROOT/${library}"; }\n`,
				);
				put(library, "stale");
				put(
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
				put("yen-terminal/prepare-engine.sh", "#!/bin/bash\nexit 4\n");
				expect(() => buildDeclaredEngine(dir)).toThrow("exited 4");
			} finally {
				rmSync(dir, { recursive: true, force: true });
			}
		});
	});
});
