// Run the offline tests of the matrix rows on the files of both builds
// (`_docs/16-rebuild.md` → Offline rows on both builds).
//
//   bun scripts/rebuild/100-offline-matrix.ts --run --work <empty scratch dir>
//   bun scripts/rebuild/100-offline-matrix.ts [--check]
//
// `--run` makes three trees in the work folder, each a clone of the tracked
// files: one with the candidate's product files, one with 1.313's from the
// release's app commit, and one with none. It refuses a tree that holds a
// product file whose digest the build's bundle manifest lacks, runs each test
// file in each tree, and writes rebuild/tracked/offline-matrix.json. It
// launches no app and executes no file inside a bundle. It samples the 1
// minute load average at its start, every 30 seconds and at its end, and
// writes no record when a sample is above LOAD_LIMIT or cannot be read.
// Without `--run` it judges the record offline: a product file, a manifest or
// a test file that changed since the run, and a host load that the record
// does not state or that passed the limit, are findings. Without `--check` it
// first writes the status of each row that `lib/matrix-records.ts` judges
// from the committed records (`RECORD_ROWS`); `--check` fails when a
// committed row differs from what its judge gives.
// Prints RAN|offline-matrix|files=<n> rows=<n> both=<n> no_product=<n> recorded=<n> recorded_vt=<n> release_causes=<n> findings=0.

