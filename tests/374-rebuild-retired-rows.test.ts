import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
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
import {
	carryRetiredRows,
	type Decision,
	isRetiredRow,
	retirePatternMatches,
} from "../scripts/lib/rebuild-decisions";

// A row whose subject a product decision removed is never deleted and its id
// is never reused: it takes the status not-applicable and names the decision
// (`_docs/16-rebuild.md` → Retired rows). These cases state that contract on
// a throwaway repository, so a validator that accepts an unknown decision, a
// retired row the decision does not list or a live row of a removed surface
// fails here.

const NO_NAMES: PrivacyContext = { userNames: [], hostNames: [] };
const temps: string[] = [];

afterEach(() => {
	for (const dir of temps.splice(0))
		rmSync(dir, { recursive: true, force: true });
});

const ACCEPTANCE = {
	name: "sample",
	file: "rows/sample.jsonl",
	kind: "acceptance",
	id_prefix: "SMP",
	fields: [],
};
const RECORD = {
	name: "facts",
	file: "rows/facts.jsonl",
	kind: "record",
	id_prefix: "FCT",
	fields: ["path"],
};

const DECISION: Decision = {
	date: "2026-12-21",
	id: "sample-removal",
	reason: "The sample decision removed this surface.",
	record: "_docs/00-foundation.md#decisions",
	retires: { facts: ["FCT-gone", "FCT-gone.*"], sample: ["SMP-gone"] },
	summary: "The sample product ships without the gone surface.",
};

function liveCase(id: string): Row {
	return {
		candidate_evidence: null,
		check: "automated",
		evidence: "source-inspected",
		expected: "The case holds",
		fixture: "A synthetic home",
		id,
		owner: "_docs/16-rebuild.md",
		reference_evidence: null,
		status: "pending",
	};
}

function retiredCase(id: string, decision = "sample-removal"): Row {
	return {
		...liveCase(id),
		check: null,
		retirement: decision,
		expected: null,
		fixture: null,
		reason: "The sample decision removed this surface.",
		status: "not-applicable",
	};
}

function fact(id: string, extra: Row = {}): Row {
	return {
		evidence: "source-inspected",
		id,
		owner: "_docs/16-rebuild.md",
		path: `files/${id}`,
		...extra,
	};
}

function repo(
	sample: Row[],
	facts: Row[],
	decisions: Decision[] | null = [DECISION],
): string {
	const root = mkdtempSync(join(tmpdir(), "yen-retired-rows-"));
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
		canonicalJson({ sets: [ACCEPTANCE, RECORD] }),
	);
	writeFileSync(
		join(root, "rebuild/rows/sample.jsonl"),
		canonicalJsonl(sample),
	);
	writeFileSync(join(root, "rebuild/rows/facts.jsonl"), canonicalJsonl(facts));
	if (decisions)
		writeFileSync(
			join(root, "rebuild/decisions.json"),
			canonicalJson({ decisions }),
		);
	return root;
}

function problems(root: string): string[] {
	return validateRebuildData(root, NO_NAMES).findings.map(
		(f: Finding) => `${f.where}: ${f.problem}`,
	);
}

