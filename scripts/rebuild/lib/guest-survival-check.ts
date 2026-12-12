// The rules of the session-survival records (`_docs/16-rebuild.md` → Session
// survival in the guest). A transition passes only when the zmx daemon and
// the pane shell are the same processes (PID and start) before and after it,
// the shell's trap answers with the same nonce digest from the same PID, the
// counter the shell advances never restarts and never pauses longer than
// COUNTER_GAP_SECONDS, the app runs the expected executable before and after,
// and the relaunched app holds a client of the session that was absent while
// no app ran. The answers and samples must be in order, the app must end by
// the planned method, and the daemon only where the plan ends it. The rules
// read only the recorded facts, so `--check` judges the committed records
// offline and compares with what each record claims.

import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import {
	canonicalJsonl,
	machinePrivacyContext,
	type Row,
} from "../../lib/rebuild-data";
import { privateTokenFindings } from "../17-guest-evaluation";
import type { AdmittedBuild } from "./candidate-builds";
import type {
	AppKind,
	EndMethod,
	Sample,
	StateSnapshot,
	TrapAnswer,
} from "./guest-survival";
import { SURVIVAL_KIND } from "./guest-survival";
import { signedCandidate } from "./signed-candidate";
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

/** One build of the candidate that a guest run may install, by the digests a record states. */
export type CandidatePin = Pick<
	AdmittedBuild,
	"tar_sha256" | "manifest_sha256" | "commit" | "executable_sha256"
>;

export interface Pins {
	release: { dmg_sha256: string; version: string; executable_sha256: string };
	/** The build a record or run is judged by: the first, or the one `pinsOfBuild` chose. */
	candidate: CandidatePin;
	/** Every build a guest run may install: the signed copy (`signed-candidate.ts`). */
	builds: CandidatePin[];
}

function readJson<T>(root: string, path: string): T {
	return JSON.parse(readFileSync(join(root, path), "utf8")) as T;
}

/** The pinned release: `rebuild/reference.json` and its captured bundle. */
export function releasePins(root: string): Pins["release"] {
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
	if (!releaseExe) throw new Error("a pinned executable digest is missing");
	return {
		dmg_sha256: ref.release.sha256,
		version: ref.release.version,
		executable_sha256: releaseExe,
	};
}

/** The pinned release and the candidate of the guest runs, which is the signed copy that the receipt names (`signed-candidate.ts`). */
export function readPins(root: string): Pins {
	const b = signedCandidate(root);
	const candidate: CandidatePin = {
		tar_sha256: b.tar_sha256,
		manifest_sha256: b.manifest_sha256,
		commit: b.commit,
		executable_sha256: b.executable_sha256,
	};
	return { release: releasePins(root), candidate, builds: [candidate] };
}

/**
 * The pins with the candidate build whose tar digest is `tarSha256`, so that
 * every other digest of a record or run is judged against that build alone.
 * Without such a build the first stays, and it refuses the record by its tar.
 */
