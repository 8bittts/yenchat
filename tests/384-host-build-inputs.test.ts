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
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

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

/** A checkout with the host inputs and a `bun` stand-in that records its call and prints what 54 prints. */
function checkout(bunOutput: string, bunStatus = 0): string {
	const dir = mkdtempSync(join(tmpdir(), "yen-host-build-"));
	dirs.push(dir);
	put(join(dir, "yen-app/YEN.xcodeproj/project.pbxproj"));
	put(join(dir, "yen-app/engine.json"), "{}\n");
	put(join(dir, "yen-app/engine-share.json"), "{}\n");
	put(join(dir, "scripts/lib/host-app.sh"), readFileSync(LIBRARY, "utf8"));
	put(
		join(dir, "bin/bun"),
		`#!/bin/bash\necho "$*" > "${dir}/bun-called"\nprintf '%s' "${bunOutput.replace(/"/g, '\\"')}"\nmkdir -p "${dir}/work/logs"\n: > "${dir}/work/logs/ReleaseLocal-build.log"\nexit ${bunStatus}\n`,
		0o755,
	);
	return dir;
}

function buildHost(dir: string) {
	return spawnSync(
		"/bin/bash",
		[
			"-c",
			'set -eo pipefail; REPO_ROOT="$1"; source "$REPO_ROOT/scripts/lib/host-app.sh"; yen_build_host "$1/work" --clean; echo "LOG=$YEN_HOST_BUILD_LOG"',
			"fixture",
			dir,
		],
		{
			encoding: "utf8",
			env: { ...process.env, PATH: `${dir}/bin:/usr/bin:/bin` },
		},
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
			`${dir}/scripts/rebuild/54-tracked-build.ts --work ${dir}/work --through all --config ReleaseLocal --action build --admit-rebuilt-engine --clean`,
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
