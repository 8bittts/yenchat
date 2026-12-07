// Reconcile what the reference wrote in the guest runs with the upgrade-state
// inventory (`_docs/16-rebuild.md` → Reference runs in the guest).
//
// It reads every committed run record under `rebuild/guest/runs/`, merges the
// files, preference keys and keychain items the runs wrote, and matches each
// to exactly one `upgrade-state` row, one `guest-written-state` row or one
// recorded exemption (`scripts/rebuild/lib/guest-rules.ts`). An unmatched or
// doubly matched item, and a written-state row or exemption that matches
// nothing, fail the generator. It writes the `guest-runs` (GRN) and
// `guest-written-state` (RWS) sets and `rebuild/guest/reconciliation.json`,
// with the run-to-run variance of repeated configurations.
//
// Usage: bun scripts/rebuild/29-guest-reconcile.ts [--check] [--forbid <user>,<host>]

import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import {
	canonicalJson,
	canonicalJsonl,
	machinePrivacyContext,
	type Row,
	sha256,
} from "../lib/rebuild-data";
import { forbidFromArgs, privateTokenFindings } from "./17-guest-evaluation";
import { readRows, STATE_ROWS } from "./60-persisted-state";
import { writeOrCheck } from "./lib/exit-data";
import {
	type BackingRun,
	type CaptureShell,
	readProbes,
	readShellProbes,
	runtimeBacking,
	shellBacking,
} from "./lib/guest-backing";
import { COVERAGE_FILLS } from "./lib/guest-coverage";
import { mergeItems, reconcile, type WrittenItem } from "./lib/guest-reconcile";
import {
	EXEMPTIONS,
	locationRules,
	prefRules,
	RWS_ENTRIES,
	rwsRules,
} from "./lib/guest-rules";
import { REPO_ROOT } from "./lib/host";

export const RUNS_DIR = "rebuild/guest/runs";
export const GRN_ROWS = "rebuild/rows/guest-runs.jsonl";
export const RWS_ROWS = "rebuild/rows/guest-written-state.jsonl";
export const RECONCILE_RECORD = "rebuild/guest/reconciliation.json";
export const RUNTIME_BACKING = "rebuild/guest/runtime-backing.json";
const OWNER = "_docs/16-rebuild.md";

export interface RunRecord {
	id: string;
	app: Record<string, unknown>;
	parameters: {
		fixture: string;
		persistent_sessions: boolean;
		config: string[];
		wait_seconds: number;
		control_seconds: number;
	};
	collected: {
		files: { path: string; change: string; kind: string; sha256: string }[];
		files_control: { path: string; change: string }[];
		prefs: {
			domain: string;
			key: string | null;
			change: string;
			type: string | null;
		}[];
		prefs_control: { domain: string; key: string | null; change: string }[];
		keychain_added: { class: string; service: string; account: string }[];
		processes: Record<string, { name: string; parent: string }[]>;
		sockets: Record<string, string[]>;
		windows: Record<string, { owner: string }[]>;
		developer_tools: {
			chains: unknown[];
			installer_seen_seconds: number | null;
		};
		saved_state: { files: string[] };
		crash: { yencrash: number; ips: number };
	};
}

export function readRuns(
	root: string,
): { path: string; text: string; record: RunRecord }[] {
	const dir = join(root, RUNS_DIR);
	const names = readdirSync(dir)
		.filter((n) => n.endsWith(".json"))
		.sort();
	if (names.length === 0) throw new Error("no run record");
	return names.map((name) => {
		const text = readFileSync(join(dir, name), "utf8");
		return {
			path: `${RUNS_DIR}/${name}`,
			text,
			record: JSON.parse(text) as RunRecord,
		};
	});
}

const prefKey = (p: { domain: string; key: string | null }) =>
	`${p.domain} ${p.key ?? "(domain)"}`;

