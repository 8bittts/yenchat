import { afterAll, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { RELEASE_COPY } from "../lib/release-notes/release-notes-copy";

// The Updates section shows the feed's notes as plain text, never in a web
// view, so the appcast carries `<description sparkle:format="plain-text">`
// from the customer release copy, falling back to the one-line `notes` of
// version.json, and the release fails when both are empty. The release
// failure scan rejects a feed without such a description.

const repoRoot = process.cwd();
const helper = "scripts/lib/appcast-release-notes.ts";
const notesLib = "scripts/lib/appcast-notes.sh";
const generator = "yen-terminal/customizations/generate-appcast.sh";
const scan = "scripts/05-detect-failures.sh";
const scratch = mkdtempSync(join(tmpdir(), "yen-408-"));
afterAll(() => rmSync(scratch, { recursive: true, force: true }));

function read(rel: string): string {
	return readFileSync(join(repoRoot, rel), "utf8");
}

function runHelper(...args: string[]) {
	return spawnSync("bun", [helper, ...args], {
		cwd: repoRoot,
		encoding: "utf8",
	});
}

function verify(path: string) {
	return spawnSync(
		"bash",
		[
			"-c",
			'source "$1" && verify_appcast_plain_notes "$2"',
			"verify",
			join(repoRoot, notesLib),
			path,
		],
		{ cwd: repoRoot, encoding: "utf8" },
	);
}

function feed(description: string): string {
	const path = join(scratch, `${crypto.randomUUID()}.xml`);
	writeFileSync(
		path,
		`<?xml version="1.0" encoding="utf-8"?>
<rss version="2.0" xmlns:sparkle="http://www.andymatuschak.org/xml-namespaces/sparkle">
    <channel>
        <title>YEN Updates</title>
        <item>
            <title>YEN 2.001</title>
            <sparkle:version>2001</sparkle:version>
            ${description}
        </item>
    </channel>
</rss>
`,
	);
	return path;
}

describe("the feed notes come from the release copy", () => {
	test("a version with a RELEASE_COPY entry gets that entry", () => {
		const expected = RELEASE_COPY["1.313"];
		expect(expected?.length ?? 0).toBeGreaterThan(0);
		const run = runHelper("1.313", "Short line");
		expect(run.status, run.stderr).toBe(0);
		expect(run.stdout).toBe(`${expected}\n`);
	});

	test("a version without an entry falls back to the version.json notes", () => {
		expect(RELEASE_COPY["9.999"]).toBeUndefined();
		const run = runHelper("9.999", "  Short line  ");
		expect(run.status, run.stderr).toBe(0);
		expect(run.stdout).toBe("Short line\n");
	});

	test("no entry and no notes fails", () => {
		const run = runHelper("9.999", "   ");
		expect(run.status).toBe(1);
		expect(run.stderr).toContain("9.999");
		expect(runHelper().status).toBe(1);
	});
});

describe("a feed passes only with a plain-text description", () => {
	test("a non-empty plain-text description passes", () => {
		const run = verify(
			feed(
				'<description sparkle:format="plain-text"><![CDATA[Sessions survive a restart.]]></description>',
			),
		);
		expect(run.status, run.stdout).toBe(0);
	});

	const rejected: [string, string][] = [
		[
			"an HTML description",
			"<description><![CDATA[<h2>YEN</h2><p>Notes</p>]]></description>",
		],
		[
			"an empty plain-text description",
			'<description sparkle:format="plain-text"><![CDATA[   ]]></description>',
		],
		["an item with no description", ""],
		[
			"a style block",
			'<description sparkle:format="plain-text"><![CDATA[<style>p{}</style>Notes]]></description>',
		],
	];
	for (const [name, description] of rejected) {
		test(`${name} fails`, () => {
			expect(verify(feed(description)).status).toBe(1);
		});
	}

	test("a missing feed fails", () => {
		expect(verify(join(scratch, "absent.xml")).status).toBe(1);
	});
});

describe("the generator and the failure scan use the rule", () => {
	test("the generator writes a plain-text description from the helper", () => {
		const text = read(generator);
		expect(text).toContain(`source "$REPO_ROOT/${notesLib}"`);
		expect(text).toContain(`bun "$REPO_ROOT/${helper}" "$VERSION" "$NOTES"`);
		expect(text).toContain(
			'<description sparkle:format="plain-text"><![CDATA[',
		);
		expect(text).toContain('verify_appcast_plain_notes "$APPCAST_FILE"');
		expect(text).toContain("command -v bun");
		for (const gone of ["<style", 'class="quip"', "<h2>"]) {
			expect(text, gone).not.toContain(gone);
		}
	});

	test("the failure scan checks the feed notes", () => {
		const text = read(scan);
		expect(text).toContain(`source "$REPO_ROOT/${notesLib}"`);
		expect(text).toMatch(
			/verify_appcast_plain_notes "\$APPCAST_XML"\)" \|\| fail "Appcast notes: /,
		);
	});

	test("both helpers have a row in the scripts readme", () => {
		const readme = read("scripts/00-scripts-readme.md");
		expect(readme).toContain("`appcast-release-notes.ts`");
		expect(readme).toContain("`appcast-notes.sh`");
	});
});
