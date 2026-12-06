// Classify each used engine item as `library`, `host-callback` or `host-owned`
// (`_docs/16-rebuild.md` → Engine surface) from the committed used-surface
// rows, release-surface rows and build-info capture, and the table in
// scripts/rebuild/lib/engine-classes.ts. It reads nothing outside the
// repository, so tests/193 re-derives the same bytes. Any finding stops it.
//
// Usage: bun scripts/rebuild/33-engine-classification.ts

import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
	canonicalJson,
	canonicalJsonl,
	REBUILD_DIR,
	type Row,
	sha256,
} from "../lib/rebuild-data";
import { writeChecked } from "./lib/checked-write";
import {
	CLASS_RECORD_FILE,
	CLASS_SET_FILE,
	classificationSummary,
	classify,
} from "./lib/engine-classify";
import { USED_SET_FILE } from "./lib/engine-used";
import { REPO_ROOT } from "./lib/host";
import { BUILD_INFO_FILE, RELEASE_SET_FILE } from "./lib/vt-release";

export function readRows(file: string, root = REPO_ROOT): Row[] {
	return readFileSync(join(root, REBUILD_DIR, file), "utf8")
		.split("\n")
		.filter((line) => line.length > 0)
		.map((line) => JSON.parse(line) as Row);
}

export function buildClassification(root = REPO_ROOT): {
	rowsText: string;
	recordText: string;
	problems: string[];
} {
	const used = readRows(USED_SET_FILE, root);
	const release = readRows(RELEASE_SET_FILE, root);
	const buildInfo = JSON.parse(
		readFileSync(join(root, BUILD_INFO_FILE), "utf8"),
	);
	const { rows, findings } = classify(used, release);
	const rowsText = canonicalJsonl(rows);
	const recordText = canonicalJson({
		evidence: "source-inspected",
		rows_sha256: sha256(rowsText),
		...classificationSummary(rows, release, buildInfo),
	});
	return {
		rowsText,
		recordText,
		problems: findings.map((f) => `${f.where}: ${f.problem}`),
	};
}

function main(): void {
	const { rowsText, recordText, problems } = buildClassification();
	if (problems.length > 0) {
		for (const p of problems) console.error(`FAIL ${p}`);
		process.exit(1);
	}
	writeChecked(`rebuild/${CLASS_SET_FILE}`, rowsText);
	writeChecked(CLASS_RECORD_FILE, recordText);
	const record = JSON.parse(recordText) as {
		rows: number;
		providers: Record<string, number>;
	};
	console.log(
		`RAN|engine-classification|rows=${record.rows} ${Object.entries(
			record.providers,
		)
			.map(([k, v]) => `${k}=${v}`)
			.join(" ")}`,
	);
}

if (import.meta.main) main();
