import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
	bundleDigests,
	currentProduct,
	matrixRows,
	offlineVerdict,
	productDigest,
	recordFindings,
} from "../scripts/rebuild/100-offline-matrix";
import {
	type MatrixRow,
	matrixSummary,
} from "../scripts/rebuild/lib/host-exit";
import {
	type FileRun,
	fileVerdict,
	isCompiled,
	isProduct,
	judge,
	junitRuns,
	OFFLINE_RECORD,
	type OfflineRecord,
	offlineRows,
	type SideRun,
	strangers,
} from "../scripts/rebuild/lib/offline-matrix";
import { RELEASE_CAUSES } from "../scripts/rebuild/lib/offline-matrix-causes";

// The offline tests of the matrix rows ran on the files of both builds
// (_docs/16-rebuild.md → Offline rows on both builds). The record counts a
// row only when its test file passed on the candidate's files and on 1.313's,
// and did not pass without any product file.

const root = join(import.meta.dir, "..");
const FILE = "tests/1-x.test.ts";

const side = (over: Partial<SideRun> = {}): SideRun => ({
	broken: false,
	failed: [],
	passed: 3,
	skipped: [],
	...over,
});
const fileRun = (over: Partial<FileRun> = {}): FileRun => ({
	candidate: side(),
	none: side({ failed: ["a"], passed: 0 }),
	release: side(),
	sha256: "0",
	...over,
});

describe("a test file on both builds", () => {
	test("counts when it passes on both and needs the product files", () => {
		expect(fileVerdict(FILE, fileRun(), [])).toEqual({
			file: FILE,
			findings: [],
			state: "both",
		});
		const broken = fileRun({ none: side({ broken: true, passed: 0 }) });
		expect(fileVerdict(FILE, broken, []).state).toBe("both");
	});

	test("does not count when it passes with no product file", () => {
		expect(fileVerdict(FILE, fileRun({ none: side() }), []).state).toBe(
			"no-product",
		);
	});

	test("fails on a failed, skipped or missing test of the candidate", () => {
		const of = (run: Partial<SideRun>) =>
			fileVerdict(FILE, fileRun({ candidate: side(run) }), []).findings;
		expect(of({ failed: ["a"] })).toEqual([
			`${FILE}: fails on the candidate: a`,
		]);
		expect(of({ skipped: ["a"] })).toEqual([
			`${FILE}: skipped on the candidate files: a`,
		]);
		expect(of({ passed: 0 })).toEqual([
			`${FILE}: passed no test on the candidate files`,
		]);
		expect(of({ broken: true, passed: 0 })).toEqual([
			`${FILE}: did not load on the candidate files`,
		]);
	});

	test("needs a cause for each test that 1.313 fails, and no other", () => {
		const run = fileRun({ release: side({ failed: ["new behavior"] }) });
		const cause = { cause: "a later fix", file: FILE, test: "new behavior" };
		expect(fileVerdict(FILE, run, []).findings).toEqual([
			`${FILE}: fails on 1.313 with no cause: new behavior`,
		]);
		expect(fileVerdict(FILE, run, [cause]).state).toBe("both");
		expect(fileVerdict(FILE, fileRun(), [cause]).findings).toEqual([
			`${FILE}: a cause for a test that does not fail: new behavior`,
		]);
	});
});

