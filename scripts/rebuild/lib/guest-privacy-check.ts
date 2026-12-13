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
	candidateLeft,
	DETECT_FILE,
	DETECT_LEFT_FACT,
	isDetectFile,
} from "./detect-file-left";
import {
	APPS,
	type App,
	CYCLE_IDS,
	CYCLE_SECONDS,
	type Cycle,
	cycleEnd,
	type DetectFacts,
	FILE_CONTROL_PATH,
	type FileFact,
	LAUNCH_PREFS,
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
import { type Pins, pinsOfBuild, readPins } from "./guest-survival-check";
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
	/** The facts of a record that show the cause is false, each with where; any one is a finding. */
	refuted?: (record: PrivacyRecord) => string[];
}

export interface KnownBreak {
	id: string;
	fact: string;
	/** `first` is the app whose launches ran first in the record's clone. */
	names: (b: Omit<Break, "known">, first: App | null) => boolean;
}

const DETECT_VALUES: Record<string, Record<App, string>> = {
	first_name: {
		release: "yen-ide-detect-<n>-1.XXXXXX.env",
		candidate: "yen-ide-detect-<n>-1.<r>",
	},
	second_name: {
		release: "yen-ide-detect-<n>-2.env",
		candidate: "yen-ide-detect-<n>-2.<r>",
	},
	second_mode: { release: "0644", candidate: "0600" },
};

const FIRST_DETECT = DETECT_FILE;
const OWNER_ONLY =
	"file 0600 owner self group staff read false write false acl false";

/** A temporary file list without one app's first detect files, and how many there were. */
function withoutFirstDetect(list: string, app: App) {
	const names = list.split(",");
	const others = names.filter((name) => name !== FIRST_DETECT[app]);
	return { left: names.length - others.length, others: lines(others) };
}

/** A cycle starts one pane, so at most one of 1.313's files can stay for each cycle so far; the candidate's list holds none. */
function leftDetectExplains(d: Omit<Difference, "cause">): boolean {
	const cycle = Number(/^cycle:cycle-(\d+)$/.exec(d.subject)?.[1] ?? 0);
	if (d.field !== "temp") return false;
	const r = withoutFirstDetect(d.release, "release");
	const candidate = d.candidate.split(",");
	return (
		r.others === lines(candidate) &&
		!candidate.some(isDetectFile) &&
		r.left >= 1 &&
		r.left <= cycle
	);
}

/** Each cycle in which the candidate left a detect file; a cycle ends its shell, while a launch's kept session holds its shell alive. */
const candidateDetectLeft = (record: PrivacyRecord): string[] =>
	candidateLeft(
		CYCLE_IDS.map(
			(id) =>
				[`cycle:${id}`, record.cycles[id]?.candidate?.temp ?? []] as const,
		),
	);

/** The zsh that 1.313's cycle-02 left in privacy.json, the run that puts 1.313 first. */
const RELEASE_ZSH = {
	subject: "cycle:cycle-02",
	value: "zsh|1",
} as const;

/** A temporary file list with each app's detect names written as one. */
const sameDetectNames = (list: string, app: App) =>
	lines(
		list
			.split(",")
			.map((name) =>
				name.replace(
					app === "release"
						? /(yen-ide-detect-<n>-\d+)\.(?:XXXXXX\.)?env$/
						: /(yen-ide-detect-<n>-\d+)\.<r>$/,
					"$1",
				),
			),
	);

function privateDetectExplains(d: Omit<Difference, "cause">): boolean {
	if (d.subject === "detect") {
		const want = DETECT_VALUES[d.field];
		return d.release === want?.release && d.candidate === want?.candidate;
	}
	// The snapshot sees the file of the running pane under its app's own name.
	if (d.subject === "files")
		return (
			(d.field === FIRST_DETECT.release &&
				d.release === OWNER_ONLY &&
				d.candidate === "absent") ||
			(d.field === FIRST_DETECT.candidate &&
				d.candidate === OWNER_ONLY &&
				d.release === "absent")
		);
	// The same files stay, under each app's own name.
	return (
		/^(?:launch|cycle):/.test(d.subject) &&
		d.field === "temp" &&
		sameDetectNames(d.release, "release") ===
			sameDetectNames(d.candidate, "candidate")
	);
}

