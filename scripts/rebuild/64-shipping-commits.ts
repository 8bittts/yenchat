// List every commit after `app.commit` up to HEAD that touches product code
// and has an upgrade decision (`lib/upgrade-shipping.ts` → DECISIONS: the
// upgrade acceptance rows it changes, or the reason it changes no upgrade
// contract), into `rebuild/upgrade/shipping-commits.json` (`_docs/16-rebuild.md`
// → Upgrade from 1.313). The record always holds the range, the product paths
// and the count, so an empty range is still a written, checkable file. It holds
// decided commits only, so a new product commit does not make it stale.
//
// Usage: bun scripts/rebuild/64-shipping-commits.ts            write the record
//        bun scripts/rebuild/64-shipping-commits.ts --check    phase-exit check:
//          fail on a stale record and on any product commit without a decision

import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { canonicalJson, type Row } from "../lib/rebuild-data";
import { appCommit, readRows, STATE_ROWS } from "./60-persisted-state";
import { FLOOR_ROWS } from "./61-below-floor";
import { ACCEPTANCE_ROWS } from "./63-upgrade-acceptance";
import { writeChecked } from "./lib/checked-write";
import { REPO_ROOT } from "./lib/host";
import {
	commitSurfaces,
	DECISIONS,
	type Decision,
	PRODUCT_PATHS,
	productCommits,
	shippingFindings,
	surfaceMap,
} from "./lib/upgrade-shipping";

export const SHIPPING_RECORD = "rebuild/upgrade/shipping-commits.json";

export interface ShippingRecord {
	text: string;
	findings: { where: string; problem: string }[];
	product: number;
	undecided: string[];
}

export function shippingRecord(
	repoRoot: string,
	from: string,
	decisions: Record<string, Decision>,
	upgRows: Row[],
	strict = false,
): ShippingRecord {
	const commits = productCommits(repoRoot, from);
	// The surface map reads the committed UPS and UPF rows beside the UPG rows.
	const map = surfaceMap(
		readRows(repoRoot, STATE_ROWS),
		readRows(repoRoot, FLOOR_ROWS),
		upgRows,
	);
	const touched = commitSurfaces(repoRoot, commits, map);
	const findings = shippingFindings(
		commits,
		decisions,
		new Set(upgRows.map((row) => String(row.id))),
		strict,
		{ map, touched },
	);
	const decided = commits.filter((c) => decisions[c.commit]);
	const text = canonicalJson({
		commits: decided.map((c) => ({
			...c,
			reason: decisions[c.commit]?.reason ?? null,
			surfaces: touched[c.commit] ?? [],
			unchanged: decisions[c.commit]?.unchanged ?? {},
			upg: decisions[c.commit]?.upg ?? null,
		})),
		count: decided.length,
		excluded: ["scripts/lib/rebuild-*.ts"],
		paths: PRODUCT_PATHS,
		range: { from, to: "HEAD" },
	});
	return {
		text,
		findings,
		product: commits.length,
		undecided: commits.filter((c) => !decisions[c.commit]).map((c) => c.commit),
	};
}

function main(): void {
	const check = process.argv.includes("--check");
	const { text, findings, product, undecided } = shippingRecord(
		REPO_ROOT,
		appCommit(REPO_ROOT),
		DECISIONS,
		readRows(REPO_ROOT, ACCEPTANCE_ROWS),
		check,
	);
	for (const finding of findings) {
		console.error(`FINDING ${finding.where}: ${finding.problem}`);
	}
	const counts = `product=${product} decided=${product - undecided.length} undecided=${undecided.length}`;
	if (findings.length > 0) {
		console.error(
			`FAIL|shipping-commits|${counts} findings=${findings.length}`,
		);
		process.exit(1);
	}
	const full = join(REPO_ROOT, SHIPPING_RECORD);
	const same = existsSync(full) && readFileSync(full, "utf8") === text;
	if (check && !same) {
		console.error(`FAIL|shipping-commits|${counts} stale=1`);
		process.exit(1);
	}
	if (!check && !same) writeChecked(SHIPPING_RECORD, text);
	console.log(
		`RAN|shipping-commits|${counts} findings=0 ${check ? "stale=0" : `written=${same ? 0 : 1}`}`,
	);
}

if (import.meta.main) main();
