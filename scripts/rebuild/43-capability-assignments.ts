// Assign one proposed implementation to each host-owned capability
// (`_docs/16-rebuild.md` → Terminal adapter and capability assignment).
//
// Step 1 measures the upstream engine at the reference pin in a blobless
// clone: per directory group, the source files, non-blank lines, the lines
// the released library compiles, and which Zig files import the VT core, and
// writes `rebuild/adapter/upstream.json`. Step 2 derives the `CAP` rows and
// their summary from that record and committed sets only, so tests/210
// repeats it.
//
// Usage: bun scripts/rebuild/43-capability-assignments.ts
//          --ghostty-repo <blobless clone of ghostty-org/ghostty> [--check]
//        bun scripts/rebuild/43-capability-assignments.ts --derive-only [--check]

import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
	canonicalJson,
	canonicalJsonl,
	type Row,
	sha256,
} from "../lib/rebuild-data";
import {
	type CapInputs,
	capabilityFindings,
	capabilityRows,
	capabilitySummary,
	type Upstream,
} from "./lib/adapter-cap-derive";
import {
	CAPABILITIES_RECORD_FILE,
	CAPABILITIES_SET_FILE,
	OPERATIONS_SET_FILE,
	readJsonAt,
	readRowsAt,
	UPSTREAM_FILE,
} from "./lib/adapter-model";
import { GROUPS, measureUpstream, VT_CORE } from "./lib/adapter-upstream";
import { CLASS_RECORD_FILE } from "./lib/engine-classify";
import { writeOrCheck } from "./lib/exit-data";
import { argValue, git, REPO_ROOT } from "./lib/host";

export function buildUpstream(root: string, repo: string): string {
	const commit = readJsonAt<{ engine: { commit: string } }>(
		root,
		"rebuild/reference.json",
	).engine.commit;
	if (git(["cat-file", "-t", commit], repo) !== "commit") {
		throw new Error(`${repo} does not hold ${commit}`);
	}
	const { groups, facts } = measureUpstream(repo, commit);
	return canonicalJson({
		engine_commit: commit,
		evidence: "executed",
		facts,
		groups,
		group_order: GROUPS.map((g) => g.key),
		method: `Non-blank lines of each text source file in the group at the engine commit, read with git cat-file; lines the released library compiles are the group's files src/lib_vt.zig imports by name and what they import inside the group; a Zig file imports the VT core when an @import resolves under ${VT_CORE}, and reaches it when any chain of resolved @import does. Zig resolves imports lazily, so reaching is an upper bound on what a build compiles.`,
	});
}

export function capInputs(root: string): CapInputs {
	const record = readJsonAt<{
		host_owned_capabilities: { capability: string }[];
	}>(root, CLASS_RECORD_FILE);
	return {
		hostOwned: record.host_owned_capabilities.map((c) => c.capability),
		classes: readRowsAt(root, "rows/engine-classification.jsonl"),
		operations: readRowsAt(root, OPERATIONS_SET_FILE),
		pane: readRowsAt(root, "rows/pane-capabilities.jsonl"),
		budgets: readRowsAt(root, "rows/budgets.jsonl"),
		upstream: readJsonAt<Upstream>(root, UPSTREAM_FILE),
		plan: readFileSync(join(root, "_docs/todos.md"), "utf8"),
	};
}

export function buildCapabilities(root: string = REPO_ROOT): {
	rowsText: string;
	recordText: string;
	problems: string[];
} {
	const inputs = capInputs(root);
	const problems = capabilityFindings(inputs);
	const rows: Row[] = problems.length > 0 ? [] : capabilityRows(inputs);
	const rowsText = canonicalJsonl(rows);
	const recordText = canonicalJson({
		evidence: "source-inspected",
		rows_sha256: sha256(rowsText),
		upstream_sha256: sha256(readFileSync(join(root, UPSTREAM_FILE), "utf8")),
		...capabilitySummary(rows),
	});
	return { rowsText, recordText, problems };
}

function main(): void {
	const check = process.argv.includes("--check");
	let stale = 0;
	if (!process.argv.includes("--derive-only")) {
		const repo = argValue("--ghostty-repo");
		if (!repo) {
			throw new Error("--ghostty-repo <clone> or --derive-only is required");
		}
		const text = buildUpstream(REPO_ROOT, repo);
		stale += writeOrCheck(REPO_ROOT, [[UPSTREAM_FILE, text]], check);
	}
	const { rowsText, recordText, problems } = buildCapabilities();
	if (problems.length > 0) {
		for (const p of problems) console.error(`FAIL ${p}`);
		process.exit(1);
	}
	stale += writeOrCheck(
		REPO_ROOT,
		[
			[`rebuild/${CAPABILITIES_SET_FILE}`, rowsText],
			[CAPABILITIES_RECORD_FILE, recordText],
		],
		check,
	);
	const record = JSON.parse(recordText) as {
		rows: number;
		kinds: Record<string, number>;
	};
	const kinds = Object.entries(record.kinds)
		.map(([k, v]) => `${k}=${v}`)
		.join(" ");
	if (check && stale > 0) {
		console.error(
			`FAIL|capability-assignments|rows=${record.rows} ${kinds} stale=${stale}`,
		);
		process.exit(1);
	}
	console.log(
		`RAN|capability-assignments|rows=${record.rows} ${kinds} ${check ? "stale=0" : `written=${stale}`}`,
	);
}

if (import.meta.main) main();
