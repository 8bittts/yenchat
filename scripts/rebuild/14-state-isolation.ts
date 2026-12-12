// State isolation design (`_docs/16-rebuild.md` → State isolation): one
// `state-isolation` row (ISO) per persisted location of the 1.313 reference
// (each `upgrade-state` row), per other state class the Phase 2 plan names,
// and per harness rule, saying how a macOS guest, a second macOS user and the
// operator's own account (a shared Mac) each keep a run away from real state.
//
// The reviewed cells live in `lib/isolation-data.ts`. This generator:
//   - assigns every UPS row to exactly one profile, and fails on a UPS row
//     with no ISO row or a profile that names an unknown UPS row;
//   - fails on an empty cell, an override without a named override or a
//     citation, and a not-isolated or unverified cell without a reason;
//   - re-checks every citation (a line at `app.commit`, in the mirror or in
//     the checkout; a field of a committed record; a recorded command);
//   - fails when a shared-Mac hash root is missing from the operator-state
//     hash list (`lib/operator-state.ts`), and when a plan class has no row;
//   - derives the hash list, the state only a guest isolates, the classes
//     that make each host unsafe, and the overrides a harness must set.
//
// Usage: bun scripts/rebuild/14-state-isolation.ts [--check]
//   With the mirror absent, mirror citations fail unless
//   YEN_ALLOW_MISSING_VENDOR_TREE=1, which skips them and says so.

import {
	canonicalJson,
	canonicalJsonl,
	type Finding,
	type Row,
	sha256,
} from "../lib/rebuild-data";
import {
	checkProof,
	type Proof,
	type ProofContext,
	proofContext,
} from "./72-baseline-defects";
import { setRows, writeOrCheck } from "./lib/exit-data";
import { REPO_ROOT } from "./lib/host";
import {
	ACCESSES,
	type Access,
	type Cell,
	CLASSES,
	GUEST_BASELINE,
	HOSTS,
	type Host,
	MODES,
	type Override,
	PLAN_CLASSES,
	PROFILES,
	type Profile,
	RULES,
	type Rule,
} from "./lib/isolation-data";
import { OPERATOR_ROOTS } from "./lib/operator-state";

export const ISO_ROWS = "rebuild/rows/state-isolation.jsonl";
export const ISO_RECORD = "rebuild/isolation/state-isolation.json";
const EXECUTED_KINDS = new Set(["command", "field", "rows"]);
const UNSAFE: string[] = ["missing", "not-isolated", "unverified"];

export interface IsoData {
	commit: string;
	ups: Row[];
	/** The run-guard rows (`RGD`, from `16-run-guard-rows.ts`); each harness rule takes their evidence. */
	guards: Row[];
	operatorRoots: string[];
	ctx: ProofContext;
}

export interface IsoResult {
	rows: Row[];
	findings: Finding[];
	rowsText: string;
	recordText: string;
	cites: number;
}

export function readIsoData(root: string): IsoData {
	const ctx = proofContext(root);
	return {
		commit: ctx.commit,
		ups: setRows(root, "upgrade-state"),
		guards: setRows(root, "run-guards"),
		operatorRoots: [...OPERATOR_ROOTS],
		ctx,
	};
}

// ---- Assignment ----------------------------------------------------------

function matches(profile: Profile, row: Row): boolean {
	const match = profile.match;
	return (
		match !== undefined &&
		String(row.id).startsWith(match.idPrefix) &&
		String(row.identity).startsWith(match.identityPrefix)
	);
}

/** The explicit claims: a profile naming an unknown row, or a row two profiles name, fails. */
function claim(
	known: Set<string>,
	profiles: Profile[],
	byUps: Map<string, Profile>,
): Finding[] {
	const findings: Finding[] = [];
	for (const profile of profiles) {
		for (const id of profile.ups) {
			if (!known.has(id))
				findings.push({
					where: `profile ${profile.key}`,
					problem: `names unknown row ${id}`,
				});
			else if (byUps.has(id))
				findings.push({ where: id, problem: "claimed by two profiles" });
			else byUps.set(id, profile);
		}
	}
	return findings;
}

