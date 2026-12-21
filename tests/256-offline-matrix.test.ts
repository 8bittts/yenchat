import { describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import {
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { sha256 } from "../scripts/lib/rebuild-data";
import {
	bundleDigests,
	currentProduct,
	matrixRows,
	offlineVerdict,
	productDigest,
	recordFindings,
	runSide,
} from "../scripts/rebuild/100-offline-matrix";
import {
	type MatrixRow,
	matrixSummary,
} from "../scripts/rebuild/lib/host-exit";
import {
	RECORD_JUDGES,
	readMatrixRecords,
} from "../scripts/rebuild/lib/matrix-records";
import {
	type FileRun,
	fileVerdict,
	isCompiled,
	isolatedGit,
	isolatedGitEnv,
	isProduct,
	judge,
	junitRuns,
	OFFLINE_RECORD,
	type OfflineRecord,
	offlineRows,
	type SideRun,
	scratchIndex,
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
		expect(judge(rows, record({ [FILE]: fileRun() }), [], new Set())).toEqual({
			both: ["R-1", "R-2"],
			findings: [],
			noProduct: [],
		});
		const odd = { cause: "x", file: "tests/3.test.ts", test: "t" };
		expect(
			judge(rows, record({ "tests/2.test.ts": fileRun() }), [odd], new Set())
				.findings,
		).toEqual([
			`${FILE}: no run`,
			"tests/2.test.ts: a run for no matrix row",
			"tests/3.test.ts: a cause for no test file",
		]);
	});

	test("count a row a record judges by the record alone, and keep every finding of its file", () => {
		const rows = new Map([[FILE, ["R-1", "R-2"]]]);
		const judged = new Set(["R-1"]);
		expect(judge(rows, record({ [FILE]: fileRun() }), [], judged)).toEqual({
			both: ["R-2"],
			findings: [],
			noProduct: [],
		});
		const noProduct = fileRun({ none: side() });
		expect(
			judge(rows, record({ [FILE]: noProduct }), [], judged).noProduct,
		).toEqual(["R-2"]);
		for (const run of [
			fileRun({ candidate: side({ failed: ["t"] }) }),
			fileRun({ release: side({ failed: ["t"] }) }),
		]) {
			const v = judge(rows, record({ [FILE]: run }), [], judged);
			expect(v.both).toEqual([]);
			expect(v.findings).toHaveLength(1);
			expect(v.findings[0]).toMatch(
				/^tests\/1-x\.test\.ts: fails on (the candidate|1\.313 with no cause): t$/,
			);
		}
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

describe("a side's test run", () => {
	test("keeps its own report, so a failure's text outlives the later sides", async () => {
		const work = mkdtempSync(join(tmpdir(), "yen-256-sides-"));
		try {
			const file = "tests/t.test.ts";
			for (const [name, want] of [
				["candidate", "side-other"],
				["release", "side-release"],
			] as const) {
				mkdirSync(join(work, name, "tests"), { recursive: true });
				writeFileSync(
					join(work, name, file),
					`import { expect, test } from "bun:test";\ntest("t", () => { expect("side-${name}").toBe("${want}"); });\n`,
				);
			}
			expect(
				(await runSide(join(work, "candidate"), [file])).get(file)?.failed,
			).toEqual(["t"]);
			expect(
				(await runSide(join(work, "release"), [file])).get(file)?.failed,
			).toEqual([]);
			expect(
				readdirSync(work)
					.filter((f) => f.endsWith(".xml"))
					.sort(),
			).toEqual(["report-candidate.xml", "report-release.xml"]);
			expect(
				readFileSync(join(work, "report-candidate.xml"), "utf8"),
			).toContain("side-other");
			expect(
				readFileSync(join(work, "report-release.xml"), "utf8"),
			).not.toContain("<failure");
		} finally {
			rmSync(work, { force: true, recursive: true });
		}
	});
});

describe("the committed record", () => {
	const record = JSON.parse(
		readFileSync(join(root, OFFLINE_RECORD), "utf8"),
	) as OfflineRecord;

	test("has no finding", () => {
		expect(recordFindings(root, record)).toEqual([]);
		const { both, findings } = judge(
			matrixRows(root),
			record,
			RELEASE_CAUSES,
			new Set(Object.keys(RECORD_JUDGES)),
		);
		expect(findings).toEqual([]);
		expect(both.length).toBeGreaterThan(100);
	});

	test("keeps the finding of a row whose record fails, and counts that row once", () => {
		const broken = structuredClone(readMatrixRecords(root));
		broken.shells.candidate.shell.login = false;
		const v = offlineVerdict(root, broken);
		expect(v.findings).toContain(
			"ESS-login-shell-under-zmx: the candidate's persistent pane: login is not true",
		);
		expect(v.recorded).toContain("ESS-login-shell-under-zmx");
		expect(v.both).not.toContain("ESS-login-shell-under-zmx");
		expect(v.noProduct.filter((id) => v.recorded.includes(id))).toEqual([]);
	});

	test("counts a judged row that depends on the VT backend apart from the Phase 3 rows", () => {
		const v = offlineVerdict(root) as ReturnType<typeof offlineVerdict> & {
			vtRecorded?: string[];
		};
		expect(v.vtRecorded).toEqual(["IAC-engine-shell-resources"]);
		expect(v.recorded).not.toContain("IAC-engine-shell-resources");
		expect([...v.recorded, ...(v.vtRecorded ?? [])].sort()).toEqual(
			Object.keys(RECORD_JUDGES).sort(),
		);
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

describe("a tree clone answers git from a throwaway copy of the checkout's git", () => {
	const FIXTURE_ENV: NodeJS.ProcessEnv = {
		...isolatedGitEnv(),
		GIT_AUTHOR_NAME: "Test",
		GIT_AUTHOR_EMAIL: "test@example.com",
		GIT_COMMITTER_NAME: "Test",
		GIT_COMMITTER_EMAIL: "test@example.com",
	};
	const git = (cwd: string, args: string[]) => {
		const r = spawnSync("git", args, {
			cwd,
			encoding: "utf8",
			env: FIXTURE_ENV,
		});
		if (r.status !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr}`);
		return r.stdout.trim();
	};
	/** Everything a write could change in the checkout's git: index, HEAD, refs, config and objects. */
	const snapshot = (repo: string) => {
		const files: string[] = [];
		const walk = (dir: string) => {
			for (const e of readdirSync(dir, { withFileTypes: true })) {
				const full = join(dir, e.name);
				if (e.isDirectory()) walk(full);
				else
					files.push(
						`${full.slice(repo.length)} ${sha256(readFileSync(full))}`,
					);
			}
		};
		walk(join(repo, ".git"));
		return files.sort();
	};

	test("writes in the tree leave the checkout's index, HEAD, refs, config and objects byte-identical", () => {
		const dir = mkdtempSync(join(tmpdir(), "yen-256-git-"));
		try {
			const repo = join(dir, "repo");
			mkdirSync(repo);
			git(repo, ["init", "--quiet", "-b", "main"]);
			writeFileSync(join(repo, "a.txt"), "a\n");
			git(repo, ["add", "a.txt"]);
			git(repo, ["commit", "--quiet", "-m", "one"]);
			git(repo, ["branch", "side"]);
			writeFileSync(join(repo, "b.txt"), "b\n");
			git(repo, ["add", "b.txt"]);
			const head = git(repo, ["rev-parse", "HEAD"]);
			const before = snapshot(repo);

			const tree = join(dir, "tree");
			mkdirSync(tree);
			writeFileSync(join(tree, "a.txt"), "a\n");
			writeFileSync(join(tree, "b.txt"), "b\n");
			writeFileSync(join(tree, ".git"), isolatedGit(repo, join(dir, "git")));
			// The tree sees the checkout's state: its index, its commit and its branches.
			expect(git(tree, ["ls-files"]).split("\n")).toEqual(["a.txt", "b.txt"]);
			expect(git(tree, ["rev-parse", "HEAD"])).toBe(head);
			expect(git(tree, ["rev-parse", "side"])).toBe(head);
			// Each kind of write a test may make, inside the tree.
			writeFileSync(join(tree, "c.txt"), "c\n");
			git(tree, ["add", "c.txt"]);
			git(tree, ["commit", "--quiet", "-m", "two"]);
			git(tree, ["update-ref", "refs/heads/side", "HEAD"]);
			git(tree, ["config", "user.name", "Other"]);
			git(tree, ["checkout", "--quiet", "-b", "new"]);
			git(tree, ["tag", "t"]);

			expect(snapshot(repo)).toEqual(before);
			expect(git(repo, ["rev-parse", "HEAD"])).toBe(head);
			expect(git(repo, ["status", "--short"])).toBe("A  b.txt");
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	});

	test("an index built with its objects in scratch lists the working tree and leaves the checkout's objects untouched", () => {
		const dir = mkdtempSync(join(tmpdir(), "yen-256-git-"));
		try {
			const repo = join(dir, "repo");
			mkdirSync(repo);
			git(repo, ["init", "--quiet", "-b", "main"]);
			writeFileSync(join(repo, "a.txt"), "a\n");
			writeFileSync(join(repo, "gone.txt"), "gone\n");
			git(repo, ["add", "a.txt", "gone.txt"]);
			git(repo, ["commit", "--quiet", "-m", "one"]);
			git(repo, ["repack", "-adq"]);
			// Taken before the scratch index exists: loose objects, packs and all.
			const before = snapshot(repo);
			rmSync(join(repo, "gone.txt"));
			writeFileSync(join(repo, "new.txt"), "only in the working tree\n");

			const scratch = join(dir, "scratch");
			const env = scratchIndex(repo, scratch);
			expect(snapshot(repo)).toEqual(before);
			const listed = spawnSync("git", ["ls-files"], {
				cwd: repo,
				encoding: "utf8",
				env: { ...FIXTURE_ENV, ...env },
			});
			expect(listed.stdout.trim().split("\n")).toEqual(["a.txt", "new.txt"]);

			const tree = join(dir, "tree");
			mkdirSync(tree);
			writeFileSync(join(tree, "a.txt"), "a\n");
			writeFileSync(join(tree, "new.txt"), "only in the working tree\n");
			writeFileSync(
				join(tree, ".git"),
				isolatedGit(repo, join(dir, "git"), { ...process.env, ...env }),
			);
			// The tree reads the blob that only the scratch object folder holds.
			expect(git(tree, ["cat-file", "-p", ":new.txt"])).toBe(
				"only in the working tree",
			);
			// The working tree's changes are staged against the commit, and none is left unstaged.
			expect(git(tree, ["status", "--short"])).toBe("D  gone.txt\nA  new.txt");
			git(tree, ["commit", "--quiet", "-m", "two"]);
			expect(snapshot(repo)).toEqual(before);
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	});

	test("a scratch index folder that exists already is refused", () => {
		const dir = mkdtempSync(join(tmpdir(), "yen-256-git-"));
		try {
			const repo = join(dir, "repo");
			mkdirSync(repo);
			git(repo, ["init", "--quiet", "-b", "main"]);
			mkdirSync(join(dir, "scratch"));
			expect(() => scratchIndex(repo, join(dir, "scratch"))).toThrow("exists");
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	});

	test("a store that exists already is refused", () => {
		const dir = mkdtempSync(join(tmpdir(), "yen-256-git-"));
		try {
			const repo = join(dir, "repo");
			mkdirSync(repo);
			git(repo, ["init", "--quiet", "-b", "main"]);
			writeFileSync(join(repo, "a.txt"), "a\n");
			git(repo, ["add", "a.txt"]);
			git(repo, ["commit", "--quiet", "-m", "one"]);
			mkdirSync(join(dir, "git"));
			expect(() => isolatedGit(repo, join(dir, "git"))).toThrow("exists");
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	});
});

describe("the causes of the CLI cases that fail on 1.313 by design", () => {
	// Measured: tests/47, 51 and 258 run in the matrix's release tree, whose
	// yen-cli files equal the reference replay's, fail exactly these cases and
	// pass every case in the candidate's tree.
	const MEASURED: Record<string, string[]> = {
		"tests/47-update-signature-gate.test.ts": [
			"yen update keeps its trusted version in the folder of its own bundle > a copy's CLI writes update-seen-version under the copy's identifier, not com.yenchat.yen",
		],
		"tests/51-cli-alias-parity.test.ts": [
			"CLI alias parity guards > web command exposes the native browser command contract",
			"CLI alias parity guards > web command keeps schema-one fallback and explicit target override",
		],
		"tests/258-cli-command-contracts.test.ts": [
			"yen config > a copy's reset and guidance use its own bundle's folder, never the release folder or YEN_CONFIG_PATH",
			"yen config > an identifier that is not a plain bundle identifier names the release folder",
		],
	};

	test("each measured case has its cause, and each cause of these files names a measured case", () => {
		for (const [file, failed] of Object.entries(MEASURED))
			expect(
				fileVerdict(
					file,
					fileRun({ release: side({ failed }) }),
					RELEASE_CAUSES,
				).findings,
			).toEqual([]);
	});

	test("each cause names the 1.313 file whose behavior it states", () => {
		for (const c of RELEASE_CAUSES.filter((x) => x.file in MEASURED))
			expect([c.test, /1\.313's yen-cli\/[\w./-]+/.test(c.cause)]).toEqual([
				c.test,
				true,
			]);
	});
});
