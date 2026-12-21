// The verdict of each upgrade acceptance row from the guest upgrade records
// (`_docs/16-rebuild.md` → Upgrade runs in the guest). Each row is judged only
// on its own transition: a preference or file row on the change from `s1`
// (1.313 ran and quit) to `s2` (the candidate ran and quit), the downgrade on
// `s2` to `s3`, a floor row on the 1.313 home against the candidate home. A
// row whose contract also needs a person, a display, a tool, hardware or the
// update transport stays pending with that reason; its stored-state half is
// kept as a fact with a verdict of its own.

import { successorDecision } from "../../lib/rebuild-decisions";
import type { Sample, TrapAnswer } from "./guest-survival";
import { CLI_LIB } from "./guest-upgrade";
import type {
	ByLabel,
	DomainChange,
	EntryFact,
	PrefFact,
	WallpaperEntryFacts,
} from "./guest-upgrade-facts";

export const UPGRADE_KIND = "upgrade-acceptance";
export const UPGRADE_DIR = "rebuild/guest/upgrade";
export const DISPLAY_OWED = "display owed";
export const NO_LIVE_SESSION = "no live session";

export interface UpgradeRecord {
	kind: typeof UPGRADE_KIND;
	run: string;
	home: "current" | "older-forms";
	start: "release" | "candidate";
	faults: string[];
	transition: { method: Record<string, string>; builds: string[] };
	labels: Record<string, string>;
	entries: Record<string, ByLabel<EntryFact>>;
	dirs: Record<string, ByLabel<string[] | null>>;
	prefs: Record<string, ByLabel<PrefFact>>;
	domain_changes: Record<string, DomainChange[]>;
	config_keys: Record<string, string[]>;
	show_config: ByLabel<{ exit: string; values: Record<string, string[]> }>;
	icon: ByLabel<Record<string, string>>;
	live: ByLabel<Record<string, string>>;
	kept_cli: Record<string, string> | null;
	/** The digest of the detect library (`file`) in each staged bundle. */
	cli_pins: { file: string; release: string; candidate: string } | null;
	sessions: {
		kept_pid: number;
		digest: string;
		before: Sample;
		/** Sampled after the 1.313 snapshot and any fault, just before the candidate launch. */
		prelaunch: Sample;
		after: Sample;
		/** Sampled after the candidate quit, before the downgrade. */
		candidate_gone: Sample | null;
		down: Sample | null;
		trap_after: TrapAnswer;
		client_after: boolean;
		client_down: boolean | null;
	} | null;
	prompts: ByLabel<string>;
	browse: { ran: boolean; at_prompt: boolean } | null;
	dock: Record<string, string> | null;
	crash: ByLabel<string[]>;
	/** The desktopFiles entries at each snapshot, from the preferences export (`wallpaperEntriesOf`). */
	wallpaper?: ByLabel<WallpaperEntryFacts[] | null>;
	/** The digest of the run's collection archive (`up.tgz`); `pinned` says when a pin was added after the run (`REGENERATION_PIN`). */
	collection?: { archive_sha256: string; pinned?: string };
	/** In a no-YEN control clone, the app launched where the main run launches YEN. */
	control_app?: string | null;
	/** Each home media folder's birth and each launch's start, in seconds from the first launch (or the control's start). */
	home_media?: {
		dirs: Record<string, number | null>;
		launches: Record<string, number>;
	};
}

export interface Verdict {
	id: string;
	outcome: "pass" | "fail" | "pending";
	reason: string;
	/** The stored-state half of a row whose display or feature use is owed. */
	state?: "pass" | "fail";
	run: string | null;
	facts: string[];
	/** A named cause that explains the run's differences, and the no-YEN control records it rests on. */
	cause?: NamedCause;
}

export interface NamedCause {
	id: "macos-media-library" | "macos-maintained-preferences";
	rests_on: string[];
	entries: string[];
}

export interface Row {
	id: string;
	check: string;
	carry: string;
	cites: string[];
	[key: string]: unknown;
}

export interface Coverage {
	files: string[];
	keys: string[];
}

export interface JudgeContext {
	/** The sessions run on the current home: `up-u1`, or `up-u4` for the controls. */
	main: UpgradeRecord | null;
	floorRelease: UpgradeRecord | null;
	floorCandidate: UpgradeRecord | null;
	coverage: Record<string, Coverage>;
	/** The no-YEN control clones (`up-c0`, `up-c1`), which the named macOS causes rest on. */
	noYen?: UpgradeRecord[];
}

/** Rows whose contract is about the update transport itself; a `ditto` transition does not close them. */
export const TRANSPORT_ROWS: Record<string, string> = {
	"UPG-home.install-location":
		"update transport: where the update installs is Sparkle's to decide; Phase 6 rehearsal",
};

