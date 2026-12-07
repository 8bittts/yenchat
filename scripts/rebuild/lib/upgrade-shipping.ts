// Shipping-branch tracking for the upgrade floor (`_docs/16-rebuild.md` →
// Upgrade from 1.313): every commit after `app.commit` that touches product
// code must say which upgrade acceptance rows it changes, or why it changes no
// upgrade contract.
//
// A decision is keyed by a commit's SHA, so it can only be written after the
// commit exists. The newest product commits may therefore stand without one:
// a check that failed on them would fail the declared gates on every product
// commit until a second commit landed. Two rules keep them from being lost.
// A decision may not skip an earlier product commit, which
// `tests/196-rebuild-upgrade-fixtures.test.ts` checks on every run. And the
// strict check (`64-shipping-commits.ts --check`) fails on any product commit
// without a decision; each phase exit runs it.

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

const GATE_ONLY =
	"Changes a vendor or release gate, a test lane or the pair manifest only; no code the shipped app runs, so no persisted state, config or session contract moves.";

const NOTICE_CHECK =
	"Changes the license notice check and the notice generator only; no code the shipped app runs, so no persisted state, config or session contract moves.";

const NOTICE_TEXT =
	"Changes the text of a bundled license notice only; no code the shipped app runs, so no persisted state, config or session contract moves.";

const IDE_DETECT_SAME_RESULT =
	"Replaces python3 with find and shell builtins in the first-prompt project scan and the workspace identity; the project root and the identity string stay the same for every tested input, so the records keyed by them (UPS-home.ide-records, UPS-home.ide-trust) stay reachable.";

const GIT_AVAILABILITY_CHECK =
	"Tests files for a real git before GitDrawerShellClient starts /usr/bin/git, so the tab sidebar and the split labels start no developer-tools shim; it reads and writes no persisted state, config or session data, so no upgrade contract moves.";

export const DECISIONS: Record<string, Decision> = {
	"3df0c2877af04152209844b107c3239013e00273": { upg: [], reason: GATE_ONLY },
	f63c170efe7a40b0152a91f47d8d297f72081622: { upg: [], reason: GATE_ONLY },
	"32a42cec70d89f4d0574226ee21dfef72cfb9382": { upg: [], reason: GATE_ONLY },
	c415d490f4ead4268d4ce15171413b66d94b1946: { upg: [], reason: GATE_ONLY },
	fb74288fc43874f03f028b89e3c6c1bd69c8bb88: { upg: [], reason: GATE_ONLY },
	e4ccb8632c4987dfa472d7f7ac7c188b9d284683: { upg: [], reason: GATE_ONLY },
	a4673fc428c67e19ff8925df4f8757c387c684ad: { upg: [], reason: NOTICE_CHECK },
	"9c07f091f9096b0a3790dc8554f2d44c41ffcc69": { upg: [], reason: NOTICE_CHECK },
	"6aa8e8c37d106f613700da8cd53034f338c545ad": { upg: [], reason: NOTICE_CHECK },
	"72ba4d29fae6e5f375601d315429c5ae6e136966": { upg: [], reason: NOTICE_TEXT },
	b4a7ed17bdb6f9d548f6fb68c1fbcd4c177b82b3: { upg: [], reason: NOTICE_TEXT },
	f33fbcc06918b6d61fd7bc69d27468579865b495: { upg: [], reason: GATE_ONLY },
	d08a4bc1be51e4b291ee0c886859dde2bc50124c: {
		upg: [],
		reason: IDE_DETECT_SAME_RESULT,
	},
	"9f1e6536fa71f1cacb969b6db6af9225ca6e812a": {
		upg: [],
		reason: IDE_DETECT_SAME_RESULT,
	},
	a28f30d58b48c17f6b76983a510db0fc19f3aba7: {
		upg: [],
		reason: GIT_AVAILABILITY_CHECK,
	},
	"81388719fe327845e2ac0a364ebb1e2a60aabb33": {
		upg: [],
		reason: GIT_AVAILABILITY_CHECK,
	},
};

export interface ProductCommit {
	commit: string;
	subject: string;
	paths: string[];
}

function git(root: string, args: string[], input?: string): string {
	const result = spawnSync("git", ["-C", root, ...args], {
		encoding: "utf8",
		input,
		maxBuffer: 64 * 1024 * 1024,
	});
	if (result.status !== 0) {
		throw new Error(`git ${args[0]} failed: ${result.stderr.trim()}`);
	}
	return result.stdout;
}

/** The first character of a commit line. Git quotes a path that starts with it, so no path line does. */
const COMMIT_LINE = "\u0001";

/** Product commits in `from..to`, oldest first; a merge counts by its own diff against its first parent. */
export function productCommits(
	root: string,
	from: string,
	to = "HEAD",
): ProductCommit[] {
	const list = git(root, ["rev-list", "--reverse", `${from}..${to}`]);
	if (list.trim() === "") return [];
	// One diff-tree process reads the whole list, so the cost is not one process
	// for each commit. `--diff-merges=first-parent` gives a merge one diff;
	// `-m --first-parent` prints its diff against each parent.
	const lines = git(
		root,
		[
			"diff-tree",
			"--stdin",
			`--format=${COMMIT_LINE}%H %s`,
			"--name-only",
			"-r",
			"--diff-merges=first-parent",
			"--no-renames",
		],
		list,
	).split("\n");
	const out: ProductCommit[] = [];
	let current: ProductCommit | null = null;
	for (const line of lines) {
		if (line.startsWith(COMMIT_LINE)) {
			const [commit = "", ...subject] = line.slice(1).split(" ");
			current = { commit, subject: subject.join(" ").trim(), paths: [] };
			out.push(current);
		} else if (current && isProductPath(line)) current.paths.push(line);
	}
	return out
		.filter((c) => c.paths.length > 0)
		.map((c) => ({ ...c, paths: [...new Set(c.paths)].sort() }));
}

function decisionFindings(
	commit: ProductCommit,
	decision: Decision,
	upgIds: Set<string>,
): Finding[] {
	const findings: Finding[] = [];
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
	return findings;
}

/**
 * Findings for product commits (oldest first) and their decisions. A product
 * commit with no decision is a finding when a later product commit has one,
 * and always when `strict` is set; the newest undecided commits pass otherwise.
 */
export function shippingFindings(
	commits: ProductCommit[],
	decisions: Record<string, Decision>,
	upgIds: Set<string>,
	strict = false,
): Finding[] {
	const findings: Finding[] = [];
	const seen = new Set(commits.map((c) => c.commit));
	const lastDecided = commits.reduce(
		(last, commit, index) => (decisions[commit.commit] ? index : last),
		-1,
	);
	commits.forEach((commit, index) => {
		const decision = decisions[commit.commit];
		if (decision) {
			findings.push(...decisionFindings(commit, decision, upgIds));
		} else if (strict || index < lastDecided) {
			findings.push({
				where: commit.commit,
				problem: `product commit without an upgrade decision: ${commit.subject}`,
			});
		}
	});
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
