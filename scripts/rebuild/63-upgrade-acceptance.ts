// Upgrade acceptance rows (`_docs/16-rebuild.md` → Upgrade from 1.313): one
// `upgrade-acceptance` row (UPG) per must-carry and per must-not-touch UPS
// row, one per compatibility path that still acts on 1.313 state (a
// `reaches-floor` UPF row), one for a live session started under 1.313, one
// for a downgrade back to 1.313, one for the kept 1.313 shell calling the
// candidate CLI and one for a release launch with `YEN_CONFIG_PATH`. Each row names its fixture from
// `rebuild/upgrade/fixture-manifest.json` (a UPF row's comes from its
// `floor_coverage`: a synthetic home or capture steps), the expected result, the check
// kind, and starts `pending`; the judge step then writes each outcome from
// the committed guest upgrade records (`lib/upgrade-outcomes.ts`).
// A floor row whose 1.313 behavior the operator ruled a defect to fix expects
// the fix instead of 1.313's state (`RULED_FLOOR`); the ruling is the `fix`
// action of the BDF row it names (`72-baseline-defects.ts`).
//
// Usage: bun scripts/rebuild/63-upgrade-acceptance.ts [--check]

import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import {
	canonicalJson,
	canonicalJsonl,
	type Row,
	sha256,
} from "../lib/rebuild-data";
import {
	carryRetiredRows,
	type Decision,
	readDecisions,
	successorId,
} from "../lib/rebuild-decisions";
import { appCommit, readRows, STATE_ROWS } from "./60-persisted-state";
import { floorRows } from "./61-below-floor";
import { FIXTURE_RECORD } from "./62-fixture-home";
import { DEFECTS } from "./72-baseline-defects";
import { writeChecked } from "./lib/checked-write";
import { REPO_ROOT } from "./lib/host";
import { upgradeOutcomes } from "./lib/upgrade-outcomes";

export const ACCEPTANCE_ROWS = "rebuild/rows/upgrade-acceptance.jsonl";
const ACCEPTANCE_SET = "upgrade-acceptance";
export const ACCEPTANCE_RECORD = "rebuild/upgrade/acceptance.json";

interface CoverageEntry {
	status: string;
	files: string[];
	steps: string[];
	keys: string[];
}

interface FloorFixtureEntry {
	home: string;
	files: string[];
	keys: string[];
	absent_files: string[];
	absent_keys: string[];
}

/** One `floor_coverage` entry of the fixture record (`FloorCoverage` in the builder). */
interface FloorCoverageEntry {
	status: string;
	form: string;
	fixtures: FloorFixtureEntry[];
	reason: string;
}

const UPGRADE =
	"Install 1.313 on a disposable macOS user, place the fixture, run 1.313 once and quit, then update to the candidate through Sparkle and launch it once.";

/** What a must-carry row of each kind must show after the upgrade. */
const CARRY_EXPECTED: Record<string, string> = {
	"app-support":
		"The candidate reads the file at the same path, shows its content, and leaves its bytes unchanged until the user edits it.",
	config:
		"The candidate loads the same effective values from the file (compare `yen config` output before and after), and its bytes are unchanged after launch.",
	"home-file":
		"The candidate and its CLI read the file as 1.313 did, and its bytes are unchanged after launch.",
	keychain:
		"The candidate reads the saved item without a keychain prompt and shows the plan as connected.",
	preference:
		"After launch, `defaults export com.yenchat.yen -` still holds each fixture key with the same type and value, and the matching setting shows that value.",
	"preference-domain":
		"The candidate uses the same preference domain, so every fixture key is still read from com.yenchat.yen.",
	restoration:
		"Every window, tab, split, pane label, Quick Terminal and remote pane 1.313 saved reopens, and each pane keeps its surface UUID.",
	session:
		"The candidate keeps the session folder, its 0700 mode and each record, and reattaches the recorded sessions instead of reaping them.",
	"system-grant":
		"Each grant and the delivered notifications still apply to the candidate without a new prompt, because the bundle identifier and team are unchanged.",
};

const CHECK_BY_KIND: Record<string, string> = {
	"system-grant": "human",
};

const CHECK_BY_ID: Record<string, string> = {
	"UPS-home.remote-terminfo": "hardware",
};

function checkFor(row: Row): string {
	const id = String(row.id);
	return CHECK_BY_ID[id] ?? CHECK_BY_KIND[String(row.kind)] ?? "signed-app";
}

