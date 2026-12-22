// The rules of the config record (`_docs/16-rebuild.md` → Config files in the
// guest). A finding is a run that proves nothing (another bundle, another
// plan, a missing result) or a broken rule of the product: a reader that
// dies, a bad line that is not named, a good line that is lost, a launch that
// crashes or opens no pane, a user's line that a launch changes. `NO_PANE`
// holds the one exception.

import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import {
	canonicalJsonl,
	machinePrivacyContext,
	type Row,
	readRegistry,
} from "../../lib/rebuild-data";
import { privateTokenFindings } from "../17-guest-evaluation";
import {
	CONFIG_FIXTURES,
	CONFIG_KIND,
	type ConfigFixture,
	LAUNCH_ALIVE_SECONDS,
	LAUNCHES,
	type Launch,
	planSha256,
	RELEASE_FIXTURE,
	type Read,
} from "./guest-config";
import { type Pins, readPins } from "./guest-survival-check";

export const CONFIG_RECORD = "rebuild/guest/config/config.json";

export interface ConfigRecord {
	id: string;
	kind: string;
	evidence: string;
	finished: boolean;
	generator: string;
	plan_sha256: string;
	candidate: {
		commit: string;
		executable_sha256: string;
		manifest_sha256: string;
		tar_sha256: string;
	};
	boot: unknown;
	cleanup: Record<string, unknown>;
	host_before: unknown;
	idle_wait_seconds: number;
	steps: { name: string; seconds?: number; markers: Record<string, string> }[];
	reads: Record<string, Read>;
	launches: Record<string, Launch>;
}

const failed = (at: string, checks: [boolean, string][]): string[] =>
	checks.filter(([ok]) => !ok).map(([, why]) => `${at}: ${why}`);

/** What the candidate's own actions broke on one fixture. */
function readBreaks(f: ConfigFixture, r: Read): string[] {
	const exits = { accepts: [0], rejects: [1], either: [0, 1] }[f.validate];
	return failed(f.id, [
		[
			exits.includes(r.validate_exit),
			`+validate-config exited ${r.validate_exit}, not ${exits.join(" or ")}`,
		],
		[r.named, `+validate-config does not name ${f.names}`],
		[r.show_exit === 0, `+show-config exited ${r.show_exit}`],
		[
			r.missing.length === 0,
			`+show-config does not print ${r.missing.map((n) => f.shown[n - 1]).join(", ")}`,
		],
	]);
}

/**
 * The one fixture whose launch may show the engine's error page and no pane,
 * with the reason. The app must live and leave the file alone.
 */
const NO_PANE: Record<string, string> = {
	"invalid-utf8":
		"The engine gives Core Foundation the font name, takes its refusal of invalid UTF-8 for a lack of memory (pkg/macos/foundation/string.zig, createWithBytes) and ends the pane's start.",
};

/** A pane, or for a known cause the error page beside a file nobody changed. */
const paneChecks = (id: string, l: Launch): [boolean, string][] =>
	NO_PANE[id] === undefined
		? [[l.panes >= 1, "opened no pane"]]
		: [
				[l.panes === 0, "opened a pane, so its known cause is out of date"],
				[
					l.config?.same_bytes === true,
					"changed the file that its known cause keeps",
				],
			];

function launchBreaks(id: string, l: Launch): string[] {
	const loads = CONFIG_FIXTURES.find((f) => f.id === id)?.theme_loads ?? false;
	return failed(`launch ${id}`, [
		[l.from_installed, "the app did not run from the installed bundle"],
		[
			l.alive_at_end && l.alive_seconds >= LAUNCH_ALIVE_SECONDS,
			`lived ${l.alive_seconds} s of ${LAUNCH_ALIVE_SECONDS}`,
		],
		[l.ended_by === "term", `ended by ${l.ended_by}, not term`],
		...paneChecks(id, l),
		[l.crash_new === 0, `${l.crash_new} crash records`],
		[l.installer_new <= 0, "asked to install developer tools"],
		[l.config?.lines_kept ?? true, "changed a line other than the theme"],
		[
			!loads || (l.config?.same_bytes === true && l.config.same_mtime),
			"wrote a config file whose theme loads",
		],
	]);
}