export const PRIVACY_CAUSES: Cause[] = [
	{
		id: "detect-file-private",
		fact: "The candidate's zsh and bash integrations give the first prompt's detect file a random name that only its owner can read in every branch, where 1.313 keeps XXXXXX in the name and creates the fallback with the umask's mode (tests/247-ide-detect-private-file.test.ts).",
		explains: privateDetectExplains,
	},
	{
		id: "detect-file-left",
		fact: DETECT_LEFT_FACT,
		explains: leftDetectExplains,
		refuted: candidateDetectLeft,
	},
	{
		id: "release-zsh-left-at-kill",
		fact: "In privacy.json, the run that puts 1.313 first, 1.313's cycle-02, which ends the app by SIGKILL, left one zsh of the user's own after the app ended, and the candidate's cycle-02 left nothing. The reason is not known. No other cycle of either app in either run left a process.",
		explains: (d, first) =>
			first === "release" &&
			d.subject === RELEASE_ZSH.subject &&
			d.field === "left" &&
			d.release === RELEASE_ZSH.value &&
			d.candidate === "",
	},
];
export const KNOWN_BREAKS: KnownBreak[] = [
	{
		id: "release-zsh-left-at-kill",
		fact: "The same zsh as the cause of that name: 1.313 only, cycle-02 of the run that puts 1.313 first, one zsh. The reason is not known.",
		names: (b, first) =>
			first === "release" &&
			b.app === "release" &&
			b.rule === "left-behind" &&
			b.subject === RELEASE_ZSH.subject &&
			b.value === RELEASE_ZSH.value,
	},
];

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

type Proc = Watch["processes"][number];

/** A process that ran at the last sample; `ps` writes the name of one that has ended in parentheses. */
const ranAtEnd = (p: Proc) => p.at_end > 0 && !/^\(.+\)$/.test(p.name);

/**
 * The processes at the end of a watch. The first prompt's detect runs the CLI,
 * a bash script, in a subshell that `ps` also calls zsh. When the last sample
 * shows that bash ended and nothing stayed after the app, the second zsh is
 * this subshell at its last step, and the pane has one shell.
 */
function processesAtEnd(l: Launch): string {
	const detectEnds =
		l.left.length === 0 &&
		l.processes.some((p) => p.name === "(bash)" && p.at_end === 1);
	const count = (p: Proc) =>
		detectEnds && p.name === "zsh" && p.at_end === 2 ? 1 : p.at_end;
	return lines(
		l.processes.filter(ranAtEnd).map((p) => `${p.name}|${p.owner}|${count(p)}`),
	);
}

