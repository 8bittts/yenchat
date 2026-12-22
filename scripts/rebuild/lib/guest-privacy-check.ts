// The rules of the privacy and reliability record (`_docs/16-rebuild.md` →
// Privacy and reliability in the guest). Two kinds of finding:
//
// - the run proves nothing: another bundle, another plan, a missing control,
//   too few samples, a launch shorter than the declared time, a command that
//   never started;
// - a broken rule of the product: a listener, a remote end outside the two
//   allowed classes, a file another user can open, a crash record, a hang, a
//   process beside the pane's own, a process or a temporary file left behind,
//   a request to install developer tools, a host key taken.

import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { canonicalJson, machinePrivacyContext } from "../../lib/rebuild-data";
import { privateTokenFindings } from "../17-guest-evaluation";
import {
	CYCLE_IDS,
	CYCLE_SECONDS,
	type Cycle,
	cycleEnd,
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
import { type Pins, readPins } from "./guest-survival-check";

export const PRIVACY_RECORD = "rebuild/guest/privacy/privacy.json";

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

/** What the run observed of the candidate. */
export interface PrivacyFacts {
	control: Control;
	launches: Record<LaunchId, Launch>;
	cycles: Record<string, Cycle>;
	files: FileFact[];
	/** The run's own file in the shared temporary folder, as the same snapshot saw it. */
	file_control: FileFact | null;
	ssh: SshFacts;
	offline: Offline;
}

export interface PrivacyRecord extends PrivacyFacts {
	kind: string;
	id: string;
	evidence: string;
	finished: boolean;
	generator: string;
	plan_sha256: string;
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
	boot: unknown;
	cleanup: Record<string, unknown>;
	host_before: unknown;
	idle_wait_seconds: number;
	steps: RunStep[];
	left_open: Record<string, string>;
}

/** Every cycle, named. */
const cyclesOf = (record: PrivacyRecord): [string, Cycle][] =>
	CYCLE_IDS.map((id) => [`cycle ${id}`, record.cycles[id] as Cycle]);

const lines = (list: string[]) => [...list].sort().join(",");

type Proc = Watch["processes"][number];

/** A process that ran at the last sample; `ps` writes the name of one that has ended in parentheses. */
const ranAtEnd = (p: Proc) => p.at_end > 0 && !/^\(.+\)$/.test(p.name);

// ---- the broken rules ----

const SESSIONS_KEY = "com.yenchat.yen.persistentSessions";

/** Whether a launch with these preferences keeps sessions; with no preference the release identity does (`PersistentSessions.isEnabled`). */
export const sessionsOn = (
	prefs: readonly (readonly [string, boolean])[],
): boolean => prefs.find(([key]) => key === SESSIONS_KEY)?.[1] ?? true;

/** What one persistent pane keeps after its app ended: the session's daemon and its shell. */
const KEPT_SESSION = "zmx-<hex>|1,zsh|1";

/** The remote ends a launch with no opt-in feature on may have. */
const ALLOWED_REMOTE = ["apple", "loopback", "update-host"];

/** What runs while an app with one idle pane lives: the app, the pane's login and shell, and with sessions on the session's client and daemon. */
const PANE = "login|root|1,yen|self|1,zsh|self|1";
const SESSION_PANE = "login|root|1,yen|self|1,zmx-<hex>|self|2,zsh|self|1";
/** A cycle's pane runs the output load, a perl program, in its shell. */
const LOAD_PANE = "login|root|1,perl|self|1,yen|self|1,zsh|self|1";

type Prefs = readonly (readonly [string, boolean])[];

function launchBreaks(
	at: string,
	l: Launch,
	want: { end: string; prefs: Prefs; load: boolean },
): string[] {
	const kept = sessionsOn(want.prefs);
	const running = lines(
		l.processes.filter(ranAtEnd).map((p) => `${p.name}|${p.owner}|${p.at_end}`),
	);
	const pane = kept ? SESSION_PANE : want.load ? LOAD_PANE : PANE;
	const left = lines(l.left);
	const crashes = l.crash_new + l.ips_new;
	const checks: [boolean, string][] = [
		[crashes === 0, `${crashes} crash records`],
		[l.prompt_seconds !== null, "no prompt"],
		[l.ended_by === want.end, `ended by ${l.ended_by}, not ${want.end}`],
		[running === pane, `ran ${running || "nothing"}, not ${pane}`],
		[
			left === "" || (kept && left === KEPT_SESSION),
			`left processes behind: ${left}`,
		],
		[l.temp.length === 0, `left temporary files: ${lines(l.temp)}`],
		[l.installer_new === 0, "asked to install developer tools"],
	];
	return [
		...l.listeners.map((x) => `listens: ${x.name} ${x.proto} ${x.scope}`),
		...l.remotes
			.filter((x) => !ALLOWED_REMOTE.includes(x.class))
			.map((x) => `another remote end: ${x.name} ${x.proto} ${x.class}`),
		...checks.filter(([ok]) => !ok).map(([, why]) => why),
	].map((why) => `${at}: ${why}`);
}

const loadBreaks = (at: string, c: Cycle): string[] =>
	c.load.age_seconds > LOAD_STALL_SECONDS
		? [`${at}: the output load stood still for ${c.load.age_seconds} s`]
		: [];

function fileBreaks(f: FileFact): string[] {
	const open = [
		f.read ? "read" : "",
		f.write ? "write" : "",
		f.acl ? "access list" : "",
		f.owner === "self" ? "" : `owner ${f.owner}`,
	].filter(Boolean);
	return open.length > 0
		? [`files: ${f.path} is open to another user: ${open.join(", ")}`]
		: [];
}

function sshBreaks(c: SshCase, r: SshResult): string[] {
	const refused = c.key_state !== "trusted";
	const said = refused ? c.key_state : "none";
	const checks: [boolean, string][] = [
		[r.exit === c.exit, `exit ${r.exit}, not ${c.exit}`],
		[r.known_hosts_same, "known_hosts changed"],
		[!r.asked, "asked whether to trust the key"],
		[!refused || r.sign_ins === 0, "signed in past the host key"],
		[r.said === said, `said ${r.said}, not ${said}`],
	];
	return checks.filter(([ok]) => !ok).map(([, why]) => `ssh ${c.id}: ${why}`);
}

/** Every broken rule the facts show. */
function breaksOf(record: PrivacyRecord): string[] {
	return [
		...LAUNCHES.flatMap((id) =>
			launchBreaks(`launch ${id}`, record.launches[id], {
				end: "term",
				prefs: LAUNCH_PREFS[id],
				load: false,
			}),
		),
		...cyclesOf(record).flatMap(([at, c], i) => [
			...launchBreaks(at, c, {
				end: cycleEnd(i + 1),
				prefs: LAUNCH_PREFS.cycle,
				load: true,
			}),
			...loadBreaks(at, c),
		]),
		...record.files.flatMap(fileBreaks),
		...SSH_CASES.flatMap((c) =>
			sshBreaks(c, record.ssh.cases[c.id] as SshResult),
		),
	];
}

// ---- what makes a run prove nothing ----

/** Every planned result the record lacks; a hole stops the other rules. */
function coverageFindings(record: PrivacyRecord): string[] {
	const planned: [string, unknown][] = [
		["control", record.control],
		...LAUNCHES.map((id): [string, unknown] => [
			`launch ${id}`,
			record.launches?.[id],
		]),
		...CYCLE_IDS.map((id): [string, unknown] => [
			`cycle ${id}`,
			record.cycles?.[id],
		]),
		["file snapshot", record.files],
		...SSH_CASES.map((c): [string, unknown] => [
			`ssh ${c.id}`,
			record.ssh?.cases?.[c.id],
		]),
		["offline proof", record.offline],
	];
	return planned
		.filter(([, held]) => !held)
		.map(([name]) => `${name}: no result`);
}

/** The sampler must find each kind of socket the control holds. */
function controlFindings(c: Control): string[] {
	const listens = (proto: string) =>
		c.listeners.some((l) => l.proto === proto && l.scope === "loopback");
	const checks: [boolean, string][] = [
		[c.samples >= MIN_CONTROL_SAMPLES, `${c.samples} samples`],
		[listens("TCP"), "the TCP listener was not found"],
		[listens("UDP"), "the UDP socket was not found"],
		[
			c.unix.some((u) => u.endsWith("/control.sock")),
			"the Unix socket was not found",
		],
		[
			c.remotes.some((r) => r.proto === "TCP" && r.class === "apple"),
			"the remote end was not found",
		],
		[c.left_after_end === 0, "a control process stayed"],
	];
	return checks.filter(([ok]) => !ok).map(([, why]) => `control: ${why}`);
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
function snapshotFindings(record: PrivacyRecord): string[] {
	const files = record.files;
	const out = REQUIRED_FILES.filter(
		([type, path]) => !files.some((f) => f.type === type && path.test(f.path)),
	).map(([type, path]) => `files: no ${type} ${path.source}`);
	const control = record.file_control;
	if (control?.path !== FILE_CONTROL_PATH || !control.read)
		out.push("files: the control file was not found readable");
	return out;
}

function sshFindings(s: SshFacts, executable: string): string[] {
	const out: string[] = [];
	if (s.exe_sha256 !== executable)
		out.push(`ssh: another executable was in place`);
	if (s.terminal !== "no")
		out.push(`ssh: the command had a terminal to ask on`);
	for (const c of SSH_CASES) {
		const r = s.cases[c.id] as SshResult;
		if (r.exit === 126 || r.exit === 127)
			out.push(`ssh ${c.id}: did not start`);
		if (r.connections < 1) out.push(`ssh ${c.id}: never reached the server`);
		if (c.key_state === "trusted" && r.sign_ins < 1)
			out.push(`ssh ${c.id}: the trusted control did not sign in`);
	}
	return out;
}

/** The same request must work with the route and fail without it, at both ends of the launch. */
function offlineFindings(o: Offline): string[] {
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
	return checks.filter(([ok]) => !ok).map(([, why]) => `offline: ${why}`);
}

/** The steps that give the results. */
export const RESULT_STEPS = [
	...[...LAUNCHES, ...CYCLE_IDS].map((id) => `pv-launch-${id}`),
	"pv-ssh",
];

/** A result step that is missing, or that ran while the last bundle put in place was not the pinned candidate. */
function bundleFindings(record: PrivacyRecord, pins: Pins): string[] {
	return RESULT_STEPS.flatMap((name) => {
		const at = record.steps.findIndex((s) => s.name === name);
		if (at < 0) return [`no step ${name}`];
		const placed = record.steps
			.slice(0, at)
			.findLast((s) => s.name.startsWith("sv-replace-"))?.markers;
		return placed?.codesign === "verified" &&
			placed.installed_exe_sha256 === pins.candidate.executable_sha256
			? []
			: [`${name} ran without the pinned candidate in place`];
	});
}

/** The loopback server ran as the guest's own user. */
function serverFindings(record: PrivacyRecord): string[] {
	const m = record.steps.find((s) => s.name === "pv-ssh-server")?.markers;
	return m?.server_owner === "self"
		? []
		: ["the SSH server was not the guest user's own"];
}

function pinFindings(record: PrivacyRecord, pins: Pins): string[] {
	const fields = [
		"tar_sha256",
		"manifest_sha256",
		"commit",
		"executable_sha256",
	] as const;
	return fields.every((f) => record.candidate?.[f] === pins.candidate[f])
		? []
		: ["not the pinned candidate"];
}

function planFindings(record: PrivacyRecord): string[] {
	const checks: [boolean, string][] = [
		[record.kind === PRIVACY_KIND, `the record's kind is ${record.kind}`],
		[record.plan_sha256 === planSha256(), "a record of another plan"],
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

/** What the facts do not prove. */
function proofFindings(record: PrivacyRecord, exe: string): string[] {
	const long = { seconds: WATCH_SECONDS, samples: MIN_SAMPLES };
	const short = { seconds: CYCLE_SECONDS, samples: MIN_CYCLE_SAMPLES };
	return [
		...controlFindings(record.control),
		...LAUNCHES.flatMap((id) =>
			launchFindings(`launch ${id}`, record.launches[id], exe, long),
		),
		...cyclesOf(record).flatMap(([at, c]) => [
			...launchFindings(at, c, exe, short),
			...(c.load.points > 0 && c.load.lines > 0
				? []
				: [`${at}: no output load ran`]),
		]),
		...snapshotFindings(record),
		...sshFindings(record.ssh, exe),
		...offlineFindings(record.offline),
		...serverFindings(record),
	];
}

/** Why a record cannot stand. */
function recordFindings(text: string, pins: Pins, forbid: string[]): string[] {
	const record = JSON.parse(text) as PrivacyRecord;
	const holes = coverageFindings(record);
	return [
		...pinFindings(record, pins),
		...planFindings(record),
		...bundleFindings(record, pins),
		...holes,
		...privateTokenFindings(text, {
			privacy: machinePrivacyContext(),
			forbid,
		}).map((f) => f.problem),
		...(holes.length === 0
			? [
					...proofFindings(record, pins.candidate.executable_sha256),
					...breaksOf(record),
				]
			: []),
	];
}

/** Every finding of the committed record under `root`, and the record. */
export function checkFindings(
	root: string,
	forbid: string[],
): { findings: string[]; record: PrivacyRecord | null } {
	const path = join(root, PRIVACY_RECORD);
	if (!existsSync(path))
		return {
			findings: [`${PRIVACY_RECORD}: no committed record`],
			record: null,
		};
	const text = readFileSync(path, "utf8");
	return {
		findings: recordFindings(text, readPins(root), forbid).map(
			(f) => `${PRIVACY_RECORD}: ${f}`,
		),
		record: JSON.parse(text) as PrivacyRecord,
	};
}
