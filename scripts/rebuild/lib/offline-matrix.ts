// The matrix rows whose check is an offline test, run on the files of both
// builds (`_docs/16-rebuild.md` → Offline rows on both builds). The tests run
// the CLI, the shell integration, the file browser config and the bundled
// tools from a source tree; a tree whose product files have the digests of a
// bundle's files runs that bundle's bytes. A test that compiles a source, or
// reads one, takes the source each build was made of. Each test file runs in
// three trees: the candidate's files, 1.313's files, and no product file. A test
// file that passes with no product file says nothing about a build.

import { coverage, type MatrixRow, vtReason } from "./host-exit";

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

/** The rows that ran on both builds, the rows whose test reads no product file, and every finding. */
export function judge(
	rows: Map<string, string[]>,
	record: OfflineRecord,
	causes: ReleaseCause[],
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
		if (v.state === "both") both.push(...ids);
		if (v.state === "no-product") noProduct.push(...ids);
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
