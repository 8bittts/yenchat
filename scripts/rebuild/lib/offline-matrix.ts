// The matrix rows whose check is an offline test, run on the files of both
// builds (`_docs/16-rebuild.md` → Offline rows on both builds). The tests run
// the CLI, the shell integration, the file browser config and the bundled
// tools from a source tree; a tree whose product files have the digests of a
// bundle's files runs that bundle's bytes. A test that compiles a source, or
// reads one, takes the source each build was made of. Each test file runs in
// three trees: the candidate's files, 1.313's files, and no product file. A test
// file that passes with no product file says nothing about a build.

import { spawnSync } from "node:child_process";
import { appendFileSync, copyFileSync, existsSync, mkdirSync } from "node:fs";
import { loadavg } from "node:os";
import { join, resolve } from "node:path";
import { coverage, type MatrixRow, vtReason } from "./host-exit";

/** The environment without the variables that point git at another repository or index. */
export function isolatedGitEnv(): NodeJS.ProcessEnv {
	const env = { ...process.env };
	for (const name of [
		"GIT_ALTERNATE_OBJECT_DIRECTORIES",
		"GIT_DIR",
		"GIT_INDEX_FILE",
		"GIT_OBJECT_DIRECTORY",
		"GIT_WORK_TREE",
	])
		delete env[name];
	return env;
}

/**
 * An index of the checkout's working tree, for a run on uncommitted files,
 * made in `dir` and never in the checkout's git: the index file and every
 * object `git add` writes go to `dir`, and the checkout's objects are read
 * through an alternate. Returns the environment that names them; pass it to
 * the run, whose `isolatedGit` gives each tree the same objects.
 */
export function scratchIndex(
	root: string,
	dir: string,
): Record<string, string> {
	if (existsSync(dir)) throw new Error(`${dir} exists`);
	mkdirSync(join(dir, "objects"), { recursive: true });
	const base = isolatedGitEnv();
	const path = (name: string) => {
		const r = spawnSync("git", ["rev-parse", "--git-path", name], {
			cwd: root,
			encoding: "utf8",
			env: base,
		});
		if (r.status !== 0) throw new Error(`git rev-parse: ${r.stderr}`);
		return resolve(root, r.stdout.trim());
	};
	const env = {
		GIT_INDEX_FILE: join(dir, "index"),
		GIT_OBJECT_DIRECTORY: join(dir, "objects"),
		GIT_ALTERNATE_OBJECT_DIRECTORIES: path("objects"),
	};
	const index = path("index");
	if (existsSync(index)) copyFileSync(index, env.GIT_INDEX_FILE);
	const r = spawnSync("git", ["add", "-A"], {
		cwd: root,
		encoding: "utf8",
		env: { ...base, ...env, GIT_OPTIONAL_LOCKS: "0" },
	});
	if (r.status !== 0) throw new Error(`git add -A: ${r.stderr}`);
	return env;
}

/**
 * A throwaway git for a tree clone, made at `store`, and the `.git` file that
 * points the tree at it. It is a `--mirror --shared` clone of the checkout at
 * `root` (the same branches; objects read through alternates), with HEAD
 * detached at the checkout's commit and a copy of the index the tree's files
 * were listed from. A caller's GIT_INDEX_FILE names that index, and a
 * caller's GIT_OBJECT_DIRECTORY (`scratchIndex`) becomes a second alternate,
 * so the tree can read the objects that index names. A test that writes to
 * git in the tree changes only the store, never the checkout's index, HEAD,
 * refs, config or objects.
 */
