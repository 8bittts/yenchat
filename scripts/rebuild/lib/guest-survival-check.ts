// The rules of the session-survival records (`_docs/16-rebuild.md` → Session
// survival in the guest). A transition passes only when the zmx daemon and
// the pane shell are the same processes (PID and start) before and after it,
// the shell's trap answers with the same nonce digest from the same PID, the
// counter the shell advances never restarts and never pauses longer than
// COUNTER_GAP_SECONDS, the app runs the expected executable before and after,
// and the relaunched app holds a client of the session that was absent while
// no app ran. The rules read only the recorded facts, so `--check` judges the
// committed records offline and compares with what each record claims.

import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import {
	canonicalJsonl,
	machinePrivacyContext,
	type Row,
} from "../../lib/rebuild-data";
import { privateTokenFindings } from "../17-guest-evaluation";
import type {
	AppKind,
	EndMethod,
	Sample,
	StateSnapshot,
	TrapAnswer,
} from "./guest-survival";
import { SURVIVAL_KIND } from "./guest-survival";
import { rowId } from "./tree";

export { SURVIVAL_KIND };
export const PROBES_DIR = "rebuild/guest/probes";
export const SURVIVAL_ROWS = "rebuild/rows/session-survival.jsonl";
export const OWNER = "_docs/16-rebuild.md";
/** The longest pause the counter may have across a transition. */
export const COUNTER_GAP_SECONDS = 5;

export interface PlannedTransition {
	id: string;
	to: AppKind;
	end: EndMethod;
	/** The negative control ends the recorded daemon before the relaunch. */
	endDaemon?: boolean;
	expect: "pass" | "fail";
}

export interface SurvivalPlan {
	start: AppKind;
	transitions: PlannedTransition[];
}

/** One clone per run, one guest at a time; the record is `rebuild/guest/probes/<run>.json`. */
export const SURVIVAL_RUNS: Record<string, SurvivalPlan> = {
	"sv-same": {
		start: "release",
		transitions: [
			{ id: "same-quit", to: "release", end: "quit", expect: "pass" },
			{ id: "same-kill", to: "release", end: "kill", expect: "pass" },
		],
	},
	"sv-upgrade": {
		start: "release",
		transitions: [
			{ id: "upgrade", to: "candidate", end: "quit", expect: "pass" },
			{ id: "rollback", to: "release", end: "quit", expect: "pass" },
		],
	},
	"sv-upgrade-kill": {
		start: "release",
		transitions: [
			{ id: "upgrade-kill", to: "candidate", end: "kill", expect: "pass" },
			{ id: "rollback-kill", to: "release", end: "kill", expect: "pass" },
		],
	},
	"sv-killed": {
		start: "release",
		transitions: [
			{
				id: "killed",
				to: "candidate",
				end: "kill",
				endDaemon: true,
				expect: "fail",
			},
		],
	},
};

/** The facts every transition is judged by, in report order. */
export const FACTS = [
	"app-before",
	"app-gone",
	"app-after",
	"daemon",
	"shell",
	"trap",
	"counter",
	"client",
] as const;
export type Fact = (typeof FACTS)[number];

/** The facts a negative control must fail by: ending the daemon ends the session. */
export const NEGATIVE_FACTS: Fact[] = ["daemon", "shell", "trap", "counter"];

export interface Pins {
	release: { dmg_sha256: string; version: string; executable_sha256: string };
	candidate: {
		tar_sha256: string;
		manifest_sha256: string;
		commit: string;
		executable_sha256: string;
	};
}

function readJson<T>(root: string, path: string): T {
	return JSON.parse(readFileSync(join(root, path), "utf8")) as T;
}

/** The pinned release (`rebuild/reference.json` and its captured bundle) and candidate (`root.json`, `parity-bundle.json`). */
export function readPins(root: string): Pins {
	const ref = readJson<{ release: { sha256: string; version: string } }>(
		root,
		"rebuild/reference.json",
	);
	const files = readFileSync(
		join(root, "rebuild/captures/reference-artifact-files.jsonl"),
		"utf8",
	)
		.split("\n")
		.filter(Boolean)
		.map((l) => JSON.parse(l) as { path: string; sha256?: string });
	const releaseExe = files.find((f) => f.path === "Contents/MacOS/yen")?.sha256;
	const rootJson = readJson<{
		commit: string;
		bundle: { manifest_sha256: string };
		bundle_manifest: { path: string; sha256?: string }[];
	}>(root, "rebuild/build/candidate/root.json");
	const candExe = rootJson.bundle_manifest.find(
		(e) => e.path === "Contents/MacOS/yen",
	)?.sha256;
	const parity = readJson<{ tar_sha256: string }>(
		root,
		"rebuild/build/candidate/parity-bundle.json",
	);
	if (!releaseExe || !candExe)
		throw new Error("a pinned executable digest is missing");
	return {
		release: {
			dmg_sha256: ref.release.sha256,
			version: ref.release.version,
			executable_sha256: releaseExe,
		},
		candidate: {
			tar_sha256: parity.tar_sha256,
			manifest_sha256: rootJson.bundle.manifest_sha256,
			commit: rootJson.commit,
			executable_sha256: candExe,
		},
	};
}

