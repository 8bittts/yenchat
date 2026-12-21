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
	readRegistry,
} from "../../lib/rebuild-data";
import { privateTokenFindings } from "../17-guest-evaluation";
import {
	type BundleToolchain,
	fileToolchainFindings,
	readBundleToolchain,
} from "./bundle-toolchain";
import { addedThemes, RENAMED_THEME, THEMES_DIR } from "./bundled-themes";
import {
	candidateLeft,
	DETECT_FILE,
	DETECT_LEFT_FACT,
} from "./detect-file-left";
import {
	APPS,
	type App,
	CLI_KIND,
	type CliPlan,
	COMPAT_FIXTURE,
	COMPAT_FIXTURES,
	COMPAT_PLAN,
	COMPAT_SHOWN,
	CONFIG_FIXTURES,
	type CommandResult,
	fixtureBytes,
	fixtureManifest,
	INVALID_KEY,
	LAUNCH_ALIVE_SECONDS,
	LAUNCHES,
	type LaunchResult,
	launchOutcome,
	PARITY_PLAN,
	planSha256,
} from "./guest-cli";
import { APP_PATH } from "./guest-run";
import type { StateSnapshot } from "./guest-survival";
import { type Pins, pinsOfBuild, readPins } from "./guest-survival-check";
import { REPO_ROOT } from "./host";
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
/** The compat plan's run, the release first (`98-guest-cli.ts --run --compat`). */
export const CLI_COMPAT = "rebuild/guest/cli/cli-compat.json";
/** The row the compat run judges; this module writes its outcome fields. */
export const COMPAT_ROW = "IAC-config-file-compat";
const COMPAT_SET = "inventory-acceptance";
export const FIXTURE_FOLDER = "rebuild/guest/cli/fixtures";
export const OWNER = "_docs/16-rebuild.md";
const REFERENCE_FILES = "rebuild/captures/reference-artifact-files.jsonl";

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
	/** The cause explains the whole difference. */
	explains?: (d: Difference, first: App | null) => boolean;
	/** The cause explains one item that only one app lists in a list-valued fact; a difference stands when each of its items has exactly one such cause. */
	claims?: (e: Element, d: Difference, first: App | null) => boolean;
	/** Why the cause's fact does not hold in a record, one reason per launch or file; checked in every record whether or not the cause explains a difference there. */
	refuted?: (record: CliRecord) => string[];
	/** The difference shows in some runs and not in others, so a pair of records that shows none is expected and the cause is not reported unused. */
	intermittent?: true;
}

/** One item that only one app lists in a list-valued fact. */
export interface Element {
	app: App;
	item: string;
}

/** The facts whose value is a comma-separated list, so that a cause can explain each item alone. */
const LIST_FIELDS = new Set([
	"outside",
	"pref_keys_after",
	"pref_values_after",
	"state_files_after",
	"paths",
]);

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

export { DETECT_FILE };

const listed = (v: string) => v.split(",").filter(Boolean);

/** The items each app lists and the other does not, counted as multisets. */
export function elementsOf(d: Pick<Difference, "field" | App>): Element[] {
	if (!LIST_FIELDS.has(d.field)) return [];
	const r = listed(d.release);
	const c = listed(d.candidate);
	return [
		...without(r, c).map((item): Element => ({ app: "release", item })),
		...without(c, r).map((item): Element => ({ app: "candidate", item })),
	];
}

/** A launch's `outside` item that 1.313 lists and the candidate does not: 1.313's detect file. */
function releaseDetectFile(e: Element, d: Difference): boolean {
	return (
		d.field === "outside" &&
		d.subject.startsWith("launch:") &&
		e.app === "release" &&
		e.item === DETECT_FILE.release
	);
}

/** Each launch in which the candidate left a detect file, under either app's name; every launch ends its shell. */
const candidateDetectFiles = (record: CliRecord): string[] =>
	candidateLeft(
		Object.entries(record.launches ?? {}).map(
			([id, by]) =>
				[`launch ${id}`, by?.candidate?.result?.outside ?? []] as const,
		),
	);

const POSITION_KEY = "NSWindowLastPosition";
const PREF_FIELDS = ["pref_keys_after", "pref_values_after"];
const keyOfPref = (v: string) => v.split("=")[0];

/** In the run's first launch, a saved window position that only the app that ran second lists, while the app that ran first lists none. */
function firstPosition(e: Element, d: Difference, first: App | null): boolean {
	if (first === null || d.subject !== `launch:${LAUNCHES[0]}`) return false;
	if (!PREF_FIELDS.includes(d.field) || e.app === first) return false;
	return (
		keyOfPref(e.item) === POSITION_KEY &&
		!listed(d[first]).some((v) => keyOfPref(v) === POSITION_KEY)
	);
}

