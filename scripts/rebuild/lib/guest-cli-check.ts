// The rules of the config and CLI parity record (`_docs/16-rebuild.md` →
// Config and CLI parity in the guest). Both apps ran the same commands, the
// same config fixtures and the same launches in one clone. Every fact where
// the candidate differs from 1.313 is a difference, and a difference stands
// only when a cause of CLI_CAUSES names it; a cause that explains no
// difference is refused too. A crash, a death or a timeout is a result the
// record must state, judged from the recorded facts. The static part compares
// the bundle files the Phase 5 box names, from the committed manifests.

import { createHash } from "node:crypto";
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
	CLI_KIND,
	COMMANDS,
	CONFIG_FIXTURES,
	type CommandResult,
	fixtureBytes,
	fixtureManifest,
	LAUNCH_ALIVE_SECONDS,
	LAUNCHES,
	type LaunchResult,
	launchOutcome,
	planSha256,
} from "./guest-cli";
import type { StateSnapshot } from "./guest-survival";
import { type Pins, pinsOfBuild, readPins } from "./guest-survival-check";
import { rowId } from "./tree";

export const CLI_RECORD = "rebuild/guest/cli/cli-parity.json";
/** The same plan with the candidate first in the clone. */
export const CLI_REVERSE = "rebuild/guest/cli/cli-reverse.json";
/** Each committed record and the app its run puts first. */
export const CLI_RECORDS: Record<string, App> = {
	[CLI_RECORD]: "release",
	[CLI_REVERSE]: "candidate",
};
export const CLI_ROWS = "rebuild/rows/guest-cli.jsonl";
export const FIXTURE_FOLDER = "rebuild/guest/cli/fixtures";
export const OWNER = "_docs/16-rebuild.md";

export interface Difference {
	/** `command:<id>`, `fixture:<id>:validate|show`, `launch:<id>` or `home-files`. */
	subject: string;
	field: string;
	release: string;
	candidate: string;
	/** Normalized lines only one app printed, for a text field; private lines are left out. */
	release_only?: string[];
	candidate_only?: string[];
	cause: string | null;
}

export interface LaunchEntry {
	result: LaunchResult;
	before: StateSnapshot;
	after: StateSnapshot;
}

export interface CliRecord {
	kind: typeof CLI_KIND;
	id: string;
	evidence: string;
	finished: boolean;
	generator: string;
	plan_sha256: string;
	/** The order the two apps ran in the clone. */
	app_order?: App[];
	fixtures_archive_sha256: string;
	apps: {
		release: { dmg_sha256: string; version: string; executable_sha256: string };
		candidate: {
			archive_sha256: string;
			codesign: string;
			commit: string;
			executable_sha256: string;
			gatekeeper: string;
			manifest_sha256: string;
			quarantine: number;
			signature: string;
			tar_sha256: string;
		};
	};
	boot: unknown;
	cleanup: Record<string, unknown>;
	host_before: unknown;
	idle_wait_seconds: number;
	steps: unknown[];
	commands: Record<string, Record<App, CommandResult>>;
	fixtures: Record<
		string,
		Record<App, { validate: CommandResult; show: CommandResult }>
	>;
	launches: Record<string, Record<App, LaunchEntry>>;
	home_files: Record<App, string[]>;
	differences: Difference[];
}

export interface Cause {
	id: string;
	/** The fact that makes the difference expected, and where it is shown. */
	fact: string;
	/** The difference follows the run order, so each committed run must show it on the app it put first. */
	order?: true;
	explains: (d: Difference, first: App | null) => boolean;
}

interface RunStep {
	name?: string;
	markers?: Record<string, string>;
}

const stepsOf = (record: CliRecord) => (record.steps ?? []) as RunStep[];

/** The app whose commands ran first in the clone, read from the run's steps. */
export function firstApp(record: CliRecord): App | null {
	const names = stepsOf(record).map((s) => s.name ?? "");
	return (
		APPS.find(
			(a) =>
				names.find((n) => n.startsWith("cli-commands-")) ===
				`cli-commands-${a}`,
		) ?? null
	);
}