/** Rows that need a person in the disposable user, with the step. */
export const PERSON_ROWS: Record<string, string> = {
	"UPG-keychain.cursor-plan":
		"person: connect an invented Cursor key in 1.313's token menu",
	"UPG-pref.TerminalDefaultLevel":
		"person: Window > Float on Top, then Use as Default, in 1.313",
	"UPG-restoration.saved-state":
		"person: two windows, a labeled split, Quick Terminal and a remote pane saved by 1.313",
	"UPG-floor.config.split-opacity-drop":
		"person: change one unrelated Settings control on each user",
	"UPG-floor.config.prefixed-unbinds":
		"person: rewrite the Quick Terminal binding in Settings on each user",
	"UPG-floor.settings.border-width-nearest":
		"person: pick a border width segment in Settings on each user",
	"UPG-floor.icon.colorized-v0":
		"person: a colorized icon record 1.313 leaves in place, made in Settings",
	"UPG-home.claude-statusline-block":
		"person: the token menu reading the block's report in both builds",
	"UPG-floor.notification.legacy-userinfo":
		"person: by operator decision, click a notification 1.313 delivered with the legacy keys, on each user",
};

/** Rows that wait on an operator decision; none today, because the operator ruled legacy-userinfo a check for a person. */
export const DECISION_ROWS: Record<string, string> = {};

const CHECK_REASON: Record<string, string> = {
	automated:
		"automated: waits for a second guest base with the Command Line Tools installed and Setup Assistant finished",
	human: "person: the row's Phase 2 step on a disposable user",
	hardware: "hardware: the second-Mac remote attach run",
};

const DOMAIN_ROWS: Record<string, string[]> = {
	"UPG-prefs.system-dock-trackpad": ["com.apple.dock", "NSGlobalDomain"],
	"UPG-prefs.system-hotkeys": ["com.apple.symbolichotkeys"],
	"UPG-prefs.system-screencapture": ["com.apple.screencapture"],
};

const MUST_NOT_TOUCH_FILES = new Set([
	"UPG-config.legacy",
	"UPG-external.ai-tool-logs",
	"UPG-external.ssh-config",
	"UPG-prefs.debug-domain",
	"UPG-home.shell-startup",
	"UPG-state.crash",
]);

const CONFIG_ROWS = new Set([
	"UPG-config.app-support",
	"UPG-config.custom-icon",
	"UPG-config.includes",
	"UPG-config.themes",
	"UPG-config.xdg",
]);

/** Effective keys a themes file sets through `theme`. */
const THEME_KEYS = ["background", "foreground", "palette", "cursor-color"];
/** Effective keys the older-forms legacy-named file sets, under the names the engine's compatibility map gives them. */
export const RENAMED_KEYS = [
	"background-blur",
	"bold-color",
	"copy-on-select",
	"cursor-color",
	"cursor-text",
	"macos-dock-drop-behavior",
	"scrollback-limit",
];
export const CLI_DIR = "/Applications/YEN.app/Contents/Resources/bin";

const pending = (
	id: string,
	reason: string,
	run: string | null = null,
	facts: string[] = [],
): Verdict => ({ id, outcome: "pending", reason, run, facts });

function verdict(
	id: string,
	run: string,
	failures: string[],
	facts: string[] = [],
): Verdict {
	return failures.length === 0
		? { id, outcome: "pass", reason: "", run, facts }
		: { id, outcome: "fail", reason: failures.join("; "), run, facts };
}

const SIBLING_SCOPE: Record<string, RegExp> = {
	"Library/Preferences": /^com\.yenchat\./,
};

function parentOf(rel: string): string {
	const i = rel.lastIndexOf("/");
	return i < 0 ? "." : rel.slice(0, i);
}

/** New names in a folder between two labels, inside the folder's scope. */
export function newSiblings(
	r: UpgradeRecord,
	dir: string,
	a: string,
	b: string,
): string[] {
	const before = new Set(r.dirs[dir]?.[a] ?? []);
	const scope = SIBLING_SCOPE[dir];
	return (r.dirs[dir]?.[b] ?? []).filter(
		(n) => !before.has(n) && (!scope || scope.test(n)),
	);
}

/** File failures between two labels: each must be present before and keep its fact. */
function fileFailures(
	r: UpgradeRecord,
	files: string[],
	a: string,
	b: string,
): string[] {
	const out: string[] = [];
	for (const f of files) {
		const e = r.entries[f];
		if (!e || e[a] === undefined) out.push(`${f}: not recorded`);
		else if (e[a] === null) out.push(`${f}: absent at ${a}`);
		else if (e[b] === null) out.push(`${f}: removed`);
		else if (e[a] !== e[b]) out.push(`${f}: digest changed`);
	}
	return out;
}

function prefFailures(
	r: UpgradeRecord,
	keys: string[],
	a: string,
	b: string,
): string[] {
	const out: string[] = [];
	for (const k of keys) {
		const p = r.prefs[k];
		if (!p?.[a]) out.push(`${k}: absent at ${a}`);
		else if (!p[b]) out.push(`${k}: value missing after the transition`);
		else if (p[a] !== p[b]) out.push(`${k}: type or value changed`);
	}
	return out;
}

