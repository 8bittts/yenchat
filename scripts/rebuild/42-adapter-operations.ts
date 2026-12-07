// Define the terminal adapter from what the app calls today
// (`_docs/16-rebuild.md` → Terminal adapter and capability assignment).
//
// Step 1 reads the generated mirror at the engine pin and the fetched
// libghostty-vt guide pages, and writes `rebuild/adapter/sources.json`: the
// per-file call sites of every used engine item, the owner and digest of each
// calling file, non-blank Swift lines by owner, every cited source line and
// every guide heading. Step 2 derives the `ADP` rows and their summary from
// that record and the committed `ESU`, `ESC` and `YNB` sets; it reads nothing
// outside the repository, so tests/210 repeats it.
//
// Usage: bun scripts/rebuild/42-adapter-operations.ts --guides <folder of
//          fetched lib.ghostty.org/vt/<page>.html files> [--check]
//        bun scripts/rebuild/42-adapter-operations.ts --derive-only [--check]

import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import {
	canonicalJson,
	canonicalJsonl,
	type Row,
	sha256,
} from "../lib/rebuild-data";
import { parseBaselineText } from "../lib/rebuild-reference";
import { CITES } from "./lib/adapter-cites";
import {
	operationFindings,
	operationRows,
	operationSummary,
	type Sources,
} from "./lib/adapter-derive";
import {
	GUIDE_PAGES,
	guideHeadings,
	OPERATIONS_RECORD_FILE,
	OPERATIONS_SET_FILE,
	type ResolvedCite,
	readJsonAt,
	readRowsAt,
	resolveCite,
	SOURCES_FILE,
} from "./lib/adapter-model";
import {
	itemSites,
	siteFiles,
	siteFindings,
	swiftLines,
} from "./lib/adapter-sites";
import {
	digestMap,
	MIRROR_DIR,
	readMirrorInputs,
	UPSTREAM_SWIFT_FILE,
	USED_SET_FILE,
} from "./lib/engine-used";
import { writeOrCheck } from "./lib/exit-data";
import { argValue, REPO_ROOT } from "./lib/host";

function engineCommit(root: string): string {
	const reference = readJsonAt<{ engine: { commit: string } }>(
		root,
		"rebuild/reference.json",
	);
	const baseline = parseBaselineText(
		readFileSync(join(root, "yen-terminal/.ghostty-baseline"), "utf8"),
	);
	if (baseline.upstream_commit !== reference.engine.commit) {
		throw new Error("the mirror baseline is not the reference engine pin");
	}
	return reference.engine.commit;
}

function readGuides(dir: string): Sources["guides"] {
	const out: Sources["guides"] = {};
	for (const page of GUIDE_PAGES) {
		const path = join(dir, `${page}.html`);
		if (!existsSync(path)) throw new Error(`${path} is missing`);
		const html = readFileSync(path, "utf8");
		const headings = guideHeadings(html);
		if (headings.length === 0) throw new Error(`${page}.html has no headings`);
		out[page] = { headings, sha256: sha256(html) };
	}
	return out;
}

/** Build the sources record from the mirror and the fetched guides. */
export function buildSources(root: string, guidesDir: string): string {
	const commit = engineCommit(root);
	const mirror = join(root, MIRROR_DIR);
	if (!existsSync(join(mirror, "include/yen.h"))) {
		throw new Error(
			`${MIRROR_DIR} is missing; run scripts/10-update-ghostty.sh`,
		);
	}
	const digests = digestMap(
		readJsonAt<{ files: { path: string; sha256: string }[] }>(
			root,
			UPSTREAM_SWIFT_FILE,
		).files,
	);
	const inputs = readMirrorInputs(mirror, digests);
	const used = readRowsAt(root, USED_SET_FILE);
	const sites = itemSites(inputs, used);
	const files = siteFiles(inputs, sites);
	const problems = siteFindings(used, sites, files);
	if (problems.length > 0) throw new Error(problems.join("\n"));
	const cites: Record<string, ResolvedCite> = {};
	for (const [name, cite] of Object.entries(CITES)) {
		cites[name] = resolveCite(
			cite,
			readFileSync(join(mirror, cite.path), "utf8"),
		);
	}
	return canonicalJson({
		cites,
		engine_commit: commit,
		evidence: "source-inspected",
		files,
		guides: readGuides(guidesDir),
		method:
			"Sites repeat the counting rules of scripts/rebuild/lib/engine-used.ts per file and must sum to each ESU row; each cite is the one mirror line containing its text; headings are the h1 to h3 text of each fetched guide page.",
		sites,
		swift_lines: swiftLines(inputs.files),
	});
}

/** Derive the `ADP` set and its record from committed files only. */
export function buildOperations(root: string = REPO_ROOT): {
	rowsText: string;
	recordText: string;
	problems: string[];
} {
	const sources = readJsonAt<Sources>(root, SOURCES_FILE);
	const inputs = {
		used: readRowsAt(root, USED_SET_FILE),
		classes: readRowsAt(root, "rows/engine-classification.jsonl"),
		baseline: readRowsAt(root, "rows/baseline-yen.jsonl"),
		sources,
	};
	const problems = operationFindings(inputs);
	const rows: Row[] = problems.length > 0 ? [] : operationRows(inputs);
	const rowsText = canonicalJsonl(rows);
	const recordText = canonicalJson({
		evidence: "source-inspected",
		rows_sha256: sha256(rowsText),
		sources_sha256: sha256(readFileSync(join(root, SOURCES_FILE), "utf8")),
		...operationSummary(rows),
	});
	return { rowsText, recordText, problems };
}

function main(): void {
	const check = process.argv.includes("--check");
	let stale = 0;
	if (!process.argv.includes("--derive-only")) {
		const guides = argValue("--guides");
		if (!guides)
			throw new Error("--guides <folder> or --derive-only is required");
		const sources = buildSources(REPO_ROOT, guides);
		stale += writeOrCheck(REPO_ROOT, [[SOURCES_FILE, sources]], check);
	}
	const { rowsText, recordText, problems } = buildOperations();
	if (problems.length > 0) {
		for (const p of problems) console.error(`FAIL ${p}`);
		process.exit(1);
	}
	stale += writeOrCheck(
		REPO_ROOT,
		[
			[`rebuild/${OPERATIONS_SET_FILE}`, rowsText],
			[OPERATIONS_RECORD_FILE, recordText],
		],
		check,
	);
	const record = JSON.parse(recordText) as {
		operations: number;
		used_items: number;
		excluded: Record<string, number>;
	};
	const excluded = Object.values(record.excluded).reduce((a, b) => a + b, 0);
	const line = `operations=${record.operations} used_items=${record.used_items} excluded=${excluded}`;
	if (check && stale > 0) {
		console.error(`FAIL|adapter-operations|${line} stale=${stale}`);
		process.exit(1);
	}
	console.log(
		`RAN|adapter-operations|${line} ${check ? "stale=0" : `written=${stale}`}`,
	);
}

if (import.meta.main) main();
