import { afterEach, describe, expect, test } from "bun:test";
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
import { appCommit, readRows } from "../scripts/rebuild/60-persisted-state";
import { ACCEPTANCE_ROWS } from "../scripts/rebuild/63-upgrade-acceptance";
import {
	SHIPPING_RECORD,
	shippingRecord,
} from "../scripts/rebuild/64-shipping-commits";
import {
	DECISIONS,
	isProductPath,
	productCommits,
	shippingFindings,
} from "../scripts/rebuild/lib/upgrade-shipping";

// Phase 1 of the rebuild plan sets the upgrade floor: an upgrade accepts the
// state, config and live sessions of 1.313 and every later release, and
// nothing older (_docs/16-rebuild.md → Upgrade from 1.313). These tests
// recompute every committed upgrade file offline and give each check a
// negative control that must fail for its own reason.

const repoRoot = process.cwd();
const temps: string[] = [];

afterEach(() => {
	for (const dir of temps.splice(0))
		rmSync(dir, { recursive: true, force: true });
});

function tempDir(prefix: string): string {
	const dir = mkdtempSync(join(tmpdir(), prefix));
	temps.push(dir);
	return dir;
}

const GIT_ENV: NodeJS.ProcessEnv = {
	NODE_ENV: "test",
	PATH: process.env.PATH ?? "/usr/bin:/bin",
	GIT_AUTHOR_NAME: "Fixture",
	GIT_AUTHOR_EMAIL: "fixture@localhost",
	GIT_COMMITTER_NAME: "Fixture",
	GIT_COMMITTER_EMAIL: "fixture@localhost",
	GIT_CONFIG_NOSYSTEM: "1",
	GIT_CONFIG_GLOBAL: "/dev/null",
};

function git(dir: string, args: string[]): string {
	const result = spawnSync("git", ["-C", dir, ...args], {
		encoding: "utf8",
		env: GIT_ENV,
	});
	if (result.status !== 0)
		throw new Error(`git ${args.join(" ")}: ${result.stderr}`);
	return result.stdout.trim();
}

/** Commit one file change and return the new SHA. */
function commitFile(dir: string, path: string, text: string): string {
	mkdirSync(dirname(join(dir, path)), { recursive: true });
	writeFileSync(join(dir, path), text);
	git(dir, ["add", "--", path]);
	git(dir, ["commit", "-q", "--no-verify", "-m", `change ${path}`]);
	return git(dir, ["rev-parse", "HEAD"]);
}

describe("shipping-branch tracking", () => {
	test("the committed record lists every product commit after app.commit, each with a decision", () => {
		const upg = readRows(repoRoot, ACCEPTANCE_ROWS);
		expect(upg.length).toBeGreaterThan(0);
		const { text, findings } = shippingRecord(
			repoRoot,
			appCommit(repoRoot),
			DECISIONS,
			upg,
		);
		expect(findings).toEqual([]);
		expect(readFileSync(join(repoRoot, SHIPPING_RECORD), "utf8")).toBe(text);
		const record = JSON.parse(text) as {
			count: number;
			paths: string[];
			range: { from: string };
		};
		expect(record.range.from).toBe(appCommit(repoRoot));
		expect(record.paths.length).toBeGreaterThan(0);
		expect(typeof record.count).toBe("number");
	});

	test("product paths are the shipped code, not rebuild data or docs", () => {
		expect(isProductPath("yen-cli/bin/yen")).toBe(true);
		expect(
			isProductPath(
				"yen-terminal/overlays/macos/Sources/App/AppDelegate.swift",
			),
		).toBe(true);
		expect(isProductPath("scripts/lib/overlay-branding.sh")).toBe(true);
		expect(isProductPath("scripts/48-vendor-zmx.sh")).toBe(true);
		expect(isProductPath("scripts/lib/rebuild-data.ts")).toBe(false);
		expect(isProductPath("_docs/16-rebuild.md")).toBe(false);
		expect(isProductPath("scripts/rebuild/60-persisted-state.ts")).toBe(false);
	});

	test("negative control: a new product commit without a decision fails in a temporary repository", () => {
		const dir = tempDir("yen-upgrade-ship-");
		git(dir, ["init", "-q", "-b", "main"]);
		const base = commitFile(dir, "README.md", "fixture\n");
		const product = commitFile(
			dir,
			"yen-cli/bin/yen",
			"#!/bin/sh\necho fixture\n",
		);
		const docsOnly = commitFile(dir, "_docs/notes.md", "docs\n");
		const commits = productCommits(dir, base);
		expect(commits.map((c) => c.commit)).toEqual([product]);
		expect(commits[0]?.paths).toEqual(["yen-cli/bin/yen"]);
		const upg = new Set(["UPG-config.app-support"]);

		const missing = shippingFindings(commits, {}, upg);
		expect(missing.map((f) => f.where)).toEqual([product]);
		expect(missing[0]?.problem).toContain("without an upgrade decision");

		const decided = {
			[product]: { upg: ["UPG-config.app-support"], reason: "" },
		};
		expect(shippingFindings(commits, decided, upg)).toEqual([]);

		const unknown = { [product]: { upg: ["UPG-nothing"], reason: "" } };
		expect(shippingFindings(commits, unknown, upg)[0]?.problem).toBe(
			"unknown UPG-nothing",
		);

		const empty = { [product]: { upg: [], reason: " " } };
		expect(shippingFindings(commits, empty, upg)[0]?.problem).toBe(
			"decision names no row and no reason",
		);

		const stray = { ...decided, [docsOnly]: { upg: [], reason: "docs" } };
		expect(shippingFindings(commits, stray, upg).map((f) => f.where)).toEqual([
			docsOnly,
		]);
	});
});