export function isolatedGit(
	root: string,
	store: string,
	caller: NodeJS.ProcessEnv = process.env,
): string {
	if (existsSync(store)) throw new Error(`${store} exists`);
	const run = (cwd: string, args: string[], env = isolatedGitEnv()) => {
		const r = spawnSync("git", args, { cwd, encoding: "utf8", env });
		if (r.status !== 0)
			throw new Error(`git ${args.join(" ")}: ${(r.stderr ?? "").trim()}`);
		return r.stdout.trim();
	};
	const head = run(root, ["rev-parse", "HEAD"]);
	// The index the tree was listed from, which a caller's GIT_INDEX_FILE names.
	const index = resolve(
		root,
		run(root, ["rev-parse", "--git-path", "index"], {
			...isolatedGitEnv(),
			...(caller.GIT_INDEX_FILE
				? { GIT_INDEX_FILE: caller.GIT_INDEX_FILE }
				: {}),
		}),
	);
	run(root, ["clone", "--quiet", "--mirror", "--shared", root, store]);
	run(store, ["config", "core.bare", "false"]);
	run(store, ["update-ref", "--no-deref", "HEAD", head]);
	const scratchObjects = caller.GIT_OBJECT_DIRECTORY;
	if (scratchObjects)
		appendFileSync(
			join(store, "objects/info/alternates"),
			`${resolve(root, scratchObjects)}\n`,
		);
	copyFileSync(index, join(store, "index"));
	return `gitdir: ${store}\n`;
}

export const OFFLINE_RECORD = "rebuild/tracked/offline-matrix.json";

/** The folders and files of the tree that a bundle carries as they are. */
export const PRODUCT_ROOTS = [
	"yen-cli",
	"yen-terminal/customizations/bin",
	"yen-terminal/customizations/lazygit",
	"yen-terminal/customizations/notices",
	"yen-terminal/customizations/shell-integration",
	"yen-terminal/customizations/theme-curated-manifest.txt",
	"yen-terminal/customizations/theme-curated-tags.txt",
	"yen-terminal/customizations/themes",
	"yen-terminal/customizations/yazi-config",
] as const;

/** The sources that a build compiles: the host inputs bind them to the candidate, and the app commit to 1.313. */
export const COMPILED_ROOTS = [
	"yen-pdfthumb",
	"yen-svgthumb",
	"yen-terminal/overlays",
	"yen-thumbcommon",
	"yen-vidthumb",
] as const;

const under = (path: string, roots: readonly string[]): boolean =>
	roots.some((r) => path === r || path.startsWith(`${r}/`));

export const isCompiled = (path: string): boolean =>
	under(path, COMPILED_ROOTS);

/** Tracked files under a product root that no bundle carries. */
const NOT_BUNDLED = new Set(["yen-cli/00-core-readme.md"]);

export function isProduct(path: string): boolean {
	return !NOT_BUNDLED.has(path) && under(path, PRODUCT_ROOTS);
}

export const SIDES = ["candidate", "release", "none"] as const;
export type Side = (typeof SIDES)[number];

/** One test file in one tree. */
export interface SideRun {
	passed: number;
	failed: string[];
	skipped: string[];
	/** The file did not load, so no test of it ran. */
	broken: boolean;
}

export interface FileRun {
	sha256: string;
	candidate: SideRun;
	release: SideRun;
	none: SideRun;
}

/** Why a test fails on 1.313's files: the change after 1.313 that it tests. */
export interface ReleaseCause {
	file: string;
	test: string;
	cause: string;
}

export interface OfflineRecord {
	/** One digest over the product files of each tree. */
	product: Record<"candidate" | "release", { files: number; sha256: string }>;
	candidate_commit: string;
	/** The digest of the sources that the candidate was built from. */
	host_inputs: string;
	release_commit: string;
	files: Record<string, FileRun>;
	/** The host load through the run; a record without it, or above the limit, is refused. */
	host_load?: HostLoad;
}

/** The matrix rows this run is for, by test file: not from the VT backend, with a test of the repository that reads no live site. */
export function offlineRows(
	sets: Map<string, MatrixRow[]>,
): Map<string, string[]> {
	const out = new Map<string, string[]>();
	for (const [set, rows] of sets)
		for (const row of rows) {
			if (vtReason(set, row) || coverage(row) !== "offline-test") continue;
			const file = row.reference_evidence as string;
			if (file.endsWith(".prod.ts")) continue;
			out.set(file, [...(out.get(file) ?? []), row.id].sort());
		}
	return new Map([...out].sort(([a], [b]) => (a < b ? -1 : 1)));
}