/** Why the record does not prove a run of this plan on the pinned candidate. */
function runFindings(r: ConfigRecord, pins: Pins): string[] {
	const pin = pins.candidate;
	const read = r.steps?.find((s) => s.name === "cf-read")?.markers;
	const replaced = r.steps?.find((s) => s.name === "sv-replace-candidate");
	const checks: [boolean, string][] = [
		[r.kind === CONFIG_KIND, `the record's kind is ${r.kind}`],
		[r.plan_sha256 === planSha256(), "a record of another plan"],
		[r.evidence === "executed", "the record is not an executed run"],
		[
			r.finished === true && r.cleanup?.deleted === true,
			"the run did not finish or left its clone",
		],
		[
			(
				[
					"tar_sha256",
					"manifest_sha256",
					"commit",
					"executable_sha256",
				] as const
			).every((f) => r.candidate?.[f] === pin[f]),
			"not the pinned candidate",
		],
		[
			replaced?.markers.codesign === "verified" &&
				read?.installed_exe_sha256 === pin.executable_sha256,
			"the pinned candidate was not in place",
		],
	];
	return [
		...checks.filter(([ok]) => !ok).map(([, why]) => why),
		...CONFIG_FIXTURES.filter((f) => !r.reads?.[f.id]).map(
			(f) => `${f.id}: no result`,
		),
		...LAUNCHES.filter((id) => !r.launches?.[id]).map(
			(id) => `launch ${id}: no result`,
		),
	];
}

const breaksOf = (r: ConfigRecord): string[] => [
	...CONFIG_FIXTURES.flatMap((f) => {
		const read = r.reads?.[f.id];
		return read ? readBreaks(f, read) : [];
	}),
	...LAUNCHES.flatMap((id) => {
		const launch = r.launches?.[id];
		return launch ? launchBreaks(id, launch) : [];
	}),
];

/** The authored rows this record judges, the fixtures each one rests on, and what they show. */
export const CONFIG_JUDGES: Record<
	string,
	{ set: string; fixtures: string[]; proof: string }
> = {
	"IAC-config-file-compat": {
		set: "inventory-acceptance",
		fixtures: [RELEASE_FIXTURE],
		proof:
			"+show-config prints the values the file sets, +validate-config names the invalid line, and the launch lived and kept the file",
	},
	"EWS-config-launch-no-write": {
		set: "entry-workspace",
		fixtures: [RELEASE_FIXTURE, "valid"],
		proof:
			"the bytes and the modification time of config.yen are the same after the launch",
	},
};

/** A row with the record's outcome: it passes on a sound record only. `124-row-waits.ts` names what a pending row waits for. */
function judged(
	row: Row,
	{ fixtures, proof }: (typeof CONFIG_JUDGES)[string],
	sound: boolean,
): Row {
	const { waits_for, ...rest } = row;
	return sound
		? {
				...rest,
				status: "pass",
				evidence: "executed",
				candidate_evidence: CONFIG_RECORD,
				notes: `Judged by scripts/rebuild/lib/guest-config-check.ts from ${CONFIG_RECORD} (${fixtures.join(", ")}): ${proof}.`,
			}
		: {
				...rest,
				status: "pending",
				evidence: "source-inspected",
				candidate_evidence: null,
				notes: null,
				...(waits_for ? { waits_for } : {}),
			};
}

/** The rows files with the outcome fields the record gives, by path. */
export function rowFiles(root: string, forbid: string[]): [string, string][] {
	const sound = judgeRecord(root, forbid).findings.length === 0;
	return Object.entries(CONFIG_JUDGES).map(([id, judge]) => {
		const spec = readRegistry(root).sets.find((s) => s.name === judge.set);
		if (!spec) throw new Error(`set ${judge.set} is not registered`);
		const path = `rebuild/${spec.file}`;
		const rows = readFileSync(join(root, path), "utf8")
			.split("\n")
			.filter(Boolean)
			.map((l) => JSON.parse(l) as Row);
		if (!rows.some((r) => r.id === id))
			throw new Error(`${id}: no row in ${path}`);
		return [
			path,
			canonicalJsonl(
				rows.map((r) => (r.id === id ? judged(r, judge, sound) : r)),
			),
		];
	});
}

/** The committed record under `root` and every finding on it. */
export function judgeRecord(
	root: string,
	forbid: string[],
): { findings: string[]; record: ConfigRecord | null } {
	const path = join(root, CONFIG_RECORD);
	if (!existsSync(path))
		return {
			findings: [`${CONFIG_RECORD}: no committed record`],
			record: null,
		};
	const text = readFileSync(path, "utf8");
	const record = JSON.parse(text) as ConfigRecord;
	const findings = [
		...runFindings(record, readPins(root)),
		...breaksOf(record),
		...privateTokenFindings(text, {
			privacy: machinePrivacyContext(),
			forbid,
		}).map((f) => f.problem),
	];
	return { findings: findings.map((f) => `${CONFIG_RECORD}: ${f}`), record };
}

/** The findings on the record and on the rows it judges. */
export function checkFindings(root: string, forbid: string[]): string[] {
	const stale = rowFiles(root, forbid)
		.filter(([path, text]) => readFileSync(join(root, path), "utf8") !== text)
		.map(
			([path]) => `${path}: stale; run bun scripts/rebuild/98-guest-config.ts`,
		);
	return [...judgeRecord(root, forbid).findings, ...stale];
}
