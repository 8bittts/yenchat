// The build-responsibility model (`_docs/16-rebuild.md` → Build
// responsibilities): resolves the authored ledger against the repository and
// the `BND` set, and returns the `BRS` rows with every finding. It reads only
// tracked files and committed rows, so a test can run it on a fixture.

import type { Row } from "../../lib/rebuild-data";

export type InputClass = "generated" | "keychain" | "tracked" | "vendored";
/** What a check does when its input is absent; `absence-required` is a check whose pass condition is the absence. */
export type Absent =
	| "absence-required"
	| "fails"
	| "passes"
	| "reports"
	| "skips";
export type Proposal = "keep" | "repoint" | "replace";

export interface Cite {
	file: string;
	anchor: string;
}

export interface DutyCheck extends Cite {
	absent: Absent;
	what: string;
}

/**
 * Bundle paths an entry claims: `BND` rows with this producer (and this
 * earlier producer, when given) whose path is in `exact` or inside a folder of
 * `under`. With neither list, every row of the producer.
 */
export interface Claim {
	producer: string;
	earlier?: string;
	exact?: string[];
	under?: string[];
}

export interface DutyDef {
	key: string;
	area: string;
	responsibility: string;
	steps: Cite[];
	inputs: { class: InputClass; path: string }[];
	claims: Claim[];
	no_paths_reason?: string;
	checks: DutyCheck[];
	in_generated_tree: boolean;
	proposal: Proposal;
	proposal_reason: string;
	depends_on_tracked_host: boolean;
	findings?: string[];
}

/** What the model needs from the repository, so a test can supply a fixture. */
export interface DutySource {
	/** Text of a tracked file, or null when the file is not tracked. */
	read(path: string): string | null;
	/** True when the path is tracked, or is a folder holding tracked files. */
	tracked(path: string): boolean;
	/** Mirror-relative paths of the source inventory (`SRC`, root `mirror`). */
	mirrorPaths: string[];
	/** Vendored tool folder names the vendor manifest declares. */
	vendorTools: string[];
	bundleRows: Row[];
}

export const MIRROR = "yen-terminal/ghostty";
export const VENDOR = "yen-terminal/customizations/vendor";
const BUILD_OUTPUTS = ["zig-out", "macos/build", "macos/YENKit.xcframework"];

export interface ResolvedCite {
	file: string;
	line: number;
	text: string;
}

/** Resolve a citation to its one line; a missing or repeated anchor is a finding. */
export function resolveCite(
	cite: Cite,
	src: DutySource,
	findings: string[],
	where: string,
): ResolvedCite {
	const text = src.read(cite.file);
	if (text === null) {
		findings.push(`${where}|cite|${cite.file} is not a tracked file`);
		return { file: cite.file, line: 0, text: cite.anchor };
	}
	const lines = text.split("\n");
	const hits = lines.flatMap((l, i) => (l.includes(cite.anchor) ? [i] : []));
	if (hits.length !== 1) {
		findings.push(
			`${where}|cite|${cite.file}: anchor found ${hits.length} times: ${cite.anchor}`,
		);
	}
	const at = hits[0] ?? -1;
	return {
		file: cite.file,
		line: at + 1,
		text: at >= 0 ? (lines[at] as string).trim() : cite.anchor,
	};
}

function claimMatches(claim: Claim, row: Row): boolean {
	if (row.producer !== claim.producer) return false;
	if (claim.earlier !== undefined && row.earlier_producer !== claim.earlier)
		return false;
	const path = String(row.path);
	if (claim.exact === undefined && claim.under === undefined) return true;
	if (claim.exact?.includes(path)) return true;
	return (claim.under ?? []).some(
		(dir) => path === dir || path.startsWith(`${dir}/`),
	);
}

export interface Coverage {
	/** BND id → duty keys that claim it. */
	claimedBy: Map<string, string[]>;
	/** duty key → claimed BND rows. */
	rowsOf: Map<string, Row[]>;
	findings: string[];
}

/** Map every `BND` row to the entries that claim it; unclaimed, twice-claimed and empty claims are findings. */
function dutyClaims(
	duty: DutyDef,
	bundleRows: Row[],
	findings: string[],
): Row[] {
	const out = new Map<string, Row>();
	for (const [i, claim] of duty.claims.entries()) {
		const hits = bundleRows.filter((r) => claimMatches(claim, r));
		if (hits.length === 0)
			findings.push(
				`${duty.key}|claim|claim ${i} (${claim.producer}) matches no bundle path`,
			);
		for (const row of hits) out.set(String(row.id), row);
	}
	return [...out.values()];
}