/** The first prompt's detect file, which the zsh integration removes at the next prompt or at the shell's exit. */
const DETECT_FILE = "DARWIN/T/yen-ide-detect-<n>-1.XXXXXX.env";

function onlyDetectFile(d: Difference, first: App | null): boolean {
	if (first === null || d.field !== "outside") return false;
	if (!d.subject.startsWith("launch:")) return false;
	const split = (v: string) => v.split(",").filter(Boolean);
	const r = split(d.release);
	const c = split(d.candidate);
	const mine = first === "release" ? r : c;
	const other = first === "release" ? c : r;
	return (
		mine.filter((f) => !other.includes(f)).join() === DETECT_FILE &&
		other.every((f) => mine.includes(f))
	);
}

/**
 * The named causes of a difference between the two apps on the same input.
 * Each holds only for the subject and field it names, and only when the
 * differing lines are the ones its fact gives.
 */
export const CLI_CAUSES: Cause[] = [
	{
		id: "detect-file-first-app",
		fact: "The first prompt's detect file stays in the temporary folder after some launches of the app that ran first in the clone, and after none of the app that ran second: cli-parity.json shows it on 1.313 and cli-reverse.json on the candidate. Why the first app's launches leave it is not established.",
		order: true,
		explains: onlyDetectFile,
	},
];

const cmp = (r: CommandResult | undefined) =>
	r
		? {
				exit: String(r.exit),
				timed_out: String(r.timed_out),
				stdout: r.stdout.normalized_sha256,
				stderr: r.stderr.normalized_sha256,
				installer_seen: String(r.installer_seen),
			}
		: null;

/** The value of each launch field the two apps are compared by. */
export function launchFields(
	e: LaunchEntry | undefined,
): Record<string, string> | null {
	if (!e) return null;
	const r = e.result;
	const keys = e.after.pref_keys.map((p) => p.key).sort();
	const values = e.after.pref_keys
		.map((p) => `${p.key}=${p.value_sha256.slice(0, 12)}`)
		.sort();
	const files = e.after.files.map((f) => normalizeStatePath(f.path)).sort();
	return {
		outcome: r.outcome,
		ended_by: r.ended_by,
		outside: r.outside.join(","),
		installer_started: String((r.installer_new ?? 0) > 0),
		config_after: r.config_after?.sha256 ?? "none",
		pref_keys_after: keys.join(","),
		pref_values_after: values.join(","),
		state_files_after: [...new Set(files)].join(","),
	};
}

/** A state file path with run-specific parts made general: hex copies of zmx, digits and UUIDs. */
export function normalizeStatePath(path: string): string {
	return path
		.replace(
			/[0-9A-Fa-f]{8}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{12}/g,
			"<uuid>",
		)
		.replace(/[0-9a-f]{16,}/g, "<hex>")
		.replace(/[0-9]{4,}/g, "<n>");
}

const TEXT_FIELDS = new Set(["stdout", "stderr"]);

/** Lines in `a` and not in `b`, as multisets, at most 60. */
function onlyIn(a: string[], b: string[]): string[] {
	const counts = new Map<string, number>();
	for (const l of b) counts.set(l, (counts.get(l) ?? 0) + 1);
	const out: string[] = [];
	for (const l of a) {
		const n = counts.get(l) ?? 0;
		if (n > 0) counts.set(l, n - 1);
		else out.push(l);
	}
	return out.slice(0, 60);
}

/** The first cause that explains a difference, or null. */
export function causeOf(
	d: Difference,
	first: App | null,
	causes: Cause[] = CLI_CAUSES,
): string | null {
	return causes.find((c) => c.explains(d, first))?.id ?? null;
}

function pairs(
	subject: string,
	r: Record<string, string> | null,
	c: Record<string, string> | null,
): Omit<Difference, "cause">[] {
	if (!r || !c) return [];
	return Object.keys(r)
		.filter((k) => r[k] !== c[k])
		.map((field) => ({
			subject,
			field,
			release: r[field] as string,
			candidate: c[field] as string,
		}));
}