/** Every UPS row's profile; a row that neither a claim nor exactly one match covers fails. */
function assign(
	ups: Row[],
	profiles: Profile[],
): { byUps: Map<string, Profile>; findings: Finding[] } {
	const byUps = new Map<string, Profile>();
	const known = new Set(ups.map((row) => String(row.id)));
	const findings = claim(known, profiles, byUps);
	for (const row of ups) {
		const id = String(row.id);
		if (byUps.has(id)) continue;
		const found = profiles.filter((profile) => matches(profile, row));
		if (found.length === 1) byUps.set(id, found[0] as Profile);
		else findings.push({ where: id, problem: "no ISO row" });
	}
	return { byUps, findings };
}

// ---- Cells ---------------------------------------------------------------

function normalCell(cell: Cell | undefined): Row | null {
	if (!cell) return null;
	return {
		cites: cell.cites ?? [],
		how: cell.how,
		mode: cell.mode,
		overrides: cell.overrides ?? [],
		reason: cell.reason ?? null,
		unredirected: cell.unredirected ?? null,
	};
}

function cellShape(where: string, host: Host, cell: Row | null): Finding[] {
	if (!cell || typeof cell.how !== "string" || cell.how.trim() === "")
		return [{ where, problem: `empty cell ${host}` }];
	const mode = cell.mode as string;
	if (!MODES.includes(mode as never))
		return [
			{ where, problem: `${host}: unknown mode ${JSON.stringify(mode)}` },
		];
	const findings: Finding[] = [];
	if (mode === "override") findings.push(...overrideShape(where, host, cell));
	else if (cell.unredirected != null)
		findings.push({
			where,
			problem: `${host}: unredirected on a ${mode} cell`,
		});
	if (UNSAFE.includes(mode) && !String(cell.reason ?? "").trim())
		findings.push({ where, problem: `${host}: ${mode} without a reason` });
	return findings;
}

/** The text a citation quotes: a line's text or a recorded command. */
function citedText(proof: Proof): string {
	if (proof.kind === "line") return proof.text;
	if (proof.kind === "command") return proof.command;
	return "";
}

function overrideShape(where: string, host: Host, cell: Row): Finding[] {
	const findings: Finding[] = [];
	const overrides = cell.overrides as Override[];
	const cites = cell.cites as Proof[];
	if (overrides.length === 0)
		findings.push({ where, problem: `${host}: override names no override` });
	if (cites.length === 0)
		findings.push({ where, problem: `${host}: override cites no source` });
	const quoted = cites.map(citedText);
	for (const o of overrides) {
		if (o.kind === "env" && !quoted.some((text) => text.includes(o.name)))
			findings.push({
				where,
				problem: `${host}: no citation names the env override ${o.name}`,
			});
	}
	if (cell.unredirected != null && !String(cell.unredirected).trim())
		findings.push({ where, problem: `${host}: empty unredirected` });
	return findings;
}

/** A fixed com.yenchat.yen name is not moved by the verify copy's identifier. */
function identityFindings(
	where: string,
	ups: Row | undefined,
	cell: Row | null,
): Finding[] {
	if (!ups || !cell || cell.mode !== "override") return [];
	const identity = String(ups.identity);
	if (!identity.startsWith("fixed") || !identity.includes("com.yenchat.yen"))
		return [];
	const kinds = (cell.overrides as Override[]).map((o) => o.kind);
	return kinds.some((kind) => kind !== "bundle-id")
		? []
		: [
				{
					where,
					problem:
						"shared_mac: a fixed com.yenchat.yen name is isolated by the bundle identifier alone",
				},
			];
}

class CiteChecker {
	private results = new Map<string, string | null>();
	count = 0;
	constructor(private ctx: ProofContext) {}
	check(proof: Proof): string | null {
		this.count++;
		const key = JSON.stringify(proof);
		if (!this.results.has(key))
			this.results.set(key, checkProof(this.ctx, proof));
		return this.results.get(key) ?? null;
	}
}

function hostFindings(
	where: string,
	hosts: Record<Host, Row | null>,
	cites: CiteChecker,
): Finding[] {
	const findings: Finding[] = [];
	for (const host of HOSTS) {
		const cell = hosts[host];
		findings.push(...cellShape(where, host, cell));
		for (const proof of (cell?.cites as Proof[] | undefined) ?? []) {
			const problem = cites.check(proof);
			if (problem) findings.push({ where, problem: `${host}: ${problem}` });
		}
	}
	return findings;
}

