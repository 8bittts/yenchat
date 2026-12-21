import { afterEach, describe, expect, test } from "bun:test";
import {
	mkdirSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
	canonicalJson,
	canonicalJsonl,
	type Finding,
	type PrivacyContext,
	type Row,
	validateRebuildData,
} from "../scripts/lib/rebuild-data";
import type { Decision } from "../scripts/lib/rebuild-decisions";
import {
	coverageFindings,
	memberships,
	RETIRE_REASONS,
	readInventoryData,
} from "../scripts/rebuild/70-inventory-coverage";
import {
	features,
	parityRows,
	REC_RECORD,
	readReconData,
	reconcile,
} from "../scripts/rebuild/71-reconciliation";

// An inventory group whose members a product decision removed keeps its id
// and its rules: it becomes a retire group with the reason product-decision
// and names the decision, the way a retired acceptance or record row does
// (`_docs/16-rebuild.md` → Retired rows). The reconciliation then reads the
// group as a recorded drop, and a documented heading the decision removed as
// exempt, while a live heading still needs a live row.

const repoRoot = join(import.meta.dir, "..");
const NO_NAMES: PrivacyContext = { userNames: [], hostNames: [] };
const temps: string[] = [];

afterEach(() => {
	for (const dir of temps.splice(0))
		rmSync(dir, { recursive: true, force: true });
});

const GROUPS = {
	name: "groups",
	file: "rows/groups.jsonl",
	kind: "inventory",
	id_prefix: "GRP",
	fields: [],
	enums: { retire_reason: [...RETIRE_REASONS].sort() },
};

const DECISION: Decision = {
	date: "2026-12-21",
	id: "sample-removal",
	reason: "The sample decision removed this surface.",
	record: "_docs/00-foundation.md#decisions",
	retires: { groups: ["GRP-gone"] },
	summary: "The sample product ships without the gone surface.",
};

function group(id: string, extra: Row = {}): Row {
	return {
		disposition: "keep",
		evidence: "source-inspected",
		id,
		owner: "_docs/16-rebuild.md",
		...extra,
	};
}

const retiredGroup = (id: string, extra: Row = {}): Row =>
	group(id, {
		disposition: "retire",
		drop: "The sample decision removed these members.",
		retire_reason: "product-decision",
		retirement: "sample-removal",
		...extra,
	});

function problems(groups: Row[]): string[] {
	const root = mkdtempSync(join(tmpdir(), "yen-retired-groups-"));
	temps.push(root);
	mkdirSync(join(root, "_docs"), { recursive: true });
	writeFileSync(join(root, "_docs/16-rebuild.md"), "# Rebuild\n");
	writeFileSync(
		join(root, "_docs/00-foundation.md"),
		"# Foundation\n\n## Decisions\n",
	);
	mkdirSync(join(root, "rebuild/rows"), { recursive: true });
	writeFileSync(
		join(root, "rebuild/sets.json"),
		canonicalJson({ sets: [GROUPS] }),
	);
	writeFileSync(
		join(root, "rebuild/rows/groups.jsonl"),
		canonicalJsonl(groups),
	);
	writeFileSync(
		join(root, "rebuild/decisions.json"),
		canonicalJson({ decisions: [DECISION] }),
	);
	return validateRebuildData(root, NO_NAMES).findings.map(
		(f: Finding) => `${f.where}: ${f.problem}`,
	);
}

const WHERE = "rebuild/rows/groups.jsonl:1";

describe("retired inventory groups in the validator", () => {
	test("a retire group that names its decision and keeps a drop passes", () => {
		expect(problems([retiredGroup("GRP-gone")])).toEqual([]);
	});

	test("a group that names a decision but still keeps its members fails", () => {
		expect(
			problems([retiredGroup("GRP-gone", { disposition: "keep" })]),
		).toContain(
			`${WHERE}: names decision sample-removal but its disposition is keep`,
		);
	});

	test("a group the decision lists that is still kept fails", () => {
		expect(problems([group("GRP-gone")])).toEqual([
			`${WHERE}: GRP-gone is live, but decision sample-removal removed its surface`,
		]);
	});

	test("a retired group without a drop fails", () => {
		expect(problems([retiredGroup("GRP-gone", { drop: undefined })])).toEqual([
			`${WHERE}: retired without a drop`,
		]);
	});
});