/** The items one run wrote: every changed file entry, preference key and added keychain item. */
export function runItems(record: RunRecord): Omit<WrittenItem, "runs">[] {
	const c = record.collected;
	const controlFiles = new Set(c.files_control.map((f) => f.path));
	const controlPrefs = new Set(c.prefs_control.map(prefKey));
	return [
		...c.files.map((f) => ({
			kind: "file" as const,
			key: f.path,
			change: f.change,
			in_control: controlFiles.has(f.path),
		})),
		...c.prefs.map((p) => ({
			kind: "pref" as const,
			key: prefKey(p),
			change: p.change,
			in_control: controlPrefs.has(prefKey(p)),
		})),
		...c.keychain_added.map((k) => ({
			kind: "keychain" as const,
			key: `${k.class}|${k.service}|${k.account}`,
			change: "added",
			in_control: false,
		})),
	];
}

function runRow(path: string, text: string, r: RunRecord): Row {
	const c = r.collected;
	const end = c.processes.end ?? [];
	return {
		accessibility_prompt: (c.windows.end ?? []).some(
			(w) => w.owner === "universalAccessAuthWarn",
		),
		app_version: r.app.version,
		ended_by: r.app.ended_by,
		evidence: "executed",
		files_changed: c.files.length,
		fixture: r.parameters.fixture,
		config: r.parameters.config,
		id: `GRN-${r.id}`,
		installer_dialog_seconds: c.developer_tools.installer_seen_seconds,
		keychain_added: c.keychain_added.length,
		owner: OWNER,
		persistent_sessions: r.parameters.persistent_sessions,
		prefs_changed: c.prefs.length,
		processes_at_end: [
			...new Set(end.map((p) => `${p.parent}>${p.name}`)),
		].sort(),
		processes_after_end: [
			...new Set((c.processes.after ?? []).map((p) => `${p.parent}>${p.name}`)),
		].sort(),
		record: path,
		record_sha256: sha256(text),
		saved_state_files: c.saved_state.files.length,
		sockets_at_end: (c.sockets.end ?? []).length,
		crash_records_added: c.files.filter(
			(f) =>
				f.change === "added" &&
				/\/\.local\/state\/yen\/crash\/[^/]+\.yencrash$|\/Library\/Logs\/DiagnosticReports\/.+\.ips$/.test(
					f.path,
				),
		).length,
	};
}

const edges = (list: { name: string; parent: string }[] | undefined) => [
	...new Set((list ?? []).map((p) => `${p.parent}>${p.name}`)),
];

function backingRun(r: RunRecord): BackingRun {
	const c = r.collected;
	return {
		id: r.id,
		sessions: r.parameters.persistent_sessions,
		fixture: r.parameters.fixture,
		config: r.parameters.config,
		version: r.app.version,
		endedBy: r.app.ended_by,
		windows: (c.windows.end ?? []).map((w) => w.owner),
		atEnd: edges(c.processes.end),
		afterEnd: edges(c.processes.after),
		sockets: c.sockets.end ?? [],
	};
}

const FIXTURE_MANIFEST = "rebuild/upgrade/fixture-manifest.json";
const CAPTURE = "rebuild/captures/reference-runtime.json";

/** The capture's `shell` block; a capture without names or identity fails the generator. */
export function captureShell(root: string): CaptureShell {
	const record = JSON.parse(readFileSync(join(root, CAPTURE), "utf8")) as {
		shell?: Partial<CaptureShell>;
	};
	const shell = record.shell;
	if (
		!shell ||
		!Array.isArray(shell.environment_names) ||
		shell.environment_names.length === 0 ||
		!shell.identity
	)
		throw new Error(`${CAPTURE} has no shell names or identity`);
	return {
		environment_names: shell.environment_names,
		identity: shell.identity,
	};
}

/**
 * The fill of each fixture coverage entry still marked phase2 or partial;
 * a missing fill, a fill for another entry, or a claimed rule that matched
 * no written item is a finding.
 */