function coverageOf(ctx: JudgeContext, row: Row): Coverage {
	return ctx.coverage[row.cites[0] as string] ?? { files: [], keys: [] };
}

/** A preference or Application Support row: the stored half has a verdict; the row waits for the display. */
function displayRow(row: Row, ctx: JudgeContext): Verdict {
	const r = ctx.main;
	if (!r) return pending(row.id, "no sessions run record");
	const cov = coverageOf(ctx, row);
	const failures = row.id.startsWith("UPG-pref.")
		? prefFailures(r, cov.keys, "s1", "s2")
		: fileFailures(r, cov.files, "s1", "s2");
	if (failures.length > 0)
		return { ...verdict(row.id, r.run, failures), state: "fail" };
	return { ...pending(row.id, DISPLAY_OWED, r.run), state: "pass" };
}

function showConfigFailures(
	r: UpgradeRecord,
	keys: string[],
	a: string,
	b: string,
): string[] {
	const out: string[] = [];
	for (const [label] of [[a], [b]] as const)
		if (r.show_config[label]?.exit !== "0")
			out.push(`+show-config at ${label} exited ${r.show_config[label]?.exit}`);
	for (const k of keys) {
		const x = JSON.stringify(r.show_config[a]?.values[k] ?? null);
		const y = JSON.stringify(r.show_config[b]?.values[k] ?? null);
		if (x !== y) out.push(`${k}: effective value changed`);
	}
	return out;
}

function configKeysFor(r: UpgradeRecord, file: string): string[] {
	if (file.startsWith(".config/yen/themes/")) return THEME_KEYS;
	if (file.endsWith(".icns")) return ["macos-custom-icon"];
	return r.config_keys[file] ?? [];
}

function configRow(row: Row, ctx: JudgeContext): Verdict {
	const r = ctx.main;
	if (!r) return pending(row.id, "no sessions run record");
	const files = coverageOf(ctx, row).files;
	const keys = files.flatMap((f) => configKeysFor(r, f));
	return verdict(row.id, r.run, [
		...fileFailures(r, files, "s1", "s2"),
		...showConfigFailures(r, keys, "s1", "s2"),
	]);
}

/** The only new home entries `macos-media-library` explains: macOS's media library makes them with no YEN (`up-c0`). */
const MEDIA_LIBRARY_ENTRIES = ["Movies", "Movies/TV"];

/** The exact preference keys `macos-maintained-preferences` explains; each must change in a no-YEN control. */
export const MAINTAINED_KEYS = [
	"host~NSGlobalDomain com.apple.gms.availability.unifiedReasons",
	"host~NSGlobalDomain com.apple.gms.availability.useCaseReadiness",
	"host~NSGlobalDomain com.apple.gms.enhancedSiri.lastUpdated",
	"host~NSGlobalDomain com.apple.gms.enhancedSiri.reasons",
	"user~com.apple.dock mod-count",
	"user~com.apple.dock recent-apps",
];
/** Keys a launch changes: only a control that launched another app (`control_app`) proves them. */
const LAUNCH_KEYS = new Set([
	"user~com.apple.dock mod-count",
	"user~com.apple.dock recent-apps",
]);

/** The no-YEN control records: a run with no build in its transition. */
function noYenControls(ctx: JudgeContext): UpgradeRecord[] {
	return (ctx.noYen ?? []).filter((r) => r.transition.builds.length === 0);
}

/** Whether a no-YEN control shows Movies appear in the home and Movies/TV made. */
function controlMadeMedia(c: UpgradeRecord): boolean {
	const byLabel = Object.values(c.dirs["."] ?? {});
	const first = byLabel[0] ?? [];
	return (
		!first.includes("Movies") &&
		byLabel.some((names) => (names ?? []).includes("Movies")) &&
		c.home_media?.dirs.Movies != null &&
		c.home_media?.dirs["Movies/TV"] != null
	);
}

/** `macos-media-library` when the new entries are exactly Movies and Movies/TV and a no-YEN control shows the same. */
function mediaLibraryCause(
	r: UpgradeRecord,
	fresh: string[],
	ctx: JudgeContext,
	b: string,
): NamedCause | null {
	if (fresh.length !== 1 || fresh[0] !== "./Movies") return null;
	if (
		r.home_media?.dirs.Movies == null ||
		r.home_media.dirs["Movies/TV"] == null
	)
		return null;
	const inMovies = r.dirs.Movies?.[b];
	if (inMovies?.some((n) => n !== "TV")) return null;
	const proof = noYenControls(ctx).filter(controlMadeMedia);
	if (proof.length === 0) return null;
	return {
		id: "macos-media-library",
		rests_on: proof.map((c) => c.run),
		entries: MEDIA_LIBRARY_ENTRIES,
	};
}

