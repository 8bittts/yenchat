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

const DETECT_FILE_PRIVATE =
	"Changes the name and the mode of the first prompt's result file in the temporary folder, which the next prompt removes; no launch reads an older one, so no persisted state, config or session contract moves.";

const MENU_ITEMS =
	"Renames one menu item and adds one that asks macOS to open Unix executables with YEN only when the user picks it; the stored Secure Keyboard Entry choice keeps its key, so no persisted state, config or session contract moves.";

const BELL_SOUNDS =
	"Acts on bell-features values that 1.313 parses and ignores; both are off by default and no file or preference is written, so a config keeps its bytes and its parsed values.";

const ENGINE_THEMES =
	"Bundles every engine theme. 1.313 writes `theme = YEN` at launch over a name it does not bundle, so an upgraded managed config never holds one and keeps its bytes; a name in another config file starts to resolve. After a downgrade 1.313 writes `theme = YEN` over such a name again and a `light:,dark:` pair keeps its names (_docs/02-design-system.md).";

const THEME_NAME_BYTES =
	"Writes 13 accented theme file names decomposed in the app bundle, so the signature holds after a copy from the release image; a config opens a theme by either spelling, so no persisted state, config or session contract moves.";

const RELEASE_STRIP =
	"Changes the signing phase and its library: the debug map leaves two executables and the dSYMs go to a private archive. No code the shipped app runs changes, so no persisted state, config or session contract moves.";

const PATH_NAME_CHECK =
	"Stops the signing phase on a composed path name and lets the theme gate take either spelling; no code the shipped app runs, so no persisted state, config or session contract moves.";

const INHERITED_MARKER =
	"Removes two variables from the app's own environment before main. A pane's own session marker is set later and sessions keep their names and records, so a session that 1.313 started attaches as before; only a pane with an explicit command no longer joins a session that the launch named.";

const DETECT_START_FOLDERS =
	"The project search no longer starts at the home folder, a folder above it, ~/Library, /Volumes or three /System folders. In such a folder the detect now names the folder itself where it could name one project below it; each record keeps its key and is found again from inside the project, so no persisted state, config or session contract moves.";

const DETECT_HANGUP_FILE =
	"Removes the first prompt's result file when a hang-up arrives during the exit. The file is in the temporary folder and the next prompt removes it; no launch reads an older one, so no persisted state, config or session contract moves.";

const DETECT_EXIT_SIGNAL =
	"The detect subshell becomes the CLI, so the exit hook and a newer detect signal the CLI. No file, preference or session record changes, so no upgrade contract moves.";

const QUALITY_EMPTY_STEPS =
	"Leaves empty lint steps in the plan and does not run them. It reads and writes no persisted state, config or session data, so no upgrade contract moves.";

const MISSING_PYTHON_STATUS =
	"Names a missing python3 in test status and in the verify command. It reads and writes no persisted state, config or session data, so no upgrade contract moves.";

const DEBUGGER_FOREGROUND_PID =
	"Records the process ID of a debugger that debug start runs in the foreground. It reads and writes no persisted state, config or session data, so no upgrade contract moves.";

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
	d71db8180c5d302a2698f1bb23c66d41660dacc0: {
		upg: [],
		reason: DETECT_FILE_PRIVATE,
	},
	eca57f6f34745482f225d6477380c7ffbebe0a4d: { upg: [], reason: MENU_ITEMS },
	bab838ca76b0e7952f90c3f8d66600c1adf9d89d: { upg: [], reason: MENU_ITEMS },
	"5f1e5674b78e5aa73b42ab22b90747aa37c43e73": { upg: [], reason: BELL_SOUNDS },
	"4faa8ce9ddd6317325999e9ff2f1ec7c097316fa": { upg: [], reason: BELL_SOUNDS },
	c9073c72af47b7e0886e9ba7aaf10a2e26746d25: { upg: [], reason: BELL_SOUNDS },
	"779b306fae33ca9790b568255732ab3e9a0ab8ee": { upg: [], reason: BELL_SOUNDS },
	fb1ac12244993408f9d478e25364cda8a5f312bf: {
		upg: ["UPG-downgrade"],
		reason: ENGINE_THEMES,
	},
	"6eb23734d8fa139dbfdba425c30f48aa98437158": {
		upg: [],
		reason: RELEASE_STRIP,
	},
	"98731b3c970437d0b33884154418af2f7e53ba64": {
		upg: [],
		reason: RELEASE_STRIP,
	},
	a3f1a6cf45d8c9ce581ee1c7df6e3d9a19c69b12: {
		upg: [],
		reason: DETECT_FILE_PRIVATE,
	},
	"1d2260cf148f4a4082b4f5657e4151fcaccc5d9e": { upg: [], reason: BELL_SOUNDS },
	"08e4f485b3e1d84d76cae179b56858d08980880a": { upg: [], reason: BELL_SOUNDS },
	"86fdf98f9b5d4e3df9f352282b1d1cdf4a7a31c2": {
		upg: [],
		reason: THEME_NAME_BYTES,
	},
	"27f5c9aa8aa1e2fb2e4f50bdc733b77d38a80660": {
		upg: [],
		reason: PATH_NAME_CHECK,
	},
	"6bf5d26d0807fe75dcf67329a243ecf63f0f6aee": {
		upg: [],
		reason: INHERITED_MARKER,
	},
	"6e8169af631cd8bea34e6e6911a2056be7cfb9a1": {
		upg: [],
		reason: DETECT_START_FOLDERS,
	},
	acff4b02eb96b806a0b8e877676a575c79ed8009: {
		upg: [],
		reason: DETECT_START_FOLDERS,
	},
	"6991309dca7c15de1c0e2bede1c716eb3a835439": {
		upg: [],
		reason: DETECT_START_FOLDERS,
	},
	"476210be603ca94f5c44dfdcc3904faf462b6230": {
		upg: [],
		reason: DETECT_HANGUP_FILE,
	},
	"00cb329b4f25c8f46cb67caaaa4618a093f19215": { upg: [], reason: GATE_ONLY },
	"4614ebcb9091e833a0e5cefdcb4b6e1218a1c0f3": {
		upg: [],
		reason: DETECT_HANGUP_FILE,
	},
	dd273c289133d923cadb9428f35886bf6de62f81: {
		upg: [],
		reason: DETECT_EXIT_SIGNAL,
	},
	"7130cea097aca02fdd0fd0783a0327501fb330c4": {
		upg: [],
		reason: QUALITY_EMPTY_STEPS,
	},
	"07b42d865a3e5af2991450f6878bce58e9091b22": {
		upg: [],
		reason: MISSING_PYTHON_STATUS,
	},
	d1cebbc703003e33874725e82dd02c67196d84c4: {
		upg: [],
		reason: DEBUGGER_FOREGROUND_PID,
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
