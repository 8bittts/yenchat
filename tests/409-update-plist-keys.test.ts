import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

setDefaultTimeout(60_000);

// Version 2.000 checks for updates once a day without a question and downloads
// nothing before the user presses Download. Info.plist carries both defaults:
// SUEnableAutomaticChecks true, SUAllowsAutomaticUpdates false, and no
// SUAutomaticallyUpdate. The branding and release gates fail closed when
// either is wrong or the plist cannot be read.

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

	test("fails with its reason on a wrong, absent or unreadable plist", () => {
		const off = "<key>SUAllowsAutomaticUpdates</key><false/>";
		const on = "<key>SUEnableAutomaticChecks</key><true/>";
		const failures: [string | null, string][] = [
			[null, "Info.plist missing"],
			["not a plist", "SUEnableAutomaticChecks"],
			[plist(off), "SUEnableAutomaticChecks"],
			[
				plist(`${off}<key>SUEnableAutomaticChecks</key><false/>`),
				"SUEnableAutomaticChecks",
			],
			[plist(on), "SUAllowsAutomaticUpdates"],
			[
				plist(`<key>SUAllowsAutomaticUpdates</key><true/>${on}`),
				"SUAllowsAutomaticUpdates",
			],
			[
				plist(`${good}<key>SUAutomaticallyUpdate</key><true/>`),
				"SUAutomaticallyUpdate",
			],
		];
		for (const [content, reason] of failures) {
			const run = verify(content);
			expect({ content, status: run.status, out: run.out }).toEqual({
				content,
				status: 1,
				out: expect.stringContaining(reason),
			});
		}
	});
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

	// tests/441 runs the branding gate on a plist without a key.
	test("the release gate calls the helper on the built app and fails on its answer", () => {
		expect(read("scripts/05-detect-failures.sh")).toMatch(
			/verify_sparkle_update_keys "\$INFO_PLIST"\)" \|\| fail /,
		);
	});
});
