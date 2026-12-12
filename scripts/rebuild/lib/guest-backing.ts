// Which facts of the Phase 1 runtime capture (`rebuild/captures/reference-runtime.json`,
// provisional) the guest runs now back (`_docs/16-rebuild.md` → Reference
// runs in the guest). A fact is backed only when every run it needs shows it;
// the rest stay provisional with what they still need.

import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { sha256 } from "../../lib/rebuild-data";
import { APP_PROBES } from "./guest-run";
import { SHELL_CONSTANTS, SHELL_PATHS, type ShellFacts } from "./guest-shell";
import { SURVIVAL_KIND } from "./guest-survival";

export const PROBES_DIR = "rebuild/guest/probes";

export interface BackingRun {
	id: string;
	sessions: boolean;
	fixture: string;
	config: string[];
	version: unknown;
	endedBy: unknown;
	windows: string[];
	atEnd: string[];
	afterEnd: string[];
	sockets: string[];
}

export interface ProbeRecord {
	path: string;
	sha256: string;
	probe: string;
	installer_seen: boolean;
	installer_seen_seconds: number | null;
	probe_exit: number;
}

/** The committed probe records; an absent folder means no probe ran. */
export function readProbes(root: string): ProbeRecord[] {
	const dir = join(root, PROBES_DIR);
	if (!existsSync(dir)) return [];
	return readdirSync(dir)
		.filter((n) => n.endsWith(".json"))
		.sort()
		.flatMap((name) => {
			const text = readFileSync(join(dir, name), "utf8");
			const r = JSON.parse(text) as Record<string, unknown>;
			// A session-survival record (39) holds several launches, not one probe result.
			if (r.kind === SURVIVAL_KIND) return [];
			if (typeof r.installer_seen !== "boolean" || typeof r.probe !== "string")
				throw new Error(`${name}: probe record without a result`);
			return [
				{
					path: `${PROBES_DIR}/${name}`,
					sha256: sha256(text),
					probe: r.probe,
					installer_seen: r.installer_seen,
					installer_seen_seconds:
						(r.installer_seen_seconds as number | null) ?? null,
					probe_exit: Number(r.probe_exit),
				},
			];
		});
}

export interface Fact {
	fact: string;
	backed: boolean;
	runs: string[];
	basis: string;
	still_needs: string | null;
}

const ids = (runs: BackingRun[]) => runs.map((r) => r.id).sort();

function backedWhen(
	fact: string,
	runs: BackingRun[],
	ok: (r: BackingRun) => boolean,
	basis: string,
): Fact {
	const backed = runs.length > 0 && runs.every(ok);
	return {
		fact,
		backed,
		runs: ids(runs),
		basis,
		still_needs: backed ? null : "a guest run that shows it",
	};
}

/** The `shell` block of the Phase 1 capture that the shell probes are compared with. */
export interface CaptureShell {
	environment_names: string[];
	identity: Record<string, string | null>;
}

/** One committed shell probe record (`APP_PROBES` entries with `shell`). */
export interface ShellProbe {
	id: string;
	path: string;
	probe: string;
	source: unknown;
	version: unknown;
	sessions: boolean;
	shell: ShellFacts | null;
}

/**
 * Why a variable name is in the capture's pane shell and not in the guest's
 * (`capture`), or the other way (`guest`), for the sessions setting named.
 * A difference with no cause, and a cause that explains no difference, are
 * findings.
 */
export interface NameCause {
	name: string;
	side: "capture" | "guest";
	sessions: "off" | "on" | "both";
	cause: string;
}

const CAPTURE_HARNESS =
	"the Phase 1 capture harness passes it to open --env on the main Mac (04-capture-runtime.ts launch); the guest probe sets no such variable";
const SSH_CALLER =
	"the guest probe runs open inside limactl shell, an SSH session, and open passes its caller's environment to the app and so to the pane; the capture ran open under env -i";
const ZMX_DAEMON =
	"with persistent sessions on, the pane's shell runs under the zmx daemon, which sets it; the capture ran with sessions off";

export const NAME_CAUSES: NameCause[] = [
	...["CFFIXED_USER_HOME", "P1_OUT", "YEN_P1_RUN", "ZDOTDIR"].map((name) => ({
		name,
		side: "capture" as const,
		sessions: "both" as const,
		cause: CAPTURE_HARNESS,
	})),
	...["SSH_CLIENT", "SSH_CONNECTION"].map((name) => ({
		name,
		side: "guest" as const,
		sessions: "both" as const,
		cause: SSH_CALLER,
	})),
	...["ZMX_DIR", "ZMX_DIR_MODE", "ZMX_SESSION"].map((name) => ({
		name,
		side: "guest" as const,
		sessions: "on" as const,
		cause: ZMX_DAEMON,
	})),
];