/** The differing facts of a record, without their lines or causes. */
export function differingFacts(record: CliRecord): Omit<Difference, "cause">[] {
	const out: Omit<Difference, "cause">[] = [];
	for (const [id, by] of Object.entries(record.commands ?? {}))
		out.push(...pairs(`command:${id}`, cmp(by?.release), cmp(by?.candidate)));
	for (const [id, by] of Object.entries(record.fixtures ?? {}))
		for (const action of ["validate", "show"] as const)
			out.push(
				...pairs(
					`fixture:${id}:${action}`,
					cmp(by?.release?.[action]),
					cmp(by?.candidate?.[action]),
				),
			);
	for (const [id, by] of Object.entries(record.launches ?? {}))
		out.push(
			...pairs(
				`launch:${id}`,
				launchFields(by?.release),
				launchFields(by?.candidate),
			),
		);
	const hf = record.home_files;
	const r = hf?.release;
	const c = hf?.candidate;
	if (Array.isArray(r) && Array.isArray(c) && r.join(",") !== c.join(","))
		out.push({
			subject: "home-files",
			field: "paths",
			release: r.join(","),
			candidate: c.join(","),
		});
	return out;
}

/**
 * The differences of a record, with the lines only one app printed for a
 * text field (`linesOf` reads the raw output, at run time only) and the cause
 * that names each.
 */
export function differencesOf(
	record: CliRecord,
	linesOf: (subject: string, field: string, app: App) => string[] | null,
	causes: Cause[] = CLI_CAUSES,
): Difference[] {
	return differingFacts(record).map((d) => {
		const withLines: Difference = { ...d, cause: null };
		if (TEXT_FIELDS.has(d.field)) {
			const r = linesOf(d.subject, d.field, "release") ?? [];
			const c = linesOf(d.subject, d.field, "candidate") ?? [];
			withLines.release_only = onlyIn(r, c);
			withLines.candidate_only = onlyIn(c, r);
		}
		return {
			...withLines,
			cause: causeOf(withLines, firstApp(record), causes),
		};
	});
}

/** The record with each difference's cause read again from the table; no observed fact changes. */
export function withCauses(
	record: CliRecord,
	causes: Cause[] = CLI_CAUSES,
): CliRecord {
	return {
		...record,
		differences: record.differences.map((d) => ({
			...d,
			cause: causeOf(d, firstApp(record), causes),
		})),
	};
}

const key = (d: { subject: string; field: string }) =>
	`${d.subject}/${d.field}`;

/** The record's differences against its facts and the cause table. */
export function differenceFindings(
	record: CliRecord,
	causes: Cause[] = CLI_CAUSES,
): string[] {
	const out: string[] = [];
	const stored = Array.isArray(record.differences) ? record.differences : [];
	const facts = differingFacts(record);
	const storedKeys = new Set(stored.map(key));
	const factOf = new Map(facts.map((f) => [key(f), f]));
	for (const f of facts)
		if (!storedKeys.has(key(f)))
			out.push(`${key(f)}: a difference the record does not state`);
	for (const d of stored) {
		const fact = factOf.get(key(d));
		if (!fact) {
			out.push(`${key(d)}: a stated difference the facts do not show`);
			continue;
		}
		if (d.release !== fact.release || d.candidate !== fact.candidate) {
			out.push(`${key(d)}: the stated values are not the facts'`);
			continue;
		}
		const cause = causeOf(d, firstApp(record), causes);
		if (cause === null) out.push(`${key(d)}: a difference with no named cause`);
		else if (d.cause !== cause)
			out.push(
				`${key(d)}: the record names ${d.cause ?? "no cause"}, the table ${cause}`,
			);
	}
	return out;
}

/** Every planned result of one app and whether the record holds it. */
function plannedResults(record: CliRecord, app: App): [string, boolean][] {
	const fx = (id: string) => record.fixtures?.[id]?.[app];
	return [
		...COMMANDS.map((c): [string, boolean] => [
			`command ${c.id}`,
			Boolean(record.commands?.[c.id]?.[app]),
		]),
		...CONFIG_FIXTURES.map((f): [string, boolean] => [
			`fixture ${f.id}`,
			Boolean(fx(f.id)?.validate && fx(f.id)?.show),
		]),
		...LAUNCHES.map((l): [string, boolean] => [
			`launch ${l}`,
			Boolean(record.launches?.[l]?.[app]?.result),
		]),
		["home files", Array.isArray(record.home_files?.[app])],
	];
}

