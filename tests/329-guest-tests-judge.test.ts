import { describe, expect, test } from "bun:test";
import { join } from "node:path";
import { expectOf } from "../scripts/rebuild/119-guest-tests";
import {
	CONTROL_FAILS,
	CONTROL_FILE,
	GT_FILES,
	type GtRecord,
	gtFacts,
	gtFindings,
	PRODUCT_ROOTS,
	productDigest,
	stepNames,
} from "../scripts/rebuild/lib/guest-tests";

// The judge of the reference-test records (`_docs/16-rebuild.md` → Reference
// tests in the guest), on simulated records: the contract record passes every
// test on the candidate's own product files, and the control record fails its
// named tests on a copy with one changed file.

const ROOT = join(import.meta.dir, "..");
const EXPECT = expectOf(ROOT);
const BUN = "b".repeat(64);
const F176 = "tests/176-cli-sessions-remote-contract.test.ts";

function simulated(run: "gt-candidate" | "gt-control"): GtRecord {
	const control = run === "gt-control";
	const product = Object.fromEntries(
		EXPECT.product.map((p) => [p.tree, p.sha256]),
	);
	if (control) product[CONTROL_FILE] = "c".repeat(64);
	const markers: Record<string, Record<string, string>> = {
		"gt-tools": {
			manifest: "verified",
			manifest_files: "18",
			yen_before: "absent",
			bun_sha256: BUN,
			bun_version: "1.5.0",
		},
		"gt-devtools": { developer_dir: "absent", installer_before: "0" },
		"gt-stage": {
			archive_sha256: "verified",
			codesign: "verified",
			executable_sha256: EXPECT.candidate.executable_sha256,
		},
		"gt-control-copy": { control_sha256: "c".repeat(64) },
		"gt-tree": {},
		"gt-tests": { samples: "200", installer_seen: "0", install_flag_seen: "0" },
		"gt-collect": {},
		"gt-after": {
			installer_after: "0",
			install_flag_after: "absent",
			developer_dir_after: "absent",
			yen_after: "absent",
		},
	};
	const steps = Object.fromEntries(
		stepNames(run).map((name) => [name, { ...markers[name], marker: name }]),
	);
	return {
		id: run,
		control,
		candidate: {
			...EXPECT.candidate,
			tar_sha256: "d".repeat(64),
			archive_sha256: "e".repeat(64),
		},
		bun: { sha256: BUN, version: "1.5.0" },
		tools: {
			sha256: "a".repeat(64),
			manifest_sha256: "f".repeat(64),
			files: 18,
			bun_sha256: BUN,
		},
		product,
		product_after_sha256: productDigest(product, PRODUCT_ROOTS),
		files: Object.entries(GT_FILES).map(([file, roots]) => ({
			file,
			exit: control && file === F176 ? 1 : 0,
			seconds: 5,
			product_sha256: productDigest(product, roots),
			tests: [
				{ name: `${file} > one`, result: "passed" as const },
				...(file === F176
					? CONTROL_FAILS.map((name) => ({
							name,
							result: control ? ("failed" as const) : ("passed" as const),
						}))
					: []),
			],
		})),
		steps,
	};
}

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