describe("the product-decision retire reason", () => {
	test("is one of the plan's retire reasons", () => {
		expect(RETIRE_REASONS).toContain("product-decision");
	});

	test("needs a decision, and a decision needs that reason", () => {
		const data = readInventoryData(repoRoot);
		const index = data.groups.findIndex((g) => g.id === "INV-macos-git-review");
		const at = (patch: Row) => {
			const groups = data.groups.map((g, i) =>
				i === index ? { ...g, ...patch } : g,
			);
			return coverageFindings({ ...data, groups }).map(
				(f) => `${f.where}: ${f.problem}`,
			);
		};
		expect(at({ retirement: undefined })).toContain(
			"INV-macos-git-review: retire_reason product-decision without a decision",
		);
		expect(at({ retire_reason: "not-in-product" })).toContain(
			"INV-macos-git-review: names decision ide-removal, so its retire_reason must be product-decision",
		);
	});
});

describe("the git review group after the IDE removal", () => {
	const data = readInventoryData(repoRoot);
	const byId = new Map(data.groups.map((g) => [String(g.id), g]));

	test("retires the drawer, diff, merge-conflict and review members by the decision", () => {
		expect(byId.get("INV-macos-git-review")).toMatchObject({
			acceptance: [],
			disposition: "retire",
			retire_reason: "product-decision",
			retirement: "ide-removal",
		});
	});

	test("keeps the sidebar's git reads in a group of their own with a live row", () => {
		const kept = byId.get("INV-macos-sidebar-git");
		expect(kept).toMatchObject({
			acceptance: ["EWS-tab-sidebar-metadata"],
			disposition: "keep",
		});
		const members = memberships(data);
		const paths = data.facts
			.get("source-files")
			?.filter((row) =>
				(members.get(`source-files:${row.id}`) ?? []).includes(
					"INV-macos-sidebar-git",
				),
			)
			.map((row) => String(row.path))
			.sort();
		expect(paths).toEqual([
			"macos/Sources/Features/GitDrawer/GitBranchResolver.swift",
			"macos/Sources/Features/GitDrawer/GitDrawerSnapshotService.swift",
			"macos/Sources/Features/Review/IDEBlockingProcessRunner.swift",
		]);
	});

	test("leaves the reconciliation with no finding and the committed record current", () => {
		const result = reconcile(readReconData(repoRoot));
		expect(result.findings).toEqual([]);
		expect(result.recordText).toBe(
			readFileSync(join(repoRoot, REC_RECORD), "utf8"),
		);
	}, 60_000);
});

describe("documented headings in the reconciliation", () => {
	test("a heading the decision removed is exempt, and a live heading cited only by a retired row is uncovered", () => {
		const data = readReconData(repoRoot);
		const heading = (id: string, extra: Row = {}): Row => ({
			id,
			owner: "_docs/16-rebuild.md",
			...extra,
		});
		const entry = {
			...data.entry,
			universe: [
				...data.entry.universe,
				heading("EDH-sample.gone", {
					reason: "Gone with the sample.",
					retirement: "ide-removal",
					status: "not-applicable",
				}),
				heading("EDH-sample.kept"),
			],
			acceptance: [
				...data.entry.acceptance,
				{
					cites: ["EDH-sample.kept"],
					id: "ECA-sample-gone",
					retirement: "ide-removal",
					status: "not-applicable",
				},
			],
		};
		const result = features({ ...data, entry }, parityRows(data));
		const where = result.findings.map((f) => f.where);
		expect(where).toContain("EDH-sample.kept");
		expect(where).not.toContain("EDH-sample.gone");
		expect(result.counts.documented?.retired).toBeGreaterThan(0);
	}, 60_000);
});