/** The command, fixture and launch of the plan with no result for one app. */
export function coverageFindings(record: CliRecord): string[] {
	return APPS.flatMap((app) =>
		plannedResults(record, app)
			.filter(([, held]) => !held)
			.map(([name]) => `${name}: no result for the ${app}`),
	);
}

/** Every command result of a record, named. */
function commandResults(
	record: CliRecord,
): [string, CommandResult | undefined][] {
	const out: [string, CommandResult | undefined][] = [];
	for (const [id, by] of Object.entries(record.commands ?? {}))
		for (const app of APPS) out.push([`command ${id} (${app})`, by?.[app]]);
	for (const [id, by] of Object.entries(record.fixtures ?? {}))
		for (const app of APPS) {
			out.push([`fixture ${id} validate (${app})`, by?.[app]?.validate]);
			out.push([`fixture ${id} show (${app})`, by?.[app]?.show]);
		}
	return out;
}

/** Every launch result of a record, named. */
function launchResults(
	record: CliRecord,
): [string, LaunchResult | undefined][] {
	return Object.entries(record.launches ?? {}).flatMap(([id, by]) =>
		APPS.map((app): [string, LaunchResult | undefined] => [
			`launch ${id} (${app})`,
			by?.[app]?.result,
		]),
	);
}

/** A crash, death or timeout the record does not state as such. */
export function statedFindings(record: CliRecord): string[] {
	const out: string[] = [];
	for (const [name, r] of commandResults(record))
		if (r && r.timed_out !== (r.exit === 142))
			out.push(`${name}: the timeout is not the one its exit status gives`);
	for (const [name, r] of launchResults(record))
		if (r) out.push(...livedFindings(name, r));
	return out;
}

function livedFindings(name: string, r: LaunchResult): string[] {
	const facts = launchOutcome(r);
	if (r.outcome !== facts)
		return [`${name}: the record says ${r.outcome}, the facts say ${facts}`];
	if (facts === "lived" && (r.alive_seconds ?? 0) < LAUNCH_ALIVE_SECONDS)
		return [
			`${name}: the record says lived after ${r.alive_seconds} s of ${LAUNCH_ALIVE_SECONDS}`,
		];
	return [];
}

/** A command that never started (the shell's 126 and 127), and a kept text that is not the one its digest names. */
export function outputFindings(record: CliRecord): string[] {
	const out: string[] = [];
	for (const [name, r] of commandResults(record)) {
		if (!r) continue;
		if (r.exit === 126 || r.exit === 127) out.push(`${name}: did not start`);
		for (const s of ["stdout", "stderr"] as const) {
			const { text, normalized_sha256 } = r[s];
			if (text !== null && sha256(text) !== normalized_sha256)
				out.push(`${name}: the kept ${s} is not the one its digest names`);
		}
	}
	return out;
}

const sha256 = (text: string) =>
	createHash("sha256").update(text).digest("hex");

/** The steps that give one app's results. */
const resultSteps = (app: App) => [
	`cli-commands-${app}`,
	`cli-config-${app}`,
	...LAUNCHES.map((id) => `cli-launch-${app}-${id}`),
];

/** A result step that is missing, or that ran while the last bundle put in place was not its app's pinned one. */
export function bundleFindings(record: CliRecord, pins: Pins): string[] {
	const steps = stepsOf(record);
	return APPS.flatMap((app) =>
		resultSteps(app).flatMap((name) => {
			const at = steps.findIndex((s) => s.name === name);
			if (at < 0) return [`no step ${name}`];
			const placed = steps
				.slice(0, at)
				.findLast((s) => s.name?.startsWith("sv-replace-"))?.markers;
			return placed?.codesign === "verified" &&
				placed.installed_exe_sha256 === pins[app].executable_sha256
				? []
				: [`${name} ran without the pinned ${app} in place`];
		}),
	);
}

