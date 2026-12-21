// Write one rebuild data file after the privacy check every generator runs on
// its whole output (`_docs/16-rebuild.md` → Validation).

import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { machinePrivacyContext, privacyFindings } from "../../lib/rebuild-data";
import { REPO_ROOT } from "./host";

export function writeChecked(
	path: string,
	text: string,
	root: string = REPO_ROOT,
): void {
	const findings = privacyFindings(text, path, machinePrivacyContext());
	if (findings.length > 0) {
		throw new Error(
			`${path}: refusing to write: ${findings.map((f) => f.problem).join(", ")}`,
		);
	}
	mkdirSync(dirname(join(root, path)), { recursive: true });
	writeFileSync(join(root, path), text);
}
