import { describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";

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
