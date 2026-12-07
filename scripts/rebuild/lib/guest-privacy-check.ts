// The rules of the privacy and reliability records (`_docs/16-rebuild.md` →
// Privacy and reliability in the guest). Three kinds of finding:
//
// - the run proves nothing: another bundle, another plan, a missing control,
//   too few samples, a launch shorter than the declared time, a command that
//   never started;
// - a broken rule of the product: a listener, a remote end outside the two
//   allowed classes, a file another user can open, a crash record, a hang, a
//   process left behind, a host key taken. It stands only when KNOWN_BREAKS
//   names it, and never when the candidate breaks what 1.313 keeps;
// - a fact where the candidate differs from 1.313, which stands only when
//   PRIVACY_CAUSES names its cause.
//
// The record states its breaks and differences, and each must equal what the
// facts give, values included.

import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import {
	canonicalJson,
	canonicalJsonl,
	machinePrivacyContext,
	type Row,
} from "../../lib/rebuild-data";
import { privateTokenFindings } from "../17-guest-evaluation";
import {
	APPS,
	type App,
	CYCLE_IDS,
	CYCLE_SECONDS,
	type Cycle,
	type DetectFacts,
	FILE_CONTROL_PATH,
	type FileFact,
	LAUNCHES,
	type Launch,
	type LaunchId,
	LEFT_OPEN,
	LOAD_STALL_SECONDS,
	MIN_CONTROL_SAMPLES,
	MIN_CYCLE_SAMPLES,
	MIN_SAMPLES,
	type Offline,
	PRIVACY_KIND,
	type Probe,
	planSha256,
	SSH_CASES,
	type SshCase,
	type SshResult,
	WATCH_SECONDS,
	type Watch,
} from "./guest-privacy";
import { type Pins, readPins } from "./guest-survival-check";
import { rowId } from "./tree";

/** Each committed record and the app its run puts first. */
export const PRIVACY_RECORD = "rebuild/guest/privacy/privacy.json";
export const PRIVACY_REVERSE = "rebuild/guest/privacy/privacy-reverse.json";
export const PRIVACY_RECORDS: Record<string, App> = {
	[PRIVACY_RECORD]: "release",
	[PRIVACY_REVERSE]: "candidate",
};
export const PRIVACY_ROWS = "rebuild/rows/guest-privacy.jsonl";
export const OWNER = "_docs/16-rebuild.md";

export interface Difference {
	subject: string;
	field: string;
	release: string;
	candidate: string;
	cause: string | null;
}

export interface Break {
	app: App;
	rule: string;
	subject: string;
	value: string;
	/** The entry of KNOWN_BREAKS that names it. */
	known: string | null;
}

export interface Control extends Watch {
	left_after_end: number;
}

export interface SshFacts {
	exe_sha256: string;
	/** Whether the command had a terminal to ask on; it must not. */
	terminal: string;
	cases: Record<string, SshResult>;
}

export interface RunStep {
	name: string;
	seconds?: number;
	markers: Record<string, string>;
}

export interface PrivacyRecord {
	kind: string;
	id: string;
	evidence: string;
	finished: boolean;
	generator: string;
	plan_sha256: string;
	apps: {
		release: { dmg_sha256: string; version: string; executable_sha256: string };
		candidate: {
			archive_sha256: string;
			codesign: string;
			commit: string;
			executable_sha256: string;
			gatekeeper: string;
			manifest_sha256: string;
			signature: string;
			tar_sha256: string;
		};
	};
	boot: unknown;
	cleanup: Record<string, unknown>;
	host_before: unknown;
	idle_wait_seconds: number;
	steps: RunStep[];
	controls: Record<App, Control>;
	launches: Record<LaunchId, Record<App, Launch>>;
	cycles: Record<string, Record<App, Cycle>>;
	files: Record<App, FileFact[]>;
	/** The run's own file in the shared temporary folder, as the same snapshot saw it. */
	file_control: Record<App, FileFact | null>;
	detect: Record<App, DetectFacts | null>;
	ssh: Record<App, SshFacts>;
	offline: Record<App, Offline>;
	left_open: Record<string, string>;
	breaks: Break[];
	differences: Difference[];
}

export interface Cause {
	id: string;
	/** The fact that makes the difference expected, and where it is shown. */
	fact: string;
	/** The difference follows the run order, so each committed run must show it. */
	order?: true;
	explains: (d: Omit<Difference, "cause">, first: App | null) => boolean;
}

