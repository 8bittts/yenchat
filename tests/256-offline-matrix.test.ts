import { afterAll, beforeAll, describe, expect, test } from "bun:test";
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
	type Every,
	type FileRun,
	fileVerdict,
	type HostLoad,
	hostLoadFindings,
	isCompiled,
	isolatedGit,
	isolatedGitEnv,
	isProduct,
	judge,
	junitRuns,
	LOAD_INTERVAL_MS,
	LOAD_LIMIT,
	loadBoundRun,
	OFFLINE_RECORD,
	type OfflineRecord,
	offlineRows,
	PRODUCT_ROOTS,
	type SideRun,
	strangers,
} from "../scripts/rebuild/lib/offline-matrix";
import { recordTree } from "../scripts/rebuild/lib/record-tree";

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
	let tree: ReturnType<typeof recordTree>;
	beforeAll(() => {
		tree = recordTree(root, [OFFLINE_RECORD]);
	}, 30_000);
	afterAll(() => tree?.[Symbol.dispose]());

	test("has no finding", () => {
		expect(recordFindings(tree.root, record)).toEqual([]);
		const rows = matrixRows(tree.root);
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
		const broken = structuredClone(readMatrixRecords(tree.root));
		broken.machos = [];
		const v = offlineVerdict(tree.root, broken);
		expect(v.findings).toContain(
			"IAC-bundle-arm64-only: no code of the candidate was read",
		);
		expect(v.recorded).toContain("IAC-bundle-arm64-only");
		expect(v.onCandidate).not.toContain("IAC-bundle-arm64-only");
		expect(v.noProduct.filter((id) => v.recorded.includes(id))).toEqual([]);
	});

	test("counts a judged row that depends on the VT backend apart", () => {
		const v = offlineVerdict(tree.root);
		expect(v.vtRecorded).toEqual(["IAC-engine-shell-resources"]);
		expect(v.recorded).not.toContain("IAC-engine-shell-resources");
		expect([...v.recorded, ...v.vtRecorded].sort()).toEqual(
			Object.keys(RECORD_JUDGES).sort(),
		);
	});

	test("a rule that keeps an engine row out of the offline tests names a row", () => {
		const path = join(tree.root, "rebuild/rows/entry-identity.jsonl");
		const rows = readFileSync(path, "utf8");
		try {
			writeFileSync(path, rows.replace('"id":"EID-da1"', '"id":"EID-renamed"'));
			expect(offlineVerdict(tree.root).findings).toContain(
				"VT rule for entry-identity: EID-da1 names no row",
			);
		} finally {
			writeFileSync(path, rows);
		}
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
		expect(recordFindings(tree.root, changed)).toEqual([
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

describe("the host load of a matrix run", () => {
	// A matrix run on a loaded host fails tests on time limits, so the run
	// samples the 1 minute load average from its start to its end and writes no
	// record when a sample passes the limit (_docs/16-rebuild.md → Offline rows
	// on both builds). The reader and the clock are fakes: no test needs a real load.

	const root = join(import.meta.dir, "..");

	/** A reader that returns the given loads in order, and a clock whose ticks the test fires. */
	function fakeHost(loads: (number | Error)[]) {
		let next = 0;
		const ticks: (() => void)[] = [];
		let stopped = 0;
		const read = (): number => {
			const v = loads[Math.min(next++, loads.length - 1)] as number | Error;
			if (v instanceof Error) throw v;
			return v;
		};
		const every: Every = (ms, fn) => {
			expect(ms).toBe(LOAD_INTERVAL_MS);
			ticks.push(fn);
			return () => {
				stopped++;
			};
		};
		const tick = () => {
			for (const fn of ticks) fn();
		};
		return { every, read, stopped: () => stopped, tick };
	}

	const record = (): OfflineRecord =>
		JSON.parse(
			readFileSync(join(root, OFFLINE_RECORD), "utf8"),
		) as OfflineRecord;

	const calmLoad = (over: Partial<HostLoad> = {}): HostLoad => ({
		end: 4,
		interval_seconds: LOAD_INTERVAL_MS / 1000,
		limit: LOAD_LIMIT,
		peak: 12,
		samples: 4,
		start: 3,
		...over,
	});

	describe("a matrix run under the load limit", () => {
		test("the limit is a 1 minute load average of 60", () => {
			expect(LOAD_LIMIT).toBe(60);
		});

		test("records the start, peak and end load and the sample count with the rows", async () => {
			const host = fakeHost([3, 12, 7, 4]);
			const written: unknown[] = [];
			const load = await loadBoundRun({
				every: host.every,
				read: host.read,
				run: async (calm) => {
					host.tick();
					calm();
					host.tick();
					calm();
					return "rows";
				},
				write: (rows, l) => written.push([rows, l]),
			});
			expect(load).toEqual(calmLoad());
			expect(written).toEqual([["rows", calmLoad()]]);
			expect(host.stopped()).toBe(1);
		});

		test("a load equal to the limit still counts as calm", async () => {
			const host = fakeHost([60, 60]);
			let wrote = 0;
			const load = await loadBoundRun({
				every: host.every,
				read: host.read,
				run: async () => "rows",
				write: () => wrote++,
			});
			expect([load.peak, load.samples, wrote]).toEqual([60, 2, 1]);
		});
	});

	describe("a matrix run that the load voids writes nothing", () => {
		test("a sample above the limit stops the run at the next side and names the peak and the limit", async () => {
			const host = fakeHost([5, 61.5, 9]);
			let wrote = 0;
			let sides = 0;
			const run = loadBoundRun({
				every: host.every,
				read: host.read,
				run: async (calm) => {
					for (let i = 0; i < 3; i++) {
						if (i === 1) host.tick();
						calm();
						sides++;
					}
					return "rows";
				},
				write: () => wrote++,
			});
			await expect(run).rejects.toThrow(
				"VOID|offline-matrix|peak=61.5 limit=60: the host load voids the run; no record written",
			);
			expect([sides, wrote, host.stopped()]).toEqual([1, 0, 1]);
		});

		test("a start above the limit runs no test", async () => {
			const host = fakeHost([75]);
			let ran = 0;
			let wrote = 0;
			await expect(
				loadBoundRun({
					every: host.every,
					read: host.read,
					run: async () => {
						ran++;
						return "rows";
					},
					write: () => wrote++,
				}),
			).rejects.toThrow("VOID|offline-matrix|peak=75 limit=60");
			expect([ran, wrote]).toEqual([0, 0]);
		});

		test("a peak at the end sample still voids the run", async () => {
			const host = fakeHost([5, 80]);
			let wrote = 0;
			await expect(
				loadBoundRun({
					every: host.every,
					read: host.read,
					run: async () => "rows",
					write: () => wrote++,
				}),
			).rejects.toThrow("VOID|offline-matrix|peak=80 limit=60");
			expect(wrote).toBe(0);
		});
	});

	describe("a load that cannot be read fails closed", () => {
		for (const [name, bad] of [
			["a reader error", new Error("no load")],
			["a value that is not a number", Number.NaN],
			["a negative value", -1],
		] as const)
			test(`on ${name}, mid-run`, async () => {
				const host = fakeHost([4, bad, 4]);
				let wrote = 0;
				await expect(
					loadBoundRun({
						every: host.every,
						read: host.read,
						run: async (calm) => {
							host.tick();
							calm();
							return "rows";
						},
						write: () => wrote++,
					}),
				).rejects.toThrow(
					"FAIL|offline-matrix|the host load cannot be read; no record written",
				);
				expect(wrote).toBe(0);
			});

		test("at the start, before any test runs", async () => {
			const host = fakeHost([new Error("no load")]);
			let ran = 0;
			await expect(
				loadBoundRun({
					every: host.every,
					read: host.read,
					run: async () => {
						ran++;
						return "rows";
					},
					write: () => undefined,
				}),
			).rejects.toThrow("FAIL|offline-matrix|the host load cannot be read");
			expect(ran).toBe(0);
		});
	});

	describe("the check of a record's host load", () => {
		test("passes a record under the limit", () => {
			expect(hostLoadFindings(calmLoad())).toEqual([]);
		});

		test("refuses a record with no host load", () => {
			const { host_load: _, ...bare } = { ...record(), host_load: calmLoad() };
			expect(hostLoadFindings(undefined)).toEqual([
				"the record states no host load",
			]);
			expect(recordFindings(root, bare as OfflineRecord)).toContain(
				"the record states no host load",
			);
		});

		test("refuses a record whose peak is above the limit", () => {
			expect(hostLoadFindings(calmLoad({ peak: 61 }))).toEqual([
				"the host load reached 61, above the limit of 60",
			]);
			expect(
				recordFindings(root, {
					...record(),
					host_load: calmLoad({ peak: 108 }),
				}),
			).toContain("the host load reached 108, above the limit of 60");
		});

		test("refuses a record that states another limit or an incomplete load", () => {
			expect(hostLoadFindings(calmLoad({ limit: 100 }))).toEqual([
				"the record states a load limit of 100, not 60",
			]);
			for (const bad of [
				calmLoad({ samples: 1 }),
				calmLoad({ start: 13 }),
				calmLoad({ end: Number.NaN }),
				{ ...calmLoad(), peak: undefined },
			])
				expect(hostLoadFindings(bad)).toEqual([
					"the record's host load is not a whole sample set",
				]);
		});
	});
});