/** The committed shell probe records, oldest name first. */
export function readShellProbes(root: string): ShellProbe[] {
	const dir = join(root, PROBES_DIR);
	if (!existsSync(dir)) return [];
	const out: ShellProbe[] = [];
	for (const name of readdirSync(dir)
		.filter((n) => n.endsWith(".json"))
		.sort()) {
		const r = JSON.parse(readFileSync(join(dir, name), "utf8")) as Record<
			string,
			unknown
		>;
		// A session-survival record (39) is not a shell probe, whatever probe it names.
		if (r.kind === SURVIVAL_KIND) continue;
		const spec = APP_PROBES[String(r.probe)];
		if (!spec?.shell) continue;
		const app = (r.app ?? {}) as Record<string, unknown>;
		// A built app's shell record is a candidate record (49), not the release's.
		if (app.source === "built") continue;
		const shell = r.shell as ShellFacts | undefined;
		out.push({
			id: String(r.id),
			path: `${PROBES_DIR}/${name}`,
			probe: String(r.probe),
			source: app.source,
			version: app.version,
			sessions: spec.sessions === true,
			shell:
				shell &&
				Array.isArray(shell.environment_names) &&
				typeof shell.identity === "object"
					? shell
					: null,
		});
	}
	return out;
}

/** The capture's identity in the probe's form: constants as text, a path as its class. */
export function captureIdentity(capture: CaptureShell): Record<string, string> {
	const out: Record<string, string> = {};
	for (const key of SHELL_CONSTANTS)
		out[key] = capture.identity[key] ?? "<unset>";
	for (const key of SHELL_PATHS) {
		const v = capture.identity[key];
		out[key] = !v
			? "<unset>"
			: v.startsWith("<verify-copy>/")
				? "<bundle>"
				: v.startsWith("<fixture-home>/")
					? "<home>"
					: "<other>";
	}
	return out;
}

const applies = (c: NameCause, sessions: boolean) =>
	c.sessions === "both" || c.sessions === (sessions ? "on" : "off");

/** Compare one probe's names with the capture's; every difference needs a cause. */
function compareNames(
	p: ShellProbe & { shell: ShellFacts },
	capture: CaptureShell,
	causes: NameCause[],
	used: Set<NameCause>,
	findings: string[],
): Record<string, unknown> {
	const guest = new Set(p.shell.environment_names);
	const captured = new Set(capture.environment_names);
	const explain = (name: string, side: NameCause["side"]) => {
		const cause = causes.find(
			(c) => c.name === name && c.side === side && applies(c, p.sessions),
		);
		if (cause) used.add(cause);
		else
			findings.push(
				`${p.id}: ${name} is only in the ${side === "capture" ? "capture" : "guest"} and has no cause`,
			);
		return { name, cause: cause?.cause ?? null };
	};
	return {
		probe: p.id,
		sessions: p.sessions ? "on" : "off",
		same: [...guest].filter((n) => captured.has(n)).length,
		only_capture: [...captured]
			.filter((n) => !guest.has(n))
			.sort()
			.map((n) => explain(n, "capture")),
		only_guest: [...guest]
			.filter((n) => !captured.has(n))
			.sort()
			.map((n) => explain(n, "guest")),
	};
}

/**
 * Back `shell.environment_names` and `shell.identity` with the release's shell
 * probes: both sessions settings must be present, each identity must equal
 * the capture's and every name difference must have a cause.
 */
export function shellBacking(
	probes: ShellProbe[],
	capture: CaptureShell,
	causes: NameCause[] = NAME_CAUSES,
): { fact: Fact; comparison: Record<string, unknown>[]; findings: string[] } {
	const findings: string[] = [];
	const expected = captureIdentity(capture);
	const used = new Set<NameCause>();
	const comparison: Record<string, unknown>[] = [];
	for (const p of probes) {
		if (!p.shell) {
			findings.push(`${p.path}: ${p.id} has no shell facts`);
			continue;
		}
		findings.push(...identityFindings(p, p.shell, expected));
		comparison.push(
			compareNames({ ...p, shell: p.shell }, capture, causes, used, findings),
		);
	}
	if (probes.length > 0)
		for (const c of causes.filter((c) => !used.has(c)))
			findings.push(
				`cause for ${c.name} (${c.side}, sessions ${c.sessions}) explains no difference`,
			);
	return {
		fact: shellFact(probes, findings.length === 0),
		comparison,
		findings,
	};
}

