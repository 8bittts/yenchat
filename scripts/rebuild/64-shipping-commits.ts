// List every commit after `app.commit` up to HEAD that touches product code,
// with the upgrade acceptance rows it changes or the reason it changes no
// upgrade contract (`lib/upgrade-shipping.ts` → DECISIONS), into
// `rebuild/upgrade/shipping-commits.json` (`_docs/16-rebuild.md` → Upgrade
// from 1.313). The record always holds the range, the product paths and the
// count, so an empty range is still a written, checkable file.
//
// Usage: bun scripts/rebuild/64-shipping-commits.ts [--check]

import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { canonicalJson, type Row } from "../lib/rebuild-data";
import { appCommit, readRows } from "./60-persisted-state";
import { ACCEPTANCE_ROWS } from "./63-upgrade-acceptance";
import { writeChecked } from "./lib/checked-write";
import { REPO_ROOT } from "./lib/host";
import {
	DECISIONS,
	type Decision,
	PRODUCT_PATHS,
	productCommits,
	shippingFindings,
} from "./lib/upgrade-shipping";

export const SHIPPING_RECORD = "rebuild/upgrade/shipping-commits.json";

export function shippingRecord(
	repoRoot: string,
	from: string,
	decisions: Record<string, Decision>,
	upgRows: Row[],
): { text: string; findings: { where: string; problem: string }[] } {
	const commits = productCommits(repoRoot, from);
	const findings = shippingFindings(
		commits,
		decisions,
		new Set(upgRows.map((row) => String(row.id))),
	);
	const text = canonicalJson({
		commits: commits.map((c) => ({
			...c,
			reason: decisions[c.commit]?.reason ?? null,
			upg: decisions[c.commit]?.upg ?? null,
		})),
		count: commits.length,
		excluded: ["scripts/lib/rebuild-*.ts"],
		paths: PRODUCT_PATHS,
		range: { from, to: "HEAD" },
	});
	return { text, findings };
}

function main(): void {
	const check = process.argv.includes("--check");
	const { text, findings } = shippingRecord(
		REPO_ROOT,
		appCommit(REPO_ROOT),
		DECISIONS,
		readRows(REPO_ROOT, ACCEPTANCE_ROWS),
	);
	for (const finding of findings) {
		console.error(`FINDING ${finding.where}: ${finding.problem}`);
	}
	const count = (JSON.parse(text) as { count: number }).count;
	if (findings.length > 0) {
		console.error(
			`FAIL|shipping-commits|product=${count} findings=${findings.length}`,
		);
		process.exit(1);
	}
	const full = join(REPO_ROOT, SHIPPING_RECORD);
	const same = existsSync(full) && readFileSync(full, "utf8") === text;
	if (check && !same) {
		console.error(`FAIL|shipping-commits|product=${count} stale=1`);
		process.exit(1);
	}
	if (!check && !same) writeChecked(SHIPPING_RECORD, text);
	console.log(
		`RAN|shipping-commits|product=${count} findings=0 ${check ? "stale=0" : `written=${same ? 0 : 1}`}`,
	);
}

if (import.meta.main) main();