// ---- the Dock tile icon record ----

const ICON_KEY = "CustomYENIcon2";
const ICON_BUILD_KEY = "CustomYENIconBuild";
/**
 * What `defaults read com.yenchat.yen CustomYENIcon2` prints for the record
 * that AppIconUpdater.update writes when the config keeps the official icon:
 * AppIcon(config:) is nil for `macos-icon = official`, the default, and
 * JSONEncoder encodes a nil AppIcon as the 4 bytes `null`.
 */
export const ICON_RECORD_READ = "{length = 4, bytes = 0x6e756c6c}\n";
const iconRecordSha256 = () =>
	createHash("sha256").update(ICON_RECORD_READ).digest("hex");

/** A launch's icon record that only the candidate lists, with the official icon's value, while 1.313 lists no icon record. */
function candidateIconRecord(e: Element, d: Difference): boolean {
	if (!d.subject.startsWith("launch:") || e.app !== "candidate") return false;
	const item =
		d.field === "pref_keys_after"
			? ICON_KEY
			: d.field === "pref_values_after"
				? `${ICON_KEY}=${iconRecordSha256().slice(0, 12)}`
				: null;
	return (
		item !== null &&
		e.item === item &&
		!listed(d.release).some((v) => keyOfPref(v) === ICON_KEY)
	);
}

/** Why the icon record is not the one the candidate's icon update writes for the official icon and that 1.313 never writes. */
function iconRecordRefuted(record: CliRecord): string[] {
	const out = CONFIG_FIXTURES.flatMap((f) =>
		f.files.some((file) =>
			/^\s*macos-icon\s*=/m.test(fixtureBytes(file).toString("latin1")),
		)
			? [`fixture ${f.id} sets macos-icon`]
			: [],
	);
	for (const [id, by] of Object.entries(record.launches ?? {})) {
		const prefs = (app: App) => by?.[app]?.after?.pref_keys ?? [];
		if (prefs("release").some((p) => p.key === ICON_KEY))
			out.push(`launch ${id}: 1.313 stored ${ICON_KEY}`);
		const cand = prefs("candidate");
		const icon = cand.find((p) => p.key === ICON_KEY);
		if (!icon && cand.some((p) => p.key === ICON_BUILD_KEY))
			out.push(
				`launch ${id}: the candidate ran its icon update and stored no ${ICON_KEY}`,
			);
		if (icon && icon.value_sha256 !== iconRecordSha256())
			out.push(`launch ${id}: the candidate stored another ${ICON_KEY}`);
	}
	return out;
}

// ---- the crash reporter's run ----

const SENTRY_RUN = ".cache/yen/sentry/<uuid>.run";

/** The crash reporter's session file of an unclosed run in either app's command home, beside that run's lock, in either run. */
function sentrySession(e: Element, d: Difference): boolean {
	return (
		d.subject === "home-files" &&
		d.field === "paths" &&
		e.item === `${SENTRY_RUN}/session.json` &&
		listed(e.app === "release" ? d.release : d.candidate).includes(
			`${SENTRY_RUN}.lock`,
		)
	);
}

// ---- the engine themes ----

const APP_THEMES = `${APP_PATH}/${THEMES_DIR}`;
const asciiLower = (name: string) =>
	Buffer.from(name.replace(/[A-Z]/g, (c) => c.toLowerCase()));

/** What `+list-themes --plain` prints for a bundle's themes: the engine sorts the names without regard to ASCII case. */
export function themeList(names: string[], withPath: boolean): string {
	return [...names]
		.sort((a, b) => Buffer.compare(asciiLower(a), asciiLower(b)))
		.map((n) => `${n} (resources)${withPath ? ` ${APP_THEMES}/${n}` : ""}\n`)
		.join("");
}

/** The theme names of each app: the files of the released bundle, and those with every engine theme. */
export function bundledThemeNames(root: string): Record<App, string[]> {
	const held = readJsonl<ManifestEntry>(join(root, REFERENCE_FILES))
		.map((e) => e.path)
		.filter((p) => p.startsWith(`${THEMES_DIR}/`));
	const release = held.map((p) => p.slice(THEMES_DIR.length + 1));
	const added = addedThemes(root, held).map((t) => t.name);
	return { release, candidate: [...release, ...added] };
}

const configOf = (theme: string) => `theme = ${theme}\nfont-size = 13\n`;
const GHOSTTY_THEME = "Adventure";
const notFound = (theme: string) =>
	["$HOME/.config/yen/themes", APP_THEMES]
		.map((dir) => `theme "${theme}" not found, tried path "${dir}/${theme}"\n`)
		.join("");
