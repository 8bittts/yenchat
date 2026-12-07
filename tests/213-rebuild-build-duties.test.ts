import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
	canonicalJson,
	canonicalJsonl,
	machinePrivacyContext,
	privacyFindings,
	type Row,
} from "../scripts/lib/rebuild-data";
import {
	BRS_FILE,
	BRS_RECORD,
	outputs,
} from "../scripts/rebuild/46-build-duties";
import {
	build,
	PDG_FILE,
	PDG_RECORD,
	proofFindings,
} from "../scripts/rebuild/47-path-gates";
import {
	classChecks,
	PIPELINES_RECORD,
	statement,
} from "../scripts/rebuild/48-two-pipelines";
import { absentBranch, connective } from "../scripts/rebuild/lib/duty-branch";
import type { GateRule } from "../scripts/rebuild/lib/duty-gate-rules";
import {
	fromOverlaySites,
	type PdgInput,
} from "../scripts/rebuild/lib/duty-gates";
import { PATCH_LOCK, repoFiles } from "../scripts/rebuild/lib/duty-holds";
import { DUTIES, REQUIRED_KEYS } from "../scripts/rebuild/lib/duty-ledger";
import {
	buildLedger,
	coverage,
	type DutySource,
} from "../scripts/rebuild/lib/duty-model";
import { planProof, runProofs } from "../scripts/rebuild/lib/duty-proof";
import { fileOverlaySites } from "../scripts/rebuild/lib/duty-scan";
import { repoSource } from "../scripts/rebuild/lib/duty-source";

const ROOT = join(import.meta.dir, "..");
const text = (path: string): string => readFileSync(join(ROOT, path), "utf8");
const src: DutySource = repoSource(ROOT);

/**
 * A value without its line numbers. A cited line is found by its text, so an
 * edit that only shifts lines in a release script must not fail the suite;
 * each generator's `--check` still compares the files exactly.
 */
function withoutLines(value: unknown): unknown {
	if (Array.isArray(value)) return value.map(withoutLines);
	if (value !== null && typeof value === "object")
		return Object.fromEntries(
			Object.entries(value)
				.filter(([key]) => key !== "line" && key !== "set_sha256")
				.map(([key, v]) => [key, withoutLines(v)]),
		);
	if (typeof value === "string")
		return value.replace(/(\.(?:sh|ts|tsx|py|zig|swift)):\d+/g, "$1");
	return value;
}

const rowsWithoutLines = (jsonl: string): unknown[] =>
	jsonl
		.split("\n")
		.filter((line) => line.length > 0)
		.map((line) => withoutLines(JSON.parse(line)));

describe("committed sets match their generators", () => {
	test("build-duties rows and record, line numbers aside", () => {
		const out = outputs(ROOT);
		expect(out.fatal).toEqual([]);
		expect(out.files.map(([p]) => p)).toEqual([BRS_FILE, BRS_RECORD]);
		const body = new Map(out.files);
		expect(rowsWithoutLines(text(BRS_FILE))).toEqual(
			rowsWithoutLines(body.get(BRS_FILE) ?? ""),
		);
		expect(withoutLines(JSON.parse(text(BRS_RECORD)))).toEqual(
			withoutLines(JSON.parse(body.get(BRS_RECORD) ?? "{}")),
		);
	});

	test("path-gates rows, line numbers aside, with every proof executed again", () => {
		const { rows, fatal, summary } = build(ROOT);
		expect(fatal).toEqual([]);
		expect(rowsWithoutLines(text(PDG_FILE))).toEqual(
			rowsWithoutLines(canonicalJsonl(rows)),
		);
		expect(JSON.parse(text(PDG_RECORD)).rows).toBe(summary.rows);
		expect(Number(summary.proven)).toBeGreaterThan(0);
	}, 60_000);

	test("the comparison ignores a shifted line and still sees a changed row", () => {
		const committed = text(BRS_FILE);
		const shifted = committed
			.replace(/"line":(\d+)/g, (_, n) => `"line":${Number(n) + 1}`)
			.replace(/(\.sh):(\d+)/g, (_, ext, n) => `${ext}:${Number(n) + 1}`);
		expect(shifted).not.toBe(committed);
		expect(rowsWithoutLines(shifted)).toEqual(rowsWithoutLines(committed));
		const changed = committed.replace(
			'"proposal":"keep"',
			'"proposal":"replace"',
		);
		expect(changed).not.toBe(committed);
		expect(rowsWithoutLines(changed)).not.toEqual(rowsWithoutLines(committed));
	});

	test("two-pipelines record", () => {
		const { record, fatal } = statement(src, classChecks(repoFiles(ROOT)));
		expect(fatal).toEqual([]);
		expect(text(PIPELINES_RECORD)).toBe(canonicalJson(record));
	});
});