export interface KnownBreak {
	id: string;
	fact: string;
	names: (b: Omit<Break, "known">) => boolean;
}

export const PRIVACY_CAUSES: Cause[] = [];
export const KNOWN_BREAKS: KnownBreak[] = [];

export interface Tables {
	causes: Cause[];
	breaks: KnownBreak[];
}
export const TABLES: Tables = {
	causes: PRIVACY_CAUSES,
	breaks: KNOWN_BREAKS,
};

/** The app whose launches ran first in the clone, read from the run's steps. */
export function firstApp(record: PrivacyRecord): App | null {
	const name = record.steps.find((s) => s.name.startsWith("pv-launch-"))?.name;
	return APPS.find((a) => name?.startsWith(`pv-launch-${a}-`)) ?? null;
}

/** Every cycle of one app, named. */
const cyclesOf = (record: PrivacyRecord, app: App): [string, Cycle][] =>
	CYCLE_IDS.map((id) => [`cycle:${id}`, record.cycles[id]?.[app] as Cycle]);

// ---- the differences ----

const lines = (list: string[]) => [...list].sort().join(",");

/** The value of each field the two apps' launches are compared by. */
export function launchFields(l: Launch): Record<string, string> {
	return {
		alive_at_end: String(l.alive_at_end),
		prompt: l.prompt_seconds === null ? "no" : "yes",
		ended_by: l.ended_by,
		crash_new: String(l.crash_new),
		ips_new: String(l.ips_new),
		installer_new: String(l.installer_new),
		processes: lines(
			l.processes
				.filter((p) => p.at_end > 0)
				.map((p) => `${p.name}|${p.owner}|${p.at_end}`),
		),
		listeners: lines(l.listeners.map((x) => `${x.name}|${x.proto}|${x.scope}`)),
		remotes: lines(l.remotes.map((x) => `${x.name}|${x.proto}|${x.class}`)),
		unix: lines(l.unix),
		left: lines(l.left),
		temp: lines(l.temp),
	};
}

const fileFields = (files: FileFact[]) =>
	Object.fromEntries(
		files.map((f) => [
			f.path,
			`${f.type} ${f.mode} owner ${f.owner} group ${f.group} read ${f.read} write ${f.write} acl ${f.acl}`,
		]),
	);

const textFields = (o: object | null) =>
	Object.fromEntries(Object.entries(o ?? {}).map(([k, v]) => [k, String(v)]));

const cycleFields = (c: Cycle) => ({
	...launchFields(c),
	load: stalled(c) ? "stalled" : "running",
});

/** Every subject the two apps are compared on, with one app's fields. */
function subjectsOf(
	record: PrivacyRecord,
	app: App,
): [string, Record<string, string>][] {
	return [
		...LAUNCHES.map((id): [string, Record<string, string>] => [
			`launch:${id}`,
			launchFields(record.launches[id][app]),
		]),
		...cyclesOf(record, app).map(
			([name, c]): [string, Record<string, string>] => [name, cycleFields(c)],
		),
		["files", fileFields(record.files[app])],
		["detect", textFields(record.detect[app])],
		...SSH_CASES.map((c): [string, Record<string, string>] => [
			`ssh:${c.id}`,
			textFields(record.ssh[app].cases[c.id] ?? null),
		]),
	];
}

/** The facts where the two apps differ; a field only one app has is `absent` for the other. */
export function differingFacts(
	record: PrivacyRecord,
): Omit<Difference, "cause">[] {
	const candidate = new Map(subjectsOf(record, "candidate"));
	return subjectsOf(record, "release").flatMap(([subject, r]) => {
		const c = candidate.get(subject) ?? {};
		return [...new Set([...Object.keys(r), ...Object.keys(c)])]
			.sort()
			.filter((field) => r[field] !== c[field])
			.map((field) => ({
				subject,
				field,
				release: r[field] ?? "absent",
				candidate: c[field] ?? "absent",
			}));
	});
}

export function differencesOf(
	record: PrivacyRecord,
	causes: Cause[] = PRIVACY_CAUSES,
): Difference[] {
	const first = firstApp(record);
	return differingFacts(record).map((d) => ({
		...d,
		cause: causes.find((c) => c.explains(d, first))?.id ?? null,
	}));
}

// ---- the broken rules ----

type Found = [rule: string, subject: string, value: string];

/** The remote ends a launch with no opt-in feature on may have. */
const ALLOWED_REMOTE = ["apple", "loopback", "update-host"];