/** The no-YEN controls that show one maintained key change, or none when the key is outside the list. */
function maintainedProof(ctx: JudgeContext, key: string): string[] {
	if (!MAINTAINED_KEYS.includes(key)) return [];
	return noYenControls(ctx)
		.filter((c) => !LAUNCH_KEYS.has(key) || !!c.control_app)
		.filter((c) =>
			Object.values(c.domain_changes).some((changes) =>
				changes.some((x) => `${x.domain} ${x.key}` === key),
			),
		)
		.map((c) => c.run);
}

function untouchedRow(row: Row, ctx: JudgeContext): Verdict {
	const r = ctx.main;
	if (!r) return pending(row.id, "no sessions run record");
	const files = coverageOf(ctx, row).files;
	const failures = fileFailures(r, files, "s1", "s2");
	const fresh = [...new Set(files.map(parentOf))].flatMap((dir) =>
		newSiblings(r, dir, "s1", "s2").map((n) => `${dir}/${n}`),
	);
	const cause = mediaLibraryCause(r, fresh, ctx, "s2");
	if (!cause) {
		failures.push(...fresh.map((f) => `${f}: new beside it`));
		return verdict(row.id, r.run, failures);
	}
	const fact = `${cause.entries.join(" and ")} new: ${cause.id}, shown without YEN in ${cause.rests_on.join(", ")}`;
	const v = verdict(row.id, r.run, failures, [fact]);
	return v.outcome === "pass" ? { ...v, cause } : v;
}

/** Entries under the roots, as `path=fact`, for one label. */
function subtree(r: UpgradeRecord, roots: RegExp, label: string): string[] {
	return Object.entries(r.entries)
		.filter(([p, e]) => roots.test(p) && e[label] !== null)
		.map(([p, e]) => `${p}=${e[label]}`);
}

function sameSubtree(r: UpgradeRecord, roots: RegExp): string[] {
	const a = subtree(r, roots, "s1");
	const b = subtree(r, roots, "s2");
	const before = new Set(a);
	const after = new Set(b);
	return [
		...b
			.filter((x) => !before.has(x))
			.map((x) => `${x.split("=")[0]}: written`),
		...a
			.filter((x) => !after.has(x))
			.map((x) => `${x.split("=")[0]}: removed or changed`),
	];
}

function externalRow(row: Row, ctx: JudgeContext): Verdict {
	const r = ctx.main;
	if (!r) return pending(row.id, "no sessions run record");
	if (row.id === "UPG-external.claude-binary")
		return verdict(
			row.id,
			r.run,
			sameSubtree(r, /^(\.claude\/local|\.local\/bin)(\/|$)/),
		);
	if (!r.browse?.ran || !r.browse.at_prompt)
		return pending(
			row.id,
			"the bundled file browser did not run in 1.313",
			r.run,
		);
	const facts = [`yazi entries at s1: ${subtree(r, /yazi/i, "s1").length}`];
	return verdict(row.id, r.run, sameSubtree(r, /yazi/i), facts);
}

function domainRow(row: Row, ctx: JudgeContext): Verdict {
	const r = ctx.main;
	if (!r) return pending(row.id, "no sessions run record");
	const domains = DOMAIN_ROWS[row.id] as string[];
	const changes = (r.domain_changes["s1-s2"] ?? []).filter((c) =>
		domains.includes(c.domain.replace(/^(user|host)~/, "")),
	);
	const text = (c: (typeof changes)[number]) =>
		`${c.domain}${c.key ? ` ${c.key}` : ""}: ${c.change}`;
	const proofs = changes.map((c) =>
		maintainedProof(ctx, `${c.domain} ${c.key}`),
	);
	const open = changes.filter((_, i) => (proofs[i] ?? []).length === 0);
	const explained = changes.filter((_, i) => (proofs[i] ?? []).length > 0);
	const facts = explained.map(
		(c) => `${text(c)} (macos-maintained-preferences)`,
	);
	const v = verdict(row.id, r.run, open.map(text), facts);
	if (v.outcome !== "pass" || explained.length === 0) return v;
	return {
		...v,
		cause: {
			id: "macos-maintained-preferences",
			rests_on: [...new Set(proofs.flat())].sort(),
			entries: explained.map((c) => `${c.domain} ${c.key}`),
		},
	};
}

function prefsDomainRow(row: Row, ctx: JudgeContext): Verdict {
	const r = ctx.main;
	if (!r) return pending(row.id, "no sessions run record");
	const changes = r.domain_changes["s1-s2"] ?? [];
	const failures = changes
		.filter(
			(c) =>
				c.change === "domain-added" &&
				/^(user|host)~com\.yenchat\./.test(c.domain),
		)
		.map((c) => `${c.domain}: new domain`);
	const wrote = changes.some(
		(c) => c.domain === "user~com.yenchat.yen" && c.key !== undefined,
	);
	if (failures.length === 0 && !wrote)
		return pending(
			row.id,
			"the candidate wrote no key in com.yenchat.yen",
			r.run,
		);
	return verdict(row.id, r.run, failures);
}