/** The guest proved the fixture archive and every fixture file by digest before it used them. */
function fixtureStepFindings(record: CliRecord): string[] {
	const m = stepsOf(record).find((s) => s.name === "cli-fixtures")?.markers;
	return m?.fx_archive === "verified" &&
		m.fx_files_checked === String(fixtureManifest().length)
		? []
		: ["the guest did not verify every fixture file"];
}

function appFindings(record: CliRecord, pins: Pins): string[] {
	const out: string[] = [];
	const rel = record.apps?.release;
	if (
		rel?.dmg_sha256 !== pins.release.dmg_sha256 ||
		rel?.version !== pins.release.version ||
		rel?.executable_sha256 !== pins.release.executable_sha256
	)
		out.push("not the pinned release");
	const c = record.apps?.candidate;
	if (
		c?.tar_sha256 !== pins.candidate.tar_sha256 ||
		c?.manifest_sha256 !== pins.candidate.manifest_sha256 ||
		c?.commit !== pins.candidate.commit ||
		c?.executable_sha256 !== pins.candidate.executable_sha256
	)
		out.push("not the pinned candidate");
	return out;
}

/** Why the record cannot stand: pins, plan, finish, coverage, stated results, differences and privacy. */
export function recordFindings(
	text: string,
	plan: { path: string; first: App },
	allPins: Pins,
	forbid: string[],
	causes: Cause[] = CLI_CAUSES,
): string[] {
	const record = JSON.parse(text) as CliRecord;
	const pins = pinsOfBuild(allPins, record.apps?.candidate?.tar_sha256);
	const out: string[] = [];
	if (record.kind !== CLI_KIND)
		out.push(`the record's kind is ${record.kind}, not ${CLI_KIND}`);
	out.push(...appFindings(record, pins));
	if (record.plan_sha256 !== planSha256()) out.push("a record of another plan");
	if (firstApp(record) !== plan.first)
		out.push(`the run did not put the ${plan.first} first`);
	if (record.evidence !== "executed")
		out.push("the record is not an executed run");
	if (record.finished !== true || record.cleanup?.deleted !== true)
		out.push("the run did not finish or left its clone");
	out.push(
		...coverageFindings(record),
		...statedFindings(record),
		...outputFindings(record),
		...bundleFindings(record, pins),
		...fixtureStepFindings(record),
		...differenceFindings(record, causes),
	);
	for (const f of privateTokenFindings(text, {
		privacy: machinePrivacyContext(),
		forbid,
	}))
		out.push(f.problem);
	return out.map((f) => `${plan.path}: ${f}`);
}

// ---- the static part ----

export interface StaticEntry {
	path: string;
	group:
		| "cli"
		| "shell-integration"
		| "terminfo"
		| "scripting"
		| "intents"
		| "helper";
	result: "equal" | "differs" | "release-only" | "candidate-only";
	release_sha256: string | null;
	candidate_sha256: string | null;
	/** A committed row or record that already judges the file, cited instead of a second judgment. */
	judged_by: string | null;
	cause: string | null;
}

/** The bundle paths the Phase 5 box names, by group. */
export function groupOf(path: string): StaticEntry["group"] | null {
	if (/^Contents\/Resources\/(bin\/yen$|lib\/|commands\/)/.test(path))
		return "cli";
	if (path.startsWith("Contents/Resources/yen/shell-integration/"))
		return "shell-integration";
	if (path.startsWith("Contents/Resources/terminfo/")) return "terminfo";
	if (path.endsWith(".sdef")) return "scripting";
	if (path.startsWith("Contents/Resources/Metadata.appintents/"))
		return "intents";
	if (
		path.startsWith("Contents/Resources/bin/") ||
		path.startsWith("Contents/PlugIns/") ||
		/Sparkle\.framework\/Versions\/B\/(Autoupdate|Updater\.app\/Contents\/MacOS\/|XPCServices\/[^/]+\/Contents\/MacOS\/)/.test(
			path,
		)
	)
		return "helper";
	return null;
}

