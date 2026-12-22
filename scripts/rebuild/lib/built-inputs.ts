// Which sources a work folder of `54-tracked-build.ts` was built from
// (`_docs/16-rebuild.md` → Tracked host).

import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { REPO_ROOT } from "./host";
import {
	hostInputs,
	stampFile,
	stampProblem,
	type WorkStamp,
} from "./host-inputs";

/** The digest of this tree's host inputs; throws unless the folder's last `configuration` build read them. */
export function builtInputs(work: string, configuration: string): string {
	const path = join(work, stampFile(configuration));
	const stamp = existsSync(path)
		? (JSON.parse(readFileSync(path, "utf8")) as WorkStamp)
		: null;
	const now = hostInputs(REPO_ROOT);
	const problem = stampProblem(stamp, now);
	if (problem) throw new Error(problem);
	return now.sha256;
}
