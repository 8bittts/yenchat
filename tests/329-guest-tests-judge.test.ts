import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
	expectOf,
	gtRowsFindingsOf,
	gtRowsText,
} from "../scripts/rebuild/119-guest-tests";
import {
	CONTROL_FAILS,
	CONTROL_FILE,
	ESS_FILE,
	GT_FILES,
	GT_JUDGES,
	GT_RECORDS,
	type GtRecord,
	gtFacts,
	gtFindings,
	stepNames,
} from "../scripts/rebuild/lib/guest-tests";
import { F176, simulated } from "./fixtures/guest-tests-record";

// The judge of the reference-test records (`_docs/16-rebuild.md` → Reference
// tests in the guest), on simulated records: the contract record passes every
// test on the candidate's own product files, and the control record fails its
// named tests on a copy with one changed file.

const ROOT = join(import.meta.dir, "..");
const EXPECT = expectOf(ROOT);

describe("the judge of a simulated record", () => {
	test("the contract stands and every file's fact holds", () => {
		const r = simulated("gt-candidate");
		expect(gtFindings(r, EXPECT)).toEqual([]);
		expect(gtFacts(r).map((f) => [f.fact, f.holds])).toEqual(
			Object.keys(GT_FILES).map((f) => [f, true]),
		);
	});

	test("the control stands when its named tests fail on the one changed file", () => {
		const r = simulated("gt-control");
		expect(gtFindings(r, EXPECT)).toEqual([]);
		expect(gtFacts(r).find((f) => f.fact === F176)?.holds).toBe(false);
	});

	test("a control whose tests all pass is a finding", () => {
		const r = simulated("gt-control");
		for (const f of r.files) {
			f.exit = 0;
			for (const t of f.tests) t.result = "passed";
		}
		const findings = gtFindings(r, EXPECT);
		expect(findings).toContain("gt-control: every test of the control passed");
		for (const name of CONTROL_FAILS)
			expect(findings).toContain(
				`gt-control: the control's test "${name}" passed, so the control proves nothing`,
			);
	});

	test("a control that changes another file, or no file, is a finding", () => {
		const r = simulated("gt-control");
		r.product[CONTROL_FILE] = EXPECT.product.find(
			(p) => p.tree === CONTROL_FILE,
		)?.sha256 as string;
		expect(gtFindings(r, EXPECT)).toContain(
			`gt-control: the control changes nothing, not ${CONTROL_FILE} alone`,
		);
	});

	test("a contract on a product file that is not the manifest's is a finding", () => {
		const r = simulated("gt-candidate");
		r.product["yen-cli/bin/yen"] = "0".repeat(64);
		const findings = gtFindings(r, EXPECT);
		expect(findings).toContain(
			"gt-candidate: product yen-cli/bin/yen differs from the candidate manifest",
		);
		// Each file's digest was taken on the files the record names, so they no longer agree either.
		expect(findings).toContain(
			"gt-candidate: tests/172-cli-sessions-remote.test.ts: the product files changed while it ran",
		);
	});

	test("a missing or extra product file is a finding", () => {
		const r = simulated("gt-candidate");
		r.product = Object.fromEntries(
			Object.entries(r.product).filter(
				([p]) => p !== "public/stable/version.json",
			),
		);
		r.product["yen-cli/extra"] = "1".repeat(64);
		const findings = gtFindings(r, EXPECT);
		expect(findings).toContain(
			"gt-candidate: product public/stable/version.json is absent from the tree",
		);
		expect(findings).toContain(
			"gt-candidate: product yen-cli/extra is not a candidate file",
		);
	});

	test("an install window, a developer folder or YEN state is a finding", () => {
		const cases: [string, string, string, string][] = [
			[
				"gt-tests",
				"installer_seen",
				"1",
				"gt-candidate: gt-tests installer_seen is 1, not 0",
			],
			[
				"gt-tests",
				"install_flag_seen",
				"2",
				"gt-candidate: gt-tests install_flag_seen is 2, not 0",
			],
			[
				"gt-devtools",
				"installer_before",
				"1",
				"gt-candidate: gt-devtools installer_before is 1, not 0",
			],
			[
				"gt-after",
				"installer_after",
				"1",
				"gt-candidate: gt-after installer_after is 1, not 0",
			],
			[
				"gt-after",
				"developer_dir_after",
				"present",
				"gt-candidate: gt-after developer_dir_after is present, not absent",
			],
			[
				"gt-tools",
				"yen_before",
				"present",
				"gt-candidate: gt-tools yen_before is present, not absent",
			],
		];
		for (const [step, key, value, finding] of cases) {
			const r = simulated("gt-candidate");
			(r.steps[step] as Record<string, string>)[key] = value;
			expect(gtFindings(r, EXPECT)).toContain(finding);
		}
		const r = simulated("gt-candidate");
		(r.steps["gt-tests"] as Record<string, string>).samples = "0";
		expect(gtFindings(r, EXPECT)).toContain(
			"gt-candidate: gt-tests took no process sample",
		);
	});

	test("a step without its marker is a finding, for every step of both runs", () => {
		for (const run of ["gt-candidate", "gt-control"] as const)
			for (const name of stepNames(run)) {
				const r = simulated(run);
				r.steps[name] = { ...r.steps[name], marker: "" };
				expect(gtFindings(r, EXPECT)).toContain(
					`${run}: step ${name} has no marker`,
				);
			}
	});

	test("another candidate, another bun or another executable is a finding", () => {
		const r = simulated("gt-candidate");
		r.candidate.commit = "0".repeat(40);
		r.bun.sha256 = "0".repeat(64);
		r.candidate.executable_sha256 = "0".repeat(64);
		const findings = gtFindings(r, EXPECT);
		expect(findings).toContain(
			`gt-candidate: names candidate ${"0".repeat(40)}, not ${EXPECT.candidate.commit}`,
		);
		expect(findings).toContain(
			"gt-candidate: the guest's bun is not the pushed bun the manifest pins",
		);
		expect(findings).toContain(
			"gt-candidate: the staged executable is not the pinned candidate's",
		);
	});

	test("a file that timed out, reported no test, or ran out of order is a finding", () => {
		const r = simulated("gt-candidate");
		(r.files[0] as GtRecord["files"][number]).exit = 142;
		(r.files[1] as GtRecord["files"][number]).tests = [];
		const findings = gtFindings(r, EXPECT);
		expect(findings).toContain(
			"gt-candidate: tests/172-cli-sessions-remote.test.ts: exit 142, so it did not finish",
		);
		expect(findings).toContain(`gt-candidate: ${F176}: no test reported`);
		expect(gtFacts(r).find((f) => f.fact === F176)?.holds).toBe(false);
		const swapped = simulated("gt-candidate");
		swapped.files.reverse();
		expect(
			gtFindings(swapped, EXPECT).some((f) =>
				f.includes("not the planned files"),
			),
		).toBe(true);
	});

	test("a failing or skipped test makes its file's fact fail, not the record", () => {
		const r = simulated("gt-candidate");
		const f = r.files[2] as GtRecord["files"][number];
		(f.tests[0] as { result: string }).result = "skipped";
		const g = r.files[3] as GtRecord["files"][number];
		g.exit = 1;
		(g.tests[0] as { result: string }).result = "failed";
		expect(gtFindings(r, EXPECT)).toEqual([]);
		const facts = gtFacts(r);
		expect(facts.find((x) => x.fact === f.file)?.holds).toBe(false);
		expect(facts.find((x) => x.fact === g.file)?.observed).toContain(
			`failed: ${g.file} > one`,
		);
	});
});