describe("every bundle path is claimed by exactly one responsibility", () => {
	test("the committed ledger claims all of them once", () => {
		const cov = coverage(DUTIES, src.bundleRows);
		expect(cov.findings).toEqual([]);
		const withProducer = src.bundleRows.filter((r) => r.producer != null);
		expect(withProducer.length).toBeGreaterThan(0);
		for (const row of withProducer)
			expect(cov.claimedBy.get(String(row.id))?.length).toBe(1);
	});

	test("removing one responsibility leaves its paths unclaimed", () => {
		const victim = DUTIES.find((d) => d.claims.length > 0);
		expect(victim).toBeDefined();
		const cov = coverage(
			DUTIES.filter((d) => d !== victim),
			src.bundleRows,
		);
		expect(cov.findings.some((f) => f.startsWith("coverage|unclaimed|"))).toBe(
			true,
		);
		const ledger = buildLedger(
			DUTIES.filter((d) => d !== victim),
			REQUIRED_KEYS,
			src,
		);
		expect(ledger.fatal).toContain(
			`${victim?.key}|missing|the plan names it and no row covers it`,
		);
	});

	test("a bundle path no responsibility names is unclaimed", () => {
		const extra: Row = {
			id: "BND-fixture-unclaimed",
			path: "YEN.app/Contents/Resources/fixture-only",
			producer: "fixture-producer",
		};
		const cov = coverage(DUTIES, [...src.bundleRows, extra]);
		expect(cov.findings).toEqual([
			"coverage|unclaimed|YEN.app/Contents/Resources/fixture-only (fixture-producer)",
		]);
	});

	test("a path claimed by two responsibilities fails", () => {
		const first = DUTIES.find((d) => d.claims.length > 0);
		expect(first).toBeDefined();
		const twin = { ...first, key: "fixture-twin" } as (typeof DUTIES)[number];
		const cov = coverage([...DUTIES, twin], src.bundleRows);
		expect(cov.findings.length).toBeGreaterThan(0);
		expect(
			cov.findings.every((f) => f.startsWith("coverage|claimed-twice|")),
		).toBe(true);
		expect(cov.findings[0]).toContain(`${first?.key},fixture-twin`);
	});
});

function input(
	predicate: string,
	path: string,
	behavior: PdgInput["behavior"],
): PdgInput {
	return {
		key: "fixture",
		source: "authored",
		file: "fixture.sh",
		line: 1,
		predicate,
		path,
		ref: path,
		paths: [path],
		behavior,
		guard: null,
		reason: "fixture",
	};
}

describe("path-gate proofs run the predicate with its path present and removed", () => {
	const PATH = "yen-terminal/ghostty/zig-out/YEN.app/Contents/Info.plist";

	test("a variable operand is set to the scratch path", () => {
		const plan = planProof('if [ ! -f "$INFO" ]; then', PATH);
		expect(plan).toEqual({
			op: "f",
			expr: '[ ! -f "$INFO" ]',
			variable: "INFO",
			value: PATH,
		});
		const proofs = runProofs([
			{ key: "k", predicate: 'if [ ! -f "$INFO" ]; then', path: PATH },
		]);
		expect(proofs.get("k")).toEqual({ present: false, absent: true });
	});

	test("a fails row whose absent branch does not fail is rejected", () => {
		const predicate = 'if [ -f "$INFO" ]; then';
		const fixture = `${predicate}\n  echo "checked"\nfi\n`;
		const proofs = runProofs([{ key: "fixture", predicate, path: PATH }]);
		expect(proofs.get("fixture")).toEqual({ present: true, absent: false });
		const findings = proofFindings(
			[input(predicate, PATH, "fails")],
			proofs,
			() => fixture,
		);
		expect(findings).toEqual([
			"fixture|branch|Recorded as fails, but the branch the gate takes with its path removed holds no failure.",
		]);
	});

	test("the same row passes when its else branch fails", () => {
		const predicate = 'if [ -f "$INFO" ]; then';
		const fixture = `${predicate}\n  echo "checked"\nelse\n  exit 1\nfi\n`;
		const proofs = runProofs([{ key: "fixture", predicate, path: PATH }]);
		expect(
			proofFindings([input(predicate, PATH, "fails")], proofs, () => fixture),
		).toEqual([]);
	});

	test("a predicate that answers the same with its path removed is rejected", () => {
		const findings = proofFindings(
			[input('[ -f "$INFO" ] || exit 1', PATH, "fails")],
			new Map([["fixture", { present: true, absent: true }]]),
			() => "",
		);
		expect(findings).toEqual([
			"fixture|proof|the predicate answers true with its path present and removed",
		]);
	});

	test("connectives select the branch for the removed path", () => {
		expect(connective('[ -d "$X" ] || return 0')).toBe("or");
		expect(connective('[ ! -f "$X" ] && add_issue "gone"')).toBe("and");
		expect(connective('if [ -n "$A" ] && [ ! -d "$A" ]; then')).toBe("if");
		expect(absentBranch([], 0, '[ -d "$X" ] || return 0', false)).toBe(
			" return 0",
		);
		expect(absentBranch([], 0, '[ -d "$X" ] || return 0', true)).toBe("");
	});
});

