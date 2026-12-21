// Candidate parity, guest side (`_docs/16-rebuild.md` → Candidate root →
// Candidate parity): each `cp-` probe record of the candidate app
// (`28-guest-run.ts --probe <name> --built <candidate tar>`) against the
// committed record of the same probe for the 1.313 release and, where one
// exists, for the checkout-built host. Each probe of `GUEST_REFERENCES` needs
// exactly one candidate record. A fact both records hold and that differs
// needs exactly one cause of `GUEST_CAUSES` whose fact holds; a fact only the
// reference holds is a finding, and a fact only the candidate's record holds
// is counted as not recorded.

import { spawnSync } from "node:child_process";
import { machinePrivacyContext, sha256 } from "../../lib/rebuild-data";
import { privateTokenFindings } from "../17-guest-evaluation";
import { privacyText, QUERIES } from "./app-replies";
import type { AdmittedBuild } from "./candidate-builds";
import { FIX_LITERALS } from "./guest-built";
import { REPO_ROOT } from "./host";

export interface GuestRecord {
	/** The file name without `.json`. */
	name: string;
	path: string;
	text: string;
	record: Record<string, unknown>;
}

export type GuestReferences = Record<
	string,
	{ release: string; built: string | null }
>;

/** The committed reference records of each probe the candidate runs, by role. */
export const GUEST_REFERENCES: GuestReferences = {
	"app-home": { release: "gs-app-home", built: "sg-built-home" },
	"app-repo": { release: "gs-app-repo", built: "sg-built-repo" },
	"app-repo-sidebar": {
		release: "sg-release-repo-sidebar",
		built: "sg-built-repo-sidebar",
	},
	"app-shell-off": { release: "sh-shell-off", built: null },
	"app-shell-on": { release: "sh-shell-on", built: null },
	"app-replies-off": { release: "ar-replies-off", built: null },
	"app-replies-on": { release: "ar-replies-on", built: null },
};

type Rec = Record<string, unknown>;
const obj = (v: unknown): Rec => (v && typeof v === "object" ? (v as Rec) : {});

function marker(r: Rec, step: string, key: string): string | undefined {
	const steps = Array.isArray(r.steps) ? (r.steps as Rec[]) : [];
	const s = steps.find((x) => x.name === step);
	const v = obj(s?.markers)[key];
	return typeof v === "string" ? v : undefined;
}

const text = (v: unknown): string | undefined =>
	v === undefined || v === null ? undefined : String(v);

/** The pane shell's identity, flags and variable names a shell probe records. */
function shellFacts(r: Rec): Record<string, string | undefined> {
	if (!r.shell) return {};
	const shell = obj(r.shell);
	const facts: Record<string, string | undefined> = {};
	for (const [k, v] of Object.entries(obj(shell.identity)))
		facts[`identity:${k}`] = text(v);
	for (const k of ["login", "interactive", "yen_precmd_loaded"])
		facts[`shell:${k}`] = text(shell[k]);
	if (Array.isArray(shell.environment_names))
		facts["shell:environment_names"] = JSON.stringify(
			[...(shell.environment_names as string[])].sort(),
		);
	return facts;
}

/** Each query's judged reply a reply probe records. */
function replyFacts(r: Rec): Record<string, string | undefined> {
	if (!r.replies) return {};
	const outcomes = obj(obj(r.replies).outcomes);
	return Object.fromEntries(
		QUERIES.map((q) => [
			`reply:${q.name}`,
			q.name in outcomes ? JSON.stringify(outcomes[q.name]) : undefined,
		]),
	);
}

/** Whether a program of the first prompt's detect still runs under the app at the end of the watch. */
const detectRuns = (r: Rec): boolean =>
	/(^|,)(?:bash|find)(,|$)/.test(String(obj(r.app).tree));

