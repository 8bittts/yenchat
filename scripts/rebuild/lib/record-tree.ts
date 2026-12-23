// The tree that a candidate record is judged against
// (`_docs/16-rebuild.md` → Records of a released candidate).
//
// Until a commit releases the candidate's version, a record must be of this
// tree: a change after the build makes it worthless. After the release the app
// goes on changing, so the record is judged in the tree that it was committed
// with. The commit it names and the release commit must both hold the host
// inputs it names.

import { spawnSync } from "node:child_process";
import { copyFileSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type HostInputs, hostInputs, VERSION_FILE } from "./host-inputs";
import { isolatedGitEnv } from "./offline-matrix";

/** The candidate's build receipt, which names its commit and host inputs. */
export const CANDIDATE_RECEIPT = "rebuild/build/candidate/root.json";

function git(cwd: string, args: string[], trim = true): string {
	const r = spawnSync("git", args, {
		cwd,
		encoding: "utf8",
		env: isolatedGitEnv(),
		maxBuffer: 64 * 1024 * 1024,
	});
	if (r.status !== 0)
		throw new Error(`git ${args.join(" ")}: ${(r.stderr ?? "").trim()}`);
	return trim ? r.stdout.trim() : r.stdout;
}

interface Release {
	version: string;
	sha256?: string;
}

const releaseAt = (root: string, commit: string) =>
	JSON.parse(git(root, ["show", `${commit}:${VERSION_FILE}`])) as Release;

/** The first commit after the build that gives its version a public image. */
function releaseCommit(root: string, built: string): string | undefined {
	const { version } = releaseAt(root, built);
	const range = ["--reverse", "--format=%H", `${built}..HEAD`];
	return git(root, ["log", ...range, "--", VERSION_FILE])
		.split("\n")
		.filter(Boolean)
		.find((commit) => {
			const at = releaseAt(root, commit);
			return at.version === version && Boolean(at.sha256);
		});
}

/**
 * The last commit of these records, once the candidate they are of is public;
 * none before, and none when there is no record.
 */
export function recordCommit(
	root: string,
	records: string[],
): string | undefined {
	const { commit } = JSON.parse(
		readFileSync(join(root, CANDIDATE_RECEIPT), "utf8"),
	) as { commit: string };
	if (!releaseCommit(root, commit)) return undefined;
	return git(root, ["log", "-1", "--format=%H", "--", ...records]) || undefined;
}

/** A file of the tree at a commit, or undefined when that tree has none. */
export const fileAt = (
	root: string,
	commit: string,
	path: string,
): string | undefined =>
	git(root, ["ls-tree", "--name-only", commit, "--", path])
		? git(root, ["show", `${commit}:${path}`], false)
		: undefined;

/**
 * The tree to judge these record files in. It is `root` itself until a commit
 * releases the candidate, and else a scratch checkout that holds the record
 * files as `root` has them. Throws when the commit that the receipt names is
 * absent, or when that commit or the release has other host inputs.
 */
export function recordTree(
	root: string,
	records: string[],
): { root: string } & Disposable {
	const receipt = JSON.parse(
		readFileSync(join(root, CANDIDATE_RECEIPT), "utf8"),
	) as { commit: string; host_inputs: HostInputs };
	const released = releaseCommit(root, receipt.commit);
	if (!released) return { root, [Symbol.dispose]: () => undefined };

	const dir = mkdtempSync(join(tmpdir(), "yen-record-tree-"));
	const dispose = () => rmSync(dir, { recursive: true, force: true });
	try {
		git(root, ["clone", "--shared", "--no-checkout", "--quiet", root, dir]);
		for (const commit of [receipt.commit, released]) {
			git(dir, ["checkout", "--quiet", "--detach", commit]);
			if (hostInputs(dir).sha256 !== receipt.host_inputs.sha256)
				throw new Error(
					`commit ${commit} has other host inputs than ${CANDIDATE_RECEIPT} names`,
				);
		}
		const paths = [...new Set([CANDIDATE_RECEIPT, ...records])];
		const committed = git(root, ["log", "-1", "--format=%H", "--", ...paths]);
		git(dir, ["checkout", "--quiet", "--detach", committed]);
		for (const path of paths) copyFileSync(join(root, path), join(dir, path));
	} catch (error) {
		dispose();
		throw error;
	}
	return { root: dir, [Symbol.dispose]: dispose };
}