/**
 * The causes of a static difference no committed row judges. Each names the
 * paths and the fact; `--check` refuses an unjudged difference with none.
 */
export const STATIC_CAUSES: { id: string; paths: string[]; fact: string }[] = [
	{
		id: "ide-detect-fix",
		paths: [
			"Contents/Resources/lib/ide/common.sh",
			"Contents/Resources/lib/ide/workspace-identity.sh",
		],
		fact: "yen-cli/lib/ide changed between the release commit and the candidate commit: the developer-tools fix of the first-prompt detect (BDF-app.first-prompt-developer-tools-dialog)",
	},
];

interface ManifestEntry {
	path: string;
	type: string;
	sha256?: string;
}

function readJsonl<T>(path: string): T[] {
	return readFileSync(path, "utf8")
		.split("\n")
		.filter(Boolean)
		.map((l) => JSON.parse(l) as T);
}

/**
 * The committed rows that already judge a candidate file: the candidate link
 * map's `CLM` row of the path, else the clean-root comparison's `CRB`
 * difference row.
 */
function judgingRows(root: string): Map<string, string> {
	const out = new Map<string, string>();
	for (const [file, prefix] of [
		["rebuild/rows/candidate-link-map.jsonl", "CLM-"],
		["rebuild/rows/clean-root-builds.jsonl", "CRB-difference."],
	] as const) {
		const path = join(root, file);
		if (!existsSync(path)) continue;
		for (const r of readJsonl<{ id: string; subject?: string }>(path))
			if (r.subject && r.id.startsWith(prefix) && !out.has(r.subject))
				out.set(r.subject, r.id);
	}
	return out;
}

/** The box's bundle files, release against candidate, from the committed manifests. */
export function staticTable(root: string): StaticEntry[] {
	const ref = new Map(
		readJsonl<ManifestEntry>(
			join(root, "rebuild/captures/reference-artifact-files.jsonl"),
		).map((e) => [e.path, e]),
	);
	const candRoot = JSON.parse(
		readFileSync(join(root, "rebuild/build/candidate/root.json"), "utf8"),
	) as {
		bundle_manifest: ManifestEntry[];
	};
	const cand = new Map(candRoot.bundle_manifest.map((e) => [e.path, e]));
	const links = judgingRows(root);
	const paths = [...new Set([...ref.keys(), ...cand.keys()])].sort();
	return paths.flatMap((path) => {
		const entry = staticEntry(path, ref.get(path), cand.get(path), links);
		return entry ? [entry] : [];
	});
}

function compareResult(
	a: ManifestEntry | undefined,
	b: ManifestEntry | undefined,
): StaticEntry["result"] {
	if (!b) return "release-only";
	if (!a) return "candidate-only";
	return a.sha256 === b.sha256 ? "equal" : "differs";
}

/** One box file, or null for a path outside the box or a folder or link. */
function staticEntry(
	path: string,
	a: ManifestEntry | undefined,
	b: ManifestEntry | undefined,
	links: Map<string, string>,
): StaticEntry | null {
	const group = groupOf(path);
	if (!group || (a ?? b)?.type !== "file") return null;
	const result = compareResult(a, b);
	const judged = result === "equal" ? null : (links.get(path) ?? null);
	const cause =
		result === "equal" || judged
			? null
			: (STATIC_CAUSES.find((c) => c.paths.includes(path))?.id ?? null);
	return {
		path,
		group,
		result,
		release_sha256: a?.sha256 ?? null,
		candidate_sha256: b?.sha256 ?? null,
		judged_by: judged,
		cause,
	};
}

/** A static difference that no row judges and no cause names, and a cause that names no difference. */
export function staticFindings(entries: StaticEntry[]): string[] {
	const out: string[] = [];
	for (const e of entries)
		if (e.result !== "equal" && !e.judged_by && !e.cause)
			out.push(
				`static ${e.path}: ${e.result} with no judging row and no cause`,
			);
	for (const c of STATIC_CAUSES)
		if (!entries.some((e) => e.cause === c.id))
			out.push(`static cause ${c.id} names no difference`);
	if (entries.length === 0)
		out.push("static: no bundle file of the box in the manifests");
	return out;
}