/** The facts a probe record holds, by name; an absent fact is undefined. */
export function guestFacts(r: Rec): Record<string, string | undefined> {
	const app = obj(r.app);
	const crash =
		app.crash_yencrash === undefined
			? undefined
			: String(Number(app.crash_yencrash) + Number(app.crash_ips));
	const facts: Record<string, string | undefined> = {
		dialog: text(r.installer_seen),
		install_requests_from_app: text(r.install_requests_from_app),
		shim_sightings: Array.isArray(r.shim_sightings)
			? String(r.shim_sightings.length)
			: undefined,
		prompt_reached:
			r.prompts === undefined ? undefined : text(Number(r.prompts) > 0),
		prompt_folders: marker(r, "app-watch", "prompt_folders"),
		sidebar_mode: text(obj(r.sidebar).mode),
		alive_at_end: text(app.alive_at_end),
		pane_shell: text(app.pane_shell),
		windows: text(app.windows),
		crash_records: crash,
		zmx_daemon:
			typeof app.tree === "string"
				? text(/(^|,)zmx/.test(app.tree))
				: undefined,
		detect_running_at_end:
			typeof app.tree === "string" ? text(detectRuns(r)) : undefined,
		front_app_at_end: text(obj(r.ui).front_ws_after),
		gatekeeper: text(app.gatekeeper),
		sessions: text(obj(r.sessions).value),
	};
	return { ...facts, ...shellFacts(r), ...replyFacts(r) };
}

export interface GuestDifference {
	probe: string;
	against: "release" | "built";
	fact: string;
	candidate: string;
	reference: string;
}

export interface GuestCause {
	id: string;
	matches: (d: GuestDifference) => boolean;
	explanation: string;
	/** Why the cause's fact does not hold, or null when it does. */
	refuted: (
		d: GuestDifference,
		cand: Rec,
		ref: Rec,
		ctx: CauseContext,
	) => string | null;
}

/** A file's bytes at a commit, from git objects; null when the commit has no such file. */
export type FileAtCommit = (commit: string, path: string) => Buffer | null;

/** What a cause may read beyond the two records: the commit of the admitted build the candidate record is a probe of, and the files at that commit. */
export interface CauseContext {
	commit: string | null;
	fileAt: FileAtCommit;
}

/** A file at a full commit hash, read from git objects and never from the working tree. */
export function fileAtCommit(
	root: string,
	commit: string,
	path: string,
): Buffer | null {
	if (!/^[0-9a-f]{40}$/.test(commit)) return null;
	const r = spawnSync("git", ["cat-file", "blob", `${commit}:${path}`], {
		cwd: root,
		maxBuffer: 64 * 1024 * 1024,
	});
	return r.status === 0 ? r.stdout : null;
}

/** The bundled CLI's detect file, by its path in the bundle's CLI folder and in the repository. */
const DETECT_FILE = "lib/ide/common.sh";
export const DETECT_SOURCE = "yen-cli/lib/ide/common.sh";
/**
 * The fix of BDF-app.first-prompt-folder-access as it stands in that file: the
 * function that names the folders macOS asks about, and the guard that keeps
 * the descendant scan from starting at one of them. tests/215 ran both until
 * decision ide-removal deleted the detect; the candidate's commit still holds
 * the file.
 */
export const FOLDER_FIX_LINES = [
	"ide_detect_skips_folder() {",
	'ide_detect_skips_folder "${root}" && return 1',
] as const;

/** Every line of the fix stands alone on a line of the file. */
export function folderFixHolds(text: string): boolean {
	const lines = new Set(text.split("\n").map((l) => l.trim()));
	return FOLDER_FIX_LINES.every((l) => lines.has(l));
}
const SETUP = "com.apple.SetupAssistant";
const QUESTION = "com.apple.UserNotificationCenter";

/**
 * The reference ended with the home folder's search running, and with
 * UserNotificationCenter in front where it names the front app; the candidate
 * ended with neither, and its bundled detect file is the file at the commit it
 * was built from, which holds the fix and which the reference did not run.
 */
function foldersHold(cand: Rec, ref: Rec, ctx: CauseContext): boolean {
	const front = obj(ref.ui).front_ws_after;
	const fixed = ctx.commit ? ctx.fileAt(ctx.commit, DETECT_SOURCE) : null;
	if (!fixed || !folderFixHolds(fixed.toString("utf8"))) return false;
	const digest = sha256(fixed);
	return (
		detectRuns(ref) &&
		(front === undefined || front === QUESTION) &&
		marker(ref, "app-watch", "prompt_folders") === "home," &&
		!detectRuns(cand) &&
		obj(cand.ui).front_ws_after === SETUP &&
		obj(obj(cand.cli).files)[DETECT_FILE] === digest &&
		obj(obj(ref.cli).files)[DETECT_FILE] !== digest
	);
}

const isRelease = (d: GuestDifference) => d.against === "release";