export interface FileVerdict {
	file: string;
	/** `both`: it ran on both builds; `no-product`: it reads no product file. */
	state: "both" | "no-product" | "fails";
	findings: string[];
}

const sideFindings = (file: string, side: Side, run: SideRun): string[] => [
	...(run.broken ? [`${file}: did not load on the ${side} files`] : []),
	...(run.passed === 0 && !run.broken
		? [`${file}: passed no test on the ${side} files`]
		: []),
	...run.skipped.map((t) => `${file}: skipped on the ${side} files: ${t}`),
];

/** Judge one test file: every test passes on the candidate's files, and on 1.313's except where a cause names it. */
export function fileVerdict(
	file: string,
	run: FileRun,
	causes: ReleaseCause[],
): FileVerdict {
	const own = causes.filter((c) => c.file === file);
	const findings = [
		...sideFindings(file, "candidate", run.candidate),
		...sideFindings(file, "release", run.release),
		...run.candidate.failed.map((t) => `${file}: fails on the candidate: ${t}`),
		...run.release.failed
			.filter((t) => !own.some((c) => c.test === t))
			.map((t) => `${file}: fails on 1.313 with no cause: ${t}`),
		...own
			.filter((c) => !run.release.failed.includes(c.test))
			.map((c) => `${file}: a cause for a test that does not fail: ${c.test}`),
	];
	const needsProduct = run.none.broken || run.none.failed.length > 0;
	if (findings.length > 0) return { file, state: "fails", findings };
	return { file, state: needsProduct ? "both" : "no-product", findings };
}

/**
 * The rows that ran on both builds, the rows whose test reads no product file, and every finding.
 * A row in `judged` is counted by the record that judges it, never here: a test on both builds alone does not prove it.
 * Its file's findings stay.
 */
export function judge(
	rows: Map<string, string[]>,
	record: OfflineRecord,
	causes: ReleaseCause[],
	judged: ReadonlySet<string>,
): { both: string[]; noProduct: string[]; findings: string[] } {
	const both: string[] = [];
	const noProduct: string[] = [];
	const findings: string[] = [];
	for (const [file, ids] of rows) {
		const run = record.files[file];
		if (!run) {
			findings.push(`${file}: no run`);
			continue;
		}
		const v = fileVerdict(file, run, causes);
		findings.push(...v.findings);
		const counted = ids.filter((id) => !judged.has(id));
		if (v.state === "both") both.push(...counted);
		if (v.state === "no-product") noProduct.push(...counted);
	}
	for (const file of Object.keys(record.files))
		if (!rows.has(file)) findings.push(`${file}: a run for no matrix row`);
	for (const c of causes)
		if (!rows.has(c.file)) findings.push(`${c.file}: a cause for no test file`);
	return { both: both.sort(), noProduct: noProduct.sort(), findings };
}

/** The tests of a JUnit report, by file. */
export function junitRuns(xml: string): Map<string, SideRun> {
	const out = new Map<string, SideRun>();
	const decode = (s: string) =>
		s
			.replaceAll("&quot;", '"')
			.replaceAll("&apos;", "'")
			.replaceAll("&lt;", "<")
			.replaceAll("&gt;", ">")
			.replaceAll("&amp;", "&");
	for (const m of xml.matchAll(
		/<testcase ([^>]*?)(?:\/>|>([\s\S]*?)<\/testcase>)/g,
	)) {
		const attr = (k: string) =>
			decode(new RegExp(`(?:^| )${k}="([^"]*)"`).exec(m[1] ?? "")?.[1] ?? "");
		const file = attr("file");
		const run = out.get(file) ?? {
			passed: 0,
			failed: [],
			skipped: [],
			broken: false,
		};
		out.set(file, run);
		const body = m[2] ?? "";
		const name = [attr("classname"), attr("name")].filter(Boolean).join(" > ");
		if (/<(?:failure|error)\b/.test(body)) run.failed.push(name);
		else if (/<skipped\b/.test(body)) run.skipped.push(name);
		else run.passed += 1;
	}
	for (const run of out.values()) {
		run.failed.sort();
		run.skipped.sort();
	}
	return out;
}

