import { describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import {
	mkdirSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

// The overlay pipeline built a whole branded macOS app in the engine mirror.
// The app is built from tracked sources now, so its driver, phases and macOS
// helpers are gone, and no live file may send a reader or a gate to them.

const root = join(import.meta.dir, "..");
const read = (rel: string) => readFileSync(join(root, rel), "utf8");

function git(...args: string[]): string[] {
	const r = spawnSync("git", args, { cwd: root, encoding: "utf8" });
	if (r.status !== 0 && !(args[0] === "grep" && r.status === 1))
		throw new Error(r.stderr);
	return r.stdout.split("\n").filter(Boolean);
}

const RETIRED = [
	"yen-terminal/apply-overlays.sh",
	"yen-terminal/overlays/src/build/YENCustomResources.zig",
	"scripts/lib/overlay-phases",
	"scripts/lib/overlay-data",
	"scripts/lib/overlay-branding.sh",
	"scripts/lib/overlay-files.sh",
	"scripts/lib/overlay-plist.sh",
	"scripts/lib/overlay-verification.sh",
	"scripts/lib/overlay-rename-preflight.sh",
	"scripts/lib/overlay-patch-runtime.sh",
	"scripts/lib/overlay-patch-preflight.sh",
	"scripts/lib/overlay-patch-plan.py",
	"scripts/lib/overlay-patch-plan.json",
	"scripts/lib/overlay-patch-targets.txt",
	"scripts/lib/patches",
	"scripts/lib/patch-file.py",
	"scripts/lib/background-image-decode.py",
	"scripts/lib/remove-wrapper-sendable.py",
	"scripts/lib/rewrite-pbxproj-membership-exclusions.py",
	"scripts/lib/remove-pbxproj-target.py",
	"scripts/lib/undo-window-restore.py",
	"scripts/lib/native-fullscreen-helper.py",
	"scripts/lib/apple-script-action-policy.py",
];

describe("the retired overlay pipeline", () => {
	test("has no tracked file", () => {
		expect(
			git("ls-files", "--", "yen-terminal/prepare-engine.sh"),
		).toHaveLength(1);
		expect(git("ls-files", "--", ...RETIRED)).toEqual([]);
	});

	test("is not named by the docs, the agent rules or the skills", () => {
		const names = RETIRED.map((path) => path.split("/").pop() as string).filter(
			(name) => name !== "patches",
		);
		const hits = git(
			"grep",
			"-nF",
			...names.flatMap((name) => ["-e", name]),
			"--",
			"AGENTS.md",
			"_docs",
			".agents",
			"app",
			"yen-terminal",
			"scripts/00-scripts-readme.md",
			"scripts/10-update-ghostty.sh",
			"scripts/02-sync-versions.sh",
			"scripts/48-vendor-zmx.sh",
			"scripts/lib/build-release-phases",
			":!.agents/skills/update-yen/scripts/verify-audit-layers.sh",
		);
		expect(hits).toEqual([]);
	});
});

describe("the callers of the engine preparation", () => {
	test("the vendor update and the release run it and stop when it fails", () => {
		expect(read("scripts/10-update-ghostty.sh")).toMatch(
			/bash prepare-engine\.sh \|\| \{[\s\S]*?exit 1/,
		);
		expect(read("scripts/lib/build-release-phases/03-overlays.sh")).toContain(
			"bash prepare-engine.sh",
		);
	});

	test("the version sync writes no file of the engine mirror", () => {
		expect(read("scripts/02-sync-versions.sh")).not.toMatch(
			/yen-terminal\/ghostty|YEN_ALLOW_MISSING_VENDOR_TREE/,
		);
	});
});

describe("the test host's config, which the rename phase wrote", () => {
	const plan = JSON.parse(read("yen-app/inherited/macos/YEN.xctestplan")) as {
		defaultOptions: {
			environmentVariableEntries: { key: string; value: string }[];
		};
	};
	const config =
		plan.defaultOptions.environmentVariableEntries.find(
			(entry) => entry.key === "YEN_CONFIG_PATH",
		)?.value ?? "";
	const SMOKE = "scripts/native/01-macos-smoke.sh";
	const SLICE = "scripts/lib/component-xcode-regression.sh";

	/**
	 * Run a lane in a scratch tree with a stub xcodebuild, and return what the
	 * config held at each xcodebuild call. The plan's folder moves to the
	 * scratch tree, so the run neither reads nor writes the real one.
	 */
	function configAtEachCall(lane: string, edit = (text: string) => text) {
		const dir = mkdtempSync(join(tmpdir(), "yen-test-host-"));
		try {
			const put = (rel: string, text: string) => {
				mkdirSync(dirname(join(dir, rel)), { recursive: true });
				writeFileSync(join(dir, rel), text, { mode: 0o755 });
			};
			const moved = join(dir, "plan");
			for (const rel of [SMOKE, SLICE])
				put(rel, edit(read(rel)).replaceAll(dirname(config), moved));
			for (const rel of ["host-app.sh", "native-component-paths.sh"])
				put(`scripts/lib/${rel}`, read(`scripts/lib/${rel}`));
			for (const rel of [
				"scripts/41-lint-swift-view-modifiers.sh",
				"scripts/42-lint-overlay-recurrence-gates.sh",
				"scripts/native/source-fixtures.py",
				"yen-app/YEN.xcodeproj/project.pbxproj",
				"yen-terminal/ghostty/macos/YENKit.xcframework/Info.plist",
				"yen-terminal/ghostty/macos/YENKit.xcframework/libyen.a",
			])
				put(rel, "");
			for (const m of read(SLICE).matchAll(
				/\$REPO_ROOT\/(yen-terminal\/overlays\/macos\/Tests\/[^"]+)"/g,
			))
				put(String(m[1]), "");
			put(
				"bin/xcodebuild",
				`#!/bin/bash
{ cat "${moved}/${config.slice(dirname(config).length + 1)}" 2>/dev/null || echo absent; } >> "${dir}/seen"
echo "Test run with 2 tests in 1 suite passed"
echo "** TEST EXECUTE SUCCEEDED **"
`,
			);
			const script =
				lane === SMOKE
					? `exec /bin/bash "$REPO_ROOT/${SMOKE}" --fast`
					: `fail() { echo "FAIL: $1"; exit 1; }
gate_unit_ran() { :; }
gate_unit_skipped() { fail "$*"; }
source "$REPO_ROOT/${SLICE}"
run_component_xcode_regression`;
			const r = spawnSync("/bin/bash", ["-c", script], {
				encoding: "utf8",
				env: {
					HOME: dir,
					NODE_ENV: "test",
					PATH: `${join(dir, "bin")}:/usr/bin:/bin`,
					REPO_ROOT: dir,
					TMPDIR: dir,
					YEN_COMPONENT_XCODE_REGRESSION_MODE: "always",
				},
			});
			expect(r.status, `${r.stdout}${r.stderr}`).toBe(0);
			return readFileSync(join(dir, "seen"), "utf8")
				.trim()
				.split("\n")
				.map((line) => line.replace(moved, dirname(config)));
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	}

	const neutral = `working-directory = ${dirname(config)}`;

	for (const lane of [SMOKE, SLICE]) {
		test(`${lane} writes it before each xcodebuild call`, () => {
			expect(config).toStartWith("/tmp/");
			// One call builds the tests and one runs them.
			expect(configAtEachCall(lane)).toEqual([neutral, neutral]);
		});

		test(`${lane} without that write starts the host with no config`, () => {
			const dropped = (text: string) =>
				text
					.split("\n")
					.filter((line) => !line.includes(`> ${config}`))
					.join("\n");
			expect(configAtEachCall(lane, dropped)).toEqual(["absent", "absent"]);
		});
	}
});