/** The declared causes of a guest difference. */
export const GUEST_CAUSES: GuestCause[] = [
	{
		id: "gatekeeper-signed-copy",
		matches: (d) => d.fact === "gatekeeper" && !isRelease(d),
		explanation:
			"`accepted` means that `spctl -a -t exec` exited 0 in the guest, and `rejected` that it did not; the record holds no rule and no source. It accepts the copy that the release's Developer ID signs, as it accepts the release, and rejects the ad hoc signed checkout-built host. Which rule accepts the copy is not recorded, so the reason is open. It is no proof of notarization: the copy was not sent to Apple and has no ticket.",
		refuted: (d, cand, ref) =>
			d.candidate === "accepted" &&
			d.reference === "rejected" &&
			obj(cand.app).signature === "other" &&
			obj(ref.app).signature === "adhoc" &&
			Number(obj(cand.app).quarantine) === 0
				? null
				: "the candidate is not a signed bundle without quarantine that spctl accepts beside an ad hoc host that it rejects",
	},
	{
		id: "first-prompt-folders",
		matches: (d) =>
			["detect_running_at_end", "front_app_at_end"].includes(d.fact),
		explanation:
			"Before the fix of BDF-app.first-prompt-folder-access, the first prompt's detect searches down from the home folder and waits at the Desktop folder, for which macOS asks the user: the search still runs at the end of the watch, and UserNotificationCenter, which shows such questions, is the front app. The probe does not name the question; the guest runs in that defect row show it with the search, and neither with the fixed CLI. The candidate's detect does not search there, so Setup Assistant stays in front. The probes of 1.313 and of the checkout-built host ran this repository's CLI before that fix.",
		refuted: (_d, cand, ref, ctx) =>
			foldersHold(cand, ref, ctx)
				? null
				: "the reference did not end with the home folder's search running, or the candidate lacks the fix or still runs it",
	},
	{
		id: "developer-tools-check",
		matches: (d) =>
			isRelease(d) &&
			["dialog", "install_requests_from_app", "shim_sightings"].includes(
				d.fact,
			),
		explanation:
			"1.313's docked tab sidebar runs the /usr/bin/git shim, which opens the developer-tools dialog in a guest without the tools; the candidate's GitDrawerShellClient tests the three developer-tools paths first and runs no git, as the checkout-built host does.",
		refuted: (d, cand, ref) =>
			obj(cand.built).fix_literals === FIX_LITERALS.length &&
			ref.installer_seen === true &&
			cand.installer_seen === false &&
			obj(ref.sidebar).probe === "persistent" &&
			d.reference !== d.candidate
				? null
				: "the release showed no dialog here, or the candidate lacks the check",
	},
];

/** The facts two records both hold, those that differ, and those only the reference holds. */
export function factDifferences(
	probe: string,
	against: "release" | "built",
	cand: Rec,
	ref: Rec,
): {
	compared: number;
	unrecorded: number;
	missing: string[];
	differences: GuestDifference[];
} {
	const a = guestFacts(cand);
	const b = guestFacts(ref);
	let compared = 0;
	let unrecorded = 0;
	const missing: string[] = [];
	const differences: GuestDifference[] = [];
	for (const fact of [
		...new Set([...Object.keys(a), ...Object.keys(b)]),
	].sort()) {
		const x = a[fact];
		const y = b[fact];
		if (x === undefined || y === undefined) {
			unrecorded++;
			if (y !== undefined) missing.push(fact);
			continue;
		}
		compared++;
		if (x !== y)
			differences.push({ probe, against, fact, candidate: x, reference: y });
	}
	return { compared, unrecorded, missing, differences };
}

/** Why a record is not a probe of one of `builds`: every digest it states must be the same build's. */
export function candidateFindings(
	g: GuestRecord,
	builds: AdmittedBuild[],
): string[] {
	return buildOf(g, builds)
		? []
		: [`${g.path}: not a probe of the candidate (digest)`];
}

/**
 * The commit a cause reads files at: that of the build the record is a probe
 * of, or, for a record that is none (already a finding), the one commit all
 * admitted builds share. Never a commit only the record states.
 */
function commitOf(g: GuestRecord, builds: AdmittedBuild[]): string | null {
	const own = buildOf(g, builds);
	if (own) return own.commit;
	const commits = new Set(builds.map((b) => b.commit));
	return commits.size === 1 ? ([...commits][0] as string) : null;
}