import { spawn, spawnSync } from "node:child_process";
import {
	constants,
	copyFileSync,
	existsSync,
	lstatSync,
	mkdirSync,
	readdirSync,
	readFileSync,
	readlinkSync,
	rmSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { basename, dirname, join } from "node:path";
import { canonicalJson, sha256 } from "../lib/rebuild-data";
import { isRetiredRow } from "../lib/rebuild-decisions";
import { writeChecked } from "./lib/checked-write";
import { setRows, writeOrCheck } from "./lib/exit-data";
import { argValue, checkWorkDir, git, REPO_ROOT } from "./lib/host";
import { MATRIX_SETS, type MatrixRow, vtReason } from "./lib/host-exit";
import { hostInputs } from "./lib/host-inputs";
import {
	type MatrixRecords,
	RECORD_JUDGES,
	readMatrixRecords,
	recordFindingsOf,
	recordRowFindings,
	recordRowWrites,
} from "./lib/matrix-records";
import {
	type FileRun,
	hostLoadFindings,
	isCompiled,
	isolatedGit,
	isolatedGitEnv,
	isProduct,
	judge,
	junitRuns,
	loadBoundRun,
	OFFLINE_RECORD,
	type OfflineRecord,
	offlineRows,
	readLoad,
	realEvery,
	SIDES,
	type Side,
	type SideRun,
	strangers,
} from "./lib/offline-matrix";
import { RELEASE_CAUSES } from "./lib/offline-matrix-causes";

const ROOT_RECORD = "rebuild/build/candidate/root.json";
const RELEASE_FILES = "rebuild/captures/reference-artifact-files.jsonl";
const VENDOR = "yen-terminal/customizations/vendor";
const MIRROR = "yen-terminal/ghostty";

const json = <T>(root: string, path: string): T =>
	JSON.parse(readFileSync(join(root, path), "utf8")) as T;

export const releaseCommit = (root: string): string =>
	json<{ app: { commit: string } }>(root, "rebuild/reference.json").app.commit;

export function matrixRows(root: string): Map<string, string[]> {
	return offlineRows(
		new Map(
			MATRIX_SETS.map((s) => [
				s,
				setRows(root, s).filter(
					(r) => !isRetiredRow(r),
				) as unknown as MatrixRow[],
			]),
		),
	);
}

/** The digests a build's bundle manifest holds. */
export function bundleDigests(
	root: string,
	side: "candidate" | "release",
): Set<string> {
	const entries: { sha256?: string }[] =
		side === "candidate"
			? json<{ bundle_manifest: { sha256?: string }[] }>(root, ROOT_RECORD)
					.bundle_manifest
			: readFileSync(join(root, RELEASE_FILES), "utf8")
					.trim()
					.split("\n")
					.map((l) => JSON.parse(l));
	return new Set(entries.flatMap((e) => (e.sha256 ? [e.sha256] : [])));
}

const tracked = (root: string): string[] =>
	git(["ls-files", "-z"], root).split("\0").filter(Boolean);

function bytesAt(root: string, commit: string, path: string): Buffer {
	const r = spawnSync("git", ["show", `${commit}:${path}`], {
		cwd: root,
		maxBuffer: 64 * 1024 * 1024,
	});
	if (r.status !== 0) throw new Error(`${path}: not in ${commit}`);
	return r.stdout;
}

/** The product files of this tree, with their digests. */
export function currentProduct(root: string): Map<string, string> {
	return new Map(
		tracked(root)
			.filter(isProduct)
			.map((p) => [p, sha256(readFileSync(join(root, p)))]),
	);
}

const ofProduct = (path: string): boolean =>
	isProduct(path) || isCompiled(path);

/** The product files and compiled sources of 1.313's app commit, with their bytes. */
function releaseProduct(root: string, commit: string): Map<string, Buffer> {
	return new Map(
		git(["ls-tree", "-r", "--name-only", "-z", commit], root)
			.split("\0")
			.filter((p) => p && ofProduct(p))
			.map((p) => [p, bytesAt(root, commit, p)]),
	);
}

export const productDigest = (
	files: Map<string, string>,
): { files: number; sha256: string } => ({
	files: files.size,
	sha256: sha256(
		[...files]
			.sort(([a], [b]) => (a < b ? -1 : 1))
			.map(([p, d]) => `${d}  ${p}\n`)
			.join(""),
	),
});

/** Every finding of a record against this tree: its product files, the manifests and the test files. */
export function recordFindings(root: string, record: OfflineRecord): string[] {
	const out: string[] = [...hostLoadFindings(record.host_load)];
	const now = currentProduct(root);
	if (
		canonicalJson(productDigest(now)) !==
		canonicalJson(record.product.candidate)
	)
		out.push("the tree's product files are not the ones that ran");
	for (const p of strangers(now, bundleDigests(root, "candidate")))
		out.push(`${p}: not a file of the candidate's bundle`);
	if (record.host_inputs !== hostInputs(root).sha256)
		out.push("the tree's sources are not the ones that ran");
	if (record.release_commit !== releaseCommit(root))
		out.push("the release files are of another commit");
	if (
		record.candidate_commit !==
		json<{ commit: string }>(root, ROOT_RECORD).commit
	)
		out.push("the candidate is another build");
	for (const [file, run] of Object.entries(record.files))
		if (
			!existsSync(join(root, file)) ||
			sha256(readFileSync(join(root, file))) !== run.sha256
		)
			out.push(`${file}: changed after the run`);
	return out;
}

/** The IDs of the matrix rows that depend on the VT backend (`VT_RULES`). */
function vtDependent(root: string): Set<string> {
	return new Set(
		MATRIX_SETS.flatMap((s) =>
			(setRows(root, s) as unknown as MatrixRow[])
				.filter((row) => vtReason(s, row))
				.map((row) => row.id),
		),
	);
}

/**
 * What the committed records say about this tree: the rows whose test ran,
 * and the rows a record of each build answers. A judged row that depends on
 * the VT backend is counted apart (`vtRecorded`), because the Phase 3 count
 * holds only the rows that do not.
 */
export function offlineVerdict(
	root: string,
	records: MatrixRecords = readMatrixRecords(root),
): ReturnType<typeof judge> & { recorded: string[]; vtRecorded: string[] } {
	const rec = json<OfflineRecord>(root, OFFLINE_RECORD);
	const judged = Object.keys(RECORD_JUDGES).sort();
	const vt = vtDependent(root);
	const v = judge(matrixRows(root), rec, RELEASE_CAUSES, new Set(judged));
	return {
		...v,
		findings: [
			...recordFindings(root, rec),
			...v.findings,
			...recordFindingsOf(records),
			...recordRowFindings(root, records),
		],
		recorded: judged.filter((id) => !vt.has(id)),
		vtRecorded: judged.filter((id) => vt.has(id)),
	};
}

// ------------------------------------------------------------------- the run

function clone(from: string, to: string): void {
	mkdirSync(dirname(to), { recursive: true });
	if (lstatSync(from).isSymbolicLink()) symlinkSync(readlinkSync(from), to);
	else copyFileSync(from, to, constants.COPYFILE_FICLONE);
}

function cloneFolder(from: string, to: string): void {
	for (const e of readdirSync(from, { withFileTypes: true })) {
		if (e.isDirectory()) cloneFolder(join(from, e.name), join(to, e.name));
		else clone(join(from, e.name), join(to, e.name));
	}
}

/** A clone of the tracked files with one side's product files; the tests read the mirror and the packages through links. */
function makeTree(
	root: string,
	dir: string,
	side: Side,
	release: Map<string, Buffer>,
): void {
	for (const p of tracked(root))
		if (side === "candidate" || !ofProduct(p))
			clone(join(root, p), join(dir, p));
	if (side === "release")
		for (const [p, bytes] of release) {
			const mode = /^100755/.test(
				git(["ls-tree", releaseCommit(root), "--", p], root),
			)
				? 0o755
				: 0o644;
			mkdirSync(dirname(join(dir, p)), { recursive: true });
			writeFileSync(join(dir, p), bytes, { mode });
		}
	if (side !== "none") cloneFolder(join(root, VENDOR), join(dir, VENDOR));
	symlinkSync(join(root, MIRROR), join(dir, MIRROR));
	symlinkSync(join(root, "node_modules"), join(dir, "node_modules"));
	// The tests ask git about the tree; a throwaway copy of the checkout's git answers, so no write reaches the checkout.
	writeFileSync(
		join(dir, ".git"),
		isolatedGit(root, join(dir, "..", `${basename(dir)}.git`)),
	);
}

const BROKEN: SideRun = { passed: 0, failed: [], skipped: [], broken: true };

/**
 * Every test file in one tree, in parallel as `bun run test` runs them; a file with no test in the report did not load.
 * Each side writes its own report beside the trees, so the text of a failure stays after the later sides run.
 */
export async function runSide(
	dir: string,
	files: string[],
): Promise<Map<string, SideRun>> {
	const report = join(dir, "..", `report-${basename(dir)}.xml`);
	rmSync(report, { force: true });
	// Asynchronous, so the load sampler's timer runs while the tests do.
	const r = await new Promise<{ status: number | null }>((done, fail) => {
		const child = spawn(
			process.execPath,
			[
				"test",
				"--parallel=8",
				"--reporter=junit",
				`--reporter-outfile=${report}`,
				...files.map((f) => `./${f}`),
			],
			{
				cwd: dir,
				env: {
					...isolatedGitEnv(),
					GIT_OPTIONAL_LOCKS: "0",
					NODE_ENV: "test",
				},
				stdio: "ignore",
				timeout: 1_200_000,
			},
		);
		child.on("error", fail);
		child.on("close", (status, signal) =>
			signal
				? fail(new Error(`the test run ended on ${signal}`))
				: done({ status }),
		);
	});
	if (!existsSync(report)) throw new Error("the test run wrote no report");
	const runs = junitRuns(readFileSync(report, "utf8"));
	const out = new Map(files.map((f) => [f, runs.get(f) ?? BROKEN]));
	const bad = [...out.values()].some((x) => x.broken || x.failed.length > 0);
	if ((r.status !== 0) !== bad)
		throw new Error(`the test run ended ${r.status}, and its report disagrees`);
	return out;
}

async function record(
	root: string,
	work: string,
	calm: () => void,
): Promise<OfflineRecord> {
	const commit = releaseCommit(root);
	const release = releaseProduct(root, commit);
	const digests = {
		candidate: currentProduct(root),
		release: new Map(
			[...release].flatMap(([p, b]): [string, string][] =>
				isProduct(p) ? [[p, sha256(b)]] : [],
			),
		),
	};
	for (const side of ["candidate", "release"] as const) {
		const odd = strangers(digests[side], bundleDigests(root, side));
		if (odd.length > 0)
			throw new Error(`${side}: not files of its bundle: ${odd.join(", ")}`);
	}
	const files = [...matrixRows(root).keys()];
	const sides = new Map<Side, Map<string, SideRun>>();
	for (const side of SIDES) {
		const dir = join(work, side);
		mkdirSync(dir);
		makeTree(root, dir, side, release);
		sides.set(side, await runSide(dir, files));
		console.log(`RAN|offline-matrix|side=${side} files=${files.length}`);
		calm();
	}
	const of = (side: Side, file: string) =>
		sides.get(side)?.get(file) as SideRun;
	return {
		candidate_commit: json<{ commit: string }>(root, ROOT_RECORD).commit,
		files: Object.fromEntries(
			files.map((f): [string, FileRun] => [
				f,
				{
					candidate: of("candidate", f),
					none: of("none", f),
					release: of("release", f),
					sha256: sha256(readFileSync(join(root, f))),
				},
			]),
		),
		host_inputs: hostInputs(root).sha256,
		product: {
			candidate: productDigest(digests.candidate),
			release: productDigest(digests.release),
		},
		release_commit: commit,
	};
}

async function main(): Promise<void> {
	if (process.argv.includes("--run")) {
		const work = checkWorkDir(argValue("--work"));
		if (readdirSync(work).length > 0) throw new Error("--work is not empty");
		// tests/165 requires that a listing does not name its session "scratch".
		if (work.includes("scratch"))
			throw new Error('--work must not hold the word "scratch"');
		try {
			const load = await loadBoundRun({
				every: realEvery,
				read: readLoad,
				run: (calm) => record(REPO_ROOT, work, calm),
				write: (rec, host_load) =>
					writeChecked(
						OFFLINE_RECORD,
						canonicalJson({ ...rec, evidence: "executed", host_load }),
					),
			});
			console.log(
				`RAN|offline-matrix|load start=${load.start} peak=${load.peak} end=${load.end} samples=${load.samples} limit=${load.limit}`,
			);
		} catch (e) {
			console.error((e as Error).message);
			process.exit(1);
		}
	}
	if (!process.argv.includes("--check"))
		writeOrCheck(
			REPO_ROOT,
			recordRowWrites(REPO_ROOT, readMatrixRecords(REPO_ROOT)),
			false,
		);
	const rows = matrixRows(REPO_ROOT);
	const { findings, ...verdict } = offlineVerdict(REPO_ROOT);
	for (const f of findings) console.error(`FAIL|offline-matrix|${f}`);
	const total = [...rows.values()].flat().length;
	console.log(
		`${findings.length === 0 ? "RAN" : "FAIL"}|offline-matrix|files=${rows.size} rows=${total} both=${verdict.both.length} no_product=${verdict.noProduct.length} recorded=${verdict.recorded.length} recorded_vt=${verdict.vtRecorded.length} release_causes=${RELEASE_CAUSES.length} findings=${findings.length}`,
	);
	if (findings.length > 0) process.exit(1);
}

if (import.meta.main) await main();