describe("the rows and the runs", () => {
	const record = (files: Record<string, FileRun>): OfflineRecord => ({
		candidate_commit: "c",
		files,
		host_inputs: "h",
		product: {
			candidate: { files: 1, sha256: "0" },
			release: { files: 1, sha256: "0" },
		},
		release_commit: "r",
	});

	test("a file with no run, a run for no row and a cause for no file fail", () => {
		const rows = new Map([[FILE, ["R-1", "R-2"]]]);
		expect(judge(rows, record({ [FILE]: fileRun() }), [])).toEqual({
			both: ["R-1", "R-2"],
			findings: [],
			noProduct: [],
		});
		const odd = { cause: "x", file: "tests/3.test.ts", test: "t" };
		expect(
			judge(rows, record({ "tests/2.test.ts": fileRun() }), [odd]).findings,
		).toEqual([
			`${FILE}: no run`,
			"tests/2.test.ts: a run for no matrix row",
			"tests/3.test.ts: a cause for no test file",
		]);
	});

	test("take offline tests only, and no test of the live site", () => {
		const row = (id: string, evidence: string | null): MatrixRow => ({
			check: "automated",
			id,
			reference_evidence: evidence,
		});
		const sets = new Map([
			[
				"entry-privacy",
				[
					row("A", FILE),
					row("B", "tests/10-production.prod.ts"),
					row("C", "yen-terminal/overlays/macos/Tests/X.swift"),
					row("D", null),
				],
			],
		]);
		expect([...offlineRows(sets)]).toEqual([[FILE, ["A"]]]);
	});

	test("a report's tests are read by file, with failures and skips named", () => {
		const xml = `<testsuites><testsuite name="f"><testcase name="one &amp; two" classname="d" time="0" file="${FILE}" line="1" />
<testcase name="bad" classname="d" time="0" file="${FILE}"><failure type="AssertionError" /></testcase>
<testcase name="later" classname="" time="0" file="${FILE}"><skipped /></testcase></testsuite></testsuites>`;
		expect([...junitRuns(xml)]).toEqual([
			[FILE, side({ failed: ["d > bad"], passed: 1, skipped: ["later"] })],
		]);
	});
});

describe("the files that ran are a bundle's", () => {
	test("a product file whose digest the bundle lacks is named", () => {
		const tree = new Map([
			["yen-cli/a", "1"],
			["yen-cli/b", "2"],
		]);
		expect(strangers(tree, new Set(["1"]))).toEqual(["yen-cli/b"]);
		expect(isProduct("yen-cli/bin/yen")).toBe(true);
		expect(isProduct("yen-cli/00-core-readme.md")).toBe(false);
		expect(isProduct("scripts/05-detect-failures.sh")).toBe(false);
		expect(isCompiled("yen-svgthumb/main.swift")).toBe(true);
		expect(isCompiled("yen-cli/bin/yen")).toBe(false);
	});

	test("every product file of this tree is in the candidate's bundle", () => {
		const product = currentProduct(root);
		expect(product.size).toBeGreaterThan(100);
		expect(strangers(product, bundleDigests(root, "candidate"))).toEqual([]);
	});
});

describe("the committed record", () => {
	const record = JSON.parse(
		readFileSync(join(root, OFFLINE_RECORD), "utf8"),
	) as OfflineRecord;

	test("has no finding", () => {
		expect(recordFindings(root, record)).toEqual([]);
		const { both, findings } = judge(matrixRows(root), record, RELEASE_CAUSES);
		expect(findings).toEqual([]);
		expect(both.length).toBeGreaterThan(100);
	});

	test("gives the Phase 3 exit the rows that ran on both builds", () => {
		const row = readFileSync(join(root, "rebuild/rows/host-exit.jsonl"), "utf8")
			.trim()
			.split("\n")
			.map((l) => JSON.parse(l))
			.find((r) => r.id === "HEX-matrix-non-vt-rows");
		const { both, noProduct, recorded } = offlineVerdict(root);
		expect(row.status).toBe("open");
		expect(row.facts.run_against_host).toBe(both.length + recorded.length);
		expect(both.filter((id) => recorded.includes(id))).toEqual([]);
		expect(row.facts.offline_test_reads_no_product).toBe(noProduct.length);
		const sets = new Map([
			["entry-privacy", [{ check: null, id: "A", reference_evidence: FILE }]],
		]);
		expect(matrixSummary(sets).run_against_host).toBe(0);
		expect(matrixSummary(sets, new Set(["A"])).run_against_host).toBe(1);
	});

	test("is refused after a change of a product file, a test file or a build", () => {
		const [file, run] = Object.entries(record.files)[0] as [string, FileRun];
		const digest = productDigest(new Map([["yen-cli/bin/yen", "1"]]));
		const changed: OfflineRecord = {
			...record,
			candidate_commit: "other",
			files: { ...record.files, [file]: { ...run, sha256: "0" } },
			host_inputs: "other",
			product: { ...record.product, candidate: digest },
			release_commit: "other",
		};
		expect(recordFindings(root, changed)).toEqual([
			"the tree's product files are not the ones that ran",
			"the tree's sources are not the ones that ran",
			"the release files are of another commit",
			"the candidate is another build",
			`${file}: changed after the run`,
		]);
	});
});