describe("overlay-source predicates each need exactly one rule", () => {
	// Built in two steps so the overlay scan of this file finds no site.
	const folder = `${"overlays"}/macos`;
	const script = [
		`SRC="${folder}/YEN.sdef"`,
		`if [ ! -f "$SRC" ]; then`,
		"  exit 1",
		"fi",
	].join("\n");
	const rule: GateRule = {
		file: "fixture.sh",
		match: 'if [ ! -f "$SRC" ]; then',
		behavior: "fails",
		reason: "fixture",
	};

	test("a site with its rule becomes a row", () => {
		const findings: string[] = [];
		const sites = fileOverlaySites("fixture.sh", script);
		expect(sites.map((s) => s.ref)).toEqual(["SRC"]);
		const rows = fromOverlaySites(
			sites,
			[rule],
			() => `yen-terminal/${folder}/YEN.sdef`,
			findings,
		);
		expect(findings).toEqual([]);
		expect(rows.map((r) => r.behavior)).toEqual(["fails"]);
	});

	test("a site without a rule, and a rule without a site, fail", () => {
		const findings: string[] = [];
		fromOverlaySites(
			fileOverlaySites("fixture.sh", script),
			[],
			() => "",
			findings,
		);
		expect(findings).toEqual([
			'overlay-site|fixture.sh:2|0 rules match: if [ ! -f "$SRC" ]; then',
		]);
		const stale: string[] = [];
		fromOverlaySites([], [rule], () => "", stale);
		expect(stale).toEqual([
			`overlay-rule|fixture.sh|matches no site: ${rule.match}`,
		]);
	});
});

describe("two-pipeline statement", () => {
	test("a citation that no longer resolves fails", () => {
		const { fatal } = statement({ ...src, read: () => "" });
		expect(fatal.length).toBeGreaterThan(0);
		expect(fatal.every((f) => f.includes("|cite|"))).toBe(true);
	});

	test("a class check finding fails the statement", () => {
		const { fatal } = statement(src, {
			findings: ["patched-file|lock|fixture"],
			receipts: {},
		});
		expect(fatal).toEqual(["patched-file|lock|fixture"]);
	});

	test("every statement about the tracked project is marked", () => {
		const record = JSON.parse(text(PIPELINES_RECORD));
		expect(record.public_releases.pipeline).toBe("reference");
		expect(record.depends_on_tracked_host).toContain("input:yen-owned-source");
		for (const step of [...record.vendor_bump, ...record.shipping_fix])
			if (step.cites.length === 0)
				expect(step.depends_on_tracked_host).toBe(true);
	});
});

describe("committed build-responsibility files carry no private data", () => {
	const files = [
		BRS_FILE,
		BRS_RECORD,
		PDG_FILE,
		PDG_RECORD,
		PIPELINES_RECORD,
		PATCH_LOCK,
		"scripts/rebuild/46-build-duties.ts",
		"scripts/rebuild/47-path-gates.ts",
		"scripts/rebuild/48-two-pipelines.ts",
		"scripts/rebuild/lib/duty-branch.ts",
		"scripts/rebuild/lib/duty-gate-rules.ts",
		"scripts/rebuild/lib/duty-gates.ts",
		"scripts/rebuild/lib/duty-holds.ts",
		"scripts/rebuild/lib/duty-ledger.ts",
		"scripts/rebuild/lib/duty-model.ts",
		"scripts/rebuild/lib/duty-negative-rules.ts",
		"scripts/rebuild/lib/duty-negative.ts",
		"scripts/rebuild/lib/duty-pipelines.ts",
		"scripts/rebuild/lib/duty-proof.ts",
		"scripts/rebuild/lib/duty-scan.ts",
		"scripts/rebuild/lib/duty-source.ts",
		"scripts/rebuild/lib/duty-unit.ts",
		"tests/213-rebuild-build-duties.test.ts",
		"tests/222-rebuild-moving-gate-negatives.test.ts",
		"tests/223-rebuild-two-pipeline-holds.test.ts",
	];
	const context = machinePrivacyContext();
	for (const file of files)
		test(file, () => {
			expect(privacyFindings(text(file), file, context)).toEqual([]);
		});
});