/** The value of each field the two apps' launches are compared by. */
export function launchFields(l: Launch): Record<string, string> {
	return {
		alive_at_end: String(l.alive_at_end),
		prompt: l.prompt_seconds === null ? "no" : "yes",
		ended_by: l.ended_by,
		crash_new: String(l.crash_new),
		ips_new: String(l.ips_new),
		installer_new: String(l.installer_new),
		processes: processesAtEnd(l),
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

const SESSIONS_KEY = "com.yenchat.yen.persistentSessions";

/** Whether a launch with these preferences keeps sessions; with no preference the release identity does (`PersistentSessions.isEnabled`). */
export const sessionsOn = (
	prefs: readonly (readonly [string, boolean])[],
): boolean => prefs.find(([key]) => key === SESSIONS_KEY)?.[1] ?? true;

/** What one persistent pane keeps after its app ended: the session's daemon and its shell. */
const KEPT_SESSION = "zmx-<hex>|1,zsh|1";

/** The remote ends a launch with no opt-in feature on may have. */
const ALLOWED_REMOTE = ["apple", "loopback", "update-host"];

function launchBreaks(
	subject: string,
	l: Launch,
	end: string,
	prefs: readonly (readonly [string, boolean])[],
): Found[] {
	const out: Found[] = [];
	for (const x of l.listeners)
		out.push(["listener", subject, `${x.name} ${x.proto} ${x.scope}`]);
	for (const x of l.remotes)
		if (!ALLOWED_REMOTE.includes(x.class))
			out.push(["remote", subject, `${x.name} ${x.proto} ${x.class}`]);
	const crashes = l.crash_new + l.ips_new;
	if (crashes !== 0) out.push(["crash-record", subject, String(crashes)]);
	if (l.prompt_seconds === null) out.push(["no-prompt", subject, "none"]);
	if (l.ended_by !== end) out.push(["end", subject, l.ended_by]);
	const left = lines(l.left);
	if (left !== "" && !(sessionsOn(prefs) && left === KEPT_SESSION))
		out.push(["left-behind", subject, left]);
	return out;
}

const stalled = (c: Cycle) => c.load.age_seconds > LOAD_STALL_SECONDS;

function loadBreaks(subject: string, c: Cycle): Found[] {
	return stalled(c)
		? [["load-stalled", subject, String(c.load.age_seconds)]]
		: [];
}

function fileBreaks(f: FileFact): Found[] {
	const open = [
		f.read ? "read" : "",
		f.write ? "write" : "",
		f.acl ? "access list" : "",
		f.owner === "self" ? "" : `owner ${f.owner}`,
	].filter(Boolean);
	return open.length > 0 ? [["file-exposed", f.path, open.join(", ")]] : [];
}

function sshBreaks(c: SshCase, r: SshResult): Found[] {
	const subject = `ssh:${c.id}`;
	const out: Found[] = [];
	if (r.exit !== c.exit) out.push(["ssh-exit", subject, String(r.exit)]);
	if (!r.known_hosts_same)
		out.push(["known-hosts-written", subject, "changed"]);
	if (r.asked) out.push(["ssh-asked", subject, "yes"]);
	const refused = c.key_state !== "trusted";
	if (refused && r.sign_ins !== 0)
		out.push(["host-key-taken", subject, String(r.sign_ins)]);
	if (r.said !== (refused ? c.key_state : "none"))
		out.push(["ssh-message", subject, r.said]);
	return out;
}

/** Every broken rule the facts show. */
export function breaksOf(
	record: PrivacyRecord,
	known: KnownBreak[] = KNOWN_BREAKS,
): Break[] {
	const first = firstApp(record);
	return APPS.flatMap((app) => {
		const found: Found[] = [
			...LAUNCHES.flatMap((id) =>
				launchBreaks(
					`launch:${id}`,
					record.launches[id][app],
					"term",
					LAUNCH_PREFS[id],
				),
			),
			...cyclesOf(record, app).flatMap(([name, c], i) => [
				...launchBreaks(name, c, cycleEnd(i + 1), LAUNCH_PREFS.cycle),
				...loadBreaks(name, c),
			]),
			...record.files[app].flatMap(fileBreaks),
			...SSH_CASES.flatMap((c) =>
				sshBreaks(c, record.ssh[app].cases[c.id] as SshResult),
			),
		];
		return found.map(([rule, subject, value]) => {
			const b = { app, rule, subject, value };
			return { ...b, known: known.find((k) => k.names(b, first))?.id ?? null };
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
	const facts = breaksOf(record, t.breaks);
	const name = (b: Break) => `${b.app} ${b.subject} ${b.rule}`;
	const release = new Set(
		facts
			.filter((b) => b.app === "release")
			.map((b) => `${b.rule}/${b.subject}`),
	);
	return [
		...statedFindings("broken rule", record.breaks, facts, name),
		...facts
			.filter((b) => b.known === null)
			.map((b) => `${name(b)}: a broken rule no entry names (${b.value})`),
		...facts
			.filter(
				(b) => b.app === "candidate" && !release.has(`${b.rule}/${b.subject}`),
			)
			.map((b) => `${name(b)}: the candidate breaks a rule 1.313 keeps`),
	];
}

export function differenceFindings(record: PrivacyRecord, t: Tables): string[] {
	const facts = differencesOf(record, t.causes);
	const name = (d: Difference) => `${d.subject} ${d.field}`;
	return [
		...statedFindings("difference", record.differences, facts, name),
		...facts
			.filter((d) => d.cause === null)
			.map((d) => `${name(d)}: a difference with no named cause`),
		...t.causes.flatMap((c) =>
			(c.refuted?.(record) ?? []).map(
				(why) => `cause ${c.id} does not hold: ${why}`,
			),
		),
	];
}

// ---- what makes a run prove nothing ----

/** Every planned result and whether the record holds it; a hole stops the other rules. */
export function coverageFindings(record: PrivacyRecord): string[] {
	return APPS.flatMap((app) => {
		const planned: [string, unknown][] = [
			["control", record.controls?.[app]],
			...LAUNCHES.map((id): [string, unknown] => [
				`launch ${id}`,
				record.launches?.[id]?.[app],
			]),
			...CYCLE_IDS.map((id): [string, unknown] => [
				`cycle ${id}`,
				record.cycles?.[id]?.[app],
			]),
			["file snapshot", record.files?.[app]],
			["detect step", record.detect?.[app]],
			...SSH_CASES.map((c): [string, unknown] => [
				`ssh ${c.id}`,
				record.ssh?.[app]?.cases?.[c.id],
			]),
			["offline proof", record.offline?.[app]],
		];
		return planned
			.filter(([, held]) => !held)
			.map(([name]) => `${name}: no result for the ${app}`);
	});
}

/** The sampler must find each kind of socket the control holds. */
export function controlFindings(app: App, c: Control): string[] {
	const listens = (proto: string) =>
		c.listeners.some((l) => l.proto === proto && l.scope === "loopback");
	const checks: [boolean, string][] = [
		[c.samples >= MIN_CONTROL_SAMPLES, `${c.samples} samples`],
		[listens("TCP"), "the TCP listener was not found"],
		[listens("UDP"), "the UDP socket was not found"],
		[
			c.unix.some((u) => u.endsWith(`/control-${app}.sock`)),
			"the Unix socket was not found",
		],
		[
			c.remotes.some((r) => r.proto === "TCP" && r.class === "apple"),
			"the remote end was not found",
		],
		[c.left_after_end === 0, "a control process stayed"],
	];
	return checks
		.filter(([ok]) => !ok)
		.map(([, why]) => `control (${app}): ${why}`);
}

/** A launch that was not the pinned app, was too short, or was not sampled. */
function launchFindings(
	name: string,
	l: Launch,
	executable: string,
	min: { seconds: number; samples: number },
): string[] {
	const blind = l.processes.filter(
		(p) => ranAtEnd(p) && p.owner === "self" && !p.sampled,
	);
	const checks: [boolean, string][] = [
		[l.pid_found, "no app process"],
		[l.own_before === 0, `${l.own_before} processes of the app ran before`],
		[l.exe_sha256 === executable, "another executable was in place"],
		[l.from_installed, "the app did not run from the installed bundle"],
		[
			l.alive_seconds >= min.seconds && l.alive_at_end,
			`lived ${l.alive_seconds} s of ${min.seconds}, running at the end ${l.alive_at_end}`,
		],
		[l.samples >= min.samples, `${l.samples} samples of ${min.samples}`],
		[
			l.processes.some((p) => p.name === "yen" && p.sampled),
			"the app process has no sample",
		],
		[blind.length === 0, `no sample of ${blind.map((p) => p.name).join(", ")}`],
		[l.left_after_end === 0, "a recorded process stayed after its end"],
	];
	return checks.filter(([ok]) => !ok).map(([, why]) => `${name}: ${why}`);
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
	const files = record.files[app];
	const out = REQUIRED_FILES.filter(
		([type, path]) => !files.some((f) => f.type === type && path.test(f.path)),
	).map(([type, path]) => `files (${app}): no ${type} ${path.source}`);
	const control = record.file_control?.[app];
	if (control?.path !== FILE_CONTROL_PATH || !control.read)
		out.push(`files (${app}): the control file was not found readable`);
	return out;
}

function sshFindings(app: App, s: SshFacts, executable: string): string[] {
	const out: string[] = [];
	if (s.exe_sha256 !== executable)
		out.push(`ssh (${app}): another executable was in place`);
	if (s.terminal !== "no")
		out.push(`ssh (${app}): the command had a terminal to ask on`);
	for (const c of SSH_CASES) {
		const r = s.cases[c.id] as SshResult;
		if (r.exit === 126 || r.exit === 127)
			out.push(`ssh ${c.id} (${app}): did not start`);
		if (r.connections < 1)
			out.push(`ssh ${c.id} (${app}): never reached the server`);
		if (c.key_state === "trusted" && r.sign_ins < 1)
			out.push(`ssh ${c.id} (${app}): the trusted control did not sign in`);
	}
	return out;
}

/** The same request must work with the route and fail without it, at both ends of the launch. */
export function offlineFindings(app: App, o: Offline): string[] {
	const works = (p: Probe) => p.exit === 0 && p.status === 200;
	const fails = (p: Probe) => p.exit !== 0 && p.status === 0;
	const checks: [boolean, string][] = [
		[o.route.before === "yes", "no route before"],
		[works(o.probes.before), "the request did not work before"],
		[o.route.during === "no", "a route at the start of the launch"],
		[fails(o.probes.during), "the request did not fail at the start"],
		[o.route.end === "no", "a route at the end of the launch"],
		[fails(o.probes.end), "the request did not fail at the end"],
		[o.route.after === "yes", "no route after"],
		[works(o.probes.after), "the request did not work after"],
	];
	return checks
		.filter(([ok]) => !ok)
		.map(([, why]) => `offline (${app}): ${why}`);
}

/** The steps that give one app's results. */
export const resultSteps = (app: App) => [
	...[...LAUNCHES, ...CYCLE_IDS].map((id) => `pv-launch-${app}-${id}`),
	`pv-ssh-${app}`,
];

/** A result step that is missing, or that ran while the last bundle put in place was not its app's pinned one. */
export function bundleFindings(record: PrivacyRecord, pins: Pins): string[] {
	return APPS.flatMap((app) =>
		resultSteps(app).flatMap((name) => {
			const at = record.steps.findIndex((s) => s.name === name);
			if (at < 0) return [`no step ${name}`];
			const placed = record.steps
				.slice(0, at)
				.findLast((s) => s.name.startsWith("sv-replace-"))?.markers;
			return placed?.codesign === "verified" &&
				placed.installed_exe_sha256 === pins[app].executable_sha256
				? []
				: [`${name} ran without the pinned ${app} in place`];
		}),
	);
}

/** The loopback server ran as the guest's own user. */
function serverFindings(record: PrivacyRecord): string[] {
	const m = record.steps.find((s) => s.name === "pv-ssh-server")?.markers;
	return m?.server_owner === "self"
		? []
		: ["the SSH server was not the guest user's own"];
}

function pinFindings(record: PrivacyRecord, pins: Pins): string[] {
	const differs = (app: App, fields: string[]) =>
		fields.some(
			(f) =>
				(record.apps?.[app] as Record<string, unknown> | undefined)?.[f] !==
				(pins[app] as unknown as Record<string, unknown>)[f],
		);
	const out: string[] = [];
	if (differs("release", ["dmg_sha256", "version", "executable_sha256"]))
		out.push("not the pinned release");
	if (
		differs("candidate", [
			"tar_sha256",
			"manifest_sha256",
			"commit",
			"executable_sha256",
		])
	)
		out.push("not the pinned candidate");
	return out;
}

function planFindings(record: PrivacyRecord, first: App): string[] {
	const checks: [boolean, string][] = [
		[record.kind === PRIVACY_KIND, `the record's kind is ${record.kind}`],
		[record.plan_sha256 === planSha256(), "a record of another plan"],
		[firstApp(record) === first, `the run did not put the ${first} first`],
		[record.evidence === "executed", "the record is not an executed run"],
		[
			record.finished === true && record.cleanup?.deleted === true,
			"the run did not finish or left its clone",
		],
		[
			canonicalJson(record.left_open) === canonicalJson(LEFT_OPEN),
			"the open clauses are not the plan's",
		],
	];
	return checks.filter(([ok]) => !ok).map(([, why]) => why);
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
	allPins: Pins,
	forbid: string[],
	tables: Tables = TABLES,
): string[] {
	const record = JSON.parse(text) as PrivacyRecord;
	const pins = pinsOfBuild(allPins, record.apps?.candidate?.tar_sha256);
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
	const held = Object.entries(records).flatMap(([path, r]) =>
		r && coverageFindings(r).length === 0 ? [{ path, r }] : [],
	);
	if (held.length === 0) return [];
	const broken = new Set(
		held.flatMap(({ r }) => breaksOf(r, tables.breaks).map((b) => b.known)),
	);
	const used = held.map(({ path, r }) => ({
		path,
		ids: new Set(differencesOf(r, tables.causes).map((d) => d.cause)),
	}));
	return [
		...tables.breaks
			.filter((k) => !broken.has(k.id))
			.map((k) => `known break ${k.id} names no broken rule`),
		...tables.causes.flatMap((c) => {
			const idle = used.filter((u) => !u.ids.has(c.id));
			if (idle.length === used.length)
				return [`cause ${c.id} explains no difference`];
			return c.order
				? idle.map(
						(u) =>
							`${u.path}: cause ${c.id} follows the run order, and this run does not show it`,
					)
				: [];
		}),
	];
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
