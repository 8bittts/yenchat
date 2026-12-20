// The release scanner's home-folder pattern, read from the scanner's own
// library (`scripts/lib/build-paths.sh` → HOME_FOLDER_REGEX), never copied.
//
// A candidate root whose path matches it puts that path into every executable
// as built, so 08's as-built controls would fail for a reason that is not
// theirs. 86 refuses such a root before it creates one
// (`_docs/16-rebuild.md` → Candidate root).

import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

export const SCANNER_LIBRARY = "scripts/lib/build-paths.sh";

/** The one `HOME_FOLDER_REGEX='…'` assignment of the library; anything else throws. */
export function scannerHomePattern(repoRoot: string): string {
	const path = join(repoRoot, SCANNER_LIBRARY);
	if (!existsSync(path)) throw new Error(`${SCANNER_LIBRARY} is missing`);
	const found = [
		...readFileSync(path, "utf8").matchAll(/^HOME_FOLDER_REGEX='([^']*)'$/gm),
	].map((m) => m[1] as string);
	if (found.length !== 1 || found[0] === "")
		throw new Error(
			`${SCANNER_LIBRARY} sets HOME_FOLDER_REGEX ${found.length} times, not once with a pattern`,
		);
	return found[0] as string;
}

/** Each path the pattern matches, judged by grep -E as the scanner judges bytes. */
export function scannerHomeFindings(
	paths: string[],
	pattern: string,
): string[] {
	const findings: string[] = [];
	for (const path of paths) {
		const r = spawnSync("/usr/bin/grep", ["-E", "-q", "--", pattern], {
			input: path,
			encoding: "utf8",
		});
		if (r.status === 0)
			findings.push(
				`the root path ${path} matches the release scanner's home-folder pattern (HOME_FOLDER_REGEX in ${SCANNER_LIBRARY})`,
			);
		else if (r.status !== 1)
			throw new Error(
				`grep could not read HOME_FOLDER_REGEX: ${r.stderr || `exit ${r.status}`}`,
			);
	}
	return findings;
}