export interface SetLine {
	digest: string;
	pid: number;
	session: "present" | "none";
	nonce_type: string;
}

export interface Observed {
	sample: Sample;
	trap?: TrapAnswer;
}

export interface TransitionRecord {
	id: string;
	from: AppKind;
	to: AppKind;
	end: { method: EndMethod; ended_by: string; quit_request: string | null };
	daemon_end: { daemon_gone: boolean; shell_gone: boolean } | null;
	replaced: boolean;
	client_wait: { found: boolean; seconds: number };
	before: Observed;
	gone: Observed;
	after: Observed;
	/** The counter's lines from the last one before the transition to the last one at the after sample: `[n, seconds after the first launch]`. */
	counter: [number, number][];
	expect: "pass" | "fail";
	result: "pass" | "fail";
	failed: Fact[];
}

export interface SurvivalRecord {
	kind: typeof SURVIVAL_KIND;
	id: string;
	probe: string;
	finished: boolean;
	apps: {
		release: { dmg_sha256: string; version: string; executable_sha256: string };
		candidate: {
			tar_sha256: string;
			manifest_sha256: string;
			commit: string;
			archive_sha256: string;
			executable_sha256: string;
		} | null;
	};
	set: SetLine;
	counter_gap_seconds: number;
	transitions: TransitionRecord[];
	state: StateSnapshot[];
	cleanup: { deleted?: boolean };
}

export function expectedExe(pins: Pins, kind: AppKind): string {
	return kind === "release"
		? pins.release.executable_sha256
		: pins.candidate.executable_sha256;
}

const same = (a: number | null, b: number | null) => a !== null && a === b;

/** The counter rule: consecutive, no restart, no pause past the bound, and still counting at the after sample. */
export function counterHolds(
	series: [number, number][],
	before: Sample,
	after: Sample,
	bound: number,
): boolean {
	if (series.length < 2) return false;
	const first = series[0] as [number, number];
	const last = series[series.length - 1] as [number, number];
	if (first[0] !== before.counter.last_n || first[1] > before.t) return false;
	for (let i = 1; i < series.length; i++) {
		const [n, t] = series[i] as [number, number];
		const [pn, pt] = series[i - 1] as [number, number];
		if (n !== pn + 1 || t - pt > bound) return false;
	}
	return (
		last[0] === after.counter.last_n &&
		last[1] <= after.t + 0.01 &&
		after.t - last[1] <= bound
	);
}

function trapHolds(t: TrapAnswer | undefined, set: SetLine): boolean {
	return t?.answered === true && t.digest === set.digest && t.pid === set.pid;
}

/** The facts that fail for one transition; an empty list is a pass. */
export function failedFacts(
	t: TransitionRecord,
	set: SetLine,
	pins: Pins,
	bound = COUNTER_GAP_SECONDS,
): Fact[] {
	const b = t.before.sample;
	const g = t.gone.sample;
	const a = t.after.sample;
	const holds: Record<Fact, boolean> = {
		"app-before": b.app.alive && b.app.exe_sha256 === expectedExe(pins, t.from),
		"app-gone": !g.app.alive && same(g.app.pid, b.app.pid),
		"app-after":
			a.app.alive &&
			a.app.pid !== b.app.pid &&
			a.app.exe_sha256 === expectedExe(pins, t.to),
		daemon:
			b.daemon.alive &&
			g.daemon.alive &&
			a.daemon.alive &&
			same(a.daemon.pid, b.daemon.pid) &&
			same(g.daemon.pid, b.daemon.pid) &&
			same(a.daemon.start, b.daemon.start) &&
			same(g.daemon.start, b.daemon.start),
		shell:
			b.shell.alive &&
			a.shell.alive &&
			same(b.shell.pid, set.pid) &&
			same(a.shell.pid, set.pid) &&
			same(a.shell.start, b.shell.start) &&
			same(b.shell.ppid, b.daemon.pid) &&
			same(a.shell.ppid, b.daemon.pid) &&
			a.shell.name === "zsh",
		trap: trapHolds(t.before.trap, set) && trapHolds(t.after.trap, set),
		counter: counterHolds(t.counter, b, a, bound),
		client:
			g.client.count === 0 &&
			a.client.count >= 1 &&
			a.client.under_app &&
			a.client.pid !== null &&
			a.client.pid !== a.daemon.pid,
	};
	return FACTS.filter((f) => !holds[f]);
}