/** Whether the kept session's daemon was alive when the candidate launched. */
function liveAtLaunch(r: UpgradeRecord): boolean {
	const s = r.sessions;
	return !!s && s.prelaunch.daemon.alive && r.live.l1?.socket === "socket";
}

/** The retired IDE command 1.313's entry script execs; 2.000 answers `yen ide` in the entry script and never runs it. */
export const RETIRED_IDE_COMMAND =
	"/Applications/YEN.app/Contents/Resources/commands/core/ide";

/** The kept shell and the CLI it resolves: the same shell, the bundle's bin folder and the candidate's file. */
function keptShellFailures(r: UpgradeRecord): string[] {
	const k = r.kept_cli;
	const s = r.sessions;
	if (!k || !s) return ["kept shell gone"];
	if (k.kept_cli === "no-session" || k.root_pid === "none")
		return ["kept shell gone"];
	const out: string[] = [];
	if (Number(k.root_pid) !== s.kept_pid) out.push("another shell answered");
	if (k.root_bin_dir !== CLI_DIR)
		out.push("YEN_BIN_DIR is not the bundle's bin folder");
	if (
		!r.cli_pins ||
		k.cli_lib_sha256 !== r.cli_pins.candidate ||
		r.cli_pins.candidate === r.cli_pins.release
	)
		out.push("the CLI at the resolved path is not the candidate's");
	return out;
}

/**
 * The 2.000 outcome of the kept 1.313 shell's `yen ide detect` on `cd`: the
 * bundled CLI answers with the retired stub, so the shell exports no project
 * and the retired command never runs. The stub ends before the watch can see
 * it, so a seen call is not required. A record that pins another CLI file
 * holds a candidate built before the IDE removal, whose CLI still ran the
 * detect, and leaves the row pending.
 */
function keptCliVerdict(row: Row, r: UpgradeRecord): Verdict {
	const shell = keptShellFailures(r);
	if (shell.length > 0) return verdict(row.id, r.run, shell);
	if (r.cli_pins && r.cli_pins.file !== CLI_LIB)
		return pending(
			row.id,
			`the record's candidate predates the IDE removal (decision ide-removal): it pins ${r.cli_pins.file}, so a guest upgrade run of a 2.000 candidate is owed`,
			r.run,
		);
	const k = r.kept_cli as Record<string, string>;
	const out: string[] = [];
	if (k.root_project === "project")
		out.push("YEN_PROJECT_ROOT is the project folder: the retired detect ran");
	const retired = Object.entries(k).filter(
		([key, v]) =>
			key.startsWith("watch_") &&
			v.slice(v.lastIndexOf("|") + 1) === RETIRED_IDE_COMMAND,
	);
	if (retired.length > 0)
		out.push(
			`the kept shell ran ${RETIRED_IDE_COMMAND.slice(RETIRED_IDE_COMMAND.indexOf("commands/"))}`,
		);
	return verdict(row.id, r.run, out);
}

/** The failure message of each check that fails. */
function failing(checks: [boolean, string][]): string[] {
	return checks.filter(([bad]) => bad).map(([, message]) => message);
}

function liveSessionFailures(r: UpgradeRecord): string[] {
	const s = r.sessions;
	if (!s) return ["no kept session"];
	const l1 = r.live.l1 ?? {};
	const l2 = r.live.l2 ?? {};
	const pids = (l2.shell_pids ?? "").split(",").filter(Boolean);
	return failing([
		[
			!s.after.daemon.alive || s.after.daemon.pid !== s.before.daemon.pid,
			"daemon gone or another pid",
		],
		[
			l2.socket !== "socket" || l2.socket_inode !== l1.socket_inode,
			"socket gone or replaced",
		],
		[
			l2.zmx_copy === "none" ||
				l2.zmx_copy !== l1.zmx_copy ||
				l2.zmx_copy_sha256 !== l1.zmx_copy_sha256,
			"the .zmx record no longer names the 1.313 copy",
		],
		[
			l2.owner_id !== "com.yenchat.yen" ||
				l2.owner_path !== "/Applications/YEN.app" ||
				Number(l2.owner_pid) !== s.after.app.pid,
			"the .owner record does not name the candidate's pid",
		],
		[Number(l2.mark1_lines ?? 0) < 1, "marker line not in the scrollback"],
		[
			Number(l2.mark2_lines ?? 0) < 1 ||
				pids.length !== 2 ||
				pids.some((p) => Number(p) !== s.kept_pid),
			"the second printf did not land in the same shell",
		],
		[
			!s.trap_after.answered ||
				s.trap_after.pid !== s.kept_pid ||
				s.trap_after.digest !== s.digest,
			"the kept shell did not answer after the transition",
		],
	]);
}