// ---- the fixture folder ----

/** The committed fixture folder: each fixture file except the generated long line, and the manifest of all. */
export function fixtureFolderFiles(): { path: string; text: string }[] {
	const files: { path: string; text: string }[] = [];
	for (const f of CONFIG_FIXTURES)
		for (const file of f.files)
			if (file.long_line === undefined && file.base64 === undefined)
				files.push({
					path: `${f.id}/${file.name}`,
					text: fixtureBytes(file).toString("utf8"),
				});
	files.push({
		path: "manifest.json",
		text: canonicalJson({
			fixtures: CONFIG_FIXTURES.map((f) => ({
				id: f.id,
				main: f.main,
				mode: f.mode ?? "644",
				source: f.source,
			})),
			files: fixtureManifest(),
			note: "Binary and generated files (invalid-utf8, nul-byte, long-line) are listed here only; lib/guest-cli.ts holds their bytes.",
			plan_sha256: planSha256(),
		}),
	});
	return files;
}

function folderFindings(root: string): string[] {
	const out: string[] = [];
	for (const f of fixtureFolderFiles()) {
		const p = join(root, FIXTURE_FOLDER, f.path);
		if (!existsSync(p) || readFileSync(p, "utf8") !== f.text)
			out.push(`${FIXTURE_FOLDER}/${f.path} is stale`);
	}
	return out;
}

// ---- rows ----

const short = (s: string | null | undefined) => (s ? s.slice(0, 12) : "none");

function causeText(
	record: CliRecord,
	prefix: string,
): { agrees: string; cause: string } {
	const ds = (record.differences ?? []).filter(
		(d) => d.subject === prefix || d.subject.startsWith(`${prefix}:`),
	);
	if (ds.length === 0) return { agrees: "yes", cause: "none" };
	return {
		agrees: "no",
		cause: [...new Set(ds.map((d) => d.cause ?? "unnamed"))].sort().join(","),
	};
}

/** One row per command, fixture and launch and app, and one per static file (`guest-cli`, GCL). */
export function cliRows(
	records: Record<string, CliRecord | null>,
	statics: StaticEntry[],
): string {
	const rows: Row[] = [
		...Object.entries(records).flatMap(([path, record]) =>
			record ? [...commandRows(record, path), ...launchRows(record, path)] : [],
		),
		...statics.map((e) =>
			cliRow({
				kind: "file",
				subject: e.path,
				app: "both",
				result: e.result,
				detail: `release ${short(e.release_sha256)}, candidate ${short(e.candidate_sha256)}`,
				agrees: e.result === "equal" ? "yes" : "no",
				cause: e.judged_by ?? e.cause ?? "none",
				evidence: "source-inspected",
			}),
		),
	];
	return canonicalJsonl(rows);
}

interface RowFields {
	kind: string;
	subject: string;
	app: string;
	result: string;
	detail: string;
	agrees: string;
	cause: string;
	evidence: string;
}

function cliRow(
	f: RowFields,
	record = "rebuild/build/candidate/root.json",
): Row {
	return {
		...f,
		id: rowId("GCL", `${record}.${f.kind}.${f.subject}.${f.app}`),
		owner: OWNER,
		record,
	};
}

function commandRows(record: CliRecord, path: string): Row[] {
	return Object.entries(record.commands ?? {}).flatMap(([id, by]) => {
		const { agrees, cause } = causeText(record, `command:${id}`);
		return APPS.flatMap((app) => {
			const r = by[app];
			if (!r) return [];
			return [
				cliRow(
					{
						kind: "command",
						subject: id,
						app,
						result: `exit ${r.exit}${r.timed_out ? " timeout" : ""}`,
						detail: `stdout ${r.stdout.size} ${short(r.stdout.sha256)}, stderr ${r.stderr.size} ${short(r.stderr.sha256)}`,
						agrees,
						cause,
						evidence: "executed",
					},
					path,
				),
			];
		});
	});
}

