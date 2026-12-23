// Which sources a work folder of `54-tracked-build.ts` was built from
// (`_docs/16-rebuild.md` → Tracked host).

import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { REPO_ROOT } from "./host";
import {
	type HostInputs,
	hostInputs,
	stampFile,
	TEST_ACTION,
	type WorkStamp,
} from "./host-inputs";

/** Why a work folder's stamp is no record of the tree with inputs `now`, or null. */
function stampProblem(
	stamp: WorkStamp | null,
	now: HostInputs,
	tests: boolean,
): string | null {
	if (!stamp)
		return "no host-input stamp; build the folder with 54-tracked-build.ts first";
	if (tests && stamp.action !== TEST_ACTION)
		return "the last build made no test bundle; build again with 54-tracked-build.ts --action build-for-testing";
	if (stamp.scratch)
		return `the last build was a scratch build (${stamp.scratch}); build again from the whole plan`;
	if (stamp.sha256 !== now.sha256)
		return "the folder was built from other host inputs than this tree holds (a scratch edit, or a change since the build); build again";
	return null;
}

/**
 * The digest of this tree's host inputs; throws unless the folder's last
 * `configuration` build read them, and made the test bundle when `action` asks for it.
 */
export function builtInputs(
	work: string,
	configuration: string,
	action?: typeof TEST_ACTION,
): string {
	const path = join(work, stampFile(configuration));
	const stamp = existsSync(path)
		? (JSON.parse(readFileSync(path, "utf8")) as WorkStamp)
		: null;
	const now = hostInputs(REPO_ROOT);
	const problem = stampProblem(stamp, now, action !== undefined);
	if (problem) throw new Error(problem);
	return now.sha256;
}