function fixtureText(id: string, entry: CoverageEntry): string {
	const files = entry.files.length > 0 ? `files ${entry.files.join(", ")}` : "";
	const keys = entry.keys.length > 0 ? `keys ${entry.keys.join(", ")}` : "";
	const written = [files, keys].filter(Boolean).join("; ");
	if (entry.status === "written") {
		return `${FIXTURE_RECORD} coverage ${id}: ${written}.`;
	}
	const prefix =
		entry.status === "partial"
			? `${FIXTURE_RECORD} coverage ${id}: ${written}. `
			: "";
	return `${prefix}Phase 2 capture: ${entry.steps.join(" ")}`;
}

function carryRow(row: Row, entry: CoverageEntry): Row {
	const kind = String(row.kind);
	const id = String(row.id);
	const expected = `${UPGRADE} ${CARRY_EXPECTED[kind] ?? "The candidate reads the location as 1.313 did."}`;
	return {
		candidate_evidence: null,
		carry: "must-carry",
		check: checkFor(row),
		cites: [id],
		evidence: "source-inspected",
		expected,
		fixture: fixtureText(id, entry),
		id: `UPG-${id.slice("UPS-".length)}`,
		owner: row.owner,
		reference_evidence: `${id} (${row.evidence}): ${row.format}`,
		status: "pending",
	};
}

function untouchedRow(row: Row, entry: CoverageEntry): Row {
	const id = String(row.id);
	const files = entry.files;
	const expected =
		files.length > 0
			? `${UPGRADE} The digests of ${files.join(", ")} equal the fixture manifest after the upgrade and the first launch, and nothing new appears beside them.`
			: `${UPGRADE} The location is unchanged: nothing written, moved or removed, as the Phase 2 steps record before and after.`;
	return {
		candidate_evidence: null,
		carry: "must-not-touch",
		check: checkFor(row),
		cites: [id],
		evidence: "source-inspected",
		expected,
		fixture: fixtureText(id, entry),
		id: `UPG-${id.slice("UPS-".length)}`,
		owner: row.owner,
		reference_evidence: `${id} (${row.evidence}): ${row.format}`,
		status: "pending",
	};
}

/** A saved shortcut lives in the Shortcuts library, which only a person can inspect. */
const FLOOR_CHECK: Record<string, string> = {
	"UPF-intents.action-key-fallback": "human",
};

/**
 * A compatibility path that still acts on 1.313 state is a behavior the
 * candidate must keep, so it needs its own row: without one, a later phase
 * could drop the path and no check would fail.
 */
const FLOOR_EXPECTED =
	"Start two disposable macOS users from the same fixture. On one, run 1.313 and use the owning feature once. On the other, run the candidate instead, before 1.313 has changed the fixture, and do the same. Both end in the same state: the same effective setting or record, and no value lost.";
const FLOOR_DISPUTED =
	" 1.313 may be wrong here: if the operator rules its behavior a defect, record the decision in this row and expect the corrected result.";

const RULED_START =
	"Start two disposable macOS users from the same fixture. On one, run 1.313; on the other, run the candidate instead, before 1.313 has changed the fixture.";

/**
 * The floor rows whose 1.313 behavior the operator ruled a defect to fix,
 * and the fixed result the candidate must show there. Each names the BDF row
 * that records the ruling: it must have action `fix` and link the UPF row,
 * and a `fix` row that links a reaching UPF row must be named here.
 */
export const RULED_FLOOR: Record<string, { defect: string; expected: string }> =
	{
		"UPF-config.split-opacity-drop": {
			defect: "BDF-app.split-opacity-line-dropped",
			expected:
				"With a hand-written `unfocused-split-opacity` line in config.yen, change one unrelated Settings control on each user. 1.313 removes the line; the candidate keeps it as written, and every other line ends the same on both.",
		},
		"UPF-pref.custom-icon-v1": {
			defect: "BDF-app.icon-cache-key-removed",
			expected:
				"With `CustomYENIcon` set and a custom macos-icon in config.yen, launch each app twice, with a read of the Dock tile plug-in between the launches. Both remove `CustomYENIcon` at the plug-in's first read. 1.313 applies the icon to the bundle again at the second launch; the candidate keeps its cache under `CustomYENIconApplied` and does not.",
		},
		"UPF-icon.colorized-v0": {
			defect: "BDF-app.dock-tile-record-never-written",
			expected:
				"With an older `CustomYENIcon2` record in place, launch each app once. 1.313 leaves the record as written, and the Dock tile plug-in still decodes it; the candidate applies the configured icon to the bundle at its first launch and replaces the record with that icon's record, JSON null for the official icon, so the Dock tile follows macos-icon.",
		},
	};

