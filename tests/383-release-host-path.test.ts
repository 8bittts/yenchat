// The release builds, checks, packages and signs the tracked host app
// (yen-app/YEN.xcodeproj), not the app the engine mirror generates: the engine
// builds without its app, one library file holds the built app's path, and the
// candidate root (86-candidate-root.ts) builds through the same functions.

import { describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { engineScript, hostScript } from "../scripts/rebuild/86-candidate-root";
import {
	HOST_BUNDLE,
	HOST_WORK,
} from "../scripts/rebuild/lib/candidate-root-build";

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
	test("no release script names the generated app, its project, its plist, its entitlements or its build folder", () => {
		const generated = [
			"zig-out/YEN.app",
			"ghostty/macos/YEN.xcodeproj",
			"ghostty/macos/YEN-Info.plist",
			"ghostty/macos/YEN.entitlements",
			"ghostty/macos/build",
		];
		const hits = releaseScripts.flatMap((rel) =>
			generated.filter((g) => read(rel).includes(g)).map((g) => `${rel}: ${g}`),
		);
		expect(hits).toEqual([]);
	});

	test("no live script, CLI file or skill names the app the engine mirror no longer builds", () => {
		// The rebuild scripts replay the release that did build it there.
		const r = spawnSync(
			"git",
			[
				"ls-files",
				"scripts",
				"yen-cli",
				"yen-terminal/customizations",
				".agents",
				":(exclude)scripts/rebuild",
			],
			{ cwd: root, encoding: "utf8" },
		);
		const files = r.stdout.split("\n").filter(Boolean);
		expect(files.length).toBeGreaterThan(200);
		expect(
			files.filter((rel) => read(rel).includes("zig-out/YEN.app")),
		).toEqual([]);
	});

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
		expect(read(`${BUILD_PHASES}/04-build.sh`)).toContain(
			'local metadata_dir="$YEN_HOST_APP/Contents/Resources/Metadata.appintents"',
		);
		expect(read(`${BUILD_PHASES}/05-verify.sh`)).toContain(
			'BUILT_APP="$YEN_HOST_APP"',
		);
		expect(code(read(`${BUILD_PHASES}/06-package.sh`))).not.toMatch(/YEN\.app/);
		const preflight = read(`${FINALIZE_PHASES}/01-preflight.sh`);
		expect(preflight).toContain('source "$REPO_ROOT/scripts/lib/host-app.sh"');
		expect(preflight).toContain('BUILD_PATH="${FINALIZE_APP:-$YEN_HOST_APP}"');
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

	test("the release entitlements hold each entitlement the signing phase requires", () => {
		const entitlements = read("yen-app/inherited/macos/YEN.entitlements");
		const sign = read(`${FINALIZE_PHASES}/03-sign.sh`);
		const required = Array.from(
			sign.matchAll(/grep -q "(com\.apple\.security\.[a-z.-]+)"/g),
			(m) => m[1] as string,
		);
		expect(required.length).toBe(4);
		for (const key of required) expect(entitlements).toContain(key);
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
			'bun "$REPO_ROOT/scripts/rebuild/54-tracked-build.ts" --work "$work" --through all --config ReleaseLocal --action build --admit-rebuilt-engine "$@"',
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
		expect(code(read("scripts/rebuild/86-candidate-root.ts"))).not.toContain(
			'"--through"',
		);
	});
});
