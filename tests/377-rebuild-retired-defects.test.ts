import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { Row } from "../scripts/lib/rebuild-data";
import { readDecisions } from "../scripts/lib/rebuild-decisions";
import {
	BDF_ROWS,
	DEFECTS,
	defectFindings,
	knownIds,
	proofContext,
} from "../scripts/rebuild/72-baseline-defects";
import { PREREQS } from "../scripts/rebuild/73-manual-prerequisites";

// A baseline defect of a surface the IDE removal took out of 2.000 keeps its
// row as history: it is not-applicable through the ide-removal decision. Its
// proofs of the 1.313 reference and of the committed records still hold and
// are still checked; its proofs of the current checkout described files the
// decision removed, so they are not (`_docs/16-rebuild.md` → Retired rows).

const root = join(import.meta.dir, "..");
const known = knownIds(
	root,
	PREREQS.map((pre) => `MPR-${pre.key}`),
);

const IDE_DEFECTS = [
	"BDF-app.changed-files-no-match",
	"BDF-app.debug-start-reads-stale",
	"BDF-app.detect-file-left-at-hang-up",
	"BDF-app.detect-left-at-exit",
	"BDF-app.first-prompt-developer-tools-dialog",
	"BDF-app.first-prompt-folder-access",
	"BDF-app.ide-needs-python3",
];

const row = (id: string) => DEFECTS.find((d) => d.id === id) as Row;
const problems = (rows: Row[]) =>
	defectFindings(proofContext(root), rows, known).map(
		(f) => `${f.where}: ${f.problem}`,
	);

describe("baseline defects of the removed IDE surface", () => {
	test("are retired by the ide-removal decision and keep their rows", () => {
		const decision = readDecisions(root).find((d) => d.id === "ide-removal");
		const retired = DEFECTS.filter((d) => d.status === "not-applicable")
			.map((d) => String(d.id))
			.sort();
		expect(retired).toEqual(IDE_DEFECTS);
		for (const id of IDE_DEFECTS)
			expect(row(id)).toMatchObject({
				reason: decision?.reason,
				retirement: "ide-removal",
			});
		const committed = readFileSync(join(root, BDF_ROWS), "utf8")
			.trim()
			.split("\n")
			.map((l) => JSON.parse(l) as Row);
		expect(
			committed
				.filter((d) => d.retirement === "ide-removal")
				.map((d) => d.id)
				.sort(),
		).toEqual(IDE_DEFECTS);
	});

	test("show no finding, and the kept sidebar defect's checkout proof holds", () => {
		expect(
			problems([
				...IDE_DEFECTS.map(row),
				row("BDF-app.sidebar-git-developer-tools-dialog"),
			]),
		).toEqual([]);
	});

	test("a retired row skips only its checkout proofs", () => {
		const gone = {
			kind: "line",
			root: "checkout",
			path: "yen-cli/lib/ide/common.sh",
			line: 1,
			text: "#!/usr/bin/env bash",
		};
		const base = row("BDF-app.ide-needs-python3");
		const withGone: Row = {
			...base,
			shown_by: [...(base.shown_by as unknown[]), gone],
		};
		expect(problems([withGone])).toEqual([]);
		// A live row with the same proof fails on it.
		const {
			retirement: _retirement,
			reason: _reason,
			status: _status,
			...live
		} = withGone;
		expect(problems([live]).join("\n")).toContain(
			"checkout file yen-cli/lib/ide/common.sh is missing or differs from the reference",
		);
		// A proof of the reference is still checked on a retired row.
		const wrongReference = {
			...base,
			shown_by: [
				...(base.shown_by as unknown[]),
				{
					kind: "line",
					root: "app",
					path: "yen-cli/lib/ide/verify-test.sh",
					line: 123,
					text: "a line the reference never held",
				},
			],
		};
		expect(problems([wrongReference])).toHaveLength(1);
	}, 60_000);
});