export function coverage(duties: DutyDef[], bundleRows: Row[]): Coverage {
	const claimedBy = new Map<string, string[]>();
	const rowsOf = new Map<string, Row[]>();
	const findings: string[] = [];
	for (const duty of duties) {
		const rows = dutyClaims(duty, bundleRows, findings);
		rowsOf.set(duty.key, rows);
		for (const row of rows) {
			const id = String(row.id);
			claimedBy.set(id, [...(claimedBy.get(id) ?? []), duty.key]);
		}
	}
	for (const row of bundleRows) {
		if (row.producer === null || row.producer === undefined) continue;
		const keys = claimedBy.get(String(row.id)) ?? [];
		if (keys.length === 0)
			findings.push(`coverage|unclaimed|${row.path} (${row.producer})`);
		if (keys.length > 1)
			findings.push(`coverage|claimed-twice|${row.path}|${keys.join(",")}`);
	}
	return { claimedBy, rowsOf, findings };
}

function inputFinding(
	input: { class: InputClass; path: string },
	src: DutySource,
): string | null {
	const { path } = input;
	if (input.class === "tracked")
		return src.tracked(path) ? null : `input ${path} is not tracked`;
	if (input.class === "generated") {
		if (!path.startsWith(`${MIRROR}/`))
			return `generated input ${path} is outside ${MIRROR}/`;
		const rel = path.slice(MIRROR.length + 1);
		const known =
			BUILD_OUTPUTS.some((o) => rel === o || rel.startsWith(`${o}/`)) ||
			src.mirrorPaths.some((p) => p === rel || p.startsWith(`${rel}/`));
		return known
			? null
			: `generated input ${path} is neither a build output nor in the source inventory`;
	}
	if (input.class === "vendored") {
		const tool = path.slice(VENDOR.length + 1).split("/")[0] ?? "";
		return path.startsWith(`${VENDOR}/`) && src.vendorTools.includes(tool)
			? null
			: `vendored input ${path} names no tool of the vendor manifest`;
	}
	return /\(.*name only.*\)$/.test(path)
		? null
		: `keychain input ${path} must say it is named only`;
}

/** Path segment a bundle phase must mention for its claim to be plausible. */
function phaseToken(path: string): string {
	const parts = path.split("/").slice(2);
	const first = parts[0] === "yen" ? parts[1] : parts[0];
	return first ?? path;
}

/**
 * A `BND` row attributed to a bundle phase whose script never names the
 * path's folder: the producer is a guess of the inventory, not a step.
 */
export function producerFindings(rows: Row[], src: DutySource): string[] {
	const out = new Set<string>();
	for (const row of rows) {
		const producer = String(row.producer);
		if (!producer.startsWith("bundle-phase:")) continue;
		const file = producer.slice("bundle-phase:".length);
		const token = phaseToken(String(row.path));
		if (!(src.read(file) ?? "").includes(token))
			out.add(
				`BND names ${file} as the producer of Contents/${String(row.path).split("/").slice(1, 3).join("/")}, but that phase never names ${token}`,
			);
	}
	return [...out].sort();
}

export const OWNER = "_docs/16-rebuild.md";

function shortProducers(rows: Row[]): Record<string, number> {
	const out: Record<string, number> = {};
	for (const row of rows) {
		const key = String(row.producer);
		out[key] = (out[key] ?? 0) + 1;
	}
	return out;
}