/**
 * Product files of a tree that are not the bundle's: each file's digest must
 * be one the bundle's manifest holds.
 */
export function strangers(
	tree: Map<string, string>,
	bundle: Set<string>,
): string[] {
	return [...tree]
		.filter(([, digest]) => !bundle.has(digest))
		.map(([path]) => path)
		.sort();
}

// ------------------------------------------------------------- the host load

/**
 * A run under a 1 minute load average above this fails tests on time limits
 * (108 to 135 failed 20, 644 failed 34; under 15 failed none), so such a run
 * writes no record. There is no way to raise or skip it.
 */
export const LOAD_LIMIT = 60;
export const LOAD_INTERVAL_MS = 30_000;

/** The 1 minute load average through one run: at its start, every interval, and at its end. */
export interface HostLoad {
	limit: number;
	start: number;
	peak: number;
	end: number;
	samples: number;
	interval_seconds: number;
}

/** Calls `fn` every `ms` until the returned stop is called. */
export type Every = (ms: number, fn: () => void) => () => void;

export const realEvery: Every = (ms, fn) => {
	const t = setInterval(fn, ms);
	return () => clearInterval(t);
};

/** The 1 minute load average of this host; all three averages at zero is the sign of a host that reports none. */
export function readLoad(): number {
	const [one, five, fifteen] = loadavg();
	if (one === 0 && five === 0 && fifteen === 0)
		throw new Error("loadavg reports nothing");
	return one as number;
}

const round = (n: number): number => Math.round(n * 100) / 100;

/**
 * Runs `run` while sampling the load, and calls `write` only when every sample
 * could be read and none passed the limit. `run` gets `calm`, which throws as
 * soon as a sample has voided the run, so a run can stop between its sides.
 */
export async function loadBoundRun<T>(deps: {
	read: () => number;
	every: Every;
	run: (calm: () => void) => Promise<T>;
	write: (result: T, load: HostLoad) => void;
}): Promise<HostLoad> {
	const values: number[] = [];
	let unreadable = false;
	const take = (): void => {
		try {
			const v = deps.read();
			if (!Number.isFinite(v) || v < 0) unreadable = true;
			else values.push(round(v));
		} catch {
			unreadable = true;
		}
	};
	const calm = (): void => {
		if (unreadable)
			throw new Error(
				"FAIL|offline-matrix|the host load cannot be read; no record written",
			);
		const peak = Math.max(...values);
		if (peak > LOAD_LIMIT)
			throw new Error(
				`VOID|offline-matrix|peak=${peak} limit=${LOAD_LIMIT}: the host load voids the run; no record written`,
			);
	};
	take();
	calm();
	const stop = deps.every(LOAD_INTERVAL_MS, take);
	let result: T;
	try {
		result = await deps.run(calm);
	} finally {
		stop();
	}
	take();
	calm();
	const load: HostLoad = {
		end: values.at(-1) as number,
		interval_seconds: LOAD_INTERVAL_MS / 1000,
		limit: LOAD_LIMIT,
		peak: Math.max(...values),
		samples: values.length,
		start: values[0] as number,
	};
	deps.write(result, load);
	return load;
}

/** What is wrong with a record's statement of the host load. */
export function hostLoadFindings(load: unknown): string[] {
	if (load === undefined || load === null)
		return ["the record states no host load"];
	const l = load as Partial<HostLoad>;
	const nums = [l.limit, l.start, l.peak, l.end, l.samples];
	if (
		!nums.every((n) => typeof n === "number" && Number.isFinite(n)) ||
		(l.samples as number) < 2 ||
		(l.start as number) > (l.peak as number) ||
		(l.end as number) > (l.peak as number)
	)
		return ["the record's host load is not a whole sample set"];
	if (l.limit !== LOAD_LIMIT)
		return [`the record states a load limit of ${l.limit}, not ${LOAD_LIMIT}`];
	if ((l.peak as number) > LOAD_LIMIT)
		return [
			`the host load reached ${l.peak}, above the limit of ${LOAD_LIMIT}`,
		];
	return [];
}
