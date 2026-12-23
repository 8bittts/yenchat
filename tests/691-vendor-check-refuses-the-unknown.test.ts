// `14-vendor.sh --check` guards a release: "could not tell" and "nothing to
// compare with" are never "current". The network is a stub `curl`.

import {
	afterAll,
	beforeAll,
	describe,
	expect,
	setDefaultTimeout,
	test,
} from "bun:test";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
	cpSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	realpathSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

// Each case runs the whole script: 14 s was measured beside other work.
setDefaultTimeout(100_000);

const repoRoot = join(import.meta.dir, "..");
const TOOL = "#!/bin/sh\necho yazi\n";
const TOOL_SHA = createHash("sha256").update(TOOL).digest("hex");
const DIGEST = "a".repeat(64);
const TOKEN = "a-secret-token";
let dir = "";
const at = (path: string) => join(dir, path);

beforeAll(() => {
	dir = realpathSync(mkdtempSync(join(tmpdir(), "yen-vendor-check-")));
	cpSync(join(repoRoot, "scripts"), at("scripts"), { recursive: true });
	mkdirSync(at("bin"));
	mkdirSync(at("tmp"));
	mkdirSync(at("yen-terminal/customizations/vendor/yazi"), { recursive: true });
	writeFileSync(
		at("bin/curl"),
		`#!/bin/bash
echo "$*" >> '${at("arguments")}'
[ "$1" != --config ] || cat "$2" >> '${at("config")}'
printf "%s\\n200" "$ANSWER"
`,
		{ mode: 0o755 },
	);
	writeFileSync(at("bin/lipo"), "#!/bin/sh\necho arm64\n", { mode: 0o755 });
	writeFileSync(
		at("yen-terminal/.ghostty-baseline"),
		[
			`upstream_commit=${"1".repeat(40)}`,
			"upstream_version=main",
			"last_sync=2026-12-01",
			`source_archive_sha256=${DIGEST}`,
			"provenance_verification=github-verified-commit",
			"",
		].join("\n"),
	);
	writeFileSync(at("yen-terminal/customizations/vendor/yazi/yazi"), TOOL, {
		mode: 0o755,
	});
	writeFileSync(at("yen-terminal/customizations/vendor/yazi/.version"), "v1\n");
});
afterAll(() => rmSync(dir, { recursive: true, force: true }));

function check(vendor: string, answer: unknown) {
	const r = spawnSync(
		"/bin/bash",
		[at("scripts/14-vendor.sh"), "--check", vendor],
		{
			encoding: "utf8",
			env: {
				...process.env,
				ANSWER: JSON.stringify(answer),
				GITHUB_TOKEN: TOKEN,
				PATH: `${at("bin")}:${process.env.PATH}`,
				TMPDIR: at("tmp"),
				YEN_GITHUB_API_CACHE_TTL_SECONDS: "0",
			},
		},
	);
	return { status: r.status, out: `${r.stdout}${r.stderr}` };
}

test("the GitHub token is no argument, which other accounts can read", () => {
	check("ghostty", { total_commits: 0 });
	expect(readFileSync(at("config"), "utf8")).toContain(TOKEN);
	expect(readFileSync(at("arguments"), "utf8")).not.toContain(TOKEN);
});

describe("the Ghostty commit count", () => {
	test("is current at 0", () => {
		const r = check("ghostty", { total_commits: 0 });
		expect(r.out).toContain("Current (no upstream changes)");
		expect(r.status).toBe(0);
	});

	test.each([[""], ["many"], [-1]])("is unknown at %p", (count) => {
		const r = check("ghostty", { total_commits: count });
		expect(r.out).not.toContain("Current (no upstream changes)");
		expect(r.out).toMatch(/Unknown: +1\n/);
		expect(r.status).not.toBe(0);
	});
});

describe("a vendored binary", () => {
	const release = { assets: [{ name: "yazi" }], tag_name: "v1" };
	const baseline = (method: string) =>
		writeFileSync(
			at("yen-terminal/.yazi-baseline"),
			[
				"upstream_version=v1",
				"last_sync=2026-12-01",
				`source_sha256_arm64=${DIGEST}`,
				`source_api_sha256_arm64=${DIGEST}`,
				`output_sha256=${TOOL_SHA}`,
				method,
				"",
			].join("\n"),
		);

	test.each([
		["provenance_verification=github-release-asset-digests"],
		["provenance_verification=published-checksums:SHA256SUMS"],
	])("is current with its digest and %s", (method) => {
		baseline(method);
		const r = check("yazi", release);
		expect(r.out).toContain("Current (v1)");
		expect(r.status).toBe(0);
	});

	test.each([[""], ["provenance_verification=none"]])(
		"fails when the baseline names no way it was verified: %p",
		(method) => {
			baseline(method);
			const r = check("yazi", release);
			expect(r.out).not.toContain("Current (v1)");
			expect(r.out).toMatch(/Errors: +1\n/);
			expect(r.status).not.toBe(0);
		},
	);

	test("fails without a baseline, which holds its digest", () => {
		rmSync(at("yen-terminal/.yazi-baseline"), { force: true });
		const r = check("yazi", release);
		expect(r.out).not.toContain("Current (v1)");
		expect(r.out).toMatch(/Errors: +1\n/);
		expect(r.status).not.toBe(0);
	});
});