/** The folder, record, copy or socket failures of one session row. */
function sessionStateFailures(row: Row, r: UpgradeRecord): string[] {
	const l1 = r.live.l1 ?? {};
	const l2 = r.live.l2 ?? {};
	const out = failing([
		[l2.dir_mode !== "700", `session folder mode ${l2.dir_mode}`],
	]);
	if (row.id === "UPG-session.records") {
		for (const rec of ["rec_zmx", "rec_owner", "rec_tty"])
			if (l2[rec] !== "file") out.push(`${rec.slice(4)} record ${l2[rec]}`);
		if (!r.sessions?.client_after) out.push("the session was not reattached");
		return out;
	}
	if (row.id === "UPG-session.binaries") {
		const copy = `.local/state/yen/zmx/bin/${l1.zmx_copy}`;
		out.push(...fileFailures(r, [copy], "s1", "s2"));
		if (!String(r.entries[copy]?.s2 ?? "").startsWith("F 0755 "))
			out.push("copy mode is not 0755");
		return out;
	}
	if (l2.socket !== "socket") out.push("socket gone");
	return out;
}

function sessionRow(row: Row, ctx: JudgeContext): Verdict {
	const r = ctx.main;
	if (!r) return pending(row.id, "no sessions run record");
	if (row.id === "UPG-live-session")
		return verdict(row.id, r.run, liveSessionFailures(r));
	if (row.id === "UPG-kept-shell-cli") return keptCliVerdict(row, r);
	if (!liveAtLaunch(r)) return pending(row.id, NO_LIVE_SESSION, r.run);
	return verdict(row.id, r.run, sessionStateFailures(row, r));
}

function crashNames(r: UpgradeRecord, label: string): string[] {
	return r.crash[label] ?? [];
}

function downgradeRow(row: Row, ctx: JudgeContext): Verdict {
	const r = ctx.main;
	if (!r?.sessions?.down)
		return pending(row.id, "no downgrade in the record", r?.run ?? null);
	const out: string[] = [];
	const before = new Set(crashNames(r, "s2"));
	for (const c of crashNames(r, "s3"))
		if (!before.has(c)) out.push(`crash record ${c}`);
	if (!r.sessions.down.app.alive) out.push("1.313 did not stay running");
	if (
		r.sessions.candidate_gone?.daemon.alive &&
		r.sessions.client_down !== true
	)
		out.push("1.313 did not reattach the session the candidate left running");
	const keys = Object.keys(r.config_keys).flatMap(
		(f) => r.config_keys[f] ?? [],
	);
	out.push(...showConfigFailures(r, [...new Set(keys)], "s1", "s3"));
	const fixtureKeys = Object.keys(r.prefs).filter(
		(k) => r.prefs[k]?.s0 && r.prefs[k]?.s2,
	);
	out.push(...prefFailures(r, fixtureKeys, "s2", "s3"));
	const added = Object.keys(r.prefs).filter(
		(k) => !r.prefs[k]?.s1 && r.prefs[k]?.s2,
	);
	const icon = (l: string) =>
		`${r.icon[l]?.icon_file ?? "none"}@${r.icon[l]?.icon_inode ?? "-"}`;
	const facts = [
		`keys the candidate added: ${added.join(", ") || "none"}`,
		`bundle icon after 1.313, the candidate and 1.313 again: ${icon("r1")}, ${icon("c1")}, ${icon("r2")}`,
		`icon applied again by 1.313 after the downgrade: ${r.icon.r2?.icon_file === "present" ? "yes" : "no"}`,
	];
	return verdict(row.id, r.run, out, facts);
}

function floorPair(ctx: JudgeContext): [UpgradeRecord, UpgradeRecord] | null {
	return ctx.floorRelease && ctx.floorCandidate
		? [ctx.floorRelease, ctx.floorCandidate]
		: null;
}

function sameValues(
	a: UpgradeRecord,
	b: UpgradeRecord,
	label: string,
	keys: string[],
): string[] {
	return keys
		.filter(
			(k) =>
				JSON.stringify(a.show_config[label]?.values[k] ?? null) !==
				JSON.stringify(b.show_config[label]?.values[k] ?? null),
		)
		.map((k) => `${k}: 1.313 and the candidate differ`);
}

function samePrefs(
	a: UpgradeRecord,
	b: UpgradeRecord,
	label: string,
	keys: string[],
): string[] {
	return keys
		.filter(
			(k) => (a.prefs[k]?.[label] ?? null) !== (b.prefs[k]?.[label] ?? null),
		)
		.map((k) => `${k}: 1.313 and the candidate differ`);
}

function iconChanged(r: UpgradeRecord, a: string, b: string): boolean {
	const x = r.icon[a] ?? {};
	const y = r.icon[b] ?? {};
	return x.icon_inode !== y.icon_inode || x.icon_mtime !== y.icon_mtime;
}

