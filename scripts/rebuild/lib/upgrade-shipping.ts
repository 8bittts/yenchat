// Shipping-branch tracking for the upgrade floor (`_docs/16-rebuild.md` →
// Upgrade from 1.313): every commit after `app.commit` that touches product
// code must say which upgrade acceptance rows it changes, or why it changes no
// upgrade contract. `tests/196-rebuild-upgrade-fixtures.test.ts` fails when
// a product commit has no decision here.

import { spawnSync } from "node:child_process";
import type { Finding } from "../../lib/rebuild-data";

/** Paths whose change can alter what the shipped app reads or writes. */
export const PRODUCT_PATHS = [
	"yen-terminal/",
	"yen-cli/",
	"scripts/lib/",
	"scripts/02-sync-versions.sh",
	"scripts/10-update-ghostty.sh",
	"scripts/48-vendor-zmx.sh",
];

/** Rebuild data helpers live in `scripts/lib/` but never ship. */
const NOT_PRODUCT = /^scripts\/lib\/rebuild-[^/]*\.ts$/;

export function isProductPath(path: string): boolean {
	if (NOT_PRODUCT.test(path)) return false;
	return PRODUCT_PATHS.some((prefix) =>
		prefix.endsWith("/") ? path.startsWith(prefix) : path === prefix,
	);
}

/**
 * The decision for one product commit, keyed by its full SHA: the UPG rows it
 * changes, or a reason it changes no upgrade contract. Add one entry for each
 * product commit that lands after `app.commit`.
 */
export interface Decision {
	upg: string[];
	reason: string;
}

export const DECISIONS: Record<string, Decision> = {};

export interface ProductCommit {
	commit: string;
	subject: string;
	paths: string[];
}

function git(root: string, args: string[]): string {
	const result = spawnSync("git", ["-C", root, ...args], {
		encoding: "utf8",
		maxBuffer: 64 * 1024 * 1024,
	});
	if (result.status !== 0) {
		throw new Error(`git ${args[0]} failed: ${result.stderr.trim()}`);
	}
	return result.stdout;
}

/** Product commits in `from..to`, oldest first; a merge counts by its own diff against its first parent. */
export function productCommits(
	root: string,
	from: string,
	to = "HEAD",
): ProductCommit[] {
	const out: ProductCommit[] = [];
	const list = git(root, ["rev-list", "--reverse", `${from}..${to}`])
		.split("\n")
		.filter(Boolean);
	for (const commit of list) {
		const paths = git(root, [
			"diff-tree",
			"--no-commit-id",
			"--name-only",
			"-r",
			"-m",
			"--first-parent",
			"--no-renames",
			commit,
		])
			.split("\n")
			.filter(Boolean)
			.filter(isProductPath);
		if (paths.length === 0) continue;
		const subject = git(root, ["log", "-1", "--format=%s", commit]).trim();
		out.push({ commit, subject, paths: [...new Set(paths)].sort() });
	}
	return out;
}

/** Findings for product commits without a decision and decisions for no commit. */
export function shippingFindings(
	commits: ProductCommit[],
	decisions: Record<string, Decision>,
	upgIds: Set<string>,
): Finding[] {
	const findings: Finding[] = [];
	const seen = new Set(commits.map((c) => c.commit));
	for (const commit of commits) {
		const decision = decisions[commit.commit];
		if (!decision) {
			findings.push({
				where: commit.commit,
				problem: `product commit without an upgrade decision: ${commit.subject}`,
			});
			continue;
		}
		if (decision.upg.length === 0 && decision.reason.trim() === "") {
			findings.push({
				where: commit.commit,
				problem: "decision names no row and no reason",
			});
		}
		for (const id of decision.upg) {
			if (!upgIds.has(id))
				findings.push({ where: commit.commit, problem: `unknown ${id}` });
		}
	}
	for (const commit of Object.keys(decisions)) {
		if (!seen.has(commit)) {
			findings.push({
				where: commit,
				problem: "decision for a commit outside the range",
			});
		}
	}
	return findings;
}