export function coverageFills(
	root: string,
	matched: Map<string, unknown[]>,
): { fills: Record<string, unknown>[]; findings: string[] } {
	const manifest = JSON.parse(
		readFileSync(join(root, FIXTURE_MANIFEST), "utf8"),
	) as {
		coverage: Record<string, { status: string }>;
	};
	const open = Object.entries(manifest.coverage)
		.filter(([, c]) => c.status === "phase2" || c.status === "partial")
		.map(([id, c]) => ({ id, status: c.status }));
	const findings: string[] = [];
	const ids = new Set(open.map((o) => o.id));
	for (const id of Object.keys(COVERAGE_FILLS))
		if (!ids.has(id))
			findings.push(`coverage fill for ${id}, which is not phase2 or partial`);
	const fills = open.map(({ id, status }) => {
		const fill = COVERAGE_FILLS[id];
		if (!fill) {
			findings.push(`no coverage fill for ${id}`);
			return { id, status, captured: null, shown_by: null, remains: null };
		}
		if (fill.shown_by && (matched.get(fill.shown_by)?.length ?? 0) === 0)
			findings.push(
				`coverage fill ${id} cites ${fill.shown_by}, which matched nothing`,
			);
		return { id, status, ...fill };
	});
	return { fills, findings };
}

/** Paths, keys and digests that differ between runs of one configuration. */
export function variance(runs: RunRecord[]): Record<string, unknown>[] {
	const groups = new Map<string, RunRecord[]>();
	for (const r of runs) {
		const key = canonicalJson({ ...r.parameters, app: r.app.sha256 });
		groups.set(key, [...(groups.get(key) ?? []), r]);
	}
	const out: Record<string, unknown>[] = [];
	for (const group of groups.values()) {
		if (group.length < 2) continue;
		const [a, b] = group as [RunRecord, RunRecord];
		const files = (r: RunRecord) =>
			new Map(
				r.collected.files.map((f) => [`${f.path} ${f.change}`, f.sha256]),
			);
		const fa = files(a);
		const fb = files(b);
		const prefs = (r: RunRecord) => new Set(r.collected.prefs.map(prefKey));
		const pa = prefs(a);
		const pb = prefs(b);
		out.push({
			runs: [a.id, b.id],
			files_only_first: [...fa.keys()].filter((k) => !fb.has(k)).sort(),
			files_only_second: [...fb.keys()].filter((k) => !fa.has(k)).sort(),
			files_digest_differs: [...fa.keys()]
				.filter((k) => fb.has(k) && fa.get(k) !== fb.get(k) && fa.get(k) !== "")
				.sort(),
			prefs_only_first: [...pa].filter((k) => !pb.has(k)).sort(),
			prefs_only_second: [...pb].filter((k) => !pa.has(k)).sort(),
		});
	}
	return out;
}