// ---- Hash plan -----------------------------------------------------------

export function coveringRoot(path: string, roots: string[]): string | null {
	return (
		roots.find((root) => path === root || path.startsWith(`${root}/`)) ?? null
	);
}

function hashFindings(
	where: string,
	profile: Profile,
	roots: string[],
): Finding[] {
	const plan = profile.hash;
	if (plan.roots.length === 0 && plan.skipped.length === 0)
		return [
			{ where, problem: "no shared-Mac hash plan: no root and no skip reason" },
		];
	const findings: Finding[] = [];
	for (const root of plan.roots) {
		if (root.startsWith("/") || root.startsWith("$") || root.includes(".."))
			findings.push({
				where,
				problem: `hash root ${root} is not $HOME-relative`,
			});
		else if (!coveringRoot(root, roots))
			findings.push({
				where,
				problem: `shared-Mac path ${root} is missing from the operator-state hash list`,
			});
	}
	for (const skip of plan.skipped)
		if (!skip.what.trim() || !skip.reason.trim())
			findings.push({
				where,
				problem: "a skipped hash location without a reason",
			});
	return findings;
}

// ---- Rows ----------------------------------------------------------------

function rowEvidence(hosts: Record<Host, Row | null>): string {
	const cells = HOSTS.map((host) => hosts[host]).filter(Boolean) as Row[];
	if (cells.some((cell) => cell.mode === "unverified")) return "unverified";
	// Executed only when every proof of every cell is a run's output; a source
	// line among them makes the row source-inspected.
	const proofs = cells.flatMap((cell) => cell.cites as Proof[]);
	const ran =
		proofs.length > 0 &&
		proofs.every((proof) => EXECUTED_KINDS.has(proof.kind));
	return ran ? "executed" : "source-inspected";
}

function stateRow(profile: Profile, ups: Row | null): Row {
	const hosts = Object.fromEntries(
		HOSTS.map((host) => [host, normalCell(profile.cells[host])]),
	) as Record<Host, Row | null>;
	const id = ups ? `ISO-${String(ups.id).slice(4)}` : `ISO-${profile.key}`;
	const location = ups ? String(ups.path) : null;
	const subject = location ?? `the ${profile.class} state`;
	return {
		candidate_evidence: null,
		check: "automated",
		class: profile.class,
		evidence: rowEvidence(hosts),
		expected: `After each run, ${subject} outside the run's fixture is unchanged, and anything the run wrote there is inside its own fixture.`,
		fixture:
			"The chosen host runs the reference and the candidate with this row's isolation for that host applied.",
		hosts,
		id,
		location,
		negative_control: null,
		notes: profile.notes ?? "",
		owner: profile.owner,
		reference_evidence: null,
		row_kind: ups ? "ups" : "class",
		shared_mac_hash: profile.hash,
		status: "pending",
		ups: ups ? [String(ups.id)] : [],
		vm_requirement: profile.vm_requirement,
	};
}

/** The run-guard rows that cite a harness rule. */
function citingGuards(rule: Rule, guards: Row[]): Row[] {
	const id = `ISO-rule.${rule.key}`;
	return guards.filter((g) => g.iso_rule === id);
}

/**
 * The notes of a harness rule: its own notes, the run-guard rows that prove
 * it with their negative controls, and what those rows do not prove yet.
 */
function ruleNotes(rule: Rule, cited: Row[]): string {
	const ids = cited.map((g) => String(g.id)).sort();
	return [
		rule.notes ?? "",
		`Run guards ${ids.join(", ")} prove it, each with its negative control in tests/207-rebuild-run-guards.test.ts (_docs/16-rebuild.md, Run guards).`,
		rule.remains
			? `Partial: ${rule.remains}`
			: "The run guards prove all of it.",
	]
		.filter(Boolean)
		.join(" ");
}

