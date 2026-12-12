// The persisted-state inventory of the reference release
// (`_docs/16-rebuild.md` → Upgrade from 1.313): one `upgrade-state` row (UPS)
// per file, folder, preference domain, preference key, keychain item or system
// record the 1.313 app, its CLI, helpers, shell integration, session daemon or
// updater reads or writes outside the bundle.
//
// The sources are the tracked files at `app.commit` and the generated mirror's
// files the reference build compiled, each checked against its `source-files`
// digest. The extraction (`lib/upgrade-extract.ts`) names every preference key,
// domain, keychain service and path fragment; `lib/upgrade-state.ts` fails when
// one has no row or exclusion, when a row claims a token the sources no longer
// name, or when an `entry-preferences` defaults key has no row.
// `tests/196-rebuild-upgrade-fixtures.test.ts` repeats the join offline.
//
// Usage: bun scripts/rebuild/60-persisted-state.ts [--check]

import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import {
	canonicalJson,
	canonicalJsonl,
	type Row,
	sha256,
} from "../lib/rebuild-data";
import { writeChecked } from "./lib/checked-write";
import { REPO_ROOT } from "./lib/host";
import { referenceReplayRoot } from "./lib/reference-replay";
import {
	gitCommitTracked,
	mirrorCorpus,
	readSourceRows,
	trackedCorpus,
} from "./lib/upgrade-corpus";
import { extractState } from "./lib/upgrade-extract";
import { buildStateRows, type Roles } from "./lib/upgrade-state";

export const STATE_ROWS = "rebuild/rows/upgrade-state.jsonl";
export const STATE_RECORD = "rebuild/upgrade/state-tokens.json";

export function readRows(repoRoot: string, path: string): Row[] {
	return readFileSync(join(repoRoot, path), "utf8")
		.split("\n")
		.filter((line) => line.length > 0)
		.map((line) => JSON.parse(line) as Row);
}

export function appCommit(repoRoot: string): string {
	const reference = JSON.parse(
		readFileSync(join(repoRoot, "rebuild/reference.json"), "utf8"),
	) as { app: { commit: string } };
	return reference.app.commit;
}

function countBy(rows: Row[], field: string): Record<string, number> {
	const out: Record<string, number> = {};
	for (const row of rows) {
		const value = String(row[field]);
		out[value] = (out[value] ?? 0) + 1;
	}
	return out;
}

export interface StateOutput {
	rowsText: string;
	recordText: string;
	findings: { where: string; problem: string }[];
}

/** Both committed files from a token map and its roles. */
export function stateOutput(
	commit: string,
	corpus: { tracked: number; mirror: number },
	tokens: Record<string, string[]>,
	roles: Roles,
	eprRows: Row[],
): StateOutput {
	const { rows, findings } = buildStateRows(
		Object.keys(tokens),
		roles,
		eprRows,
	);
	const rowsText = canonicalJsonl(rows);
	const record = {
		app_commit: commit,
		corpus,
		counts: {
			by_carry: countBy(rows, "carry"),
			by_kind: countBy(rows, "kind"),
			rows: rows.length,
			tokens: Object.keys(tokens).length,
		},
		roles,
		set_digest: sha256(rowsText),
		tokens,
	};
	return { rowsText, recordText: canonicalJson(record), findings };
}

/** Extract the tokens from the reference sources. */
export function extractReference(repoRoot: string): {
	corpus: { tracked: number; mirror: number };
	tokens: Record<string, string[]>;
	roles: Roles;
} {
	// The reference's mirror text is the replay at app.commit, never the live tree.
	const replay = referenceReplayRoot(repoRoot);
	const commit = appCommit(repoRoot);
	const tracked = trackedCorpus(gitCommitTracked(repoRoot, commit));
	const mirror = mirrorCorpus(replay, readSourceRows(repoRoot));
	if (mirror.drifted.length > 0) {
		throw new Error(
			`the reference replay differs from the source inventory: ${mirror.drifted.slice(0, 5).join(", ")}`,
		);
	}
	if (mirror.texts.length === 0) throw new Error("mirror corpus is empty");
	const extracted = extractState([...tracked, ...mirror.texts]);
	const tokens: Record<string, string[]> = {};
	for (const [token, files] of extracted.tokens) tokens[token] = files;
	const roles: Roles = {};
	for (const token of [...extracted.roles.keys()].sort()) {
		roles[token] = extracted.roles.get(token) as Roles[string];
	}
	return {
		corpus: { tracked: tracked.length, mirror: mirror.texts.length },
		tokens,
		roles,
	};
}

function main(): void {
	const check = process.argv.includes("--check");
	const { corpus, tokens, roles } = extractReference(REPO_ROOT);
	const output = stateOutput(
		appCommit(REPO_ROOT),
		corpus,
		tokens,
		roles,
		readRows(REPO_ROOT, "rebuild/rows/entry-preferences.jsonl"),
	);
	for (const finding of output.findings) {
		console.error(`FINDING ${finding.where}: ${finding.problem}`);
	}
	if (output.findings.length > 0) {
		console.error(`FAIL|persisted-state|findings=${output.findings.length}`);
		process.exit(1);
	}
	let stale = 0;
	for (const [path, text] of [
		[STATE_ROWS, output.rowsText],
		[STATE_RECORD, output.recordText],
	] as const) {
		const full = join(REPO_ROOT, path);
		if (existsSync(full) && readFileSync(full, "utf8") === text) continue;
		stale += 1;
		if (check) console.error(`STALE ${path}`);
		else writeChecked(path, text);
	}
	const summary = `tracked=${corpus.tracked} mirror=${corpus.mirror} tokens=${Object.keys(tokens).length} rows=${output.rowsText.split("\n").length - 1}`;
	if (check && stale > 0) {
		console.error(`FAIL|persisted-state|${summary} stale=${stale}`);
		process.exit(1);
	}
	console.log(
		`RAN|persisted-state|${summary} findings=0 ${check ? "stale=0" : `written=${stale}`}`,
	);
}

if (import.meta.main) main();