// The rows whose every reference test is a CLI test that runs in a guest
// without developer tools.

type Row = Record<string, unknown> & {
	id: string;
	notes?: string;
	status: string;
};
const rowsOf = (text: string): Row[] =>
	text
		.trim()
		.split("\n")
		.map((l) => JSON.parse(l) as Row);
const read = (file: string) => readFileSync(join(ROOT, file), "utf8");

const fileOf = (n: string) =>
	Object.keys(GT_FILES).find((f) => f.startsWith(`tests/${n}-`)) as string;

describe("the rows table of the reference-test run", () => {
	// The reconnect rows also hold a clause that only the client's test covers.
	const CLIENT = [
		"ESS-remote-reconnect-backoff",
		"ESS-remote-signals-clean-up",
		"ESS-retry-unreachable-flag",
	];

	// A row whose judge leaves out one of its tests would pass on the others.
	test("judges each row by the test files its reference evidence names", () => {
		for (const [file, judges] of Object.entries(GT_JUDGES)) {
			const rows = rowsOf(read(file));
			for (const [id, judge] of Object.entries(judges)) {
				const facts = judge.by.find((b) => b.run === "gt-candidate")?.facts;
				const refs = String(
					rows.find((r) => r.id === id)?.reference_evidence,
				).split(/,\s*/);
				if (CLIENT.includes(id)) refs.push(fileOf("177"));
				expect([id, facts]).toEqual([id, expect.arrayContaining(refs)]);
			}
		}
	});

	test("the committed rows are what the table gives", () => {
		expect(gtRowsFindingsOf(ROOT, EXPECT)).toEqual([]);
	});
});