function ruleRow(rule: Rule, guards: Row[]): Row {
	const cited = citingGuards(rule, guards);
	const executed =
		cited.length > 0 && cited.every((g) => g.evidence === "executed");
	return {
		candidate_evidence: null,
		check: "automated",
		class: "harness",
		evidence: executed ? "executed" : "unverified",
		expected: rule.expected,
		fixture: rule.fixture,
		hosts: null,
		id: `ISO-rule.${rule.key}`,
		location: null,
		negative_control: rule.negative_control,
		notes: ruleNotes(rule, cited),
		owner: rule.owner,
		reference_evidence: null,
		row_kind: "rule",
		shared_mac_hash: null,
		status: "pending",
		ups: [],
		vm_requirement: null,
	};
}

function ruleFindings(rule: Rule, guards: Row[]): Finding[] {
	const where = `ISO-rule.${rule.key}`;
	const findings: Finding[] = [];
	if (
		[rule.fixture, rule.expected, rule.negative_control].some(
			(text) => !text.trim(),
		)
	)
		findings.push({
			where,
			problem:
				"a rule without its fixture, expected result or negative control",
		});
	const cited = citingGuards(rule, guards);
	if (cited.length === 0)
		findings.push({ where, problem: "no run-guard row proves this rule" });
	for (const g of cited)
		if (g.evidence !== "executed")
			findings.push({
				where,
				problem: `${String(g.id)} is ${String(g.evidence)}, not executed`,
			});
	return findings;
}

function profileFindings(profile: Profile, data: IsoData): Finding[] {
	const where = `profile ${profile.key}`;
	const findings: Finding[] = [];
	if (!CLASSES.includes(profile.class))
		findings.push({ where, problem: `unknown class ${profile.class}` });
	findings.push(...hashFindings(where, profile, data.operatorRoots));
	return findings;
}

// ---- Derived record ------------------------------------------------------

/** A missing cell already failed its shape check; it counts as unsafe here. */
function modeOf(row: Row, host: Host): string {
	const cell = (row.hosts as Record<Host, Row | null>)[host];
	return cell ? String(cell.mode) : "missing";
}

function stateRows(rows: Row[]): Row[] {
	return rows.filter((row) => row.row_kind !== "rule");
}

function countCells(rows: Row[]): Record<string, Record<string, number>> {
	const out: Record<string, Record<string, number>> = {};
	for (const host of HOSTS) {
		out[host] = Object.fromEntries(MODES.map((mode) => [mode, 0]));
		for (const row of stateRows(rows)) {
			const mode = modeOf(row, host);
			(out[host] as Record<string, number>)[mode] =
				((out[host] as Record<string, number>)[mode] ?? 0) + 1;
		}
	}
	return out;
}

function hashList(rows: Row[], roots: string[]): Row[] {
	const byRoot = new Map<string, string[]>();
	for (const row of stateRows(rows)) {
		for (const root of (row.shared_mac_hash as { roots: string[] }).roots) {
			byRoot.set(root, [...(byRoot.get(root) ?? []), String(row.id)]);
		}
	}
	return [...byRoot.entries()]
		.sort(([a], [b]) => a.localeCompare(b))
		.map(([root, ids]) => ({
			covered_by: coveringRoot(root, roots),
			root,
			rows: ids.sort(),
		}));
}

function hashSkipped(rows: Row[]): Row[] {
	return stateRows(rows).flatMap((row) =>
		(row.shared_mac_hash as { skipped: Row[] }).skipped.map((skip) => ({
			...skip,
			row: row.id,
			shared_mac_mode: modeOf(row, "shared_mac"),
		})),
	);
}

function unsafeOn(rows: Row[], host: Host): Row[] {
	return stateRows(rows)
		.filter((row) => UNSAFE.includes(modeOf(row, host)))
		.map((row) => ({ class: row.class, id: row.id, mode: modeOf(row, host) }));
}

function classesOf(list: Row[]): string[] {
	return [...new Set(list.map((item) => String(item.class)))].sort();
}