function ruledExpected(entry: { defect: string; expected: string }): string {
	return `${RULED_START} ${entry.expected} The operator ruled 1.313's behavior here a defect to fix (${entry.defect}): the candidate differs from 1.313 in that respect only, and loses no value.`;
}

/** Each ruling names a fix that links its floor row, and each fix of a floor row is ruled. */
function checkRulings(floor: Row[], defects: Row[]): void {
	const reaching = new Set(
		floor.filter((r) => r.reach === "reaches-floor").map((r) => String(r.id)),
	);
	const below = new Set(
		floor.filter((r) => r.reach !== "reaches-floor").map((r) => String(r.id)),
	);
	const links = (d: Row | undefined) =>
		(d?.links as string[] | undefined) ?? [];
	for (const [upf, entry] of Object.entries(RULED_FLOOR)) {
		const d = defects.find((x) => x.id === entry.defect);
		if (d?.action !== "fix" || !links(d).includes(upf))
			throw new Error(
				`${upf} names ${entry.defect}, which is not a fix that links it`,
			);
		if (below.has(upf))
			throw new Error(`${upf} is ruled, and reaches no floor row`);
	}
	for (const d of defects.filter((x) => x.action === "fix"))
		for (const upf of links(d).filter((l) => reaching.has(l)))
			if (RULED_FLOOR[upf]?.defect !== d.id)
				throw new Error(
					`${String(d.id)} fixes ${upf}, which has no ruled outcome`,
				);
}

function homeText(part: FloorFixtureEntry): string {
	const parts = [
		part.files.length > 0 ? `files ${part.files.join(", ")}` : "",
		part.keys.length > 0 ? `keys ${part.keys.join(", ")}` : "",
		part.absent_files.length + part.absent_keys.length > 0
			? `without ${[...part.absent_files, ...part.absent_keys].join(", ")}`
			: "",
	];
	return `Home ${part.home}: ${parts.filter(Boolean).join("; ")}.`;
}

function floorFixtureText(row: Row, entry: FloorCoverageEntry): string {
	const id = String(row.id);
	if (entry.status === "written") {
		const homes = entry.fixtures.map(homeText).join(" ");
		return `${FIXTURE_RECORD} floor_coverage ${id}: ${entry.form} ${homes}`;
	}
	const sources = (row.sources as string[]).join(", ");
	return `Phase 2 capture: on a disposable user, put in place ${row.handles}, in the form ${sources} reads at app.commit, and record the state 1.313 leaves as the reference. Not synthetic: ${entry.reason}`;
}

function floorRow(row: Row, entry: FloorCoverageEntry): Row {
	const id = String(row.id);
	const notes = String(row.notes);
	const disputed = notes.startsWith("Reported as a disagreement");
	const ruled = RULED_FLOOR[id];
	const expected = ruled
		? ruledExpected(ruled)
		: disputed
			? FLOOR_EXPECTED + FLOOR_DISPUTED
			: FLOOR_EXPECTED;
	return {
		candidate_evidence: null,
		carry: "must-carry",
		check: FLOOR_CHECK[id] ?? "signed-app",
		cites: [id, ...(row.cites as string[])],
		evidence: row.evidence,
		expected,
		fixture: floorFixtureText(row, entry),
		id: `UPG-floor.${id.slice("UPF-".length)}`,
		owner: row.owner,
		reference_evidence: [
			`${id} (${row.evidence}): ${row.proof}`,
			notes,
			ruled ? `Ruled a defect to fix: ${ruled.defect} (fix).` : "",
		]
			.filter(Boolean)
			.join(" "),
		status: "pending",
	};
}

const SESSION_ROWS = [
	"UPS-session.binaries",
	"UPS-session.records",
	"UPS-session.socket-dir",
	"UPS-pref.com.yenchat.yen.persistentSessions",
];