describe("the rows judged from simulated records", () => {
	const both = () => [
		simulated("gt-candidate", EXPECT),
		simulated("gt-control", EXPECT),
	];

	test("pass every row when both records stand and every named test passed", () => {
		for (const [file, judges] of Object.entries(GT_JUDGES)) {
			const rows = rowsOf(gtRowsText(file, read(file), both(), EXPECT));
			for (const id of Object.keys(judges)) {
				const row = rows.find((r) => r.id === id) as Row;
				expect({ id, status: row.status, evidence: row.evidence }).toEqual({
					id,
					status: "pass",
					evidence: "executed",
				});
				expect(row.candidate_evidence).toBe(
					`${GT_RECORDS}/gt-candidate.json, ${GT_RECORDS}/gt-control.json`,
				);
			}
		}
	});

	test("change no other row of either file", () => {
		for (const [file, judges] of Object.entries(GT_JUDGES)) {
			const before = rowsOf(read(file));
			const after = rowsOf(gtRowsText(file, read(file), both(), EXPECT));
			expect(after.map((r) => r.id)).toEqual(before.map((r) => r.id));
			for (const [i, row] of after.entries())
				if (!judges[row.id]) expect(row).toEqual(before[i] as Row);
		}
	});

	test("keep a row pending when a test of one of its files failed", () => {
		const [candidate, control] = both();
		const f = candidate?.files.find((x) => x.file === fileOf("177"));
		if (!f || !candidate || !control) throw new Error("no simulated file");
		f.exit = 1;
		(f.tests[0] as { result: string }).result = "failed";
		const rows = rowsOf(
			gtRowsText(ESS_FILE, read(ESS_FILE), [candidate, control], EXPECT),
		);
		const backoff = rows.find(
			(r) => r.id === "ESS-remote-reconnect-backoff",
		) as Row;
		expect(backoff.status).toBe("pending");
		expect(backoff.notes).toContain(
			`gt-candidate tests.run.${fileOf("177")} fails`,
		);
		expect(
			(rows.find((r) => r.id === "ESS-remote-status-in-band") as Row).status,
		).toBe("pass");
	});

	test("keep every row pending when the control does not stand", () => {
		const [candidate, control] = both();
		if (!candidate || !control) throw new Error("no simulated record");
		for (const f of control.files) for (const t of f.tests) t.result = "passed";
		for (const [file, judges] of Object.entries(GT_JUDGES)) {
			const rows = rowsOf(
				gtRowsText(file, read(file), [candidate, control], EXPECT),
			);
			for (const id of Object.keys(judges)) {
				const row = rows.find((r) => r.id === id) as Row;
				expect(row.status).toBe("pending");
				expect(row.notes).toMatch(
					/^Pending: gt-control has \d+ findings in 119-guest-tests\.ts --check\.$/,
				);
			}
		}
	});
});