function customIconFailures(a: UpgradeRecord, b: UpgradeRecord): string[] {
	const out: string[] = [];
	for (const [who, r] of [
		["1.313", a],
		["candidate", b],
	] as const) {
		if (r.dock?.dock_running !== "yes")
			out.push(`${who}: the Dock did not come back`);
		if (r.icon.f2?.pref_CustomYENIcon !== "absent|")
			out.push(`${who}: CustomYENIcon kept after the plug-in read`);
		if (r.icon.f1?.icon_file !== "present")
			out.push(`${who}: no icon applied at the first launch`);
	}
	if (!iconChanged(a, "f2", "f3"))
		out.push("1.313 did not apply the icon again at the second launch");
	if (iconChanged(b, "f2", "f3"))
		out.push("the candidate applied the icon again at the second launch");
	return out;
}

const EXPANDED = ["Delivery", "Sound", "Volume"].map(
	(k) => `YENNotification${k}Build`,
);
/** The wallpaper keys compared by value; desktopFiles is compared entry by entry (`wallpaperFailures`). */
const WALLPAPER = ["com.yenchat.yen.movingWallpaper.persistenceSchemaVersion"];

/** Where an entry is: its display number and space fields, which match entries across the builds. */
function entryPlace(e: WallpaperEntryFacts): string {
	return `display ${e.displayID} space ${e.spaceID ?? "-"} index ${e.spaceIndex ?? "-"}`;
}

/**
 * desktopFiles as an unordered set: entries match by display and space, every
 * other field must be equal, and `displayUUID` counts only by presence,
 * because its value is the clone's random display identifier.
 */
function wallpaperFailures(
	a: UpgradeRecord,
	b: UpgradeRecord,
	label: string,
): string[] {
	const x = a.wallpaper?.[label];
	const y = b.wallpaper?.[label];
	if (x === undefined || y === undefined)
		return ["desktopFiles entries not recorded"];
	if (x === null || y === null)
		return x === y ? [] : ["desktopFiles present in one build only"];
	const byPlace = (es: WallpaperEntryFacts[]) =>
		new Map(es.map((e) => [entryPlace(e), e]));
	const [ma, mb] = [byPlace(x), byPlace(y)];
	if (ma.size !== x.length || mb.size !== y.length)
		return ["desktopFiles has two entries in one place"];
	return [...new Set([...ma.keys(), ...mb.keys()])].flatMap((place) =>
		entryDifferences(place, ma.get(place), mb.get(place)),
	);
}

/** How one place's entry differs between 1.313 (`ea`) and the candidate (`eb`). */
function entryDifferences(
	place: string,
	ea: WallpaperEntryFacts | undefined,
	eb: WallpaperEntryFacts | undefined,
): string[] {
	if (!ea || !eb)
		return [`desktopFiles ${place}: only in ${ea ? "1.313" : "the candidate"}`];
	return [...new Set([...Object.keys(ea), ...Object.keys(eb)])]
		.filter((k) => ea[k] !== eb[k])
		.map((k) => `desktopFiles ${place}: ${k} differs`);
}

function floorRow(row: Row, ctx: JudgeContext): Verdict {
	const pair = floorPair(ctx);
	if (!pair) return pending(row.id, "no floor run records");
	const [a, b] = pair;
	const run = `${a.run}+${b.run}`;
	switch (row.id) {
		case "UPG-floor.config.legacy-name": {
			const out = sameValues(a, b, "f1", RENAMED_KEYS);
			for (const [who, r] of [
				["1.313", a],
				["candidate", b],
			] as const)
				if (
					JSON.stringify(r.show_config.f1?.values["background-blur"]) !==
					'["20"]'
				)
					out.push(`${who}: the legacy-named file was not loaded`);
			return verdict(row.id, run, out);
		}
		case "UPG-floor.config.renamed-keys":
			return verdict(row.id, run, sameValues(a, b, "f1", RENAMED_KEYS));
		case "UPG-floor.pref.expanded-services": {
			if (EXPANDED.some((k) => !a.prefs[k]?.f1))
				return pending(
					row.id,
					"the bell did not load 1.313's sound manager",
					run,
				);
			return verdict(row.id, run, samePrefs(a, b, "f1", EXPANDED));
		}
		case "UPG-floor.wallpaper.schema-1-2":
			if (!(a.wallpaper && b.wallpaper))
				return pending(
					row.id,
					"desktopFiles entries not recorded in a floor record",
				);
			return verdict(row.id, run, [
				...samePrefs(a, b, "f3", WALLPAPER),
				...wallpaperFailures(a, b, "f3"),
			]);
		case "UPG-floor.pref.custom-icon-v1":
			return verdict(row.id, run, customIconFailures(a, b));
		default:
			return pending(row.id, "no rule for this floor row", run);
	}
}

function configPathRow(row: Row, ctx: JudgeContext, altTerm: string): Verdict {
	const pair = floorPair(ctx);
	if (!pair) return pending(row.id, "no floor run records");
	const [a, b] = pair;
	const out: string[] = [];
	if (b.prompts.launch3 !== altTerm)
		out.push(`candidate: new pane TERM ${b.prompts.launch3}`);
	if (b.prompts.launch1 === altTerm)
		out.push("candidate: the default files already set that term");
	if (a.prompts.launch3 !== a.prompts.launch1 || a.prompts.launch3 === altTerm)
		out.push(`1.313: new pane TERM ${a.prompts.launch3} with the variable set`);
	return verdict(row.id, `${a.run}+${b.run}`, out);
}