/** Build one `BRS` row; findings that make the ledger wrong go to `fatal`. */
export function dutyRow(
	duty: DutyDef,
	rows: Row[],
	src: DutySource,
	fatal: string[],
	host?: { status: string; does: string; check: string },
): Row {
	const steps = duty.steps.map((c) => resolveCite(c, src, fatal, duty.key));
	const checks = duty.checks.map((c) => ({
		...resolveCite(c, src, fatal, duty.key),
		absent: c.absent,
		what: c.what,
	}));
	for (const input of duty.inputs) {
		const problem = inputFinding(input, src);
		if (problem) fatal.push(`${duty.key}|input|${problem}`);
	}
	if (rows.length === 0 && !duty.no_paths_reason)
		fatal.push(`${duty.key}|paths|writes no bundle path and gives no reason`);
	if (rows.length > 0 && duty.no_paths_reason)
		fatal.push(
			`${duty.key}|paths|claims ${rows.length} bundle paths but gives a no-path reason`,
		);
	const findings = [...(duty.findings ?? [])];
	if (checks.length === 0)
		findings.push("No gate or test checks this responsibility.");
	for (const c of checks)
		if (c.absent === "passes" || c.absent === "reports")
			findings.push(
				`${c.file}:${c.line} ${c.absent} when its input is absent.`,
			);
	findings.push(...producerFindings(rows, src));
	return {
		area: duty.area,
		bundle_path_count: rows.length,
		bundle_paths: rows.map((r) => String(r.id)).sort(),
		checks,
		depends_on_tracked_host: duty.depends_on_tracked_host,
		evidence: "source-inspected",
		...(host ? { host } : {}),
		findings,
		id: `BRS-${duty.key}`,
		in_generated_tree: duty.in_generated_tree,
		inputs: [...duty.inputs].sort((a, b) => a.path.localeCompare(b.path)),
		no_paths_reason: duty.no_paths_reason ?? null,
		owner: OWNER,
		producers: shortProducers(rows),
		proposal: duty.proposal,
		proposal_reason: duty.proposal_reason,
		responsibility: duty.responsibility,
		steps,
	};
}

export interface Ledger {
	rows: Row[];
	fatal: string[];
	summary: Record<string, unknown>;
}

/** A responsibility with no tracked-host transfer, and a transfer that names no responsibility. */
function transferFindings(
	duties: DutyDef[],
	transfer: Record<string, unknown>,
): string[] {
	const keys = new Set(duties.map((d) => d.key));
	return [
		...[...keys]
			.filter((k) => !transfer[k])
			.map((k) => `${k}|host|no tracked-host transfer recorded`),
		...Object.keys(transfer)
			.filter((k) => !keys.has(k))
			.map((k) => `${k}|host|transfer names no responsibility`),
	];
}

/** The whole ledger: rows, fatal findings and the per-producer receipt. */
export function buildLedger(
	duties: DutyDef[],
	requiredKeys: string[],
	src: DutySource,
	transfer?: Record<string, { status: string; does: string; check: string }>,
): Ledger {
	const fatal = transfer ? transferFindings(duties, transfer) : [];
	const keys = duties.map((d) => d.key);
	for (const key of requiredKeys)
		if (!keys.includes(key))
			fatal.push(`${key}|missing|the plan names it and no row covers it`);
	for (const key of keys)
		if (keys.indexOf(key) !== keys.lastIndexOf(key))
			fatal.push(`${key}|duplicate|two rows`);
	const cov = coverage(duties, src.bundleRows);
	fatal.push(...cov.findings);
	const rows = duties.map((d) =>
		dutyRow(d, cov.rowsOf.get(d.key) ?? [], src, fatal, transfer?.[d.key]),
	);
	const byProducer: Record<string, { bundle: number; claimed: number }> = {};
	for (const row of src.bundleRows) {
		const p = String(row.producer);
		byProducer[p] ??= { bundle: 0, claimed: 0 };
		byProducer[p].bundle += 1;
		if ((cov.claimedBy.get(String(row.id)) ?? []).length === 1)
			byProducer[p].claimed += 1;
	}
	for (const [p, n] of Object.entries(byProducer))
		if (n.bundle !== n.claimed)
			fatal.push(
				`coverage|producer|${p}: ${n.claimed} of ${n.bundle} paths claimed exactly once`,
			);
	const summary = {
		bundle_paths: src.bundleRows.length,
		by_producer: byProducer,
		claimed_once: [...cov.claimedBy.values()].filter((k) => k.length === 1)
			.length,
		rows: rows.length,
		rows_with_findings: rows.filter((r) => (r.findings as string[]).length > 0)
			.length,
		rows_without_check: rows.filter((r) => (r.checks as unknown[]).length === 0)
			.length,
		rows_without_paths: rows.filter((r) => r.bundle_path_count === 0).length,
	};
	return { rows, fatal: [...new Set(fatal)], summary };
}