/** The one of `builds` whose digests the record states, or undefined. */
function buildOf(
	g: GuestRecord,
	builds: AdmittedBuild[],
): AdmittedBuild | undefined {
	const app = obj(g.record.app);
	const built = obj(g.record.built);
	const c = obj(built.candidate);
	if (app.source !== "built" || app.sha256 !== built.archive_sha256)
		return undefined;
	return builds.find(
		(b) =>
			c.tar_sha256 === b.tar_sha256 &&
			c.manifest_sha256 === b.manifest_sha256 &&
			c.commit === b.commit &&
			obj(built.host_inputs).sha256 === b.host_inputs.sha256 &&
			marker(g.record, "install", "commit") === b.info_commit,
	);
}

/** Why a probe did not finish: a failed exit, a clone not deleted, no watch, a dead app, or a reply fragment with a line missing. */
export function finishFindings(g: GuestRecord): string[] {
	const r = g.record;
	const cleanup = obj(r.cleanup);
	const outcomes = obj(obj(r.replies).outcomes);
	const repliesDone = !r.replies || QUERIES.every((q) => q.name in outcomes);
	const sessions = obj(r.sessions).value;
	const zmx =
		typeof obj(r.app).tree === "string" &&
		/(^|,)zmx/.test(String(obj(r.app).tree));
	if (sessions === "1" && !zmx)
		return [
			`${g.path}: sessions on, but the app's process tree names no zmx daemon`,
		];
	if (sessions === "0" && zmx)
		return [
			`${g.path}: sessions off, but the app's process tree names a zmx daemon`,
		];
	const ok =
		r.probe_exit === 0 &&
		cleanup.deleted === true &&
		marker(r, "app-watch", "marker") !== undefined &&
		obj(r.app).alive_at_end === "yes" &&
		repliesDone;
	return ok ? [] : [`${g.path}: the probe did not finish`];
}

/** Why two records are not runs on one guest system: another macOS build or another /usr/bin/git. */
function systemFindings(g: GuestRecord, ref: GuestRecord): string[] {
	const same = (step: string, key: string) =>
		marker(g.record, step, key) !== undefined &&
		marker(g.record, step, key) === marker(ref.record, step, key);
	return same("identify", "build") && same("system-tools", "git_sha256")
		? []
		: [`${g.path}: not the guest system of ${ref.path}`];
}

export interface ProbeJudgment {
	probe: string;
	record: string;
	references: string[];
	compared: number;
	results: Record<string, number>;
	causes: string[];
	/** What the guest's install step read of the candidate: Gatekeeper, `codesign --verify`, the signature kind and quarantine attributes. */
	install: Record<string, unknown>;
}

export interface GuestJudgment {
	findings: string[];
	probes: ProbeJudgment[];
	record: Record<string, unknown>;
}

function judgeCause(
	d: GuestDifference,
	cand: Rec,
	ref: Rec,
	causes: GuestCause[],
	ctx: CauseContext,
): { cause: string | null; finding: string | null } {
	const matching = causes.filter((c) => c.matches(d));
	const at = `${d.probe} ${d.fact} against the ${d.against}`;
	if (matching.length !== 1)
		return {
			cause: null,
			finding: `${at}: ${matching.length === 0 ? "a difference with no cause" : "two causes"}`,
		};
	const cause = matching[0] as GuestCause;
	const why = cause.refuted(d, cand, ref, ctx);
	return why
		? { cause: null, finding: `${at}: cause ${cause.id} does not hold: ${why}` }
		: { cause: cause.id, finding: null };
}

function referencesOf(
	probe: string,
	byName: Map<string, GuestRecord>,
	declared: GuestReferences,
): { refs: ["release" | "built", GuestRecord][]; findings: string[] } {
	const spec = declared[probe];
	if (!spec)
		return { refs: [], findings: [`${probe}: no reference is declared`] };
	const refs: ["release" | "built", GuestRecord][] = [];
	const findings: string[] = [];
	for (const [role, name] of [
		["release", spec.release],
		["built", spec.built],
	] as const) {
		if (!name) continue;
		const ref = byName.get(name);
		if (ref) refs.push([role, ref]);
		else findings.push(`${probe}: the ${role} record ${name} is missing`);
	}
	return { refs, findings };
}