function identityFindings(
	p: ShellProbe,
	shell: ShellFacts,
	expected: Record<string, string>,
): string[] {
	const out: string[] = [];
	if (p.source !== "release" || p.version !== expected.TERM_PROGRAM_VERSION)
		out.push(`${p.id}: not the release the capture ran`);
	for (const [key, want] of Object.entries(expected))
		if (shell.identity[key] !== want)
			out.push(
				`${p.id}: ${key} is ${shell.identity[key] ?? "absent"}, the capture's is ${want}`,
			);
	return out;
}

function shellFact(probes: ShellProbe[], clean: boolean): Fact {
	const missing = [
		!probes.some((p) => !p.sessions) && "sessions off",
		!probes.some((p) => p.sessions) && "sessions on",
	].filter(Boolean);
	const backed = clean && missing.length === 0;
	let stillNeeds: string | null = null;
	if (missing.length > 0)
		stillNeeds = `a shell probe with ${missing.join(" and ")}`;
	else if (!backed) stillNeeds = "shell probes with no finding";
	return {
		fact: "shell.environment_names and shell.identity",
		backed,
		runs: probes.map((p) => p.id).sort(),
		basis: backed
			? "the release's pane shell recorded its variable names and terminal identity at its first prompt with sessions off and on; the identity equals the capture's and every name difference has a cause"
			: "not shown by a guest run",
		still_needs: stillNeeds,
	};
}

/** The per-fact backing of the Phase 1 runtime capture. */
export function runtimeBacking(
	runs: BackingRun[],
	reconciled: boolean,
	shell: { fact: Fact; comparison: Record<string, unknown>[] },
): Record<string, unknown> {
	const plain = runs.filter((r) => r.config.length === 0);
	const off = plain.filter((r) => !r.sessions);
	const on = plain.filter((r) => r.sessions);
	const facts: Fact[] = [
		backedWhen(
			"launch.launched",
			plain,
			(r) => r.version === "1.313" && r.endedBy === "term",
			"each run read the pid, bundle path and version 1.313 back and ended the app by SIGTERM to that pid",
		),
		backedWhen(
			"launch.window_created",
			plain,
			(r) => r.windows.includes("YEN"),
			"the guest window list showed an on-screen YEN window at the end sample",
		),
		backedWhen(
			"process.descendants (sessions off)",
			off,
			(r) => r.atEnd.includes("yen>login") && r.atEnd.includes("login>zsh"),
			"the app's process tree was yen > login > zsh",
		),
		backedWhen(
			"process.descendants (sessions on)",
			on,
			(r) =>
				r.atEnd.includes("yen>login") &&
				r.atEnd.some((p) => /^login>zmx-/.test(p)),
			"the app's process tree was yen > login > zmx client > zmx daemon > zsh",
		),
		backedWhen(
			"sockets (sessions on)",
			on,
			(r) => r.sockets.some((s) => s.startsWith("$HOME/.local/state/yen/zmx/")),
			"lsof showed the zmx daemon's socket under $HOME/.local/state/yen/zmx",
		),
		backedWhen(
			"sockets (sessions off)",
			off,
			(r) => r.sockets.length === 0,
			"lsof showed no Unix socket path held by the app's processes",
		),
		backedWhen(
			"cleanup.descendants_left (sessions off)",
			off,
			(r) => r.afterEnd.length === 0,
			"no process of the app's tree was left after it ended",
		),
		{
			fact: "state written (files, preference keys, keychain items)",
			backed: reconciled && plain.length > 0,
			runs: ids(plain),
			basis:
				"every written item matched an upgrade-state row, a guest-written-state row or an exemption",
			still_needs: reconciled ? null : "a reconciliation with no finding",
		},
	];
	const unbacked = [
		[
			"launch.front_app_before and front_app_after",
			"the ui block of the shell probes reads the front app through NSWorkspace (lsappinfo front answers nothing over SSH): Setup Assistant before the launch and UserNotificationCenter at the end; the capture's fact is an open -g launch of the verify copy that leaves the front app unchanged, and a disposable clone showed that open -g of the signed release app brings com.yenchat.yen to the front with its welcome window, which does not back this fact",
		],
		[
			"window contents and the Accessibility prompt answer",
			"the ui block of the shell probes shows the Accessibility prompt window but no window title, screencapture fails with no image, and both privacy databases refuse a read, so the contents need a Screen Recording grant or host pixels and the answer needs a person",
		],
	].map(([fact, still]) => ({
		fact,
		backed: false,
		runs: [],
		basis: "not shown by a guest run",
		still_needs: still,
	}));
	return {
		capture: "rebuild/captures/reference-runtime.json",
		capture_provisional_flag:
			"stays true: the record is 04-capture-runtime.ts output from the operator's Mac, and only its facts listed backed here are confirmed by guest runs",
		facts: [...facts, shell.fact, ...unbacked],
		shell_comparison: shell.comparison,
	};
}