const COLOR_LINE =
	/^(?:(?:background|foreground|cursor-color|cursor-text|selection-background|selection-foreground) = |palette = \d+=)#[0-9a-f]{6}$/;

/** The value each app must give where the engine themes change a fact, by subject and field. */
function themeValues(): Record<string, Record<App, string>> {
	const names = bundledThemeNames(REPO_ROOT);
	const list = (withPath: boolean) => ({
		release: sha256(themeList(names.release, withPath)),
		candidate: sha256(themeList(names.candidate, withPath)),
	});
	return {
		"command:app-list-themes/stdout": list(false),
		"command:app-list-themes-path/stdout": list(true),
		"fixture:ghostty-theme:validate/exit": { release: "1", candidate: "0" },
		"fixture:ghostty-theme:validate/stdout": {
			release: sha256(notFound(GHOSTTY_THEME)),
			candidate: sha256(""),
		},
		"launch:ghostty-theme/config_after": {
			release: sha256(configOf("YEN")),
			candidate: sha256(configOf(GHOSTTY_THEME)),
		},
	};
}

function engineThemeExplains(d: Difference): boolean {
	// `+show-config` prints the colors of the theme it found, and nothing else changes.
	if (key(d) === "fixture:ghostty-theme:show/stdout")
		return (
			d.release_only?.length === 0 &&
			(d.candidate_only ?? []).length > 0 &&
			(d.candidate_only ?? []).every((l) => COLOR_LINE.test(l))
		);
	const want = themeValues()[key(d)];
	return d.release === want?.release && d.candidate === want?.candidate;
}

/**
 * The named causes of a difference between the two apps on the same input.
 * Each holds only for the subject and field it names, and only when the
 * differing lines are the ones its fact gives.
 */