const EXTRA_ROWS: Row[] = [
	{
		candidate_evidence: null,
		carry: "must-carry",
		check: "signed-app",
		cites: SESSION_ROWS,
		evidence: "source-inspected",
		expected:
			"After Sparkle replaces 1.313 with the candidate and the candidate launches, the pane reattaches to the same zmx session: the daemon pid and socket are the same, the `.zmx` record still names the 1.313 zmx copy, the `.owner` record names com.yenchat.yen at /Applications/YEN.app with the new pid, the marker line is still in the scrollback, and a second `printf` lands in the same shell.",
		fixture:
			"1.313 on a disposable user with Keep Sessions Running on: one window, one pane whose shell prints a marker line and records `echo $$`, and the Phase 2 steps of UPS-session.socket-dir and UPS-session.binaries.",
		id: "UPG-live-session",
		owner: "_docs/01-architecture.md",
		reference_evidence:
			"UPS-session.records (source-inspected): the reaper keeps a session whose owner has the same bundle identifier and path (PersistentSessions.Owner.isSameCopy).",
		status: "pending",
	},
	{
		candidate_evidence: null,
		carry: "must-carry",
		check: "signed-app",
		cites: [
			"UPS-config.app-support",
			"UPS-prefs.domain",
			"UPS-restoration.saved-state",
			"UPS-session.records",
		],
		evidence: "unverified",
		expected:
			"Reinstalling 1.313 over the candidate after the candidate has run once on the fixture: 1.313 launches without a crash record, loads config.yen, keeps every fixture preference, ignores keys the candidate added, reopens or cleanly skips the candidate's saved windows, and reattaches or leaves running every session the candidate started.",
		fixture:
			"The UPG-live-session state after the candidate has run once and quit, then the signed 1.313 DMG copied over /Applications/YEN.app.",
		id: "UPG-downgrade",
		owner: "_docs/05-infrastructure.md",
		reference_evidence:
			"UPF-restoration.terminal-versions (source-inspected): 1.313 rejects a terminal state version above 9, so a candidate that raises it loses the windows on downgrade.",
		status: "pending",
	},
	{
		candidate_evidence: null,
		carry: "must-carry",
		check: "signed-app",
		cites: ["UPS-session.records", "UPS-home.install-location"],
		evidence: "source-inspected",
		expected:
			"After the candidate replaces 1.313 and reattaches the UPG-live-session pane, the kept 1.313 shell runs `cd` into a project folder at its next prompt: its shell integration calls `$YEN_BIN_DIR/yen ide detect`, which now resolves to the candidate's bundled CLI. YEN 2.000 ships without `yen ide` (decision ide-removal), so the CLI answers with the retired stub, which the integration reads with its error output discarded: the same shell stays at its prompt, prints nothing, exports no `YEN_PROJECT_ROOT`, and `commands/core/ide` never runs.",
		fixture:
			"The UPG-live-session pane after the candidate has launched, and a project folder outside the home with a package.json.",
		id: "UPG-kept-shell-cli",
		owner: "_docs/12-commands.md",
		reference_evidence:
			"1.313's zsh integration (yen-integration.zsh) runs `_yen_ide_start_detect` from its chpwd hook through `_yen_run_app_command`, which calls `$YEN_BIN_DIR/yen` with standard error sent to /dev/null and standard output to the detect file it applies at the next prompt; the engine sets YEN_BIN_DIR to the bundle's Resources/bin when the pane starts. The 2.000 stub prints its line on standard error and nothing on standard output (tests/340-retired-cli-commands.test.ts).",
		status: "pending",
	},
	{
		candidate_evidence: null,
		carry: "must-carry",
		check: "signed-app",
		cites: ["UPS-config.app-support", "UPS-config.xdg"],
		evidence: "source-inspected",
		expected:
			"Launched by path with `YEN_CONFIG_PATH` naming another config file, the signed candidate loads that file instead of the default files, so a new pane gets that file's `term`; 1.313's release build ignores the variable, so its new pane gets the default files' `term`.",
		fixture:
			"The older-forms home after both launches of UPG-floor.pref.custom-icon-v1, with sessions off and a config file outside the default folders that sets `term`.",
		id: "UPG-release-config-path",
		owner: "_docs/05-infrastructure.md",
		reference_evidence:
			"1.313's AppDelegate passes YEN_CONFIG_PATH to the engine only in a Debug build; the shipping build passes it in every build (`_docs/16-rebuild.md` → What the rows show).",
		status: "pending",
	},
];