const SAMPLE_KEYS = [
	"label",
	"t",
	"app",
	"shell",
	"daemon",
	"client",
	"counter",
	"other_shells",
];

/** The facts a transition's proof lacks: a sample, a trap answer, the counter or the end. */
export function missingProof(t: TransitionRecord): string[] {
	const out: string[] = [];
	const at = (o: Observed | undefined, name: string, trap: boolean) => {
		if (!o?.sample) return out.push(`${name} sample`);
		for (const k of SAMPLE_KEYS)
			if (!(k in (o.sample as unknown as Record<string, unknown>)))
				out.push(`${name} ${k}`);
		if (trap && !o.trap) out.push(`${name} trap answer`);
	};
	at(t.before, "before", true);
	at(t.gone, "gone", false);
	at(t.after, "after", true);
	if (!Array.isArray(t.counter) || t.counter.length === 0)
		out.push("counter lines");
	if (!t.end?.method || !t.end?.ended_by) out.push("end");
	return out;
}

function appFindings(r: SurvivalRecord, pins: Pins): string[] {
	const out: string[] = [];
	const rel = r.apps?.release;
	if (
		rel?.dmg_sha256 !== pins.release.dmg_sha256 ||
		rel?.version !== pins.release.version ||
		rel?.executable_sha256 !== pins.release.executable_sha256
	)
		out.push("not the pinned release");
	const usesCandidate = (r.transitions ?? []).some(
		(t) => t.from === "candidate" || t.to === "candidate",
	);
	const c = r.apps?.candidate;
	if (
		usesCandidate &&
		(c?.tar_sha256 !== pins.candidate.tar_sha256 ||
			c?.manifest_sha256 !== pins.candidate.manifest_sha256 ||
			c?.commit !== pins.candidate.commit ||
			c?.executable_sha256 !== pins.candidate.executable_sha256)
	)
		out.push("not the pinned candidate");
	return out;
}

function planFindings(r: SurvivalRecord, plan: SurvivalPlan): string[] {
	const got = (r.transitions ?? []).map(
		(t) => `${t.id}:${t.to}:${t.end?.method}:${t.expect}`,
	);
	const want = plan.transitions.map(
		(t) => `${t.id}:${t.to}:${t.end}:${t.expect}`,
	);
	return got.join(",") === want.join(",")
		? []
		: [
				`transitions ${got.join(",") || "none"} are not the plan's ${want.join(",")}`,
			];
}

function transitionFindings(
	r: SurvivalRecord,
	t: TransitionRecord,
	pins: Pins,
): string[] {
	const missing = missingProof(t);
	if (missing.length > 0)
		return [`${t.id}: the proof lacks ${missing.join(", ")}`];
	const out: string[] = [];
	const failed = failedFacts(t, r.set, pins, r.counter_gap_seconds);
	const result = failed.length === 0 ? "pass" : "fail";
	if (r.counter_gap_seconds !== COUNTER_GAP_SECONDS)
		out.push(`${t.id}: another counter bound than ${COUNTER_GAP_SECONDS} s`);
	if (t.result !== result || t.failed.join(",") !== failed.join(","))
		out.push(
			`${t.id}: the record says ${t.result} (${t.failed.join(",") || "none"}), the facts say ${result} (${failed.join(",") || "none"})`,
		);
	if (t.expect === "pass" && result !== "pass")
		out.push(`${t.id}: fails ${failed.join(", ")}`);
	if (t.expect === "fail") {
		if (result === "pass") out.push(`${t.id}: the negative control passed`);
		const notFailed = NEGATIVE_FACTS.filter((f) => !failed.includes(f));
		if (result === "fail" && notFailed.length > 0)
			out.push(
				`${t.id}: the negative control does not fail by ${notFailed.join(", ")}`,
			);
	}
	return out;
}

/** Why one survival record cannot stand: pins, plan, finish, proof, judgment and privacy. */
export function recordFindings(
	path: string,
	text: string,
	pins: Pins,
	forbid: string[],
	plans: Record<string, SurvivalPlan> = SURVIVAL_RUNS,
): string[] {
	const r = JSON.parse(text) as SurvivalRecord;
	const out: string[] = [];
	const plan = plans[r.id];
	if (!plan) return [`${path}: ${r.id} is not a declared survival run`];
	out.push(...appFindings(r, pins), ...planFindings(r, plan));
	if (r.finished !== true || r.cleanup?.deleted !== true)
		out.push("the run did not finish or left its clone");
	if (
		!/^[0-9a-f]{64}$/.test(r.set?.digest ?? "") ||
		r.set?.session !== "present"
	)
		out.push("no nonce digest or no session in the set line");
	if (r.set?.nonce_type !== "scalar")
		out.push(
			`the nonce is ${r.set?.nonce_type ?? "absent"}, not an unexported scalar`,
		);
	if (
		!Array.isArray(r.state) ||
		r.state.length < (r.transitions?.length ?? 0) + 2
	)
		out.push("a state snapshot is missing");
	for (const t of r.transitions ?? [])
		out.push(...transitionFindings(r, t, pins));
	for (const f of privateTokenFindings(text, {
		privacy: machinePrivacyContext(),
		forbid,
	}))
		out.push(f.problem);
	return out.map((f) => (f.startsWith(path) ? f : `${path}: ${f}`));
}