describe("retired rows in the validator", () => {
	test("retired rows that cite their decision pass", () => {
		const root = repo(
			[retiredCase("SMP-gone"), liveCase("SMP-kept")],
			[
				fact("FCT-gone", {
					retirement: "sample-removal",
					reason: "Gone with the sample.",
					status: "not-applicable",
				}),
				fact("FCT-kept"),
			],
		);
		expect(problems(root)).toEqual([]);
	});

	test("a retired row that cites an unknown decision fails", () => {
		const root = repo(
			[retiredCase("SMP-gone", "no-such-decision")],
			[fact("FCT-kept")],
		);
		expect(problems(root).join("\n")).toContain(
			"unknown decision no-such-decision",
		);
	});

	test("a decision on a row that is not not-applicable fails", () => {
		const root = repo(
			[{ ...liveCase("SMP-gone"), retirement: "sample-removal" }],
			[fact("FCT-kept")],
		);
		expect(problems(root).join("\n")).toContain(
			"names decision sample-removal but its status is pending",
		);
	});

	test("a retired row the decision does not list fails", () => {
		const root = repo([retiredCase("SMP-other")], [fact("FCT-kept")]);
		expect(problems(root).join("\n")).toContain(
			"decision sample-removal does not list SMP-other",
		);
	});

	test("a live row of a surface the decision removed fails, in any kind of set", () => {
		const root = repo([liveCase("SMP-gone")], [fact("FCT-gone.flag")]);
		const text = problems(root).join("\n");
		expect(text).toContain(
			"SMP-gone is pending, but decision sample-removal removed its surface",
		);
		expect(text).toContain(
			"FCT-gone.flag is live, but decision sample-removal removed its surface",
		);
	});

	test("a record row marked not-applicable without a decision fails", () => {
		const root = repo(
			[liveCase("SMP-kept")],
			[fact("FCT-kept", { reason: "x", status: "not-applicable" })],
		);
		expect(problems(root).join("\n")).toContain(
			"not-applicable without a decision",
		);
	});

	test("a retired row without a reason fails", () => {
		const { reason: _reason, ...row } = retiredCase("SMP-gone");
		const root = repo([row], [fact("FCT-kept")]);
		expect(problems(root).join("\n")).toContain(
			"not-applicable without a reason",
		);
	});

	test("a row citing a decision fails when the decision table is missing", () => {
		const root = repo([retiredCase("SMP-gone")], [fact("FCT-kept")], null);
		expect(problems(root).join("\n")).toContain(
			"unknown decision sample-removal",
		);
	});

	test("the decision table fails on a bad date, record, set, pattern or empty list", () => {
		const bad: Decision = {
			...DECISION,
			date: "21 December",
			record: "_docs/00-foundation.md",
			retires: { facts: [], missing: ["MSS-x"], sample: ["FCT-wrong"] },
		};
		const root = repo([liveCase("SMP-kept")], [fact("FCT-kept")], [bad]);
		const text = problems(root).join("\n");
		expect(text).toContain("bad date");
		expect(text).toContain("record is not _docs/00-foundation.md#decisions");
		expect(text).toContain("retires no row of facts");
		expect(text).toContain("names unregistered set missing");
		expect(text).toContain("pattern FCT-wrong does not start with SMP-");
	});

	test("two decisions with one id fail", () => {
		const root = repo(
			[liveCase("SMP-kept")],
			[fact("FCT-kept")],
			[DECISION, DECISION],
		);
		expect(problems(root).join("\n")).toContain(
			"duplicate decision sample-removal",
		);
	});
});

describe("retire patterns", () => {
	test("a pattern is an exact id, or a prefix when it ends in a star", () => {
		expect(retirePatternMatches("ECL-ide", "ECL-ide")).toBe(true);
		expect(retirePatternMatches("ECL-ide", "ECL-ide.open")).toBe(false);
		expect(retirePatternMatches("ECL-ide.*", "ECL-ide.open")).toBe(true);
		expect(retirePatternMatches("ECL-ide.*", "ECL-identity")).toBe(false);
	});
});

describe("generators carry retired rows", () => {
	const committed = [
		fact("FCT-gone"),
		fact("FCT-gone.flag", {
			retirement: "sample-removal",
			reason: "Gone with the sample.",
			status: "not-applicable",
		}),
		fact("FCT-kept"),
		fact("FCT-stale"),
	];

	test("a vanished row the decision lists is kept as retired; another vanished row goes", () => {
		const { rows, findings } = carryRetiredRows({
			committed,
			decisions: [DECISION],
			fresh: [fact("FCT-kept", { path: "files/new" })],
			kind: "record",
			set: "facts",
		});
		expect(findings).toEqual([]);
		expect(rows.map((r) => r.id)).toEqual([
			"FCT-gone",
			"FCT-gone.flag",
			"FCT-kept",
		]);
		const gone = rows[0] as Row;
		expect(isRetiredRow(gone)).toBe(true);
		expect(gone.retirement).toBe("sample-removal");
		expect(gone.reason).toBe(DECISION.reason);
		expect(gone.path).toBe("files/FCT-gone");
		expect(rows[2]?.path).toBe("files/new");
	});

	test("a retired acceptance row loses its case fields", () => {
		const { rows } = carryRetiredRows({
			committed: [liveCase("SMP-gone")],
			decisions: [DECISION],
			fresh: [liveCase("SMP-kept")],
			kind: "acceptance",
			set: "sample",
		});
		const gone = rows.find((r) => r.id === "SMP-gone") as Row;
		expect(gone.status).toBe("not-applicable");
		expect([gone.fixture, gone.expected, gone.check]).toEqual([
			null,
			null,
			null,
		]);
	});

	test("a generator fails when the tree still has a surface the decision removed", () => {
		const { findings } = carryRetiredRows({
			committed,
			decisions: [DECISION],
			fresh: [fact("FCT-kept"), fact("FCT-gone.flag")],
			kind: "record",
			set: "facts",
		});
		expect(findings.map((f) => f.problem)).toEqual([
			"the tree still has FCT-gone.flag, whose surface decision sample-removal removed",
		]);
	});
});