/** The overrides a harness on one host must apply, merged; two values for one name fail. */
function harnessFor(
	rows: Row[],
	host: Host,
	findings: Finding[],
): Record<string, Record<string, string>> {
	const out: Record<string, Record<string, string>> = {};
	for (const row of stateRows(rows)) {
		const cell = (row.hosts as Record<Host, Row | null>)[host];
		if (cell?.mode !== "override") continue;
		for (const o of cell.overrides as Override[]) {
			const group = out[o.kind] ?? {};
			if (group[o.name] !== undefined && group[o.name] !== o.value)
				findings.push({
					where: String(row.id),
					problem: `${host}: ${o.name} set to two values`,
				});
			group[o.name] = o.value;
			out[o.kind] = group;
		}
	}
	return out;
}

function guestRequirements(rows: Row[]): Row[] {
	const byText = new Map<string, string[]>();
	for (const row of stateRows(rows)) {
		const text = row.vm_requirement as string | null;
		if (text) byText.set(text, [...(byText.get(text) ?? []), String(row.id)]);
	}
	return [...byText.entries()]
		.map(([requirement, ids]) => ({ requirement, rows: ids.sort() }))
		.sort((a, b) => String(a.rows[0]).localeCompare(String(b.rows[0])));
}

function planClasses(
	rows: Row[],
	findings: Finding[],
): Record<string, string[]> {
	const out: Record<string, string[]> = {};
	for (const name of PLAN_CLASSES) {
		out[name] = stateRows(rows)
			.filter((row) => row.class === name)
			.map((row) => String(row.id))
			.sort();
		if (out[name].length === 0)
			findings.push({
				where: `class ${name}`,
				problem: "a plan class with no ISO row",
			});
	}
	return out;
}

function countBy(rows: Row[], field: string): Record<string, number> {
	const out: Record<string, number> = {};
	for (const row of rows)
		out[String(row[field])] = (out[String(row[field])] ?? 0) + 1;
	return out;
}

/** One access: its citations hold, and each redirecting variable is one the shared-Mac harness sets. */
function oneAccessFindings(
	access: Access,
	envNames: Set<string>,
	cites: CiteChecker,
): Finding[] {
	const where = `access ${access.key}`;
	const findings: Finding[] = [];
	if (access.cites.length === 0)
		findings.push({ where, problem: "cites no source" });
	if (access.redirected_by.length === 0)
		findings.push({ where, problem: "names no redirecting variable" });
	for (const name of access.redirected_by.filter((n) => !envNames.has(n)))
		findings.push({
			where,
			problem: `${name} is not in the shared-Mac harness environment`,
		});
	for (const proof of access.cites) {
		const problem = cites.check(proof);
		if (problem) findings.push({ where, problem });
	}
	return findings;
}

function accessFindings(
	accesses: Access[],
	envNames: Set<string>,
	cites: CiteChecker,
): Finding[] {
	if (accesses.length === 0)
		return [{ where: "accesses", problem: "no access entries" }];
	return accesses.flatMap((access) =>
		oneAccessFindings(access, envNames, cites),
	);
}

/** The shared-Mac state no variable redirects, with the reason each cell gives. */
function unredirected(rows: Row[]): Row[] {
	return stateRows(rows).flatMap((row) => {
		const cell = (row.hosts as Record<Host, Row | null>).shared_mac;
		const mode = modeOf(row, "shared_mac");
		if (UNSAFE.includes(mode))
			return [{ id: row.id, mode, reason: cell?.reason ?? null }];
		if (cell?.unredirected)
			return [{ id: row.id, mode, reason: cell.unredirected }];
		return [];
	});
}

