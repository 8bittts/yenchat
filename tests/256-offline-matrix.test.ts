import { describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import {
	existsSync,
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
	RECORD_JUDGES,
	readMatrixRecords,
} from "../scripts/rebuild/lib/matrix-records";
import type { MatrixRow } from "../scripts/rebuild/lib/matrix-rows";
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
	PRODUCT_ROOTS,
	type SideRun,
	scratchIndex,
	strangers,
} from "../scripts/rebuild/lib/offline-matrix";

// The offline tests of the matrix rows ran on the candidate's files
// (_docs/16-rebuild.md → Offline rows). The record counts a row only when its
// test file passed on the candidate's files, and did not pass without any
// product file.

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
	sha256: "0",
	...over,
});

describe("a test file on the candidate", () => {
	test("counts when it passes and needs the product files", () => {
		expect(fileVerdict(FILE, fileRun())).toEqual({
			file: FILE,
			findings: [],
			state: "candidate",
		});
		const broken = fileRun({ none: side({ broken: true, passed: 0 }) });
		expect(fileVerdict(FILE, broken).state).toBe("candidate");
	});

	test("does not count when it passes with no product file", () => {
		expect(fileVerdict(FILE, fileRun({ none: side() })).state).toBe(
			"no-product",
		);
	});

	test("fails on a failed, skipped or missing test of the candidate", () => {
		const of = (run: Partial<SideRun>) =>
			fileVerdict(FILE, fileRun({ candidate: side(run) })).findings;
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
});

describe("the rows and the runs", () => {
	const record = (files: Record<string, FileRun>): OfflineRecord => ({
		candidate_commit: "c",
		files,
		host_inputs: "h",
		product: { files: 1, sha256: "0" },
	});

	test("a file with no run and a run for no row fail", () => {
		const rows = new Map([[FILE, ["R-1", "R-2"]]]);
		expect(judge(rows, record({ [FILE]: fileRun() }), new Set())).toEqual({
			onCandidate: ["R-1", "R-2"],
			findings: [],
			noProduct: [],
		});
		expect(
			judge(rows, record({ "tests/2.test.ts": fileRun() }), new Set()).findings,
		).toEqual([`${FILE}: no run`, "tests/2.test.ts: a run for no matrix row"]);
	});

	test("count a row a record judges by the record alone, and keep every finding of its file", () => {
		const rows = new Map([[FILE, ["R-1", "R-2"]]]);
		const judged = new Set(["R-1"]);
		expect(judge(rows, record({ [FILE]: fileRun() }), judged)).toEqual({
			onCandidate: ["R-2"],
			findings: [],
			noProduct: [],
		});
		const noProduct = fileRun({ none: side() });
		expect(
			judge(rows, record({ [FILE]: noProduct }), judged).noProduct,
		).toEqual(["R-2"]);
		const failed = fileRun({ candidate: side({ failed: ["t"] }) });
		const v = judge(rows, record({ [FILE]: failed }), judged);
		expect(v.onCandidate).toEqual([]);
		expect(v.findings).toEqual([`${FILE}: fails on the candidate: t`]);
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
	test("each matrix row names a test file of this tree", () => {
		const files = [...matrixRows(root).keys()];
		expect(files).not.toEqual([]);
		expect(files.filter((f) => !existsSync(join(root, f)))).toEqual([]);
	});

	test("a product file whose digest the bundle lacks is named", () => {
		const tree = new Map([
			["yen-cli/a", "1"],
			["yen-cli/b", "2"],
		]);
		expect(strangers(tree, new Set(["1"]))).toEqual(["yen-cli/b"]);
		expect(isProduct("yen-cli/bin/yen")).toBe(true);
		expect(isProduct("yen-cli/00-core-readme.md")).toBe(false);
		// 02-cli-resources.sh removes the build-only file from the bundle.
		expect(isProduct("yen-cli/lib/macos-version.sh")).toBe(false);
		expect(isProduct("scripts/05-detect-failures.sh")).toBe(false);
		expect(isCompiled("yen-svgthumb/main.swift")).toBe(true);
		expect(isCompiled("yen-cli/bin/yen")).toBe(false);
	});

	test("every product file of this tree is in the candidate's bundle", () => {
		const product = currentProduct(root);
		// The files are read by git; each root that ships must give some.
		for (const r of PRODUCT_ROOTS)
			expect(
				[...product.keys()].filter((p) => p === r || p.startsWith(`${r}/`)),
				r,
			).not.toEqual([]);
		expect(strangers(product, bundleDigests(root))).toEqual([]);
	});
});

describe("a side's test run", () => {
	test("keeps its own report, so a failure's text outlives the later sides", async () => {
		const work = mkdtempSync(join(tmpdir(), "yen-256-sides-"));
		try {
			const file = "tests/t.test.ts";
			for (const [name, want] of [
				["candidate", "side-other"],
				["none", "side-none"],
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
				(await runSide(join(work, "none"), [file])).get(file)?.failed,
			).toEqual([]);
			expect(
				readdirSync(work)
					.filter((f) => f.endsWith(".xml"))
					.sort(),
			).toEqual(["report-candidate.xml", "report-none.xml"]);
			expect(
				readFileSync(join(work, "report-candidate.xml"), "utf8"),
			).toContain("side-other");
			expect(readFileSync(join(work, "report-none.xml"), "utf8")).not.toContain(
				"<failure",
			);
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
		const rows = matrixRows(root);
		const judged = Object.keys(RECORD_JUDGES);
		const { onCandidate, noProduct, findings } = judge(
			rows,
			record,
			new Set(judged),
		);
		expect(findings).toEqual([]);
		// Each row is counted once: by its own run, or by the record that judges it.
		const ids = [...rows.values()].flat();
		expect([...onCandidate, ...noProduct].sort()).toEqual(
			ids.filter((id) => !judged.includes(id)).sort(),
		);
		expect(onCandidate).not.toEqual([]);
	});

	test("keeps the finding of a row whose record fails, and counts that row once", () => {
		const broken = structuredClone(readMatrixRecords(root));
		broken.shell.shell.login = false;
		const v = offlineVerdict(root, broken);
		expect(v.findings).toContain(
			"ESS-login-shell-under-zmx: the candidate's persistent pane: login is not true",
		);
		expect(v.recorded).toContain("ESS-login-shell-under-zmx");
		expect(v.onCandidate).not.toContain("ESS-login-shell-under-zmx");
		expect(v.noProduct.filter((id) => v.recorded.includes(id))).toEqual([]);
	});

	test("counts a judged row that depends on the VT backend apart", () => {
		const v = offlineVerdict(root);
		expect(v.vtRecorded).toEqual(["IAC-engine-shell-resources"]);
		expect(v.recorded).not.toContain("IAC-engine-shell-resources");
		expect([...v.recorded, ...v.vtRecorded].sort()).toEqual(
			Object.keys(RECORD_JUDGES).sort(),
		);
	});

	test("is refused after a change of a product file, a test file or a build", () => {
		const [file, run] = Object.entries(record.files)[0] as [string, FileRun];
		const digest = productDigest(new Map([["yen-cli/bin/yen", "1"]]));
		const changed: OfflineRecord = {
			...record,
			candidate_commit: "other",
			files: { ...record.files, [file]: { ...run, sha256: "0" } },
			host_inputs: "other",
			product: digest,
		};
		expect(recordFindings(root, changed)).toEqual([
			"the tree's product files are not the ones that ran",
			"the tree's sources are not the ones that ran",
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
