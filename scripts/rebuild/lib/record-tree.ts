// The tree that a candidate record is judged against
// (`_docs/16-rebuild.md` → Records of a released candidate).
//
// Until the candidate's version is public, a record must be of this tree: a
// change after the build makes it worthless. After the release the app goes on
// changing, so the record is judged in the tree that it was committed with,
// and the commit it names must hold the host inputs it names.

import { spawnSync } from "node:child_process";
import { copyFileSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type HostInputs, hostInputs, VERSION_FILE } from "./host-inputs";
import { isolatedGitEnv } from "./offline-matrix";

/** The candidate's build receipt, which names its commit and host inputs. */
export const CANDIDATE_RECEIPT = "rebuild/build/candidate/root.json";

function git(cwd: string, args: string[]): string {
	const r = spawnSync("git", args, {
		cwd,
		encoding: "utf8",
		env: isolatedGitEnv(),
		maxBuffer: 64 * 1024 * 1024,
	});
	if (r.status !== 0)
		throw new Error(`git ${args.join(" ")}: ${(r.stderr ?? "").trim()}`);
	return r.stdout.trim();
}

interface Release {
	version: string;
	sha256: string;
}

/**
 * The tree to judge these record files in. It is `root` itself while the
 * candidate waits for its release, and else a scratch checkout that holds the
 * record files as `root` has them. Throws when the commit that the receipt
 * names is absent or has other host inputs.
 */
export function recordTree(
	root: string,
	records: string[],
): { root: string } & Disposable {
	const receipt = JSON.parse(
		readFileSync(join(root, CANDIDATE_RECEIPT), "utf8"),
	) as { commit: string; host_inputs: HostInputs };
	const now = JSON.parse(
		readFileSync(join(root, VERSION_FILE), "utf8"),
	) as Release;
	const built = JSON.parse(
		git(root, ["show", `${receipt.commit}:${VERSION_FILE}`]),
	) as Release;
	if (now.sha256 === "" && now.version === built.version)
		return { root, [Symbol.dispose]: () => undefined };

	const dir = mkdtempSync(join(tmpdir(), "yen-record-tree-"));
	const dispose = () => rmSync(dir, { recursive: true, force: true });
	try {
		git(root, ["clone", "--shared", "--no-checkout", "--quiet", root, dir]);
		git(dir, ["checkout", "--quiet", "--detach", receipt.commit]);
		if (hostInputs(dir).sha256 !== receipt.host_inputs.sha256)
			throw new Error(
				`commit ${receipt.commit} has other host inputs than ${CANDIDATE_RECEIPT} names`,
			);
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