function launchBreaks(subject: string, l: Launch, end: string): Found[] {
	return [];
}

const stalled = (c: Cycle) => c.load.age_seconds > LOAD_STALL_SECONDS;

function loadBreaks(subject: string, c: Cycle): Found[] {
	return [];
}

function fileBreaks(f: FileFact): Found[] {
	return [];
}

function sshBreaks(c: SshCase, r: SshResult): Found[] {
	return [];
}

/** Every broken rule the facts show. */
export function breaksOf(
	record: PrivacyRecord,
	known: KnownBreak[] = KNOWN_BREAKS,
): Break[] {
	return APPS.flatMap((app) => {
		const found: Found[] = [
			...LAUNCHES.flatMap((id) =>
				launchBreaks(`launch:${id}`, record.launches[id][app], "term"),
			),
			...cyclesOf(record, app).flatMap(([name, c]) => [
				...launchBreaks(name, c, c.end),
				...loadBreaks(name, c),
			]),
			...record.files[app].flatMap(fileBreaks),
			...SSH_CASES.flatMap((c) =>
				sshBreaks(c, record.ssh[app].cases[c.id] as SshResult),
			),
		];
		return found.map(([rule, subject, value]) => {
			const b = { app, rule, subject, value };
			return { ...b, known: known.find((k) => k.names(b))?.id ?? null };
		});
	});
}

/** The stated list against the one the facts give: each entry with its values. */
function statedFindings<T>(
	what: string,
	stated: T[],
	facts: T[],
	name: (x: T) => string,
): string[] {
	const text = (x: T) => canonicalJson(x);
	const held = new Set(stated.map(text));
	const given = new Set(facts.map(text));
	return [
		...facts
			.filter((f) => !held.has(text(f)))
			.map((f) => `${name(f)}: a ${what} the record does not state`),
		...stated
			.filter((s) => !given.has(text(s)))
			.map((s) => `${name(s)}: a stated ${what} the facts do not show`),
	];
}

export function breakFindings(record: PrivacyRecord, t: Tables): string[] {
	return [];
}

export function differenceFindings(record: PrivacyRecord, t: Tables): string[] {
	return [];
}

// ---- what makes a run prove nothing ----

/** Every planned result and whether the record holds it; a hole stops the other rules. */
export function coverageFindings(record: PrivacyRecord): string[] {
	return [];
}

/** The sampler must find each kind of socket the control holds. */
export function controlFindings(app: App, c: Control): string[] {
	return [];
}

/** A launch that was not the pinned app, was too short, or was not sampled. */
function launchFindings(
	name: string,
	l: Launch,
	executable: string,
	min: { seconds: number; samples: number },
): string[] {
	return [];
}

/** The entries a snapshot with persistent sessions on must hold. */
const REQUIRED_FILES: [string, RegExp][] = [
	["folder", /^HOME\/\.local\/state\/yen\/zmx$/],
	["folder", /^HOME\/\.local\/state\/yen\/zmx\/logs$/],
	["socket", /^HOME\/\.local\/state\/yen\/zmx\/<uuid>$/],
	["file", /^HOME\/\.local\/state\/yen\/zmx\/<uuid>\.owner$/],
	["file", /^HOME\/\.local\/state\/yen\/zmx\/<uuid>\.zmx$/],
	["file", /^HOME\/\.local\/state\/yen\/zmx\/<uuid>\.tty$/],
];

/** The session files a snapshot must have found, and its control: a file another user can read, seen as one. */
function snapshotFindings(record: PrivacyRecord, app: App): string[] {
	return [];
}

function sshFindings(app: App, s: SshFacts, executable: string): string[] {
	return [];
}

/** The same request must work with the route and fail without it, at both ends of the launch. */
export function offlineFindings(app: App, o: Offline): string[] {
	return [];
}

/** The steps that give one app's results. */
export const resultSteps = (app: App) => [
	...[...LAUNCHES, ...CYCLE_IDS].map((id) => `pv-launch-${app}-${id}`),
	`pv-ssh-${app}`,
];

/** A result step that is missing, or that ran while the last bundle put in place was not its app's pinned one. */
export function bundleFindings(record: PrivacyRecord, pins: Pins): string[] {
	return [];
}

/** The loopback server ran as the guest's own user. */
function serverFindings(record: PrivacyRecord): string[] {
	return [];
}

function pinFindings(record: PrivacyRecord, pins: Pins): string[] {
	return [];
}

