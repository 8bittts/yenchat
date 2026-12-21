import { afterAll, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
	cpSync,
	existsSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { canonicalJson } from "../scripts/lib/rebuild-data";
import { readDecisions } from "../scripts/lib/rebuild-decisions";
import { checkReport, normalizeText } from "../scripts/rebuild/98-guest-cli";
import {
	APPS,
	type App,
	COMMANDS,
	CONFIG_FIXTURES,
	type CommandResult,
	commandMarker,
	commandsScript,
	fixtureBytes,
	fixtureManifest,
	fixturesScript,
	LAUNCHES,
	type LaunchResult,
	launchOutcome,
	normalizePath,
	outsideOf,
	planSha256,
	prepareLaunchScript,
} from "../scripts/rebuild/lib/guest-cli";
import {
	bundledThemeNames,
	type Cause,
	CLI_CAUSES,
	CLI_RECORD,
	CLI_REVERSE,
	CLI_ROWS,
	type CliRecord,
	checkFindings,
	cliRows,
	type Difference,
	differencesOf,
	FIXTURE_FOLDER,
	fixtureFolderFiles,
	ICON_RECORD_READ,
	normalizeStatePath,
	STATIC_CAUSES,
	type StaticEntry,
	staticFindings,
	staticTable,
	themeList,
} from "../scripts/rebuild/lib/guest-cli-check";
import type { StateSnapshot } from "../scripts/rebuild/lib/guest-survival";
import { SIGNED_RECEIPT } from "../scripts/rebuild/lib/signed-candidate";
import { copyPins } from "./fixtures/candidate-pair";
import { standIn } from "./fixtures/signed-copy";

type RunStep = { name: string; markers: Record<string, string> };

// Config and CLI parity in the guest (`_docs/16-rebuild.md` → Config and CLI
// parity in the guest): the record of `98-guest-cli.ts --run` and the rules
// `--check` judges it by. Each rule is proved on a copy of the committed tree
// with a fixture that breaks the one fact it guards.

const ROOT = join(import.meta.dir, "..");
const pins = copyPins(ROOT);
const RECEIPT = canonicalJson(standIn(ROOT));
const temp = mkdtempSync(join(tmpdir(), "yen-240-"));
afterAll(() => rmSync(temp, { recursive: true, force: true }));

const TREE_FILES = [
	"rebuild/reference.json",
	"rebuild/captures/reference-artifact-files.jsonl",
	"rebuild/build/candidate/root.json",
	"rebuild/build/candidate/parity-bundle.json",
	"rebuild/rows/candidate-link-map.jsonl",
	"rebuild/rows/clean-root-builds.jsonl",
	"rebuild/tracked/bundle-differences.json",
	"rebuild/tracked/bundle-snapshot.json",
	// The check also writes and judges the compat row (IAC-config-file-compat).
	"rebuild/sets.json",
	"rebuild/rows/inventory-acceptance.jsonl",
];

const D = (n: number) => n.toString(16).padStart(64, "0");

function stream(n: number, text: string | null = null) {
	return {
		size: n,
		sha256: D(n),
		normalized_sha256: D(n + 5000),
		text,
		text_omitted: null,
	};
}

/** A stream whose kept text is the one its normalized digest names. */
function keptText(text: string) {
	return {
		...stream(text.length),
		normalized_sha256: createHash("sha256").update(text).digest("hex"),
		text,
	};
}

/** The steps of a run that put `first` first: each bundle in place before its app's commands, config actions and launches. */
function runSteps(first: App): RunStep[] {
	return [
		{
			name: "cli-fixtures",
			markers: {
				fx_archive: "verified",
				fx_files_checked: String(fixtureManifest().length),
			},
		},
		...[first, ...APPS.filter((a) => a !== first)].flatMap((a) => [
			{
				name: `sv-replace-${a}`,
				markers: {
					codesign: "verified",
					installed_exe_sha256: pins[a].executable_sha256,
				},
			},
			{ name: `cli-commands-${a}`, markers: {} },
			{ name: `cli-config-${a}`, markers: {} },
			...LAUNCHES.map((id) => ({ name: `cli-launch-${a}-${id}`, markers: {} })),
		]),
	];
}

function result(n = 1, exit = 0): CommandResult {
	return {
		exit,
		timed_out: exit === 142,
		seconds: 0.1,
		installer_seen: false,
		stdout: stream(n),
		stderr: stream(0),
	};
}

function launch(over: Partial<LaunchResult> = {}): LaunchResult {
	const base = {
		pid_found: true,
		alive_seconds: 20,
		alive_at_end: true,
		ended_by: "term",
		crash_new: 0,
		ips_new: 0,
		installer_new: 0,
		installer_running: 0,
		outside: [],
		other_changed: 3,
		config_after: null,
		...over,
	};
	return { ...base, outcome: launchOutcome(base), ...over };
}

function state(label: string): StateSnapshot {
	return {
		label,
		prefs_export: null,
		pref_keys: [{ key: "SUEnableAutomaticChecks", value_sha256: D(7) }],
		files: [],
	};
}

/** A complete record in which both apps behave the same; `first` ran first in the clone. */
function record(first: App = "release"): CliRecord {
	const both = <T>(make: (app: App) => T) =>
		Object.fromEntries(APPS.map((a) => [a, make(a)])) as Record<App, T>;
	return {
		kind: "guest-cli",
		id: first === "release" ? "cli-parity" : "cli-reverse",
		evidence: "executed",
		finished: true,
		generator: "scripts/rebuild/98-guest-cli.ts --run",
		plan_sha256: planSha256(),
		fixtures_archive_sha256: D(9),
		apps: {
			release: { ...pins.release },
			candidate: {
				archive_sha256: D(5),
				codesign: "verified",
				commit: pins.candidate.commit,
				executable_sha256: pins.candidate.executable_sha256,
				gatekeeper: "accepted",
				manifest_sha256: pins.candidate.manifest_sha256,
				quarantine: 0,
				signature: "other",
				tar_sha256: pins.candidate.tar_sha256,
			},
		},
		boot: {},
		cleanup: { deleted: true },
		host_before: {},
		idle_wait_seconds: 0,
		steps: runSteps(first),
		commands: Object.fromEntries(
			COMMANDS.map((c, i) => [c.id, both(() => result(i + 1))]),
		),
		fixtures: Object.fromEntries(
			CONFIG_FIXTURES.map((f, i) => [
				f.id,
				both(() => ({ validate: result(100 + i), show: result(200 + i) })),
			]),
		),
		launches: Object.fromEntries(
			LAUNCHES.map((id) => [
				id,
				both(() => ({
					result: launch(),
					before: state("before"),
					after: state("after"),
				})),
			]),
		),
		home_files: {
			release: [".local/state/yen/ide/trust"],
			candidate: [".local/state/yen/ide/trust"],
		},
		differences: [],
	};
}

let n = 0;
/** A copy of the committed inputs with `rec` as the record, its rows and the fixture folder. */
function tree(
	rec: CliRecord | null,
	opts: {
		staleRows?: boolean;
		staleFolder?: boolean;
		reverse?: CliRecord | null | undefined;
	} = {},
): string {
	const reverse =
		opts.reverse === undefined ? record("candidate") : opts.reverse;
	const root = join(temp, `t${n++}`);
	for (const f of TREE_FILES) {
		mkdirSync(dirname(join(root, f)), { recursive: true });
		cpSync(join(ROOT, f), join(root, f));
	}
	writeFileSync(join(root, SIGNED_RECEIPT), RECEIPT);
	for (const f of fixtureFolderFiles()) {
		const p = join(root, FIXTURE_FOLDER, f.path);
		mkdirSync(dirname(p), { recursive: true });
		writeFileSync(
			p,
			opts.staleFolder && f.path === "valid/config.yen"
				? "theme = Nord\n"
				: f.text,
		);
	}
	mkdirSync(dirname(join(root, CLI_RECORD)), { recursive: true });
	if (rec) writeFileSync(join(root, CLI_RECORD), canonicalJson(rec));
	if (reverse) writeFileSync(join(root, CLI_REVERSE), canonicalJson(reverse));
	const rows = cliRows(
		{ [CLI_RECORD]: rec, [CLI_REVERSE]: reverse },
		staticTable(root),
	);
	mkdirSync(dirname(join(root, CLI_ROWS)), { recursive: true });
	writeFileSync(
		join(root, CLI_ROWS),
		opts.staleRows ? rows.replace("\n", "\n\n") : rows,
	);
	return root;
}

const findings = (
	rec: CliRecord | null,
	causes: Cause[] = [],
	forbid: string[] = [],
	reverse?: CliRecord | null,
) => checkFindings(tree(rec, { reverse }), forbid, causes).findings;

function expectOnly(found: string[], pattern: RegExp): void {
	expect(found.length).toBeGreaterThan(0);
	for (const f of found) expect(f).toMatch(pattern);
}

/** Make the candidate's stdout of one command differ, and state the difference as the run would. */
function withDifference(
	rec: CliRecord,
	id: string,
	lines: { release: string[]; candidate: string[] },
	causes: Cause[] = [],
): CliRecord {
	const c = rec.commands[id] as Record<App, CommandResult>;
	c.candidate = { ...c.candidate, stdout: stream(999) };
	rec.differences = differencesOf(rec, (_s, _f, app) => lines[app], causes);
	return rec;
}

const VERSION_CAUSE: Cause = {
	id: "test-version-line",
	fact: "a test cause",
	explains: (d: Difference) =>
		d.subject === "command:app-version" &&
		d.field === "stdout" &&
		d.release_only?.join() === "version: a" &&
		d.candidate_only?.join() === "version: b",
};

describe("a complete record of the plan in which both apps agree stands", () => {
	test("no finding", () => {
		expect(findings(record())).toEqual([]);
	});
	test("the committed tree has no finding", () => {
		expect(checkFindings(ROOT, []).findings).toEqual([]);
	});
	test("the check report of a tree with a finding fails and prints it", () => {
		const r = checkReport(tree(null), [], []);
		expect(r.status).toBe(1);
		expect(r.errors).toContain(`FAIL ${CLI_RECORD}: no committed record`);
		expect(r.receipt).toMatch(/^FAIL\|guest-cli\|records=1 .* findings=1$/);
	});
	test("the check report prints the receipt and exits 0", () => {
		const r = checkReport(tree(record()), [], []);
		expect(r.status).toBe(0);
		expect(r.receipt).toMatch(
			/^RAN\|guest-cli\|records=2 commands=\d+ fixtures=\d+ launches=\d+ differences=0 files=\d+ rows=\d+ stale=0 findings=0$/,
		);
	});
});

describe("a record of another release or candidate than the pins is refused", () => {
	const cases: [string, (r: CliRecord) => void][] = [
		["release DMG", (r) => (r.apps.release.dmg_sha256 = D(1))],
		["release version", (r) => (r.apps.release.version = "1.312")],
		["release executable", (r) => (r.apps.release.executable_sha256 = D(2))],
		["candidate tar", (r) => (r.apps.candidate.tar_sha256 = D(3))],
		["candidate manifest", (r) => (r.apps.candidate.manifest_sha256 = D(4))],
		["candidate commit", (r) => (r.apps.candidate.commit = "0".repeat(40))],
		[
			"candidate executable",
			(r) => (r.apps.candidate.executable_sha256 = D(6)),
		],
	];
	for (const [name, edit] of cases)
		test(`another ${name}`, () => {
			const r = record();
			edit(r);
			expectOnly(findings(r), /not the pinned (release|candidate)$/);
		});
});

describe("a record of another plan, or one that did not finish, is refused", () => {
	test("another record kind", () => {
		const r = record();
		(r as { kind: string }).kind = "session-survival";
		expectOnly(
			findings(r),
			/the record's kind is session-survival, not guest-cli$/,
		);
	});
	test("another plan digest", () => {
		const r = record();
		r.plan_sha256 = D(8);
		expectOnly(findings(r), /a record of another plan$/);
	});
	test("not an executed run", () => {
		const r = record();
		r.evidence = "unverified";
		expectOnly(findings(r), /not an executed run$/);
	});
	test("an unfinished run", () => {
		const r = record();
		r.finished = false;
		expectOnly(findings(r), /did not finish or left its clone$/);
	});
	test("a clone left behind", () => {
		const r = record();
		r.cleanup = { deleted: false };
		expectOnly(findings(r), /did not finish or left its clone$/);
	});
	test("no committed record", () => {
		expectOnly(findings(null), /no committed record$/);
	});
});

describe("every command, fixture and launch of the plan needs a result for each app", () => {
	test("a command with no candidate result", () => {
		const r = record();
		Reflect.deleteProperty(r.commands["cli-version"] as object, "candidate");
		expectOnly(
			findings(r),
			/command cli-version: no result for the candidate$/,
		);
	});
	test("a fixture with no release show result", () => {
		const r = record();
		const e = r.fixtures["nul-byte"]?.release as Partial<{
			show: CommandResult;
		}>;
		Reflect.deleteProperty(e, "show");
		expectOnly(findings(r), /fixture nul-byte: no result for the release$/);
	});
	test("a fixture with no validate result", () => {
		const r = record();
		const e = r.fixtures.empty?.candidate as Partial<{
			validate: CommandResult;
		}>;
		Reflect.deleteProperty(e, "validate");
		expectOnly(findings(r), /fixture empty: no result for the candidate$/);
	});
	test("a launch with no result", () => {
		const r = record();
		Reflect.deleteProperty(r.launches["prefs-older"] as object, "release");
		expectOnly(findings(r), /launch prefs-older: no result for the release$/);
	});
	test("no home-file list", () => {
		const r = record();
		Reflect.deleteProperty(r.home_files as object, "candidate");
		expectOnly(findings(r), /home files: no result for the candidate$/);
	});
});

describe("a difference stands only with a named cause, and a cause must explain one", () => {
	test("a difference with no named cause", () => {
		const r = withDifference(record(), "app-version", {
			release: ["version: a"],
			candidate: ["version: b"],
		});
		expectOnly(
			findings(r),
			/command:app-version\/stdout: a difference with no named cause$/,
		);
	});
	test("the same difference with a cause whose lines match stands", () => {
		const r = withDifference(
			record(),
			"app-version",
			{ release: ["version: a"], candidate: ["version: b"] },
			[VERSION_CAUSE],
		);
		expect(findings(r, [VERSION_CAUSE])).toEqual([]);
	});
	test("a cause whose lines do not match names nothing", () => {
		const r = withDifference(
			record(),
			"app-version",
			{ release: ["version: a"], candidate: ["version: c"] },
			[VERSION_CAUSE],
		);
		const found = findings(r, [VERSION_CAUSE]);
		expect(found).toContain(
			`${CLI_RECORD}: command:app-version/stdout: a difference with no named cause`,
		);
		expect(found).toContain("cause test-version-line explains no difference");
		expect(found.length).toBe(2);
	});
	test("a cause that explains no difference", () => {
		expectOnly(
			findings(record(), [VERSION_CAUSE]),
			/cause test-version-line explains no difference$/,
		);
	});
	test("a difference the record does not state", () => {
		const r = withDifference(
			record(),
			"app-version",
			{ release: [], candidate: [] },
			[VERSION_CAUSE],
		);
		r.differences = [];
		expectOnly(
			findings(r, [VERSION_CAUSE]),
			/(a difference the record does not state|explains no difference)$/,
		);
		expect(
			findings(r, [VERSION_CAUSE]).some((f) =>
				f.endsWith(
					"command:app-version/stdout: a difference the record does not state",
				),
			),
		).toBe(true);
	});
	test("a stated difference the facts do not show", () => {
		const r = record();
		r.differences = [
			{
				subject: "command:cli-help",
				field: "exit",
				release: "0",
				candidate: "1",
				cause: null,
			},
		];
		expectOnly(
			findings(r),
			/command:cli-help\/exit: a stated difference the facts do not show$/,
		);
	});
	test("a record that names another cause than the table", () => {
		const r = withDifference(
			record(),
			"app-version",
			{ release: ["version: a"], candidate: ["version: b"] },
			[VERSION_CAUSE],
		);
		(r.differences[0] as Difference).cause = "something-else";
		expectOnly(
			findings(r, [VERSION_CAUSE]),
			/names something-else, the table test-version-line$/,
		);
	});
	test("a launch that dies for one app is a difference", () => {
		const r = record();
		const e = r.launches["wrong-type"] as Record<App, { result: LaunchResult }>;
		e.candidate.result = launch({
			alive_at_end: false,
			ended_by: "died",
			alive_seconds: 3,
		});
		r.differences = differencesOf(r, () => null, []);
		expectOnly(
			findings(r),
			/launch:wrong-type\/(outcome|ended_by): a difference with no named cause$/,
		);
	});
	test("an app that SIGTERM does not end is a difference", () => {
		const r = record();
		const e = r.launches.valid as Record<App, { result: LaunchResult }>;
		e.candidate.result = launch({ ended_by: "kill" });
		r.differences = differencesOf(r, () => null, []);
		expectOnly(
			findings(r),
			/launch:valid\/ended_by: a difference with no named cause$/,
		);
	});
	test("a preference key one app adds is a difference", () => {
		const r = record();
		const e = r.launches["prefs-older"] as Record<
			App,
			{ after: StateSnapshot }
		>;
		e.candidate.after = {
			...state("after"),
			pref_keys: [
				...state("after").pref_keys,
				{ key: "NSWindowLastPosition", value_sha256: D(3) },
			],
		};
		r.differences = differencesOf(r, () => null, []);
		const found = findings(r);
		expect(found).toContain(
			`${CLI_RECORD}: launch:prefs-older/pref_keys_after: a difference with no named cause`,
		);
	});
	test("an installer dialog one app's launch starts is a difference", () => {
		const r = record();
		const e = r.launches.valid as Record<App, { result: LaunchResult }>;
		e.release.result = launch({ installer_new: 1, installer_running: 1 });
		r.differences = differencesOf(r, () => null, []);
		expectOnly(
			findings(r),
			/launch:valid\/installer_started: a difference with no named cause$/,
		);
	});
	test("raw bytes that differ only in the run's folders are no difference", () => {
		const r = record();
		const c = r.commands["cli-config"] as Record<App, CommandResult>;
		c.candidate = {
			...c.candidate,
			stdout: { ...c.candidate.stdout, sha256: D(4242) },
		};
		expect(findings(r)).toEqual([]);
	});
	test("a file one app writes outside the snapshot roots is a difference", () => {
		const r = record();
		const e = r.launches.valid as Record<App, { result: LaunchResult }>;
		e.candidate.result = launch({ outside: ["HOME/.cache/yen/new"] });
		r.differences = differencesOf(r, () => null, []);
		expectOnly(
			findings(r),
			/launch:valid\/outside: a difference with no named cause$/,
		);
	});
});

describe("each fact the two apps are compared by is a difference of its own", () => {
	const command = (r: CliRecord) =>
		(r.commands["cli-help"] as Record<App, CommandResult>).candidate;
	const action = (r: CliRecord, a: "validate" | "show") =>
		(
			r.fixtures.valid as Record<
				App,
				{ validate: CommandResult; show: CommandResult }
			>
		).candidate[a];
	const launched = (r: CliRecord) =>
		(
			r.launches.valid as Record<
				App,
				{ result: LaunchResult; after: StateSnapshot }
			>
		).candidate;
	const cases: [string, (r: CliRecord) => void][] = [
		["command:cli-help/exit", (r) => Object.assign(command(r), { exit: 3 })],
		[
			"command:cli-help/stdout",
			(r) => Object.assign(command(r), { stdout: stream(999) }),
		],
		[
			"command:cli-help/stderr",
			(r) => Object.assign(command(r), { stderr: stream(999) }),
		],
		[
			"command:cli-help/installer_seen",
			(r) => Object.assign(command(r), { installer_seen: true }),
		],
		[
			"fixture:valid:validate/exit",
			(r) => Object.assign(action(r, "validate"), { exit: 1 }),
		],
		[
			"fixture:valid:show/exit",
			(r) => Object.assign(action(r, "show"), { exit: 1 }),
		],
		[
			"launch:valid/outcome",
			(r) => Object.assign(launched(r), { result: launch({ crash_new: 1 }) }),
		],
		[
			"launch:valid/config_after",
			(r) =>
				Object.assign(launched(r).result, {
					config_after: { size: 1, sha256: D(1) },
				}),
		],
		[
			"launch:valid/pref_values_after",
			(r) =>
				Object.assign(launched(r).after, {
					pref_keys: [
						{ key: "SUEnableAutomaticChecks", value_sha256: "f".repeat(64) },
					],
				}),
		],
		[
			"launch:valid/state_files_after",
			(r) =>
				Object.assign(launched(r).after, {
					files: [{ path: "APP_SUPPORT/new", size: 1, sha256: D(1) }],
				}),
		],
		[
			"home-files/paths",
			(r) => Object.assign(r.home_files, { candidate: ["other"] }),
		],
	];
	for (const [name, edit] of cases)
		test(name, () => {
			const r = record();
			edit(r);
			expect(findings(r)).toEqual([
				`${CLI_RECORD}: ${name}: a difference the record does not state`,
			]);
		});
	test("state paths are compared without the run's own hex names, numbers and UUIDs", () => {
		expect(
			normalizeStatePath(
				"zmx/bin/zmx-0123456789abcdef/12345/0A1B2C3D-0000-4000-8000-0123456789AB/v12",
			),
		).toBe("zmx/bin/zmx-<hex>/<n>/<uuid>/v12");
	});
});

describe("1.313 can leave the detect file after a launch, and the fixed candidate never does", () => {
	const DETECT = "DARWIN/T/yen-ide-detect-<n>-1.XXXXXX.env";
	const RANDOM = "DARWIN/T/yen-ide-detect-<n>-1.<r>";
	const LEFT = CLI_CAUSES.filter((c) => c.id === "detect-file-left");
	/** A record in which the valid launch of each app left these files outside the snapshot roots. */
	const left = (
		first: App,
		files: Partial<Record<App, string[]>>,
	): CliRecord => {
		const r = record(first);
		const e = r.launches.valid as Record<App, { result: LaunchResult }>;
		for (const app of APPS)
			e[app].result = launch({ outside: files[app] ?? [] });
		r.differences = differencesOf(r, () => null, LEFT);
		return r;
	};
	const judge = (forward: CliRecord, reverse: CliRecord | null) =>
		findings(forward, LEFT, [], reverse);
	const forward = () => left("release", { release: [DETECT] });
	const reversed = () => left("candidate", { release: [DETECT] });
	const UNNAMED = "launch:valid/outside: a difference with no named cause";
	const leftByCandidate = (path: string) =>
		`${path}: cause detect-file-left does not hold: launch valid: the candidate left its detect file`;

	test("1.313's file, in either order and in one run alone", () => {
		expect(judge(forward(), reversed())).toEqual([]);
		expect(judge(forward(), record("candidate"))).toEqual([]);
		expect(judge(record("release"), reversed())).toEqual([]);
	});
	test("the candidate's file in one launch of one run, alone or beside 1.313's", () => {
		expect(
			judge(forward(), left("candidate", { candidate: [RANDOM] })),
		).toEqual([`${CLI_REVERSE}: ${UNNAMED}`, leftByCandidate(CLI_REVERSE)]);
		expect(
			judge(
				left("release", { release: [DETECT], candidate: [RANDOM] }),
				reversed(),
			),
		).toEqual([`${CLI_RECORD}: ${UNNAMED}`, leftByCandidate(CLI_RECORD)]);
	});
	test("the candidate under 1.313's file name, even where both lists are the same and nothing differs", () => {
		expect(
			judge(
				left("release", { release: [DETECT], candidate: [DETECT] }),
				reversed(),
			),
		).toEqual([leftByCandidate(CLI_RECORD)]);
	});
	test("1.313 under the candidate's file name", () => {
		expect(judge(left("release", { release: [RANDOM] }), reversed())).toContain(
			`${CLI_RECORD}: ${UNNAMED}`,
		);
	});
	test("no run in which 1.313 left it", () => {
		expect(judge(record("release"), record("candidate"))).toEqual([
			"cause detect-file-left explains no difference",
		]);
	});
	test("a random name becomes general, and a run of X that nothing filled does not", () => {
		for (const part of ["aB3dE6gH", "a1234567", "012345678901234"])
			expect(normalizePath(`DARWIN/T/yen-ide-detect-1755-1.${part}`)).toBe(
				RANDOM,
			);
		expect(normalizePath("DARWIN/T/yen-ide-detect-1755-1.XXXXXX.env")).toBe(
			DETECT,
		);
		expect(normalizePath("DARWIN/T/yen-ide-detect-1755-1.XXXXXXXX")).toBe(
			"DARWIN/T/yen-ide-detect-<n>-1.XXXXXXXX",
		);
	});
	test("no reversed record", () => {
		expect(judge(forward(), null)).toContain(
			`${CLI_REVERSE}: no committed record`,
		);
	});
	test("a reversed record whose run put 1.313 first", () => {
		expect(judge(forward(), forward())).toContain(
			`${CLI_REVERSE}: the run did not put the candidate first`,
		);
	});
	test("a record with no step that shows the order", () => {
		const r = forward();
		r.steps = [];
		expect(judge(r, reversed())).toContain(
			`${CLI_RECORD}: the run did not put the release first`,
		);
	});
	test("another file beside the detect file", () => {
		for (const other of APPS)
			expect(
				judge(
					left("release", {
						release: [DETECT],
						[other]: [
							...(other === "release" ? [DETECT] : []),
							"HOME/.cache/yen/new",
						],
					}),
					reversed(),
				),
			).toContain(`${CLI_RECORD}: ${UNNAMED}`);
	});
	for (const app of APPS)
		test(`a file the ${app} wrote that the stated difference leaves out`, () => {
			const r = forward();
			const e = r.launches.valid as Record<App, { result: LaunchResult }>;
			e[app].result.outside = [...e[app].result.outside, "HOME/.cache/yen/new"];
			expect(judge(r, reversed())).toContain(
				`${CLI_RECORD}: launch:valid/outside: the stated values are not the facts'`,
			);
		});
	test("1.313's file only, in no other field and outside no launch", () => {
		const claims = (app: App, over: Partial<Difference>) =>
			LEFT[0]?.claims?.(
				{ app, item: DETECT },
				{
					subject: "launch:valid",
					field: "outside",
					release: DETECT,
					candidate: "",
					cause: null,
					...over,
				},
				"release",
			);
		expect(claims("release", {})).toBe(true);
		expect(claims("candidate", { release: "", candidate: DETECT })).toBe(false);
		expect(claims("release", { field: "state_files_after" })).toBe(false);
		expect(claims("release", { subject: "home-files" })).toBe(false);
	});
});

describe("the first launch in a clone saves no window position", () => {
	const ORDER = CLI_CAUSES.filter((c) => c.order);
	const KEY = "NSWindowLastPosition";
	/** A record in which `app` has no saved position after the launch `id`. */
	const without = (
		first: App,
		app: App | null,
		id = "none",
		extra: string[] = [],
	): CliRecord => {
		const r = record(first);
		const e = r.launches[id] as Record<App, { after: StateSnapshot }>;
		for (const a of APPS)
			e[a].after = {
				...e[a].after,
				pref_keys: [
					...e[a].after.pref_keys,
					...(a === app ? extra : [KEY]).map((key) => ({
						key,
						value_sha256: D(4),
					})),
				],
			};
		r.differences = differencesOf(r, () => null, ORDER);
		return r;
	};
	const judge = (f: CliRecord, r: CliRecord) => findings(f, ORDER, [], r);
	const forward = () => without("release", "release");
	const reversed = () => without("candidate", "candidate");

	test("of whichever app ran first", () => {
		expect(judge(forward(), reversed())).toEqual([]);
	});
	test("but not of the app that ran second", () => {
		expect(judge(without("release", "candidate"), reversed())).toContain(
			`${CLI_RECORD}: launch:none/pref_keys_after: a difference with no named cause`,
		);
	});
	test("and not in one order only", () => {
		expect(judge(forward(), without("candidate", null))).toEqual([
			`${CLI_REVERSE}: cause first-launch-position follows the run order, and this run does not show it`,
		]);
	});
	test("and in no later launch", () => {
		expect(judge(without("release", "release", "valid"), reversed())).toContain(
			`${CLI_RECORD}: launch:valid/pref_keys_after: a difference with no named cause`,
		);
	});
	test("and with no other key beside it", () => {
		expect(
			judge(without("release", "release", "none", ["Other"]), reversed()),
		).toContain(
			`${CLI_RECORD}: launch:none/pref_keys_after: a difference with no named cause`,
		);
	});
});

describe("the candidate stores the official icon's Dock tile record and 1.313 stores none", () => {
	const ICON = CLI_CAUSES.filter((c) => c.id === "icon-record");
	const ORDER = CLI_CAUSES.filter((c) => c.id === "first-launch-position");
	const KEY = "CustomYENIcon2";
	const NULL_READ = createHash("sha256").update(ICON_RECORD_READ).digest("hex");
	type Prefs = StateSnapshot["pref_keys"];
	/** Both apps ran the icon update in every launch (CustomYENIconBuild); the candidate also stored the record, and `edit` changes one launch. */
	const icons = (
		first: App,
		causes: Cause[] = ICON,
		edit?: (id: string, app: App, prefs: Prefs) => Prefs,
	): CliRecord => {
		const r = record(first);
		for (const [id, by] of Object.entries(r.launches))
			for (const app of APPS) {
				const after = (by as Record<App, { after: StateSnapshot }>)[app].after;
				const prefs: Prefs = [
					...after.pref_keys,
					{ key: "CustomYENIconBuild", value_sha256: D(11) },
					...(app === "candidate"
						? [{ key: KEY, value_sha256: NULL_READ }]
						: []),
				];
				after.pref_keys = edit ? edit(id, app, prefs) : prefs;
			}
		r.differences = differencesOf(r, () => null, causes);
		return r;
	};
	const judge = (f: CliRecord, r: CliRecord, causes: Cause[] = ICON) =>
		findings(f, causes, [], r);
	const refutedIcon = (why: string) =>
		`${CLI_RECORD}: cause icon-record does not hold: launch valid: ${why}`;

	test("the expected value is what defaults read prints for the JSON of a nil AppIcon, the 4 bytes null", () => {
		// Every fixture leaves macos-icon at official, for which AppIcon(config:) is nil.
		expect(ICON_RECORD_READ).toBe(
			`{length = 4, bytes = 0x${Buffer.from("null").toString("hex")}}\n`,
		);
		expect(NULL_READ.slice(0, 12)).toBe("859c3438fc75");
	});
	test("in every launch of both runs", () => {
		expect(judge(icons("release"), icons("candidate"))).toEqual([]);
	});
	test("1.313 storing the record, with the same value or another", () => {
		const both = (value: string) =>
			icons("release", ICON, (id, app, prefs) =>
				id === "valid" && app === "release"
					? [...prefs, { key: KEY, value_sha256: value }]
					: prefs,
			);
		expect(judge(both(NULL_READ), icons("candidate"))).toEqual([
			refutedIcon("1.313 stored CustomYENIcon2"),
		]);
		expect(judge(both(D(12)), icons("candidate"))).toEqual([
			`${CLI_RECORD}: launch:valid/pref_values_after: a difference with no named cause`,
			refutedIcon("1.313 stored CustomYENIcon2"),
		]);
	});
	test("a candidate launch that ran the icon update and stored no record", () => {
		const r = icons("release", ICON, (id, app, prefs) =>
			id === "valid" && app === "candidate"
				? prefs.filter((p) => p.key !== KEY)
				: prefs,
		);
		expect(judge(r, icons("candidate"))).toEqual([
			refutedIcon(
				"the candidate ran its icon update and stored no CustomYENIcon2",
			),
		]);
	});
	test("another value on the candidate", () => {
		const r = icons("release", ICON, (id, app, prefs) =>
			id === "valid" && app === "candidate"
				? prefs.map((p) => (p.key === KEY ? { ...p, value_sha256: D(12) } : p))
				: prefs,
		);
		expect(judge(r, icons("candidate"))).toEqual([
			`${CLI_RECORD}: launch:valid/pref_values_after: a difference with no named cause`,
			refutedIcon("the candidate stored another CustomYENIcon2"),
		]);
	});
	test("a fixture config that sets macos-icon", () => {
		const fixture = CONFIG_FIXTURES.find((f) => f.id === "valid");
		const file = fixture?.files[0];
		if (!file?.text) throw new Error("no valid fixture text");
		const text = file.text;
		file.text = `${text}macos-icon = glass\n`;
		try {
			expect(ICON[0]?.refuted?.(icons("release"))).toEqual([
				"fixture valid sets macos-icon",
			]);
		} finally {
			file.text = text;
		}
	});
	test("a first launch whose difference holds the icon record and the window position: each item has its one cause", () => {
		const both = [...ORDER, ...ICON];
		/** The first launch of the app that ran first saved no position. */
		const run = (first: App, causes: Cause[]) =>
			icons(first, causes, (id, app, prefs) =>
				id === "none" && app !== first
					? [...prefs, { key: "NSWindowLastPosition", value_sha256: D(4) }]
					: prefs,
			);
		expect(judge(run("release", both), run("candidate", both), both)).toEqual(
			[],
		);
		const unnamed = (path: string) =>
			`${path}: launch:none/pref_keys_after: a difference with no named cause`;
		// The icon cause alone leaves the position, and the position cause alone leaves the icon.
		expect(judge(run("release", ICON), run("candidate", ICON))).toContain(
			unnamed(CLI_RECORD),
		);
		expect(
			judge(run("release", ORDER), run("candidate", ORDER), ORDER),
		).toContain(unnamed(CLI_RECORD));
		// An item two causes claim has no one cause.
		const twice = [...both, { ...(ICON[0] as Cause), id: "icon-record-again" }];
		expect(
			judge(run("release", twice), run("candidate", twice), twice),
		).toContain(unnamed(CLI_RECORD));
		// A third item that neither cause claims stays a finding.
		const extra = (first: App) =>
			icons(first, both, (id, app, prefs) =>
				id === "none" && app !== first
					? [
							...prefs,
							{ key: "NSWindowLastPosition", value_sha256: D(4) },
							{ key: "Other", value_sha256: D(5) },
						]
					: prefs,
			);
		expect(judge(extra("release"), run("candidate", both), both)).toContain(
			unnamed(CLI_RECORD),
		);
	});
	test("the record on the candidate side only, in a launch's preference keys and values only", () => {
		const claims = (app: App, field: string, item: string, release = "") =>
			ICON[0]?.claims?.(
				{ app, item },
				{ subject: "launch:valid", field, release, candidate: "", cause: null },
				"release",
			);
		const value = `${KEY}=${NULL_READ.slice(0, 12)}`;
		expect(claims("candidate", "pref_keys_after", KEY)).toBe(true);
		expect(claims("candidate", "pref_values_after", value)).toBe(true);
		expect(claims("release", "pref_keys_after", KEY)).toBe(false);
		expect(
			claims("candidate", "pref_values_after", `${KEY}=${D(12).slice(0, 12)}`),
		).toBe(false);
		expect(claims("candidate", "pref_keys_after", KEY, KEY)).toBe(false);
		expect(claims("candidate", "state_files_after", KEY)).toBe(false);
	});
});

describe("either app's command home can keep the crash reporter's session file beside its run's lock", () => {
	const SENTRY = CLI_CAUSES.filter((c) => c.id === "crash-reporter-run-left");
	const LOCK = ".cache/yen/sentry/<uuid>.run.lock";
	const SESSION = ".cache/yen/sentry/<uuid>.run/session.json";
	const OTHER = ".cache/yen/sentry/<uuid>.run/other.json";
	const homes = (first: App, files: Record<App, string[]>): CliRecord => {
		const r = record(first);
		r.home_files = files;
		r.differences = differencesOf(r, () => null, SENTRY);
		return r;
	};
	const judge = (f: CliRecord, r: CliRecord) => findings(f, SENTRY, [], r);
	const lock = [LOCK];
	const kept = [LOCK, SESSION];
	const UNNAMED = "home-files/paths: a difference with no named cause";
	const plain = { release: lock, candidate: lock };

	// The file stays in about 4 of 10 command homes, in either app and either order.
	const pairs: [string, Record<App, string[]>, Record<App, string[]>][] = [
		["on 1.313 in the reverse run", plain, { release: kept, candidate: lock }],
		[
			"on the candidate in the reverse run",
			plain,
			{ release: lock, candidate: kept },
		],
		[
			"on 1.313 in the run that put 1.313 first",
			{ release: kept, candidate: lock },
			plain,
		],
		[
			"on the candidate in the run that put 1.313 first",
			{ release: lock, candidate: kept },
			plain,
		],
		[
			"on one app in each run",
			{ release: lock, candidate: kept },
			{ release: kept, candidate: lock },
		],
		["in both homes of a run", { release: kept, candidate: kept }, plain],
		["in no home of either run", plain, plain],
	];
	for (const [name, parity, reverse] of pairs)
		test(name, () => {
			expect(
				judge(homes("release", parity), homes("candidate", reverse)),
			).toEqual([]);
		});

	test("not without its run's lock, and no other file of the run, on either app", () => {
		for (const app of APPS)
			for (const files of [[SESSION], [LOCK, OTHER]]) {
				const reverse = { ...plain, [app]: files };
				expect(
					judge(homes("release", plain), homes("candidate", reverse)),
				).toContain(`${CLI_REVERSE}: ${UNNAMED}`);
				expect(
					judge(homes("release", reverse), homes("candidate", plain)),
				).toContain(`${CLI_RECORD}: ${UNNAMED}`);
			}
		// The session file alone, where no command home kept a lock.
		expect(
			judge(
				homes("release", { release: [], candidate: [] }),
				homes("candidate", { release: [SESSION], candidate: [] }),
			),
		).toContain(`${CLI_REVERSE}: ${UNNAMED}`);
	});

	test("every other cause still reports when it explains no difference", () => {
		const found = findings(
			homes("release", plain),
			CLI_CAUSES,
			[],
			homes("candidate", plain),
		);
		for (const c of CLI_CAUSES)
			if (c.id === "crash-reporter-run-left")
				expect(found).not.toContain(`cause ${c.id} explains no difference`);
			else expect(found).toContain(`cause ${c.id} explains no difference`);
	});
});

describe("the engine themes are the cause of exactly the facts they change", () => {
	const names = bundledThemeNames(ROOT);
	const digest = (text: string) =>
		createHash("sha256").update(text).digest("hex");
	const config = (theme: string) =>
		digest(`theme = ${theme}\nfont-size = 13\n`);
	const causesOf = (
		at: string,
		release: string,
		candidate: string,
		lines: Partial<Difference> = {},
	) => {
		const cut = at.lastIndexOf("/");
		const d: Difference = {
			subject: at.slice(0, cut),
			field: at.slice(cut + 1),
			release,
			candidate,
			cause: null,
			...lines,
		};
		return CLI_CAUSES.filter((c) => c.explains?.(d, "release")).map(
			(c) => c.id,
		);
	};

	test("1.313 lists its 20 themes, by the digests its committed run gave", () => {
		// From the run of 1.313 in the guest, so the list's form and order are the engine's.
		expect(names.release).toHaveLength(20);
		expect(digest(themeList(names.release, false))).toBe(
			"f2b65a45ff10d7b8dc29e1f3f624ebbd1ccab22921e5ca2f8c6a763b0050d509",
		);
		expect(digest(themeList(names.release, true))).toBe(
			"0ae84e00d09a4ad4887dc039aaf3c8d4432f1d5f575c7b498af9ee017720ee19",
		);
		expect(names.candidate).toHaveLength(1246);
	});

	test("the list of every bundled theme, and no other list", () => {
		for (const [at, path] of [
			["command:app-list-themes/stdout", false],
			["command:app-list-themes-path/stdout", true],
		] as const) {
			const list = (n: string[]) => digest(themeList(n, path));
			const release = list(names.release);
			expect(causesOf(at, release, list(names.candidate))).toEqual([
				"engine-themes",
			]);
			expect(causesOf(at, release, list(names.candidate.slice(1)))).toEqual([]);
			expect(causesOf(at, list([]), list(names.candidate))).toEqual([]);
		}
	});

	test("a Ghostty theme that 1.313 reports as missing", () => {
		const at = "fixture:ghostty-theme:validate";
		// The text 1.313 printed for this theme in its committed run.
		const missing =
			"a44df3ea55aabeb737e0b71d6589e1d339713edd25b19f6a7549d20491b975f0";
		expect(causesOf(`${at}/exit`, "1", "0")).toEqual(["engine-themes"]);
		expect(causesOf(`${at}/exit`, "0", "1")).toEqual([]);
		expect(causesOf(`${at}/stdout`, missing, digest(""))).toEqual([
			"engine-themes",
		]);
		expect(causesOf(`${at}/stdout`, missing, digest("x"))).toEqual([]);
		expect(causesOf("fixture:missing-theme:validate/exit", "1", "0")).toEqual(
			[],
		);
	});

	test("its colors in the shown config, and no other line", () => {
		const at = "fixture:ghostty-theme:show/stdout";
		const colors = ["background = #040404", "palette = 0=#040404"];
		const shown = (release_only: string[], candidate_only: string[]) =>
			causesOf(at, D(1), D(2), { release_only, candidate_only });
		expect(shown([], colors)).toEqual(["engine-themes"]);
		expect(shown([], [])).toEqual([]);
		expect(shown([], [...colors, "font-size = 14"])).toEqual([]);
		expect(shown(["font-size = 13"], colors)).toEqual([]);
		expect(causesOf(at, D(1), D(2))).toEqual([]);
	});

	test("the config each app leaves after a launch", () => {
		const own = "launch:ghostty-theme/config_after";
		expect(causesOf(own, config("YEN"), config("Adventure"))).toEqual([
			"engine-themes",
		]);
		expect(causesOf(own, config("YEN"), config("Zenburn"))).toEqual([]);
		const renamed = "launch:renamed-theme/config_after";
		const shipped = config("YEN Default Style Dark");
		expect(causesOf(renamed, config("YEN"), shipped)).toEqual([
			"renamed-theme",
		]);
		expect(
			causesOf(renamed, config("YEN"), config("Ghostty Default Style Dark")),
		).toEqual([]);
		expect(causesOf(renamed, shipped, config("YEN"))).toEqual([]);
		expect(
			causesOf("launch:missing-theme/config_after", config("YEN"), shipped),
		).toEqual([]);
	});

	test("the fixtures hold the configs the causes name, and the missing theme is in neither bundle", () => {
		const text = (id: string) =>
			CONFIG_FIXTURES.find((f) => f.id === id)?.files[0]?.text ?? "";
		expect(digest(text("ghostty-theme"))).toBe(config("Adventure"));
		expect(digest(text("renamed-theme"))).toBe(
			config("Ghostty Default Style Dark"),
		);
		const missing = /^theme = (.+)$/m.exec(text("missing-theme"))?.[1];
		expect(missing).toBeDefined();
		expect(names.candidate).not.toContain(missing);
	});
});

describe("each app's results come from its own bundle and the plan's fixtures", () => {
	const stepOf = (r: CliRecord, name: string) =>
		(r.steps as RunStep[]).find((s) => s.name === name) as RunStep;
	const without = (r: CliRecord, name: string) => {
		r.steps = (r.steps as RunStep[]).filter((s) => s.name !== name);
	};
	test("the other app's executable in place", () => {
		const r = record();
		stepOf(r, "sv-replace-candidate").markers.installed_exe_sha256 =
			pins.release.executable_sha256;
		expectOnly(findings(r), /ran without the pinned candidate in place$/);
	});
	test("a bundle whose signature did not verify", () => {
		const r = record();
		stepOf(r, "sv-replace-release").markers.codesign = "failed";
		expectOnly(findings(r), /ran without the pinned release in place$/);
	});
	test("no replacement before the second app", () => {
		const r = record();
		without(r, "sv-replace-candidate");
		expectOnly(findings(r), /ran without the pinned candidate in place$/);
	});
	for (const name of ["cli-config-candidate", "cli-launch-release-valid"])
		test(`no step ${name}`, () => {
			const r = record();
			without(r, name);
			expectOnly(findings(r), new RegExp(`no step ${name}$`));
		});
	const fixtureEdits: [string, (m: Record<string, string>) => void][] = [
		["an unverified archive", (m) => Object.assign(m, { fx_archive: "no" })],
		["fewer files", (m) => Object.assign(m, { fx_files_checked: "3" })],
	];
	for (const [name, edit] of fixtureEdits)
		test(`fixtures with ${name}`, () => {
			const r = record();
			edit(stepOf(r, "cli-fixtures").markers);
			expectOnly(findings(r), /the guest did not verify every fixture file$/);
		});
	test("a kept text its digest does not name", () => {
		const r = record();
		const c = r.commands["cli-help"] as Record<App, CommandResult>;
		c.candidate.stdout.text = "other";
		expectOnly(
			findings(r),
			/command cli-help \(candidate\): the kept stdout is not the one its digest names$/,
		);
	});
	test("a kept error text its digest does not name", () => {
		const r = record();
		const f = r.fixtures.valid as Record<App, { show: CommandResult }>;
		f.release.show.stderr.text = "other";
		expectOnly(
			findings(r),
			/fixture valid show \(release\): the kept stderr is not the one its digest names$/,
		);
	});
	for (const exit of [126, 127])
		test(`a command neither app could start, exit ${exit}`, () => {
			const r = record();
			for (const app of APPS)
				(r.commands["cli-help"] as Record<App, CommandResult>)[app] = result(
					3,
					exit,
				);
			expectOnly(findings(r), /command cli-help \(\w+\): did not start$/);
		});
});

describe("a crash, a death or a timeout must be stated as such", () => {
	test("a launch both apps ended before the declared time", () => {
		const r = record();
		for (const app of APPS)
			(r.launches.valid as Record<App, { result: LaunchResult }>)[app].result =
				launch({ alive_seconds: 19 });
		expectOnly(findings(r), /says lived after 19 s of 20$/);
	});
	const cases: [string, Partial<LaunchResult>, RegExp][] = [
		[
			"a crash record stated as lived",
			{ crash_new: 1, outcome: "lived" },
			/says lived, the facts say crashed$/,
		],
		[
			"an .ips record stated as died",
			{ ips_new: 1, alive_at_end: false, outcome: "died" },
			/says died, the facts say crashed$/,
		],
		[
			"a death stated as lived",
			{ alive_at_end: false, outcome: "lived" },
			/says lived, the facts say died$/,
		],
		[
			"no pid stated as lived",
			{ pid_found: false, outcome: "lived" },
			/says lived, the facts say no-pid$/,
		],
	];
	for (const [name, over, pattern] of cases)
		test(name, () => {
			const r = record();
			for (const app of APPS)
				(r.launches.valid as Record<App, { result: LaunchResult }>)[
					app
				].result = launch(over);
			expectOnly(findings(r), pattern);
		});
	test("a timeout stated as none", () => {
		const r = record();
		for (const app of APPS)
			(r.commands["cli-ide"] as Record<App, CommandResult>)[app] = {
				...result(3, 142),
				timed_out: false,
			};
		expectOnly(
			findings(r),
			/the timeout is not the one its exit status gives$/,
		);
	});
	test("a timeout stated with a normal exit", () => {
		const r = record();
		for (const app of APPS)
			(r.fixtures["long-line"] as Record<App, { validate: CommandResult }>)[
				app
			].validate = { ...result(3, 0), timed_out: true };
		expectOnly(
			findings(r),
			/the timeout is not the one its exit status gives$/,
		);
	});
	test("a crash both apps share stands as a stated result", () => {
		const r = record();
		for (const app of APPS)
			(r.launches["nul-byte"] as Record<App, { result: LaunchResult }>)[
				app
			].result = launch({ crash_new: 1, alive_at_end: false });
		expect(findings(r)).toEqual([]);
	});
});

describe("a private token is refused", () => {
	test("a home path in a kept text", () => {
		const r = record();
		for (const app of APPS)
			(r.commands["cli-config"] as Record<App, CommandResult>)[app].stdout =
				keptText("/Users/someone/Library");
		expectOnly(findings(r), /home path$/);
	});
	test("a forbidden name", () => {
		const r = record();
		for (const app of APPS)
			(r.commands["cli-help"] as Record<App, CommandResult>)[app].stdout =
				keptText("guesthost was here");
		expectOnly(findings(r, undefined, ["guesthost"]), /forbidden name$/);
	});
});

describe("stale rows and a stale fixture folder are refused", () => {
	test("stale rows", () => {
		expectOnly(
			checkFindings(tree(record(), { staleRows: true }), [], []).findings,
			/guest-cli\.jsonl is stale$/,
		);
	});
	test("a stale fixture file", () => {
		expectOnly(
			checkFindings(tree(record(), { staleFolder: true }), [], []).findings,
			/valid\/config\.yen is stale$/,
		);
	});
});

describe("the static part judges every box file once", () => {
	const entry = (over: Partial<StaticEntry>): StaticEntry => ({
		path: "Contents/Resources/bin/yen",
		group: "cli",
		result: "equal",
		release_sha256: D(1),
		candidate_sha256: D(1),
		judged_by: null,
		cause: null,
		...over,
	});
	test("the committed manifests: the bundled CLI, terminfo and scripting definition are equal, and the shell integration but for the detect file", () => {
		const t = staticTable(ROOT);
		expect(
			t
				.filter((e) => e.group === "shell-integration" && e.result !== "equal")
				.map((e) => [e.path.split("/").at(-1), e.result, e.cause]),
		).toEqual([
			["yen.bash", "differs", "detect-file-private"],
			["yen-integration", "differs", "detect-file-private"],
		]);
		for (const g of ["terminfo", "scripting"] as const) {
			const of = t.filter((e) => e.group === g);
			expect(of.length).toBeGreaterThan(0);
			expect(of.every((e) => e.result === "equal")).toBe(true);
		}
		expect(t.find((e) => e.path === "Contents/Resources/bin/yen")?.result).toBe(
			"equal",
		);
		expect(staticFindings(t)).toEqual([]);
	});
	test("a difference with no judging row and no cause", () => {
		expect(staticFindings([entry({ result: "differs" })])).toContain(
			"static Contents/Resources/bin/yen: differs with no judging row and no cause",
		);
	});
	test("a file only one bundle has", () => {
		expect(
			staticFindings([
				entry({ result: "release-only", candidate_sha256: null }),
			]),
		).toContain(
			"static Contents/Resources/bin/yen: release-only with no judging row and no cause",
		);
	});
	test("a static cause that names no difference", () => {
		expect(staticFindings([entry({})])).toContain(
			"static cause ide-detect-fix names no difference",
		);
	});
	test("a static cause that names a path that does not differ, or that another cause names", () => {
		const A = "Contents/Resources/lib/ide/a.sh";
		const B = "Contents/Resources/lib/ide/b.sh";
		const entries = [
			entry({ path: A }),
			entry({ path: B, result: "differs", cause: "x" }),
		];
		expect(staticFindings(entries, [{ id: "x", paths: [A, B] }])).toEqual([
			`static cause x names ${A}, which is no unjudged difference`,
		]);
		expect(
			staticFindings(entries, [
				{ id: "x", paths: [B] },
				{ id: "y", paths: [B] },
			]),
		).toEqual([
			"static cause y names no difference",
			`static ${B}: named by more than one cause`,
		]);
	});
	test("the committed manifests: each CLI file that differs has its one cause, whose fact names a test that exists", () => {
		const differing = staticTable(ROOT)
			.filter((e) => e.group === "cli" && e.result !== "equal")
			.map((e) => [e.path.replace("Contents/Resources/", ""), e.cause]);
		expect(differing).toEqual([
			["commands/core/config", "copy-own-folder"],
			["commands/core/reload", "reload-own-executable"],
			["commands/core/update", "copy-own-folder"],
			["commands/core/web", "web-own-bundle"],
			["lib/common.sh", "copy-own-folder"],
			["lib/ide/common.sh", "ide-detect-fix"],
			["lib/ide/debugger.sh", "debug-start-pid"],
			["lib/ide/lsp.sh", "lsp-init-timeout"],
			["lib/ide/quality.sh", "changed-files-scope"],
			["lib/ide/verify-test.sh", "missing-python-named"],
			["lib/ide/workspace-identity.sh", "ide-detect-fix"],
		]);
		for (const c of STATIC_CAUSES.filter((x) => !x.retirement))
			for (const t of c.fact.match(/tests\/[\w.-]+\.test\.ts/g) ?? [])
				expect([c.id, t, existsSync(join(ROOT, t))]).toEqual([c.id, t, true]);
		for (const c of STATIC_CAUSES.filter((x) => x.id !== "ide-detect-fix"))
			expect([c.id, /tests\/[\w.-]+\.test\.ts/.test(c.fact)]).toEqual([
				c.id,
				true,
			]);
	});
	test("a cause whose test a decision deleted names the decision and the commit where the test last stood", () => {
		const known = new Set(readDecisions(ROOT).map((d) => d.id));
		const retired = STATIC_CAUSES.filter((c) => c.retirement);
		expect(retired.map((c) => c.id)).toEqual([
			"detect-file-private",
			"lsp-init-timeout",
			"debug-start-pid",
			"changed-files-scope",
			"missing-python-named",
		]);
		for (const c of retired) {
			expect([c.id, known.has(String(c.retirement))]).toEqual([c.id, true]);
			const at = /deleted it after commit ([0-9a-f]{40})/.exec(c.fact)?.[1];
			expect([c.id, typeof at]).toEqual([c.id, "string"]);
			const tests = c.fact.match(/tests\/[\w.-]+\.test\.ts/g) ?? [];
			expect(tests.length).toBeGreaterThan(0);
			for (const t of tests) {
				expect([c.id, t, existsSync(join(ROOT, t))]).toEqual([c.id, t, false]);
				const stood = spawnSync("git", ["cat-file", "-e", `${at}:${t}`], {
					cwd: ROOT,
				});
				expect([c.id, t, stood.status]).toEqual([c.id, t, 0]);
			}
		}
	});
	test("the causes of reload, web and lib/common.sh name the executable lookup where the source holds it", () => {
		const common = readFileSync(join(ROOT, "yen-cli/lib/common.sh"), "utf8");
		const web = readFileSync(join(ROOT, "yen-cli/commands/core/web"), "utf8");
		const reload = readFileSync(
			join(ROOT, "yen-cli/commands/core/reload"),
			"utf8",
		);
		// The lookup is defined once, in lib/common.sh, and both commands call it.
		expect(/^yen_own_executable_path\(\)/m.test(common)).toBe(true);
		expect(/^yen_executable_pids\(\)/m.test(common)).toBe(true);
		expect(web).not.toMatch(
			/^\s*(yen_own_executable_path|yen_executable_pids)\(\)/m,
		);
		expect(reload).toContain("yen_executable_pids");
		expect(reload).not.toContain("pgrep");
		const byId = (id: string) => STATIC_CAUSES.find((c) => c.id === id);
		expect(byId("reload-own-executable")?.paths).toEqual([
			"Contents/Resources/commands/core/reload",
		]);
		expect(byId("reload-own-executable")?.fact).toContain(
			"tests/282-reload-own-bundle.test.ts",
		);
		for (const id of [
			"copy-own-folder",
			"web-own-bundle",
			"reload-own-executable",
		])
			expect([id, byId(id)?.fact.includes("yen_executable_pids")]).toEqual([
				id,
				true,
			]);
	});
	test("debug_state_set_pid, which nothing called, is gone from yen-cli and from the debug-start-pid cause", () => {
		const r = spawnSync(
			"grep",
			["-rn", "debug_state_set_pid", join(ROOT, "yen-cli")],
			{
				encoding: "utf8",
			},
		);
		expect([r.status, r.stdout]).toEqual([1, ""]);
		const cause = STATIC_CAUSES.find((c) => c.id === "debug-start-pid");
		expect(cause?.paths).toEqual(["Contents/Resources/lib/ide/debugger.sh"]);
		expect(cause?.fact).not.toContain("debug_state_set_pid");
	});
	test("no box file at all", () => {
		expect(staticFindings([])).toContain(
			"static: no bundle file of the box in the manifests",
		);
	});
});

describe("the guest side and the parsers", () => {
	test("a launch's outcome: no pid, a crash record over a death, a death, a life", () => {
		const base = {
			pid_found: true,
			alive_at_end: true,
			crash_new: 0,
			ips_new: 0,
		};
		expect(launchOutcome({ ...base, pid_found: false })).toBe("no-pid");
		expect(launchOutcome({ ...base, alive_at_end: false, ips_new: 1 })).toBe(
			"crashed",
		);
		expect(launchOutcome({ ...base, alive_at_end: false })).toBe("died");
		expect(launchOutcome(base)).toBe("lived");
	});
	test("new files: the snapshot roots and the Metal shader cache are skipped, the app's own files outside them are kept", () => {
		const o = outsideOf([
			"HOME/Library/Application Support/com.yenchat.yen/config.yen",
			"HOME/.local/state/yen/zmx/bin/zmx-0123456789abcdef",
			"HOME/.cache/yen/sentry/scope_v3.json",
			"DARWIN/C/com.yenchat.yen/com.apple.metal/12345/libraries.data",
			"HOME/Library/Preferences/com.apple.Spotlight.plist",
			"",
		]);
		expect(o.outside).toEqual(["HOME/.cache/yen/sentry/scope_v3.json"]);
		expect(o.other).toBe(2);
	});
	test("a command marker needs seven fields and two digests; exit 142 is a timeout", () => {
		expect(() => commandMarker("0|1|x")).toThrow("no complete marker");
		expect(() => commandMarker(`0|1|${D(1)}|0|nothex|0.1|no`)).toThrow(
			"no digest",
		);
		const m = commandMarker(`142|1|${D(1)}|0|${D(0)}|30.01|yes`);
		expect(m.timed_out).toBe(true);
		expect(m.installer_seen).toBe(true);
	});
	test("the scripts refuse an unsafe digest or launch, and run each command through env -i under the limit", () => {
		expect(() => fixturesScript("x")).toThrow("unsafe fixture digest");
		expect(() => prepareLaunchScript("release", "no-such-launch")).toThrow(
			"unsafe launch",
		);
		const s = commandsScript("candidate");
		expect(s).toContain("/usr/bin/env -i");
		expect(s).toContain("perl -e 'alarm shift; exec @ARGV' 30");
		expect(s.match(/^run c_/gm)?.length).toBe(COMMANDS.length);
	});
	test("the fixtures hold the declared bytes: invalid UTF-8, a NUL, a 1 MiB line, no newline at the cut", () => {
		const bytes = (id: string) =>
			fixtureBytes(
				CONFIG_FIXTURES.find((f) => f.id === id)?.files[0] ?? { name: "x" },
			);
		expect(bytes("invalid-utf8").includes(0xff)).toBe(true);
		expect(bytes("nul-byte").includes(0)).toBe(true);
		expect(bytes("long-line").length).toBeGreaterThan(1024 * 1024);
		expect(bytes("cut-line").at(-1)).not.toBe(0x0a);
		expect(bytes("empty").length).toBe(0);
	});
	test("normalized text: the fixture homes become $HOME and the run folder $RUN", () => {
		const t = normalizeText(
			"/Users/Shared/yen-run/cli/hv-release-valid/.config/yen/config.yen /Users/Shared/yen-run/cli/fx/x /Users/guest/a",
			{ home: "/Users/guest", user: "guest", host: "h" },
		);
		expect(t).toBe("$HOME/.config/yen/config.yen $RUN/cli/fx/x $HOME/a");
	});
});