/** A fixture's agreement joins its validate, show and launch differences. */
function fixtureAgreement(
	record: CliRecord,
	id: string,
): { agrees: string; cause: string } {
	const a = causeText(record, `fixture:${id}`);
	const b = causeText(record, `launch:${id}`);
	const causes = [...new Set([a.cause, b.cause].filter((c) => c !== "none"))];
	return {
		agrees: a.agrees === "yes" && b.agrees === "yes" ? "yes" : "no",
		cause: causes.join(",") || "none",
	};
}

function launchRows(record: CliRecord, path: string): Row[] {
	return Object.keys(record.launches ?? {}).flatMap((id) => {
		const fx = record.fixtures?.[id];
		const { agrees, cause } = fixtureAgreement(record, id);
		return APPS.flatMap((app) => {
			const l = record.launches[id]?.[app];
			if (!l) return [];
			const v = fx?.[app]?.validate && fx?.[app]?.show ? fx[app] : undefined;
			const launch = `launch ${l.result.outcome}`;
			return [
				cliRow(
					{
						kind: fx ? "fixture" : "launch",
						subject: id,
						app,
						result: v
							? `validate exit ${v.validate.exit}, show ${short(v.show.stdout.sha256)}, ${launch}`
							: launch,
						detail: `alive ${l.result.alive_seconds ?? "none"} s, crash records ${l.result.crash_new + l.result.ips_new}, prefs ${l.after.pref_keys.length} keys, outside ${l.result.outside.length}`,
						agrees,
						cause,
						evidence: "executed",
					},
					path,
				),
			];
		});
	});
}

/** The committed records by path, each null when absent. */
export function readCliRecords(root: string): Record<string, CliRecord | null> {
	return Object.fromEntries(
		Object.keys(CLI_RECORDS).map((path) => {
			const p = join(root, path);
			return [
				path,
				existsSync(p)
					? (JSON.parse(readFileSync(p, "utf8")) as CliRecord)
					: null,
			];
		}),
	);
}

/** A cause no record uses, and an order cause one of the two runs does not show. */
function causeFindings(
	records: Record<string, CliRecord | null>,
	causes: Cause[],
): string[] {
	const out: string[] = [];
	const held = Object.entries(records).flatMap(([path, r]) =>
		r ? [{ path, used: usedCauses(r, causes) }] : [],
	);
	for (const c of causes) {
		const idle = held.filter((h) => !h.used.has(c.id));
		if (idle.length === held.length)
			out.push(`cause ${c.id} explains no difference`);
		else if (c.order)
			for (const h of idle)
				out.push(
					`${h.path}: cause ${c.id} follows the run order, and this run does not show it`,
				);
	}
	return out;
}

/** The causes that name a difference the record's facts show. */
function usedCauses(record: CliRecord, causes: Cause[]): Set<string | null> {
	const facts = new Set(differingFacts(record).map(key));
	return new Set(
		(record.differences ?? [])
			.filter((d) => facts.has(key(d)))
			.map((d) => causeOf(d, firstApp(record), causes)),
	);
}

/** Every finding of the tree under `root`: the records, the static part, the fixture folder and the rows. */
export function checkFindings(
	root: string,
	forbid: string[],
	causes: Cause[] = CLI_CAUSES,
): {
	findings: string[];
	records: Record<string, CliRecord | null>;
	rows: string;
	statics: StaticEntry[];
} {
	const pins = readPins(root);
	const records = readCliRecords(root);
	const findings: string[] = [];
	for (const [path, first] of Object.entries(CLI_RECORDS))
		if (records[path])
			findings.push(
				...recordFindings(
					readFileSync(join(root, path), "utf8"),
					{ path, first },
					pins,
					forbid,
					causes,
				),
			);
		else findings.push(`${path}: no committed record`);
	findings.push(...causeFindings(records, causes));
	const statics = staticTable(root);
	findings.push(...staticFindings(statics), ...folderFindings(root));
	const rows = cliRows(records, statics);
	const rp = join(root, CLI_ROWS);
	if (!existsSync(rp) || readFileSync(rp, "utf8") !== rows)
		findings.push(`${CLI_ROWS} is stale`);
	return { findings, records, rows, statics };
}