function planFindings(record: PrivacyRecord, first: App): string[] {
	return [];
}

/** What one app's facts do not prove. */
function appFindings(record: PrivacyRecord, app: App, pins: Pins): string[] {
	const exe = pins[app].executable_sha256;
	const long = { seconds: WATCH_SECONDS, samples: MIN_SAMPLES };
	const short = { seconds: CYCLE_SECONDS, samples: MIN_CYCLE_SAMPLES };
	return [
		...controlFindings(app, record.controls[app]),
		...LAUNCHES.flatMap((id) =>
			launchFindings(
				`launch ${id} (${app})`,
				record.launches[id][app],
				exe,
				long,
			),
		),
		...cyclesOf(record, app).flatMap(([name, c]) => [
			...launchFindings(`${name} (${app})`, c, exe, short),
			...(c.load.points > 0 && c.load.lines > 0
				? []
				: [`${name} (${app}): no output load ran`]),
		]),
		...snapshotFindings(record, app),
		...sshFindings(app, record.ssh[app], exe),
		...offlineFindings(app, record.offline[app]),
	];
}

/** Why a record cannot stand. */
export function recordFindings(
	text: string,
	plan: { path: string; first: App },
	pins: Pins,
	forbid: string[],
	tables: Tables = TABLES,
): string[] {
	const record = JSON.parse(text) as PrivacyRecord;
	const holes = coverageFindings(record);
	const out = [
		...pinFindings(record, pins),
		...planFindings(record, plan.first),
		...bundleFindings(record, pins),
		...holes,
		...privateTokenFindings(text, {
			privacy: machinePrivacyContext(),
			forbid,
		}).map((f) => f.problem),
	];
	if (holes.length === 0)
		out.push(
			...APPS.flatMap((app) => appFindings(record, app, pins)),
			...serverFindings(record),
			...breakFindings(record, tables),
			...differenceFindings(record, tables),
		);
	return out.map((f) => `${plan.path}: ${f}`);
}

// ---- rows ----

type RowFacts = Record<
	"kind" | "subject" | "app" | "result" | "detail" | "agrees" | "cause",
	string
>;

/** Whether the apps agree on a row's subjects, and the causes and known breaks that name what they do not. */
function judged(record: PrivacyRecord, app: App, subjects: string[]) {
	const ds = record.differences.filter((d) => subjects.includes(d.subject));
	const bs = record.breaks.filter(
		(b) =>
			b.app === app &&
			(subjects.includes(b.subject) ||
				(b.rule === "file-exposed" && subjects.includes("files"))),
	);
	const named = [
		...ds.map((d) => d.cause ?? "unnamed"),
		...bs.map((b) => b.known ?? "unnamed"),
	];
	return {
		agrees: ds.length === 0 ? "yes" : "no",
		cause: [...new Set(named)].sort().join(",") || "none",
		broken: bs.length,
	};
}

const range = (list: number[]) =>
	list.length === 0 ? "none" : `${Math.min(...list)} to ${Math.max(...list)}`;

function launchRow(record: PrivacyRecord, id: LaunchId, app: App): RowFacts {
	const l = record.launches[id][app];
	const j = judged(record, app, [`launch:${id}`]);
	const remotes = [...new Set(l.remotes.map((r) => r.class))].sort();
	return {
		kind: "launch",
		subject: id,
		app,
		result: `${l.alive_at_end ? "lived" : "ended"} ${l.alive_seconds} s, broken rules ${j.broken}`,
		detail: `samples ${l.samples}, listeners ${l.listeners.length}, remote ends ${remotes.join(" ") || "none"}, crash records ${l.crash_new + l.ips_new}, left ${lines(l.left) || "none"}`,
		agrees: j.agrees,
		cause: j.cause,
	};
}

function cyclesRow(record: PrivacyRecord, app: App): RowFacts {
	const all = cyclesOf(record, app);
	const j = judged(
		record,
		app,
		all.map(([name]) => name),
	);
	const cs = all.map(([, c]) => c);
	const sum = (pick: (c: Cycle) => number) =>
		cs.reduce((n, c) => n + pick(c), 0);
	return {
		kind: "cycles",
		subject: "restart-under-load",
		app,
		result: `${cs.filter((c) => c.alive_at_end).length} of ${cs.length} lived, broken rules ${j.broken}`,
		detail: `crash records ${sum((c) => c.crash_new + c.ips_new)}, left behind ${sum((c) => c.left.length)}, temporary files ${range(cs.map((c) => c.temp.length))}, memory KiB ${range(cs.flatMap((c) => (c.rss_kib === null ? [] : [c.rss_kib])))}`,
		agrees: j.agrees,
		cause: j.cause,
	};
}