export interface SurvivalFile {
	path: string;
	text: string;
	record: Record<string, unknown>;
}

/** The committed survival records, found by their declared `kind`. */
export function readSurvivalRecords(root: string): SurvivalFile[] {
	const dir = join(root, PROBES_DIR);
	if (!existsSync(dir)) return [];
	const out: SurvivalFile[] = [];
	for (const name of readdirSync(dir)
		.filter((n) => n.endsWith(".json"))
		.sort()) {
		const text = readFileSync(join(dir, name), "utf8");
		const record = JSON.parse(text) as Record<string, unknown>;
		if (record.kind === SURVIVAL_KIND)
			out.push({ path: `${PROBES_DIR}/${name}`, text, record });
	}
	return out;
}

/** Every declared run needs exactly one record, and every record a declared run. */
export function countFindings(
	files: SurvivalFile[],
	plans: Record<string, SurvivalPlan> = SURVIVAL_RUNS,
): string[] {
	const out: string[] = [];
	for (const id of Object.keys(plans)) {
		const n = files.filter((f) => f.record.id === id).length;
		if (n !== 1) out.push(`${id}: ${n} committed records, not 1`);
	}
	return out;
}

const alive = (p: { alive: boolean }) => (p.alive ? "alive" : "gone");
const appText = (o: Observed) =>
	`pid ${o.sample.app.pid ?? "none"} ${alive(o.sample.app)} exe ${o.sample.app.exe_sha256?.slice(0, 12) ?? "none"}`;

/** How a row shows one fact of one sample. */
const SHOW: Record<Fact, (o: Observed, t: TransitionRecord) => string> = {
	"app-before": appText,
	"app-gone": appText,
	"app-after": appText,
	daemon: ({ sample: s }) =>
		`pid ${s.daemon.pid ?? "none"} ${alive(s.daemon)} start ${s.daemon.start ?? "none"} ${s.daemon.name ?? ""}`.trim(),
	shell: ({ sample: s }) =>
		`pid ${s.shell.pid ?? "none"} ${alive(s.shell)} start ${s.shell.start ?? "none"} parent ${s.shell.ppid ?? "none"}`,
	trap: ({ trap }) =>
		trap?.answered
			? `digest ${trap.digest?.slice(0, 12)} pid ${trap.pid}`
			: `no answer (${trap?.reason ?? "not asked"})`,
	counter: ({ sample: s }, t) =>
		`n ${s.counter.last_n ?? "none"} at ${s.counter.last_t ?? "none"} s (sample ${s.t} s, ${t.counter.length} lines in the window)`,
	client: ({ sample: s }) =>
		`${s.client.count} client(s), under the app: ${s.client.under_app ? "yes" : "no"}${s.client.name ? ` (${s.client.name})` : ""}`,
};

/** The two samples a fact's row compares. */
function sides(fact: Fact, t: TransitionRecord): [Observed, Observed] {
	if (fact === "app-before") return [t.before, t.before];
	if (fact === "app-gone") return [t.before, t.gone];
	return [t.before, t.after];
}

function factRow(
	path: string,
	r: SurvivalRecord,
	t: TransitionRecord,
	fact: Fact,
): Row {
	const [from, to] = sides(fact, t);
	return {
		id: rowId("SSV", `${r.id}.${t.id}.${fact}`),
		owner: OWNER,
		evidence: "executed",
		after: SHOW[fact](to, t),
		before: SHOW[fact](from, t),
		end: t.end.ended_by,
		expect: t.expect,
		fact,
		from: t.from,
		record: path,
		result: t.failed.includes(fact) ? "fails" : "holds",
		to: t.to,
		transition: t.id,
	};
}

/** One row per transition and fact (`session-survival`, SSV). */
export function survivalRows(files: SurvivalFile[]): string {
	return canonicalJsonl(
		files.flatMap((f) => {
			const r = f.record as unknown as SurvivalRecord;
			return (r.transitions ?? []).flatMap((t) =>
				FACTS.map((fact) => factRow(f.path, r, t, fact)),
			);
		}),
	);
}