/** Why a row stays pending before any record is read, or null. */
function pendingReason(row: Row): string | null {
	const fixed =
		TRANSPORT_ROWS[row.id] ??
		PERSON_ROWS[row.id] ??
		DECISION_ROWS[row.id] ??
		CHECK_REASON[row.check];
	if (fixed) return fixed;
	const after = successorDecision(row.id);
	return after
		? `a successor of a row decision ${after} retired: waits for a guest upgrade run of a candidate built after that decision, because the committed records hold an earlier one`
		: null;
}

/** The verdict of one row. */
export function judgeRow(
	row: Row,
	ctx: JudgeContext,
	altTerm: string,
): Verdict {
	const id = row.id;
	const waits = pendingReason(row);
	if (waits) return pending(id, waits);
	if (id.startsWith("UPG-pref.") || id.startsWith("UPG-app-support."))
		return displayRow(row, ctx);
	if (CONFIG_ROWS.has(id)) return configRow(row, ctx);
	if (MUST_NOT_TOUCH_FILES.has(id)) return untouchedRow(row, ctx);
	if (id === "UPG-external.claude-binary" || id === "UPG-external.file-browser")
		return externalRow(row, ctx);
	if (DOMAIN_ROWS[id]) return domainRow(row, ctx);
	if (id === "UPG-prefs.domain") return prefsDomainRow(row, ctx);
	if (
		id === "UPG-live-session" ||
		id === "UPG-kept-shell-cli" ||
		id.startsWith("UPG-session.")
	)
		return sessionRow(row, ctx);
	if (id === "UPG-downgrade") return downgradeRow(row, ctx);
	if (id === "UPG-release-config-path") return configPathRow(row, ctx, altTerm);
	if (id.startsWith("UPG-floor.")) return floorRow(row, ctx);
	return pending(id, "no rule for this row");
}

/** The group a row is reported in. */
export function groupOf(row: Row): string {
	const id = row.id;
	if (row.check !== "signed-app") return row.check;
	if (TRANSPORT_ROWS[id]) return "transport";
	if (PERSON_ROWS[id] || DECISION_ROWS[id]) return "person or decision";
	if (id.startsWith("UPG-pref.") || id.startsWith("UPG-app-support."))
		return "display";
	if (CONFIG_ROWS.has(id)) return "config";
	if (row.carry === "must-not-touch") return "must-not-touch";
	if (id.startsWith("UPG-floor.") || id === "UPG-release-config-path")
		return "floor";
	return "sessions and downgrade";
}

export interface ControlResult {
	fault: string;
	expected: string[];
	failed: string[];
	pass: boolean;
}

/** What each fault of the control run must fail, and nothing else. */
/**
 * Each fault's rows and the reason each must fail for, fixed before the run.
 * The kept-shell reason changed after up-u4: the candidate rebuilds a killed
 * session under the same name with a new socket and shell, and that shell
 * answers (`_docs/16-rebuild.md` → Upgrade runs in the guest).
 */
export const CONTROL_EXPECT: Record<string, Record<string, RegExp>> = {
	"ssh-byte": { "UPG-external.ssh-config": /digest changed/ },
	"pref-delete": {
		"UPG-pref.com.yenchat.yen.paneStyle": /value missing after the transition/,
	},
	"daemon-kill": {
		"UPG-live-session": /daemon gone/,
		"UPG-kept-shell-cli": /another shell answered/,
	},
};

/**
 * Each control's result: its rows fail for their reasons, and no other row
 * judged from the control's own run fails. A row judged from another run's
 * record (the floor rows) is not the control's evidence.
 */
export function controlResults(
	verdicts: Verdict[],
	controlRun: string,
): ControlResult[] {
	const failed = verdicts.filter((v) => v.outcome === "fail");
	const expectedAll = new Set(
		Object.values(CONTROL_EXPECT).flatMap((c) => Object.keys(c)),
	);
	const strays = failed
		.filter((v) => v.run === controlRun && !expectedAll.has(v.id))
		.map((v) => v.id);
	return Object.entries(CONTROL_EXPECT).map(([fault, c]) => {
		const rows = Object.keys(c);
		const mine = failed.filter(
			(v) => rows.includes(v.id) && v.run === controlRun,
		);
		const ok =
			mine.length === rows.length &&
			mine.every((v) => (c[v.id] as RegExp).test(v.reason)) &&
			strays.length === 0;
		return {
			fault,
			expected: rows,
			failed: [...mine.map((v) => v.id), ...strays.map((s) => `stray:${s}`)],
			pass: ok,
		};
	});
}