export const CLI_CAUSES: Cause[] = [
	{
		id: "detect-file-left",
		fact: DETECT_LEFT_FACT,
		claims: releaseDetectFile,
		refuted: candidateDetectFiles,
	},
	{
		id: "first-launch-position",
		fact: "The first launch in a clone ends with no saved window position, and the same launch of the app that runs second saves one: cli-parity.json shows it on 1.313 and cli-reverse.json on the candidate. Every other launch with the same config saves the same position in both apps, or none in both. Why the first launch saves none is not established.",
		order: true,
		claims: firstPosition,
	},
	{
		id: "icon-record",
		fact: "The candidate stores the Dock tile icon record CustomYENIcon2 when its icon update runs, which every launch of these runs does because no clone holds CustomYENIconBuild before it, and 1.313 does not: 1.313's only writer, AppIconUpdater.update, has no caller (BDF-app.dock-tile-record-never-written), and the candidate's updateAppIcon calls it. No fixture config sets macos-icon, so the icon is the official one, AppIcon(config:) is nil, and the record is the JSON `null` (ICON_RECORD_READ). The cause explains that key and that value on the candidate only, and fails when 1.313 stores the key, when a candidate launch that stored CustomYENIconBuild, which the update writes after the record, lacks it, or when the value differs. The 1.313 Dock tile plug-in decodes `null` as no icon and shows the bundle's icon, as it does with no record.",
		claims: candidateIconRecord,
		refuted: iconRecordRefuted,
	},
	{
		id: "crash-reporter-run-left",
		fact: "Either app's command home can keep the crash reporter's session file of one run beside that run's lock, in either run. Each app-executable command starts a reporter run with its own folder and lock, and the file is the session of the last start that removed the earlier run folders, so it needs earlier app-executable commands in the same home. In a diagnostic guest run it stays in 8 of 20 full plan passes (1.313 5 of 10, the candidate 3 of 10, in both orders) and in none of 160 single commands in a fresh home; duration and load do not separate the starts that keep it, and why only part of the starts do is not established. Every launch of both apps, each ended with SIGTERM, lists such a session file outside the snapshot roots (92 of 92), and no launch wrote a crash record, so the file marks a run the engine's reporter did not close in either app, not a crash and not a difference between the apps. The cause claims that exact path beside its run's lock and no other file of the run folder, and because the file stays in about 4 of 10 homes, a pair of records in which no home or every home keeps it is expected.",
		claims: sentrySession,
		intermittent: true,
	},
	{
		id: "engine-themes",
		fact: "The candidate bundles every theme of the engine and 1.313 the curated themes only (_docs/02-design-system.md, Bundling): +list-themes prints the names of each bundle, and `theme = Adventure` gives its colors in the candidate, while 1.313 reports that the file is missing and writes `theme = YEN` at launch.",
		explains: engineThemeExplains,
	},
	{
		id: "renamed-theme",
		fact: "The candidate bundles Ghostty Default Style Dark as YEN Default Style Dark and points a config with the Ghostty name at it at launch (ThemeConfigRepair.renamedBundledThemes); 1.313 bundles neither and writes `theme = YEN`.",
		explains: (d) =>
			key(d) === "launch:renamed-theme/config_after" &&
			d.release === sha256(configOf("YEN")) &&
			d.candidate === sha256(configOf(RENAMED_THEME.shipped)),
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

/** Items in `a` and not in `b`, as multisets. */
function without(a: string[], b: string[]): string[] {
	const counts = new Map<string, number>();
	for (const l of b) counts.set(l, (counts.get(l) ?? 0) + 1);
	const out: string[] = [];
	for (const l of a) {
		const n = counts.get(l) ?? 0;
		if (n > 0) counts.set(l, n - 1);
		else out.push(l);
	}
	return out;
}

/** Lines in `a` and not in `b`, as multisets, at most 60. */
const onlyIn = (a: string[], b: string[]) => without(a, b).slice(0, 60);

/** The ids a difference's cause names: one, or several joined by `+` when causes explain its items one by one. */
export const causeIds = (cause: string | null): string[] =>
	cause ? cause.split("+") : [];

/**
 * The cause of a difference, or null: the first cause that explains it whole,
 * else, for a list-valued fact, the causes that explain its items when each
 * item has exactly one, joined by `+`.
 */
export function causeOf(
	d: Difference,
	first: App | null,
	causes: Cause[] = CLI_CAUSES,
): string | null {
	const whole = causes.find((c) => c.explains?.(d, first));
	if (whole) return whole.id;
	const elements = elementsOf(d);
	if (elements.length === 0) return null;
	const ids = new Set<string>();
	for (const e of elements) {
		const by = causes.filter((c) => c.claims?.(e, d, first));
		if (by.length !== 1) return null;
		ids.add((by[0] as Cause).id);
	}
	return [...ids].sort().join("+");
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
function plannedResults(
	record: CliRecord,
	app: App,
	plan: CliPlan,
): [string, boolean][] {
	const fx = (id: string) => record.fixtures?.[id]?.[app];
	return [
		...plan.commands.map((c): [string, boolean] => [
			`command ${c.id}`,
			Boolean(record.commands?.[c.id]?.[app]),
		]),
		...plan.fixtures.map((f): [string, boolean] => [
			`fixture ${f.id}`,
			Boolean(fx(f.id)?.validate && fx(f.id)?.show),
		]),
		...plan.launches.map((l): [string, boolean] => [
			`launch ${l}`,
			Boolean(record.launches?.[l]?.[app]?.result),
		]),
		["home files", Array.isArray(record.home_files?.[app])],
	];
}

/** The command, fixture and launch of the plan with no result for one app. */
export function coverageFindings(
	record: CliRecord,
	plan: CliPlan = PARITY_PLAN,
): string[] {
	return APPS.flatMap((app) =>
		plannedResults(record, app, plan)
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
const resultSteps = (app: App, plan: CliPlan) => [
	`cli-commands-${app}`,
	`cli-config-${app}`,
	...plan.launches.map((id) => `cli-launch-${app}-${id}`),
];

/** A result step that is missing, or that ran while the last bundle put in place was not its app's pinned one. */
export function bundleFindings(
	record: CliRecord,
	pins: Pins,
	plan: CliPlan = PARITY_PLAN,
): string[] {
	const steps = stepsOf(record);
	return APPS.flatMap((app) =>
		resultSteps(app, plan).flatMap((name) => {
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
function fixtureStepFindings(record: CliRecord, plan: CliPlan): string[] {
	const m = stepsOf(record).find((s) => s.name === "cli-fixtures")?.markers;
	return m?.fx_archive === "verified" &&
		m.fx_files_checked === String(fixtureManifest(plan.fixtures).length)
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

/** Why a run of `spec` cannot stand as a record: pins, plan, finish, coverage, stated results and privacy. */
function runFindings(
	text: string,
	plan: { path: string; first: App; spec: CliPlan },
	allPins: Pins,
	forbid: string[],
): { record: CliRecord; findings: string[] } {
	const record = JSON.parse(text) as CliRecord;
	const pins = pinsOfBuild(allPins, record.apps?.candidate?.tar_sha256);
	const out: string[] = [];
	if (record.kind !== CLI_KIND)
		out.push(`the record's kind is ${record.kind}, not ${CLI_KIND}`);
	out.push(...appFindings(record, pins));
	if (record.plan_sha256 !== planSha256(plan.spec))
		out.push("a record of another plan");
	if (firstApp(record) !== plan.first)
		out.push(`the run did not put the ${plan.first} first`);
	if (record.evidence !== "executed")
		out.push("the record is not an executed run");
	if (record.finished !== true || record.cleanup?.deleted !== true)
		out.push("the run did not finish or left its clone");
	out.push(
		...coverageFindings(record, plan.spec),
		...statedFindings(record),
		...outputFindings(record),
		...bundleFindings(record, pins, plan.spec),
		...fixtureStepFindings(record, plan.spec),
	);
	for (const f of privateTokenFindings(text, {
		privacy: machinePrivacyContext(),
		forbid,
	}))
		out.push(f.problem);
	return { record, findings: out };
}

/** Why the record cannot stand: pins, plan, finish, coverage, stated results, differences and privacy. */
export function recordFindings(
	text: string,
	plan: { path: string; first: App },
	allPins: Pins,
	forbid: string[],
	causes: Cause[] = CLI_CAUSES,
): string[] {
	const { record, findings } = runFindings(
		text,
		{ ...plan, spec: PARITY_PLAN },
		allPins,
		forbid,
	);
	findings.push(...differenceFindings(record, causes));
	return findings.map((f) => `${plan.path}: ${f}`);
}

// ---- the compat run ----

/**
 * Why the compat record cannot stand as a run of the compat plan. Its
 * differences are not judged here: a difference is what the row judges.
 */
export function compatIntegrityFindings(
	text: string,
	allPins: Pins,
	forbid: string[],
): string[] {
	return runFindings(
		text,
		{ path: CLI_COMPAT, first: "release", spec: COMPAT_PLAN },
		allPins,
		forbid,
	).findings.map((f) => `${CLI_COMPAT}: ${f}`);
}

const errorLines = (r: CommandResult) =>
	`${r.stdout.text ?? ""}${r.stderr.text ?? ""}`.split("\n").filter(Boolean);

/** The show facts of one app: it exits 0 and prints every line of COMPAT_SHOWN. */
function showFindings(app: App, show: CommandResult): string[] {
	const out: string[] = [];
	if (show.exit !== 0) out.push(`${app}: +show-config exited ${show.exit}`);
	if (show.stdout.text === null)
		return [...out, `${app}: the +show-config output was not kept`];
	const shown = show.stdout.text.split("\n");
	for (const line of COMPAT_SHOWN)
		if (!shown.includes(line))
			out.push(`${app}: +show-config does not print ${line}`);
	return out;
}

/** The validate facts of one app: it exits 1 and its only error names the invalid key. */
function validateFindings(app: App, validate: CommandResult): string[] {
	const out: string[] = [];
	if (validate.exit !== 1)
		out.push(`${app}: +validate-config exited ${validate.exit}, not 1`);
	const errors = errorLines(validate);
	if (!errors.some((l) => l.endsWith(`:${INVALID_KEY}: unknown field`)))
		out.push(`${app}: +validate-config does not name ${INVALID_KEY}`);
	if (errors.length > 1)
		out.push(`${app}: +validate-config reports more than the invalid line`);
	return out;
}

/** The facts of `IAC-config-file-compat` the compat record breaks. */
export function compatFactFindings(record: CliRecord): string[] {
	const by = record.fixtures?.[COMPAT_FIXTURE];
	const out = APPS.flatMap((app) => {
		const fx = by?.[app];
		const launch = record.launches?.[COMPAT_FIXTURE]?.[app]?.result;
		if (!fx || !launch) return [`${app}: no result for ${COMPAT_FIXTURE}`];
		return [
			...showFindings(app, fx.show),
			...validateFindings(app, fx.validate),
			...(launch.outcome === "lived"
				? []
				: [`${app}: the launch ${launch.outcome}`]),
		];
	});
	const digest = (app: App) => by?.[app]?.show.stdout.normalized_sha256;
	if (by?.release && by.candidate && digest("release") !== digest("candidate"))
		out.push("+show-config prints other values on the two apps");
	return out;
}

const COMPAT_RUN = "bun scripts/rebuild/98-guest-cli.ts --run --compat";

/** The outcome fields of `IAC-config-file-compat` from the compat record, or a wait while there is none. */
export function compatOutcome(
	record: CliRecord | null,
	integrity: string[],
): Pick<Row, "status" | "evidence" | "candidate_evidence" | "notes"> {
	const pending = (notes: string) => ({
		status: "pending",
		evidence: "source-inspected",
		candidate_evidence: null,
		notes,
	});
	if (!record)
		return pending(
			`Pending: waits for ${CLI_COMPAT} (\`${COMPAT_RUN}\`); the fixture is ${COMPAT_FIXTURE} in scripts/rebuild/lib/guest-cli.ts.`,
		);
	const findings = [...integrity, ...compatFactFindings(record)];
	if (findings.length > 0)
		return pending(
			`Pending: scripts/rebuild/lib/guest-cli-check.ts finds ${findings.length} in ${CLI_COMPAT}: ${findings.slice(0, 5).join("; ")}.`,
		);
	return {
		status: "pass",
		evidence: "executed",
		candidate_evidence: CLI_COMPAT,
		notes: `Judged by scripts/rebuild/lib/guest-cli-check.ts from ${CLI_COMPAT}: +show-config prints the same values on both apps, +validate-config names only ${INVALID_KEY}, and both launches lived.`,
	};
}

/** The compat record, or null when it is not committed. */
export function readCompatRecord(root: string): CliRecord | null {
	const p = join(root, CLI_COMPAT);
	return existsSync(p)
		? (JSON.parse(readFileSync(p, "utf8")) as CliRecord)
		: null;
}

/** The rows file of `IAC-config-file-compat` with that row's outcome fields as the compat record gives them. */
export function compatRowWrite(root: string): [string, string] {
	const spec = readRegistry(root).sets.find((s) => s.name === COMPAT_SET);
	if (!spec) throw new Error(`set ${COMPAT_SET} is not registered`);
	const path = `rebuild/${spec.file}`;
	const rows = readFileSync(join(root, path), "utf8")
		.split("\n")
		.filter((l) => l.length > 0)
		.map((l) => JSON.parse(l) as Row);
	if (!rows.some((r) => r.id === COMPAT_ROW))
		throw new Error(`${COMPAT_ROW}: no row in ${path}`);
	const record = readCompatRecord(root);
	const integrity = record
		? compatIntegrityFindings(
				readFileSync(join(root, CLI_COMPAT), "utf8"),
				readPins(root),
				[],
			)
		: [];
	const outcome = compatOutcome(record, integrity);
	return [
		path,
		canonicalJsonl(
			rows.map((r) => (r.id === COMPAT_ROW ? { ...r, ...outcome } : r)),
		),
	];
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

/** A commit that held the IDE tests the ide-removal decision deleted: the commit the removal started from. */
const IDE_TESTS_LAST_AT = "324dc8057a2c1472d9b2e28062d1f26481af7332";

/** A fact whose test the ide-removal decision deleted: the fact, and the commit where the test last stood. */
function ideRemovalFact(fact: string): string {
	return `${fact}; decision ide-removal deleted it after commit ${IDE_TESTS_LAST_AT}`;
}

export interface StaticCause {
	id: string;
	paths: string[];
	fact: string;
	/** The decision that deleted the test the fact cites (`rebuild/decisions.json`). */
	retirement?: string;
}

/**
 * The causes of a static difference no committed row judges. Each names the
 * paths and the fact; `--check` refuses an unjudged difference with none.
 */
export const STATIC_CAUSES: StaticCause[] = [
	{
		id: "ide-detect-fix",
		paths: [
			"Contents/Resources/lib/ide/common.sh",
			"Contents/Resources/lib/ide/workspace-identity.sh",
		],
		fact: "yen-cli/lib/ide changed between the release commit and the candidate commit: the developer-tools fix of the first-prompt detect (BDF-app.first-prompt-developer-tools-dialog), and in common.sh the search that stays out of the home folder (BDF-app.first-prompt-folder-access)",
	},
	{
		id: "detect-file-private",
		paths: [
			"Contents/Resources/yen/shell-integration/bash/yen.bash",
			"Contents/Resources/yen/shell-integration/zsh/yen-integration",
		],
		fact: ideRemovalFact(
			"yen-terminal/customizations/shell-integration changed between the release commit and the candidate commit: the first prompt's detect file has a random name that only its owner can read (tests/247-ide-detect-private-file.test.ts)",
		),
		retirement: "ide-removal",
	},
	{
		id: "lsp-init-timeout",
		paths: ["Contents/Resources/lib/ide/lsp.sh"],
		fact: ideRemovalFact(
			"yen-cli/lib/ide/lsp.sh changed between the release commit and the candidate commit: `lsp start` waits for the server's answer to initialize as long as YEN_IDE_LSP_INIT_TIMEOUT says, 8 s when it is unset or not a whole number of seconds from 1 to 3600 (lsp_init_timeout_seconds); tests/267-ide-server-contracts.test.ts runs a start that the limit lets finish and one that it fails",
		),
		retirement: "ide-removal",
	},
	{
		id: "debug-start-pid",
		paths: ["Contents/Resources/lib/ide/debugger.sh"],
		fact: ideRemovalFact(
			"yen-cli/lib/ide/debugger.sh changed between the release commit and the candidate commit: the debugger replaces the subshell that writes the launching state with that subshell's process ID, so `debug status` reads the session as running and `debug stop` ends the debugger (BDF-app.debug-start-reads-stale, tests/265-ide-project-contracts.test.ts)",
		),
		retirement: "ide-removal",
	},
	{
		id: "changed-files-scope",
		paths: ["Contents/Resources/lib/ide/quality.sh"],
		fact: ideRemovalFact(
			"yen-cli/lib/ide/quality.sh changed between the release commit and the candidate commit: a changed-files plan in which no changed file is of a known tool's kind is nothing to do, and a step with no file is left out instead of running on the whole workspace (BDF-app.changed-files-no-match, tests/265-ide-project-contracts.test.ts)",
		),
		retirement: "ide-removal",
	},
	{
		id: "missing-python-named",
		paths: ["Contents/Resources/lib/ide/verify-test.sh"],
		fact: ideRemovalFact(
			"yen-cli/lib/ide/verify-test.sh changed between the release commit and the candidate commit: `yen ide test status` and `yen ide verify` name missing-python on a Mac without python3 (BDF-app.ide-needs-python3, tests/265-ide-project-contracts.test.ts)",
		),
		retirement: "ide-removal",
	},
	{
		id: "web-own-bundle",
		paths: ["Contents/Resources/commands/core/web"],
		fact: "yen-cli/commands/core/web changed between the release commit and the candidate commit: `yen web` targets the executable that its own bundle's Info.plist names (CFBundleExecutable), so a verify, renamed or duplicated copy reaches only itself, sends nothing when its bundle cannot name the executable, counts as running only when that executable runs as the app and not as a CLI action (yen_own_executable_path and yen_executable_pids in lib/common.sh, compared by physical path), and sends its pane's YEN_SURFACE_ID so a split opens in that pane's window (BDF-app.cli-web-untargeted-from-renamed-copy, BDF-app.cli-split-uses-key-window); tests/280-web-own-bundle.test.ts runs the resolver and the posted command",
	},
	{
		id: "reload-own-executable",
		paths: ["Contents/Resources/commands/core/reload"],
		fact: "yen-cli/commands/core/reload changed between the release commit and the candidate commit: `yen reload`, and `yen config reset` through it, signals each of this user's app processes whose executable is the one its own bundle's Info.plist names (yen_executable_pids in lib/common.sh), skips a CLI action of that executable, and sends nothing when the bundle cannot name its executable; the release's reload signals the first process whose command line holds YEN.app/Contents/MacOS/yen; no baseline-defect row names this; tests/282-reload-own-bundle.test.ts runs it from a copy beside a decoy",
	},
	{
		id: "copy-own-folder",
		paths: [
			"Contents/Resources/commands/core/config",
			"Contents/Resources/commands/core/update",
			"Contents/Resources/lib/common.sh",
		],
		fact: "yen-cli/commands/core/update, commands/core/config and lib/common.sh changed between the release commit and the candidate commit: `yen update` keeps update-seen-version and `yen config reset` deletes the config.yen in the Application Support folder of the bundle's own CFBundleIdentifier when it is a plain identifier, not com.yenchat.yen (BDF-app.copies-share-release-folder), and lib/common.sh holds the lookup of the bundle's own executable and of its app processes that `yen web` and `yen reload` call (yen_own_executable_path, yen_executable_pids); tests/258-cli-command-contracts.test.ts and tests/47-update-signature-gate.test.ts run both from a copy",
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
		readJsonl<ManifestEntry>(join(root, REFERENCE_FILES)).map((e) => [
			e.path,
			e,
		]),
	);
	const candRoot = JSON.parse(
		readFileSync(join(root, "rebuild/build/candidate/root.json"), "utf8"),
	) as {
		bundle_manifest: ManifestEntry[];
	};
	const cand = new Map(candRoot.bundle_manifest.map((e) => [e.path, e]));
	const links = judgingRows(root);
	const toolchain = readBundleToolchain(root);
	const paths = [...new Set([...ref.keys(), ...cand.keys()])].sort();
	return paths.flatMap((path) => {
		const entry = staticEntry(
			path,
			ref.get(path),
			cand.get(path),
			links,
			toolchain,
		);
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

/** The toolchain cause's key when it covers this differing file (`lib/bundle-toolchain.ts`), else null. */
function toolchainCause(
	toolchain: BundleToolchain | null,
	path: string,
	result: StaticEntry["result"],
	a: ManifestEntry | undefined,
	b: ManifestEntry | undefined,
): string | null {
	if (!toolchain || result !== "differs") return null;
	const found = fileToolchainFindings(
		toolchain,
		path,
		a?.sha256 ?? null,
		b?.sha256 ?? null,
	);
	return found && found.length === 0 ? toolchain.key : null;
}

/** One box file, or null for a path outside the box or a folder or link. */
function staticEntry(
	path: string,
	a: ManifestEntry | undefined,
	b: ManifestEntry | undefined,
	links: Map<string, string>,
	toolchain: BundleToolchain | null = null,
): StaticEntry | null {
	const group = groupOf(path);
	if (!group || (a ?? b)?.type !== "file") return null;
	const result = compareResult(a, b);
	const judged = result === "equal" ? null : (links.get(path) ?? null);
	const cause =
		result === "equal" || judged
			? null
			: (STATIC_CAUSES.find((c) => c.paths.includes(path))?.id ??
				toolchainCause(toolchain, path, result, a, b));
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

/** A static cause that names no difference, or a path that is no unjudged difference of its own. */
function staticCauseFindings(
	entries: StaticEntry[],
	causes: { id: string; paths: string[] }[],
): string[] {
	const out: string[] = [];
	for (const c of causes) {
		if (!entries.some((e) => e.cause === c.id)) {
			out.push(`static cause ${c.id} names no difference`);
			continue;
		}
		for (const path of c.paths)
			if (!entries.some((e) => e.path === path && e.cause === c.id))
				out.push(
					`static cause ${c.id} names ${path}, which is no unjudged difference`,
				);
	}
	return out;
}

/** A static difference that no row judges and no cause names, a cause that names no difference or a path that is none, and a path two causes name. */
export function staticFindings(
	entries: StaticEntry[],
	causes: { id: string; paths: string[] }[] = STATIC_CAUSES,
): string[] {
	const out: string[] = [];
	for (const e of entries)
		if (e.result !== "equal" && !e.judged_by && !e.cause)
			out.push(
				`static ${e.path}: ${e.result} with no judging row and no cause`,
			);
	out.push(...staticCauseFindings(entries, causes));
	const named = causes.flatMap((c) => c.paths);
	for (const path of new Set(named))
		if (named.filter((p) => p === path).length > 1)
			out.push(`static ${path}: named by more than one cause`);
	if (entries.length === 0)
		out.push("static: no bundle file of the box in the manifests");
	return out;
}

// ---- the fixture folder ----

/** The committed fixture folder: each text fixture file of both plans, the manifest of all parity files, and the compat plan's own manifest. */
export function fixtureFolderFiles(): { path: string; text: string }[] {
	const files: { path: string; text: string }[] = [];
	for (const f of [...CONFIG_FIXTURES, ...COMPAT_FIXTURES])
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
	files.push({
		path: "compat-manifest.json",
		text: canonicalJson({
			fixtures: COMPAT_FIXTURES.map((f) => ({
				id: f.id,
				main: f.main,
				mode: f.mode ?? "644",
				source: f.source,
			})),
			files: fixtureManifest(COMPAT_FIXTURES),
			note: "The background image (wallpaper.png) is listed here only; lib/guest-cli.ts holds its bytes.",
			plan_sha256: planSha256(COMPAT_PLAN),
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
		r ? [{ path, record: r, used: usedCauses(r, causes) }] : [],
	);
	for (const c of causes) {
		const idle = held.filter((h) => !h.used.has(c.id));
		if (idle.length === held.length && !c.intermittent)
			out.push(`cause ${c.id} explains no difference`);
		else if (c.order)
			for (const h of idle)
				out.push(
					`${h.path}: cause ${c.id} follows the run order, and this run does not show it`,
				);
		for (const h of held)
			for (const why of c.refuted?.(h.record) ?? [])
				out.push(`${h.path}: cause ${c.id} does not hold: ${why}`);
	}
	return out;
}

/** The ids of the causes that name a difference the record's facts show. */
function usedCauses(record: CliRecord, causes: Cause[]): Set<string> {
	const facts = new Set(differingFacts(record).map(key));
	return new Set(
		(record.differences ?? [])
			.filter((d) => facts.has(key(d)))
			.flatMap((d) => causeIds(causeOf(d, firstApp(record), causes))),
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
	if (readCompatRecord(root))
		findings.push(
			...compatIntegrityFindings(
				readFileSync(join(root, CLI_COMPAT), "utf8"),
				pins,
				forbid,
			),
		);
	const [compatPath, compatText] = compatRowWrite(root);
	if (readFileSync(join(root, compatPath), "utf8") !== compatText)
		findings.push(
			`${compatPath} is stale: run bun scripts/rebuild/98-guest-cli.ts`,
		);
	findings.push(...causeFindings(records, causes));
	const statics = staticTable(root);
	findings.push(...staticFindings(statics), ...folderFindings(root));
	const rows = cliRows(records, statics);
	const rp = join(root, CLI_ROWS);
	if (!existsSync(rp) || readFileSync(rp, "utf8") !== rows)
		findings.push(`${CLI_ROWS} is stale`);
	return { findings, records, rows, statics };
}