export function pinsOfBuild(pins: Pins, tarSha256: string | undefined): Pins {
	const build = pins.builds.find((b) => b.tar_sha256 === tarSha256);
	return build ? { ...pins, candidate: build } : pins;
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

/** One launch of the run: the app, its PID and whether AppKit had saved state to restore. */
export interface Launch {
	app: AppKind | null;
	pid: number | null;
	restored_state: boolean | null;
}

export interface SurvivalRecord {
	kind: typeof SURVIVAL_KIND;
	id: string;
	probe: string;
	evidence: string;
	launches: Launch[];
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

/** The before answer comes before the app ended and the after answer after it, so one answer cannot stand for both. */
function trapsInOrder(t: TransitionRecord): boolean {
	const before = t.before.trap?.t ?? null;
	const after = t.after.trap?.t ?? null;
	const ended = t.gone.sample.t;
	return before !== null && after !== null && before < ended && ended < after;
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
		trap:
			trapHolds(t.before.trap, set) &&
			trapHolds(t.after.trap, set) &&
			trapsInOrder(t),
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

/** The facts a transition's proof lacks: a sample, a trap answer, the counter, the end or the judgment. */
export function missingProof(t: TransitionRecord): string[] {
	const out: string[] = [];
	const at = (o: Observed | undefined, name: string, trap: boolean) => {
		if (!o?.sample) return out.push(`${name} sample`);
		const sample = o.sample as unknown as Record<string, unknown>;
		for (const k of SAMPLE_KEYS)
			if (sample[k] === undefined || sample[k] === null)
				out.push(`${name} ${k}`);
		if (trap && !o.trap) out.push(`${name} trap answer`);
	};
	at(t.before, "before", true);
	at(t.gone, "gone", false);
	at(t.after, "after", true);
	if (!Array.isArray(t.counter) || t.counter.length === 0)
		out.push("counter lines");
	if (!t.end?.method || !t.end?.ended_by) out.push("end");
	if (!Array.isArray(t.failed) || typeof t.result !== "string")
		out.push("judgment");
	return out;
}

const listOf = <T>(value: unknown): T[] =>
	Array.isArray(value) ? (value as T[]) : [];
const transitionsOf = (r: SurvivalRecord) =>
	listOf<TransitionRecord>(r.transitions);

function appFindings(r: SurvivalRecord, pins: Pins): string[] {
	const out: string[] = [];
	const rel = r.apps?.release;
	if (
		rel?.dmg_sha256 !== pins.release.dmg_sha256 ||
		rel?.version !== pins.release.version ||
		rel?.executable_sha256 !== pins.release.executable_sha256
	)
		out.push("not the pinned release");
	const usesCandidate = transitionsOf(r).some(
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
	const got = transitionsOf(r).map(
		(t) => `${t.id}:${t.to}:${t.end?.method}:${t.expect}`,
	);
	const want = plan.transitions.map(
		(t) => `${t.id}:${t.to}:${t.end}:${t.expect}`,
	);
	if (got.join(",") !== want.join(","))
		return [
			`transitions ${got.join(",") || "none"} are not the plan's ${want.join(",")}`,
		];
	return [
		...transitionsOf(r).flatMap((t, i) =>
			endFindings(t, plan.transitions[i] as PlannedTransition),
		),
		...launchFindings(r, plan),
	];
}

/** The app ended by the planned method, and the harness ended the daemon only where the plan says so. */
function endFindings(
	t: TransitionRecord,
	planned: PlannedTransition,
): string[] {
	const out: string[] = [];
	if (t.end?.ended_by !== planned.end)
		out.push(
			`${t.id}: the app ended by ${t.end?.ended_by ?? "nothing"}, not by the planned ${planned.end}`,
		);
	if (planned.end === "quit" && t.end?.quit_request !== "sent")
		out.push(
			`${t.id}: the quit request was ${t.end?.quit_request ?? "absent"}, not sent`,
		);
	const ended = t.daemon_end !== null && t.daemon_end !== undefined;
	if (planned.endDaemon && t.daemon_end?.daemon_gone !== true)
		out.push(`${t.id}: the harness did not end the daemon as planned`);
	if (!planned.endDaemon && ended)
		out.push(
			`${t.id}: the daemon was ended in a transition that does not plan it`,
		);
	return out;
}

/** One launch per app of the plan, with the PID the samples saw and AppKit's restore decision. */
function launchFindings(r: SurvivalRecord, plan: SurvivalPlan): string[] {
	const ts = transitionsOf(r);
	const want = [
		`${plan.start}:${ts[0]?.before?.sample?.app?.pid}`,
		...ts.map((t) => `${t.to}:${t.after?.sample?.app?.pid}`),
	];
	const launches = listOf<Launch>(r.launches);
	const got = launches.map((l) => `${l?.app}:${l?.pid}`);
	if (got.join(",") !== want.join(","))
		return [
			`the launches are not the run's: ${got.join(",") || "none"}, not ${want.join(",")}`,
		];
	return launches.flatMap((l, i) =>
		typeof l.restored_state === "boolean"
			? []
			: [`launch ${i + 1} has no restore decision`],
	);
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
	if (r.counter_gap_seconds !== COUNTER_GAP_SECONDS)
		out.push(`${t.id}: another counter bound than ${COUNTER_GAP_SECONDS} s`);
	if (
		!(t.before.sample.t < t.gone.sample.t && t.gone.sample.t < t.after.sample.t)
	)
		out.push(`${t.id}: the samples are out of order`);
	return [
		...out,
		...judgmentFindings(t, failedFacts(t, r.set, pins, r.counter_gap_seconds)),
	];
}

/** What the judged facts say against the record's claim and against what the plan expects. */
function judgmentFindings(t: TransitionRecord, failed: Fact[]): string[] {
	const out: string[] = [];
	const result = failed.length === 0 ? "pass" : "fail";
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
	allPins: Pins,
	forbid: string[],
	plans: Record<string, SurvivalPlan> = SURVIVAL_RUNS,
): string[] {
	const r = JSON.parse(text) as SurvivalRecord;
	const pins = pinsOfBuild(allPins, r.apps?.candidate?.tar_sha256);
	const out: string[] = [];
	const plan = plans[r.id];
	if (!plan) return [`${path}: ${r.id} is not a declared survival run`];
	out.push(...appFindings(r, pins), ...planFindings(r, plan));
	if (r.evidence !== "executed") out.push("the record is not an executed run");
	if (r.finished !== true || r.cleanup?.deleted !== true)
		out.push("the run did not finish or left its clone");
	const hasSet =
		/^[0-9a-f]{64}$/.test(r.set?.digest ?? "") && r.set?.session === "present";
	if (!hasSet) out.push("no nonce digest or no session in the set line");
	if (r.set?.nonce_type !== "scalar")
		out.push(
			`the nonce is ${r.set?.nonce_type ?? "absent"}, not an unexported scalar`,
		);
	if (!Array.isArray(r.state) || r.state.length < transitionsOf(r).length + 2)
		out.push("a state snapshot is missing");
	// A transition is judged against the set line, so a record without one stops at that finding.
	if (hasSet)
		for (const t of transitionsOf(r))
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

/** Every finding of the survival records under `root`, and whether the committed rows are theirs. */
export function checkFindings(
	root: string,
	forbid: string[],
): { findings: string[]; files: SurvivalFile[]; rows: string } {
	const pins = readPins(root);
	const files = readSurvivalRecords(root);
	const findings = [
		...countFindings(files),
		...files.flatMap((f) => recordFindings(f.path, f.text, pins, forbid)),
	];
	const rows = survivalRows(files);
	const path = join(root, SURVIVAL_ROWS);
	if (!existsSync(path) || readFileSync(path, "utf8") !== rows)
		findings.push(`${SURVIVAL_ROWS} is stale`);
	return { findings, files, rows };
}

/** One row per transition and fact (`session-survival`, SSV); a transition whose proof lacks a fact has a finding and no rows. */
export function survivalRows(files: SurvivalFile[]): string {
	return canonicalJsonl(
		files.flatMap((f) => {
			const r = f.record as unknown as SurvivalRecord;
			return transitionsOf(r)
				.filter((t) => missingProof(t).length === 0)
				.flatMap((t) => FACTS.map((fact) => factRow(f.path, r, t, fact)));
		}),
	);
}
