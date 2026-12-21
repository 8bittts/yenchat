import { describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

// Version 2.000 checks for updates once a day without a question and downloads
// nothing before the user presses Download. Info.plist carries both defaults:
// SUEnableAutomaticChecks true, SUAllowsAutomaticUpdates false, and no
// SUAutomaticallyUpdate. The project phase writes them, and the branding and
// release gates fail closed when either is wrong or the plist cannot be read.

const repoRoot = process.cwd();
const helper = join(repoRoot, "scripts/lib/sparkle-update-keys.sh");

function read(rel: string): string {
	return readFileSync(join(repoRoot, rel), "utf8");
}

function plist(entries: string): string {
	return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
${entries}
</dict>
</plist>
`;
}

const good =
	"<key>SUAllowsAutomaticUpdates</key><false/><key>SUEnableAutomaticChecks</key><true/>";

function verify(content: string | null): { status: number; out: string } {
	const dir = mkdtempSync(join(tmpdir(), "yen-sparkle-keys-"));
	try {
		const file = join(dir, "Info.plist");
		if (content !== null) writeFileSync(file, content);
		const run = spawnSync(
			"/bin/bash",
			["-c", '. "$1" && verify_sparkle_update_keys "$2"', "_", helper, file],
			{ encoding: "utf8" },
		);
		return { status: run.status ?? -1, out: `${run.stdout}${run.stderr}` };
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
}

describe("verify_sparkle_update_keys", () => {
	test("passes the 2.000 defaults", () => {
		const run = verify(plist(good));
		expect(run.out).toBe("");
		expect(run.status).toBe(0);
	});

	const failures: [string, string | null, string][] = [
		["a missing plist", null, "Info.plist missing"],
		[
			"automatic checks absent",
			plist("<key>SUAllowsAutomaticUpdates</key><false/>"),
			"SUEnableAutomaticChecks",
		],
		[
			"automatic checks off",
			plist(
				"<key>SUAllowsAutomaticUpdates</key><false/><key>SUEnableAutomaticChecks</key><false/>",
			),
			"SUEnableAutomaticChecks",
		],
		[
			"automatic updates allowed",
			plist(
				"<key>SUAllowsAutomaticUpdates</key><true/><key>SUEnableAutomaticChecks</key><true/>",
			),
			"SUAllowsAutomaticUpdates",
		],
		[
			"automatic updates absent",
			plist("<key>SUEnableAutomaticChecks</key><true/>"),
			"SUAllowsAutomaticUpdates",
		],
		[
			"automatic download on by default",
			plist(`${good}<key>SUAutomaticallyUpdate</key><true/>`),
			"SUAutomaticallyUpdate",
		],
		["an unreadable plist", "not a plist", "SUEnableAutomaticChecks"],
	];
	for (const [name, content, reason] of failures) {
		test(`fails on ${name}`, () => {
			const run = verify(content);
			expect(run.status).not.toBe(0);
			expect(run.out).toContain(reason);
		});
	}
});

describe("the plist and its gates", () => {
	test("the tracked plist carries both defaults and keeps the feed and key", () => {
		const text = read("yen-app/inherited/macos/YEN-Info.plist");
		expect(text).toMatch(/<key>SUEnableAutomaticChecks<\/key>\s*<true\/>/);
		expect(text).toMatch(/<key>SUAllowsAutomaticUpdates<\/key>\s*<false\/>/);
		expect(text).not.toContain("SUAutomaticallyUpdate");
		expect(text).toMatch(
			/<key>SUFeedURL<\/key>\s*<string>https:\/\/yen\.chat\/stable\/appcast\.xml<\/string>/,
		);
		expect(text).toMatch(/<key>SUPublicEDKey<\/key>\s*<string>[^<]+<\/string>/);
	});

	test("the project phase writes both keys and deletes neither", () => {
		const phase = read("scripts/lib/overlay-phases/03-project.sh");
		expect(phase).toContain(
			'plist_upsert "$INFO_PLIST" "SUEnableAutomaticChecks" "bool" "true"',
		);
		expect(phase).toContain(
			'plist_upsert "$INFO_PLIST" "SUAllowsAutomaticUpdates" "bool" "false"',
		);
		expect(phase).toContain(
			'plist_delete "$INFO_PLIST" "SUAutomaticallyUpdate"',
		);
		expect(phase).not.toContain(
			'plist_delete "$INFO_PLIST" "SUEnableAutomaticChecks"',
		);
	});

	test("branding check 12 and the release gate call the helper and fail on its answer", () => {
		const branding = read("scripts/04-verify-branding.sh");
		expect(branding).toContain(
			'source "$REPO_ROOT/scripts/lib/sparkle-update-keys.sh"',
		);
		expect(branding).toContain(
			'SPARKLE_KEYS_ISSUE="$(verify_sparkle_update_keys "../yen-app/inherited/macos/YEN-Info.plist")" || add_issue "Sparkle update defaults: $SPARKLE_KEYS_ISSUE"',
		);
		expect(branding).toContain(
			"grep -q 'automaticallyDownloadsUpdates' overlays/macos/Sources/App/AppDelegate.swift",
		);
		expect(branding).not.toContain("SUEnableAutomaticChecks must be absent");
		const release = read("scripts/05-detect-failures.sh");
		expect(release).toContain(
			'source "$REPO_ROOT/scripts/lib/sparkle-update-keys.sh"',
		);
		expect(release).toContain(
			'SPARKLE_KEYS_ISSUE="$(verify_sparkle_update_keys "$INFO_PLIST")" || fail "Sparkle update defaults: $SPARKLE_KEYS_ISSUE"',
		);
	});

	test("the candidate gate list names both keys", () => {
		const gates = read("scripts/rebuild/lib/candidate-gates.ts");
		const row = gates.slice(gates.indexOf('"05-sparkle-keys"'));
		expect(row.slice(0, 300)).toContain("SUEnableAutomaticChecks");
		expect(row.slice(0, 300)).toContain("SUAllowsAutomaticUpdates");
	});

	test("the scripts index lists the helper", () => {
		expect(read("scripts/00-scripts-readme.md")).toContain(
			"`sparkle-update-keys.sh`",
		);
	});
});