/** Everything the generator writes; throws on any reconciliation finding. */
export function build(root: string): {
	outputs: [string, string][];
	findings: string[];
	counts: Record<string, number>;
} {
	const runs = readRuns(root);
	const items = mergeItems(
		runs.map(({ record }) => ({ run: record.id, items: runItems(record) })),
	);
	const upsIds = new Set(
		readRows(root, STATE_ROWS).map((row) => String(row.id)),
	);
	const rules = [
		...prefRules(),
		...locationRules(),
		...rwsRules(),
		...EXEMPTIONS.map((e) => ({ id: e.id, kind: e.kind, pattern: e.pattern })),
	];
	const findings: string[] = [];
	for (const rule of rules) {
		if (rule.id.startsWith("UPS-") && !upsIds.has(rule.id))
			findings.push(`rule names unknown row ${rule.id}`);
	}
	const result = reconcile(items, rules);
	findings.push(...result.findings);
	const coverage = coverageFills(root, result.byRule);
	findings.push(...coverage.findings);
	const rwsRows: Row[] = RWS_ENTRIES.map((entry) => {
		const matched = result.byRule.get(entry.id) ?? [];
		return {
			carry: entry.carry,
			evidence: "executed",
			example: matched[0]?.key ?? null,
			id: entry.id,
			item_kind: entry.kind,
			matched: matched.length,
			notes: entry.notes,
			owner: OWNER,
			pattern: entry.pattern.source,
			related: entry.related,
			runs: [...new Set(matched.flatMap((m) => m.runs))].sort(),
			writer: entry.writer,
		};
	});
	const grnRows = runs.map(({ path, text, record }) =>
		runRow(path, text, record),
	);
	const byRule = [...result.byRule.entries()]
		.map(([id, matched]) => ({
			id,
			items: matched.length,
			in_control: matched.filter((m) => m.in_control).length,
			kinds: [...new Set(matched.map((m) => m.kind))].sort(),
			runs: [...new Set(matched.flatMap((m) => m.runs))].sort(),
		}))
		.sort((a, b) => (a.id < b.id ? -1 : 1));
	const rwsText = canonicalJsonl(rwsRows);
	const grnText = canonicalJsonl(grnRows);
	const counts = {
		runs: runs.length,
		items: items.length,
		files: items.filter((i) => i.kind === "file").length,
		prefs: items.filter((i) => i.kind === "pref").length,
		keychain: items.filter((i) => i.kind === "keychain").length,
		matched_ups: result.matches.filter((m) => m.rule?.startsWith("UPS-"))
			.length,
		matched_rws: result.matches.filter((m) => m.rule?.startsWith("RWS-"))
			.length,
		exempt: result.matches.filter((m) => m.rule?.startsWith("exempt.")).length,
		unmatched: result.matches.filter((m) => m.candidates.length === 0).length,
	};
	const record = canonicalJson({
		counts,
		coverage_fills: coverage.fills,
		exemptions: EXEMPTIONS.map((e) => ({
			id: e.id,
			kind: e.kind,
			pattern: e.pattern.source,
			reason: e.reason,
		})),
		generator: "scripts/rebuild/29-guest-reconcile.ts",
		grn_sha256: sha256(grnText),
		matched_by_rule: byRule,
		runs: runs.map(({ path, text }) => ({ path, sha256: sha256(text) })),
		rws_sha256: sha256(rwsText),
		probes: readProbes(root),
		variance: variance(runs.map((r) => r.record)),
	});
	const shell = shellBacking(readShellProbes(root), captureShell(root));
	findings.push(...shell.findings);
	const backing = canonicalJson(
		runtimeBacking(
			runs.map(({ record }) => backingRun(record)),
			findings.length === 0,
			shell,
		),
	);
	return {
		outputs: [
			[GRN_ROWS, grnText],
			[RWS_ROWS, rwsText],
			[RECONCILE_RECORD, record],
			[RUNTIME_BACKING, backing],
		],
		findings,
		counts,
	};
}

function main(): void {
	const check = process.argv.includes("--check");
	const forbid = forbidFromArgs();
	const { outputs, findings, counts } = build(REPO_ROOT);
	for (const [path, text] of outputs) {
		for (const f of privateTokenFindings(text, {
			privacy: machinePrivacyContext(),
			forbid,
		}))
			findings.push(`${path}: ${f.problem}`);
	}
	for (const { path, text } of readRuns(REPO_ROOT)) {
		for (const f of privateTokenFindings(text, {
			privacy: machinePrivacyContext(),
			forbid,
		}))
			findings.push(`${path}: ${f.problem}`);
	}
	for (const f of findings) console.error(`FAIL ${f}`);
	const receipt = Object.entries(counts)
		.map(([k, v]) => `${k}=${v}`)
		.join(" ");
	if (findings.length > 0) {
		console.error(
			`FAIL|guest-reconcile|${receipt} findings=${findings.length}`,
		);
		process.exit(1);
	}
	const stale = writeOrCheck(REPO_ROOT, outputs, check);
	if (check && stale > 0) {
		console.error(`FAIL|guest-reconcile|${receipt} stale=${stale}`);
		process.exit(1);
	}
	console.log(
		`RAN|guest-reconcile|${receipt} findings=0 ${check ? "stale=0" : `written=${stale}`}`,
	);
}

if (import.meta.main) main();