function record(
	data: IsoData,
	rows: Row[],
	rowsText: string,
	findings: Finding[],
	extra: { accesses: Access[]; cites: CiteChecker },
): Row {
	const harness = Object.fromEntries(
		HOSTS.map((host) => [host, harnessFor(rows, host, findings)]),
	) as Record<Host, Record<string, Record<string, string>>>;
	const envNames = new Set(Object.keys(harness.shared_mac.env ?? {}));
	findings.push(...accessFindings(extra.accesses, envNames, extra.cites));
	const unsafe = Object.fromEntries(
		HOSTS.map((host) => [host, unsafeOn(rows, host)]),
	);
	const vmOnly = stateRows(rows)
		.filter(
			(row) =>
				!UNSAFE.includes(modeOf(row, "vm")) &&
				UNSAFE.includes(modeOf(row, "second_user")) &&
				UNSAFE.includes(modeOf(row, "shared_mac")),
		)
		.map((row) => ({ class: row.class, id: row.id }));
	const noHost = stateRows(rows)
		.filter((row) => HOSTS.every((host) => UNSAFE.includes(modeOf(row, host))))
		.map((row) => ({ class: row.class, id: row.id }));
	return {
		accesses: extra.accesses,
		app_commit: data.commit,
		counts: {
			by_evidence: countBy(rows, "evidence"),
			by_row_kind: countBy(rows, "row_kind"),
			cells: countCells(rows),
			mirror_changed: data.ctx.changed.length,
			rows: rows.length,
		},
		guest_baseline: GUEST_BASELINE,
		guest_requirements: guestRequirements(rows),
		harness,
		hash_list: hashList(rows, data.operatorRoots),
		hash_skipped: hashSkipped(rows),
		mirror_changed: data.ctx.changed,
		no_host_isolates: noHost,
		operator_roots: data.operatorRoots,
		plan_classes: planClasses(rows, findings),
		set_digest: sha256(rowsText),
		shared_mac_unredirected: unredirected(rows),
		unsafe,
		unsafe_classes: Object.fromEntries(
			HOSTS.map((host) => [host, classesOf(unsafe[host] as Row[])]),
		),
		vm_only: vmOnly,
	};
}

// ---- Entry ---------------------------------------------------------------

export function isolate(
	data: IsoData,
	profiles: Profile[] = PROFILES,
	rules: Rule[] = RULES,
	accesses: Access[] = ACCESSES,
): IsoResult {
	const findings: Finding[] = [];
	if (data.ups.length === 0)
		findings.push({
			where: "upgrade-state",
			problem: "no UPS rows to isolate",
		});
	const { byUps, findings: assigned } = assign(data.ups, profiles);
	findings.push(...assigned);
	const cites = new CiteChecker(data.ctx);
	const rows: Row[] = [];
	for (const profile of profiles)
		findings.push(...profileFindings(profile, data));
	for (const ups of data.ups) {
		const profile = byUps.get(String(ups.id));
		if (profile) rows.push(stateRow(profile, ups));
	}
	for (const profile of profiles)
		if (profile.ups.length === 0 && !profile.match)
			rows.push(stateRow(profile, null));
	const upsById = new Map(data.ups.map((row) => [String(row.id), row]));
	for (const row of rows) {
		const hosts = row.hosts as Record<Host, Row | null>;
		findings.push(...hostFindings(String(row.id), hosts, cites));
		const ups = upsById.get(String((row.ups as string[])[0]));
		findings.push(...identityFindings(String(row.id), ups, hosts.shared_mac));
	}
	for (const rule of rules) {
		findings.push(...ruleFindings(rule, data.guards));
		rows.push(ruleRow(rule, data.guards));
	}
	if (rows.length === 0)
		findings.push({ where: "state-isolation", problem: "no rows" });
	const rowsText = canonicalJsonl(rows);
	const recordText = canonicalJson(
		record(data, rows, rowsText, findings, { accesses, cites }),
	);
	return { rows, findings, rowsText, recordText, cites: cites.count };
}

function main(): void {
	const check = process.argv.includes("--check");
	const data = readIsoData(REPO_ROOT);
	const result = isolate(data);
	for (const finding of result.findings)
		console.error(`FAIL ${finding.where}: ${finding.problem}`);
	const stale = writeOrCheck(
		REPO_ROOT,
		[
			[ISO_ROWS, result.rowsText],
			[ISO_RECORD, result.recordText],
		],
		check,
	);
	const kinds = countBy(result.rows, "row_kind");
	const receipt = `rows=${result.rows.length} ups=${kinds.ups ?? 0} classes=${kinds.class ?? 0} rules=${kinds.rule ?? 0} cites=${result.cites} mirror_skipped=${data.ctx.skipped} mirror_changed=${data.ctx.changed.length} findings=${result.findings.length}`;
	if (result.findings.length > 0 || (check && stale > 0)) {
		console.error(`FAIL|state-isolation|${receipt} stale=${stale}`);
		process.exit(1);
	}
	console.log(
		`RAN|state-isolation|${receipt} ${check ? "stale=0" : `written=${stale}`}`,
	);
}

if (import.meta.main) main();