export function acceptanceRows(
	stateRows: Row[],
	coverage: Record<string, CoverageEntry>,
	floorCoverage: Record<string, FloorCoverageEntry>,
	floor: Row[] = floorRows(),
	defects: Row[] = DEFECTS,
	decisions: Decision[] = readDecisions(REPO_ROOT),
): Row[] {
	checkRulings(floor, defects);
	const rows: Row[] = [];
	for (const row of stateRows) {
		const entry = coverage[String(row.id)];
		if (row.carry === "may-rebuild") continue;
		if (!entry) throw new Error(`${String(row.id)} has no fixture coverage`);
		const next =
			row.carry === "must-carry"
				? carryRow(row, entry)
				: untouchedRow(row, entry);
		rows.push({
			...next,
			id: successorId(decisions, ACCEPTANCE_SET, String(next.id)),
		});
	}
	for (const row of floor) {
		if (row.reach !== "reaches-floor") continue;
		const entry = floorCoverage[String(row.id)];
		if (!entry) throw new Error(`${String(row.id)} has no floor coverage`);
		rows.push(floorRow(row, entry));
	}
	rows.push(...EXTRA_ROWS);
	return rows;
}

export function acceptanceOutput(
	commit: string,
	stateRows: Row[],
	coverage: Record<string, CoverageEntry>,
	floorCoverage: Record<string, FloorCoverageEntry>,
	floor: Row[] = floorRows(),
	judge: (rows: Row[]) => Row[] = (rows) => rows,
	committed: Row[] = readRows(REPO_ROOT, ACCEPTANCE_ROWS),
	decisions: Decision[] = readDecisions(REPO_ROOT),
): { rowsText: string; recordText: string } {
	const carried = carryRetiredRows({
		set: ACCEPTANCE_SET,
		kind: "acceptance",
		fresh: judge(
			acceptanceRows(
				stateRows,
				coverage,
				floorCoverage,
				floor,
				DEFECTS,
				decisions,
			),
		),
		committed,
		decisions,
	});
	if (carried.findings.length > 0)
		throw new Error(carried.findings.map((f) => f.problem).join("; "));
	const rows = carried.rows;
	const rowsText = canonicalJsonl(rows);
	const count = (field: string) => {
		const out: Record<string, number> = {};
		for (const row of rows)
			out[String(row[field])] = (out[String(row[field])] ?? 0) + 1;
		return out;
	};
	const record = {
		app_commit: commit,
		counts: {
			by_carry: count("carry"),
			by_check: count("check"),
			rows: rows.length,
		},
		set_digest: sha256(rowsText),
	};
	return { rowsText, recordText: canonicalJson(record) };
}

interface FixtureRecordCoverage {
	coverage: Record<string, CoverageEntry>;
	floor_coverage: Record<string, FloorCoverageEntry>;
}

function readFixtureRecord(repoRoot: string): FixtureRecordCoverage {
	return JSON.parse(
		readFileSync(join(repoRoot, FIXTURE_RECORD), "utf8"),
	) as FixtureRecordCoverage;
}

export function readCoverage(repoRoot: string): Record<string, CoverageEntry> {
	return readFixtureRecord(repoRoot).coverage;
}

/** The `reaches-floor` UPF coverage the fixture builder wrote. */
export function readFloorCoverage(
	repoRoot: string,
): Record<string, FloorCoverageEntry> {
	return readFixtureRecord(repoRoot).floor_coverage;
}

function main(): void {
	const check = process.argv.includes("--check");
	const output = acceptanceOutput(
		appCommit(REPO_ROOT),
		readRows(REPO_ROOT, STATE_ROWS),
		readCoverage(REPO_ROOT),
		readFloorCoverage(REPO_ROOT),
		floorRows(),
		(rows) => upgradeOutcomes(REPO_ROOT, rows),
	);
	let stale = 0;
	for (const [path, text] of [
		[ACCEPTANCE_ROWS, output.rowsText],
		[ACCEPTANCE_RECORD, output.recordText],
	] as const) {
		const full = join(REPO_ROOT, path);
		if (existsSync(full) && readFileSync(full, "utf8") === text) continue;
		stale += 1;
		if (check) console.error(`STALE ${path}`);
		else writeChecked(path, text);
	}
	const rows = output.rowsText.split("\n").length - 1;
	if (check && stale > 0) {
		console.error(`FAIL|upgrade-acceptance|rows=${rows} stale=${stale}`);
		process.exit(1);
	}
	console.log(
		`RAN|upgrade-acceptance|rows=${rows} ${check ? "stale=0" : `written=${stale}`}`,
	);
}

if (import.meta.main) main();
