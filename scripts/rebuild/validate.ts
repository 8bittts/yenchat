// Validate the rebuild acceptance data (`_docs/16-rebuild.md`).
// Usage: bun scripts/rebuild/validate.ts
// Exit 0 with a RAN receipt when every set is valid; exit 1 and list each finding otherwise.

import { join } from "node:path";
import { validateRebuildData } from "../lib/rebuild-data";

const repoRoot = join(import.meta.dir, "../..");
const { sets, findings } = validateRebuildData(repoRoot);

for (const finding of findings) {
	console.error(`FAIL ${finding.where}: ${finding.problem}`);
}
const rows = [...sets.values()].reduce((sum, set) => sum + set.length, 0);
if (findings.length > 0 || sets.size === 0 || rows === 0) {
	console.error(
		`FAIL|rebuild-data|sets=${sets.size} rows=${rows} findings=${findings.length}`,
	);
	process.exit(1);
}
console.log(`RAN|rebuild-data|sets=${sets.size} rows=${rows} findings=0`);