function fileRows(record: PrivacyRecord, app: App): RowFacts[] {
	const files = record.files[app];
	const d = record.detect[app] as DetectFacts;
	const f = judged(record, app, ["files"]);
	const s = judged(record, app, ["detect"]);
	return [
		{
			kind: "files",
			subject: "sessions",
			app,
			result: `${files.length} entries, exposed ${f.broken}`,
			detail: `folders ${files.filter((x) => x.type === "folder").length}, sockets ${files.filter((x) => x.type === "socket").length}`,
			agrees: f.agrees,
			cause: f.cause,
		},
		{
			kind: "files",
			subject: "detect",
			app,
			result: `${d.first_name} ${d.first_mode} in a ${d.first_folder} folder`,
			detail: `with the next name taken: ${d.second_name} ${d.second_mode}`,
			agrees: s.agrees,
			cause: s.cause,
		},
	];
}

function sshRow(record: PrivacyRecord, c: SshCase, app: App): RowFacts {
	const r = record.ssh[app].cases[c.id] as SshResult;
	const j = judged(record, app, [`ssh:${c.id}`]);
	return {
		kind: "ssh",
		subject: c.id,
		app,
		result: `exit ${r.exit}, broken rules ${j.broken}`,
		detail: `connections ${r.connections}, sign-ins ${r.sign_ins}, known hosts ${r.known_hosts_same ? "unchanged" : "changed"}, message ${r.said}`,
		agrees: j.agrees,
		cause: j.cause,
	};
}

/** One row per launch, cycle set, file set and host-key case, and app (`guest-privacy`, GPV). */
export function privacyRows(
	records: Record<string, PrivacyRecord | null>,
): string {
	const rows: Row[] = Object.entries(records).flatMap(([path, record]) => {
		if (!record || coverageFindings(record).length > 0) return [];
		return APPS.flatMap((app) =>
			[
				...LAUNCHES.map((id) => launchRow(record, id, app)),
				cyclesRow(record, app),
				...fileRows(record, app),
				...SSH_CASES.map((c) => sshRow(record, c, app)),
			].map((f) => ({
				...f,
				evidence: "executed",
				id: rowId("GPV", `${path}.${f.kind}.${f.subject}.${app}`),
				owner: OWNER,
				record: path,
			})),
		);
	});
	return canonicalJsonl(rows);
}

// ---- the tree ----

export function readPrivacyRecords(
	root: string,
): Record<string, PrivacyRecord | null> {
	return Object.fromEntries(
		Object.keys(PRIVACY_RECORDS).map((path) => {
			const p = join(root, path);
			return [
				path,
				existsSync(p)
					? (JSON.parse(readFileSync(p, "utf8")) as PrivacyRecord)
					: null,
			];
		}),
	);
}

/** The record with its breaks and differences named again from the tables; no observed fact changes. */
export function withNames(
	record: PrivacyRecord,
	tables: Tables = TABLES,
): PrivacyRecord {
	return {
		...record,
		breaks: breaksOf(record, tables.breaks),
		differences: differencesOf(record, tables.causes),
	};
}

/** An entry of either table that names nothing, and an order cause one run does not show. */
function tableFindings(
	records: Record<string, PrivacyRecord | null>,
	tables: Tables,
): string[] {
	return [];
}

/** Every finding of the tree under `root`: the two records, the tables and the rows. */
export function checkFindings(
	root: string,
	forbid: string[],
	tables: Tables = TABLES,
): {
	findings: string[];
	records: Record<string, PrivacyRecord | null>;
	rows: string;
} {
	const pins = readPins(root);
	const records = readPrivacyRecords(root);
	const findings = Object.entries(PRIVACY_RECORDS).flatMap(([path, first]) =>
		records[path]
			? recordFindings(
					readFileSync(join(root, path), "utf8"),
					{ path, first },
					pins,
					forbid,
					tables,
				)
			: [`${path}: no committed record`],
	);
	findings.push(...tableFindings(records, tables));
	const rows = privacyRows(records);
	const rp = join(root, PRIVACY_ROWS);
	if (!existsSync(rp) || readFileSync(rp, "utf8") !== rows)
		findings.push(`${PRIVACY_ROWS} is stale`);
	return { findings, records, rows };
}