/** Why a declared probe does not have its one candidate record. */
function countFindings(
	candidates: GuestRecord[],
	declared: GuestReferences,
): string[] {
	const out: string[] = [];
	for (const probe of Object.keys(declared)) {
		const n = candidates.filter((g) => String(g.record.probe) === probe).length;
		if (n === 0) out.push(`${probe}: no candidate record`);
		if (n > 1) out.push(`${probe}: ${n} candidate records`);
	}
	return out;
}

/** Judge one candidate record against its references. */
function judgeProbe(
	g: GuestRecord,
	byName: Map<string, GuestRecord>,
	causes: GuestCause[],
	used: Set<string>,
	declared: GuestReferences,
	ctx: CauseContext,
): { judgment: ProbeJudgment; findings: string[]; differences: unknown[] } {
	const probe = String(g.record.probe);
	const { refs, findings } = referencesOf(probe, byName, declared);
	const results: Record<string, number> = {
		equal: 0,
		explained: 0,
		not_recorded: 0,
	};
	const ids = new Set<string>();
	const differences: unknown[] = [];
	for (const [role, ref] of refs) {
		findings.push(...systemFindings(g, ref));
		const f = factDifferences(probe, role, g.record, ref.record);
		findings.push(
			...f.missing.map(
				(fact) =>
					`${probe} ${fact} against the ${role}: the candidate record does not hold it`,
			),
		);
		results.not_recorded = (results.not_recorded ?? 0) + f.unrecorded;
		results.equal = (results.equal ?? 0) + f.compared - f.differences.length;
		for (const d of f.differences) {
			const j = judgeCause(d, g.record, ref.record, causes, ctx);
			if (j.finding) findings.push(j.finding);
			if (!j.cause) continue;
			ids.add(j.cause);
			used.add(j.cause);
			results.explained = (results.explained ?? 0) + 1;
			differences.push({ ...d, cause: j.cause, reference_record: ref.path });
		}
	}
	return {
		judgment: {
			probe,
			record: g.path,
			references: refs.map(([, r]) => r.path),
			compared: (results.equal ?? 0) + (results.explained ?? 0),
			results,
			causes: [...ids].sort(),
			install: {
				codesign: obj(g.record.app).codesign,
				gatekeeper: obj(g.record.app).gatekeeper,
				quarantine: obj(g.record.app).quarantine,
				signature: obj(g.record.app).signature,
			},
		},
		findings,
		differences,
	};
}

/** The guest side: every declared probe has one candidate record, each is the candidate's, finished, private-token free and holds its reference's facts, and each difference has its one cause. */
export function guestJudgment(input: {
	/** What a candidate record may have run: the signed copy (`signed-candidate.ts`). */
	builds: AdmittedBuild[];
	records: GuestRecord[];
	forbid: string[];
	causes?: GuestCause[];
	/** The probes that each need one candidate record; `GUEST_REFERENCES` when absent. */
	references?: GuestReferences;
	/** Files at a build's commit; git objects of this repository when absent. */
	fileAt?: FileAtCommit;
}): GuestJudgment {
	const fileAt =
		input.fileAt ??
		((commit: string, path: string) => fileAtCommit(REPO_ROOT, commit, path));
	const causes = input.causes ?? GUEST_CAUSES;
	const declared = input.references ?? GUEST_REFERENCES;
	const byName = new Map(input.records.map((r) => [r.name, r]));
	const candidates = input.records.filter((r) => r.name.startsWith("cp-"));
	const findings: string[] = countFindings(candidates, declared);
	const probes: ProbeJudgment[] = [];
	const differences: unknown[] = [];
	const used = new Set<string>();
	for (const g of candidates) {
		findings.push(...candidateFindings(g, input.builds), ...finishFindings(g));
		const outcomes = obj(g.record.replies).outcomes;
		for (const f of privateTokenFindings(privacyText(g.text, outcomes), {
			privacy: machinePrivacyContext(),
			forbid: input.forbid,
		}))
			findings.push(`${g.path}: ${f.problem}`);
		const j = judgeProbe(g, byName, causes, used, declared, {
			commit: commitOf(g, input.builds),
			fileAt,
		});
		probes.push(j.judgment);
		findings.push(...j.findings);
		differences.push(...j.differences);
	}
	for (const c of causes)
		if (!used.has(c.id)) findings.push(`${c.id}: explains no difference`);
	return {
		findings,
		probes,
		record: {
			causes: Object.fromEntries(causes.map((c) => [c.id, c.explanation])),
			differences,
			probes,
		},
	};
}
