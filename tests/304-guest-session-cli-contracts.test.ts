import { afterAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { canonicalJson } from "../scripts/lib/rebuild-data";
import { readSessionDirRecords } from "../scripts/rebuild/106-guest-session-dir";
import { keyValues } from "../scripts/rebuild/lib/guest-remote";
import {
	judgeSessionDir,
	sessionDirFindings,
} from "../scripts/rebuild/lib/guest-session-dir";
import {
	type CaseFile,
	caseFindings,
	caseRows,
} from "../scripts/rebuild/lib/guest-sessions-check";
import {
	baselineBuiltins,
	CLI_TEXT,
	cliContractsBody,
	cliContractsScript,
	terminalCommands,
	wrapperSet,
} from "../scripts/rebuild/lib/guest-sessions-cli";
import {
	ECA_FILE,
	ECA_JUDGES,
	ECA_REMARKS,
	ECA_WAITS,
	ecaFindings,
	ecaText,
} from "../scripts/rebuild/lib/guest-sessions-eca";
import {
	EPV_FILE,
	EPV_JUDGES,
	epvFindings,
	epvText,
} from "../scripts/rebuild/lib/guest-sessions-epv";
import {
	type EssJudge,
	essJudgment,
	judgedInputs,
	type ScfRow,
} from "../scripts/rebuild/lib/guest-sessions-ess";
import {
	judge,
	type SessionCaseRecord,
} from "../scripts/rebuild/lib/guest-sessions-judge";
import { cliOf } from "../scripts/rebuild/lib/guest-sessions-parse";
import {
	AWAITING,
	CLI_FACTS,
	CLI_JOINT_ROWS,
	CLI_PRIVACY_ROWS,
	CLI_WRAPPERS,
	CODED,
	CONTROL_FAILS,
	FAMILY_FACTS,
	SESSION_RUNS,
	SESSIONS_DIR,
	type SessionPlan,
} from "../scripts/rebuild/lib/guest-sessions-plan";
import { RUNTIME_CAPTURE_ROW_SETS } from "../scripts/rebuild/lib/runtime-capture-judges";
import { CliBundle } from "./fixtures/cli-bundle";
import { simulatedRecord } from "./fixtures/session-case-sim";
import { copyPins } from "./fixtures/signed-copy";

// The shell and CLI contracts of the installed candidate in the guest
// (`_docs/16-rebuild.md` → Session contracts and faults in the guest, the ECA
// rows of rebuild/rows/entry-shell-cli.jsonl): the bundle's own `bin/yen` and
// shell integration from a synthetic home, with stand-ins on PATH and no app
// running. Each fact is one ECA row, and its expected values come from that
// row's text or the reference test it cites.

// The local runs start zsh, bash, osascript and the CLI many times.
setDefaultTimeout(120_000);

const ROOT = join(import.meta.dir, "..");
const pins = copyPins(ROOT);
const RUN = "se-cli-contracts";
const CONTROL = "se-cli-contracts-control";
const BASELINE = readFileSync(
	join(ROOT, "scripts/lib/privileged-action-surface-baseline.txt"),
	"utf8",
);
const builtins = baselineBuiltins(BASELINE);
const COMMANDS = terminalCommands(
	readFileSync(join(ROOT, "_docs/12-commands.md"), "utf8"),
);
const planOf = (run: string) => SESSION_RUNS[run] as SessionPlan;
const good = (run = RUN) =>
	JSON.parse(canonicalJson(simulatedRecord(run, pins))) as SessionCaseRecord;
const must = <T>(value: T | null | undefined): T => {
	if (value === null || value === undefined) throw new Error("no value");
	return value;
};
const holds = (r: SessionCaseRecord, fact: string, run = RUN) =>
	judge(r, planOf(run)).find((f) => f.fact === fact)?.holds;
const rowsOf = (file: string) =>
	readFileSync(join(ROOT, "rebuild/rows", file), "utf8")
		.trim()
		.split("\n")
		.map((l) => JSON.parse(l) as Record<string, unknown>);
const ECA = rowsOf("entry-shell-cli.jsonl");
const expectOf = (fact: string, label: string) =>
	CLI_FACTS[fact]?.find((c) => c.label === label)?.expect;

type Change = (r: SessionCaseRecord) => void;

describe("the CLI contract runs", () => {
	test("run the candidate and a control of it, with no pane and no relaunch", () => {
		expect(planOf(RUN)).toMatchObject({
			family: "cli",
			start: "candidate",
			control: false,
		});
		expect(planOf(CONTROL)).toMatchObject({
			family: "cli",
			start: "candidate",
			control: true,
		});
		for (const run of [RUN, CONTROL]) {
			expect(planOf(run).panes).toEqual([]);
			expect(planOf(run).relaunches).toEqual([]);
			expect(planOf(run).faults).toEqual([]);
		}
	});

	test("have their committed records and no longer await one", () => {
		for (const run of [RUN, CONTROL]) {
			expect([
				run,
				existsSync(join(ROOT, SESSIONS_DIR, `${run}.json`)),
			]).toEqual([run, true]);
			expect(Object.keys(AWAITING)).not.toContain(run);
		}
	});

	// A row passes only when its fact holds and its records stand, and is
	// pending otherwise; the status each committed row must have comes from the
	// committed records, not from a fixed list.
	test("judge one fact per automated ECA row, or per EPV row for a privacy fact or a fact shared with another run", () => {
		expect([...FAMILY_FACTS.cli].sort()).toEqual(Object.keys(CLI_FACTS).sort());
		const rows = [...ECA, ...rowsOf("entry-privacy.jsonl")];
		const { scf, notStanding } = judgedInputs(ROOT);
		const factHolds = (run: string, fact: string) => {
			const mine = scf.filter((r) => r.run === run && r.fact === fact);
			return mine.length > 0 && mine.every((r) => r.result === "holds");
		};
		const cliHalf = (fact: string) =>
			factHolds(RUN, fact) &&
			!notStanding.has(RUN) &&
			!notStanding.has(CONTROL);
		// The shared row also needs the session-directory run's half: its fact,
		// both of its records standing, and the same candidate as the CLI record.
		const json = (path: string) =>
			JSON.parse(readFileSync(join(ROOT, path), "utf8")) as {
				source?: { commit: string };
				apps?: { candidate?: { commit?: string } };
			};
		const commit = String(
			json("rebuild/build/candidate/signed.json").source?.commit,
		).slice(0, 7);
		const cliCommit = String(
			json(`${SESSIONS_DIR}/${RUN}.json`).apps?.candidate?.commit,
		);
		const sd = readSessionDirRecords(ROOT);
		const sdOf = (run: string) => sd.find((r) => r.id === run);
		const sdHalf = () => {
			const candidate = sdOf("sd-candidate");
			const control = sdOf("sd-control");
			return (
				candidate !== undefined &&
				control !== undefined &&
				judgeSessionDir(candidate).some(
					(f) => f.fact === "app-modes" && f.holds,
				) &&
				sessionDirFindings(candidate, commit).length === 0 &&
				sessionDirFindings(control, commit).length === 0 &&
				cliCommit.startsWith(candidate.copy.commit)
			);
		};
		const passing: string[] = [];
		// The records hold one fact of the removed browser, whose row is deleted.
		const rowless = "web-fail-closed";
		expect(rows.some((r) => r.id === `ECA-${rowless}`)).toBe(false);
		for (const fact of FAMILY_FACTS.cli.filter((f) => f !== rowless)) {
			const id =
				CLI_PRIVACY_ROWS[fact] ?? CLI_JOINT_ROWS[fact] ?? `ECA-${fact}`;
			const row = rows.find((r) => r.id === id);
			expect([fact, row?.check]).toEqual([fact, "automated"]);
			const pass =
				!(id in ECA_WAITS) &&
				cliHalf(fact) &&
				(!(fact in CLI_JOINT_ROWS) || sdHalf());
			if (pass) passing.push(id);
			expect([id, row?.status]).toEqual([id, pass ? "pass" : "pending"]);
		}
		// Once the CLI records stand, a row stays pending only for its own fact.
		if (!notStanding.has(RUN) && !notStanding.has(CONTROL))
			expect(passing.length).toBeGreaterThan(0);
	});

	test("take the wrapper names from the CLI universe, not from the CLI", () => {
		const universe = rowsOf("entry-cli.jsonl")
			.map((r) => String(r.id))
			.filter((id) => id.startsWith("ECL-init.wrapper."))
			.map((id) => id.replace("ECL-init.wrapper.", ""))
			.sort();
		expect([...CLI_WRAPPERS].sort() as string[]).toEqual(universe);
		expect(expectOf("init-zsh", "init-zsh.wrappers")).toBe(
			String(universe.length),
		);
	});

	test("quote each fixed text from its row's expected text", () => {
		const said = (fact: string) =>
			String(ECA.find((r) => r.id === `ECA-${fact}`)?.expected ?? "");
		const quoted: [string, string][] = [
			["init-fish", "Unknown shell: tcsh"],
			["init-fish", "Supported: zsh, bash, fish"],
			["wrapper-browse", CLI_TEXT.notFound],
			["unknown-command", CLI_TEXT.unknown[0]],
			["unknown-command", CLI_TEXT.unknown[1]],
			["config-guidance", CLI_TEXT.configUsage],
			["config-reset", CLI_TEXT.cancelled],
			["pane-cwd", CLI_TEXT.notDirectory],
			["pane-clear-and-usage", CLI_TEXT.paneUsage],
		];
		for (const [fact, text] of quoted)
			expect([fact, said(fact).includes(text)]).toEqual([fact, true]);
		expect(CLI_TEXT.tcsh).toBe(
			"Unknown shell: tcsh\nSupported: zsh, bash, fish\n",
		);
		expect(CLI_TEXT.fishLine).toBe(
			"fish_add_path /Applications/YEN.app/Contents/Resources/bin",
		);
	});

	test("take each exit status from the rows and the reference tests", () => {
		expect(expectOf("init-fish", "tcsh.exit")).toBe("1");
		expect(expectOf("wrapper-browse", "zsh-unset.exit")).toBe("127");
		expect(expectOf("wrapper-browse", "bash-unset.exit")).toBe("127");
		expect(expectOf("macos-floor", "floor.exit")).toBe("1");
		expect(expectOf("unknown-command", "unknown.exit")).toBe("1");
		expect(expectOf("config-guidance", "config.forms")).toBe("6");
		expect(expectOf("config-guidance", "config-bogus.exit")).toBe("1");
		expect(expectOf("config-reset", "reset-none.exit")).toBe("0");
		expect(expectOf("suggest-hidden-builtin", "suggest-sess.out")).toBe(
			"sessions",
		);
		expect(expectOf("suggest-hidden-builtin", "suggest-other.silent")).toBe(
			"4",
		);
		expect(expectOf("pane-cwd", "pane-missing.exit")).toBe("1");
		expect(expectOf("pane-clear-and-usage", "pane-mixed.exit")).toBe("2");
		expect(expectOf("pane-clear-and-usage", "pane-unknown.exit")).toBe("2");
		expect(expectOf("pane-clear-and-usage", "pane-help.exit")).toBe("0");
	});

	test("count the bios, lazygit and browse cases from the rows and test 258", () => {
		// 258: six config and structure forms; thirteen logo-source flags, each bare and with `=value`.
		expect(expectOf("bios-logo", "bios-layout.forms")).toBe("6");
		expect(expectOf("bios-logo-passthrough", "bios-pass.exact")).toBe("26");
		expect(expectOf("yengit-launch", "yengit-refused.exit")).toBe("1");
		expect(expectOf("yengit-launch", "yengit-fallback.exit")).toBe("0");
		// `yen browse`, `yen files` and `yen fm`.
		expect(expectOf("browse-without-integration", "browse.routes")).toBe("3");
		expect(CLI_TEXT.lazygitMissing).toBe("lazygit is not available.");
	});

	test("hold every fact on a record that keeps the contract", () => {
		expect(judge(good(), planOf(RUN)).filter((f) => !f.holds)).toEqual([]);
	});

	test("the control breaks every fact", () => {
		expect([...new Set(CONTROL_FAILS.cli.map(([, f]) => f))].sort()).toEqual(
			[...FAMILY_FACTS.cli].sort(),
		);
		expect(
			judge(good(CONTROL), planOf(CONTROL))
				.filter((f) => f.holds)
				.map((f) => f.fact),
		).toEqual([]);
	});
});

describe("each check of each CLI fact", () => {
	for (const [fact, checks] of Object.entries(CLI_FACTS))
		for (const { label } of checks) {
			test(`${fact} fails when ${label} gives another value`, () => {
				const r = good();
				expect(holds(r, fact)).toBe(true);
				must(r.cli).checks[label] = "other";
				expect(holds(r, fact)).toBe(false);
			});
			test(`${fact} fails when ${label} was never printed`, () => {
				const r = good();
				const c = must(r.cli);
				c.checks = Object.fromEntries(
					Object.entries(c.checks).filter(([k]) => k !== label),
				);
				expect(holds(r, fact)).toBe(false);
			});
		}

	test("no record of the CLI step fails every fact", () => {
		const r = good();
		r.cli = null;
		expect(
			judge(r, planOf(RUN))
				.filter((f) => f.holds)
				.map((f) => f.fact),
		).toEqual([]);
	});
});

describe("the check of the CLI contract runs", () => {
	const files = (run: string, change: Change): CaseFile[] =>
		Object.keys(SESSION_RUNS).map((name) => {
			const r = good(name);
			if (name === run) {
				change(r);
				r.facts = judge(r, planOf(run));
			}
			return { path: `${SESSIONS_DIR}/${name}.json`, text: canonicalJson(r) };
		});
	const findings = (run: string, change: Change) =>
		caseFindings(
			files(run, change),
			caseRows(files(run, change), []),
			pins,
			[],
			[],
			{},
		)
			.filter((f) => f.startsWith(`${SESSIONS_DIR}/${run}.json: `))
			.map((f) => f.replace(`${SESSIONS_DIR}/${run}.json: `, ""));

	test("needs a cause for a failing fact", () => {
		expect(
			findings(RUN, (r) => {
				must(r.cli).checks["unknown.exit"] = "0";
			}),
		).toEqual([
			expect.stringMatching(/^run\.cli\.unknown-command fails with no cause: /),
		]);
	});

	test("fails a control fact that holds", () => {
		expect(
			findings(CONTROL, (r) => {
				must(r.cli).checks = { ...must(good().cli).checks };
			}),
		).toEqual(
			expect.arrayContaining([
				"the control does not fail run init-zsh",
				"the control does not fail run pane-clear-and-usage",
			]),
		);
	});

	test("names the bundle in place", () => {
		expect(
			findings(RUN, (r) => {
				must(r.cli).installed_sha256 = "cd".repeat(32);
			}),
		).toContain(
			"the CLI step was taken with another bundle than the candidate",
		);
	});

	test("needs the CLI step the plan has", () => {
		expect(
			findings(RUN, (r) => {
				r.cli = null;
			}),
		).toContain("the CLI steps are not the plan's");
	});
});

describe("the CLI markers", () => {
	const kv = (lines: [string, string][]) =>
		new Map<string, string>([
			["installed_sha256", "ab".repeat(32)],
			["running_pid", "none"],
			...lines,
		]);

	test("keep each planned check's value", () => {
		const got = cliOf(
			kv([
				["c_unknown.exit", "1"],
				["c_suggest-sess.out", "sessions"],
			]),
		);
		expect(got.checks).toEqual({
			"unknown.exit": "1",
			"suggest-sess.out": "sessions",
		});
		expect(got.installed_sha256).toBe("ab".repeat(32));
		expect(got.running_pid).toBeNull();
	});

	test("keep no check the plan does not have, and no value that is not a word", () => {
		const got = cliOf(
			kv([
				["c_something.else", "0"],
				["c_suggest-sess.out", "/Users/dev/secret"],
				["unknown.exit", "1"],
			]),
		);
		expect(got.checks).toEqual({ "suggest-sess.out": "other" });
	});
});

describe("the CLI contract script", () => {
	test("reads the builtins line of the release surface baseline", () => {
		expect(builtins).toMatch(/^commands\+=\(help version init /);
		expect(builtins.endsWith(")")).toBe(true);
		expect(() => baselineBuiltins("nothing here\n")).toThrow();
	});

	test("parses as sh", () => {
		for (const control of [false, true]) {
			const r = spawnSync("/bin/sh", ["-n"], {
				input: cliContractsScript(control, builtins, COMMANDS),
				encoding: "utf8",
			});
			expect(r.stderr).toBe("");
			expect(r.status).toBe(0);
		}
	});

	test("runs the installed bundle's CLI and prints its marker", () => {
		const text = cliContractsScript(false, builtins, COMMANDS);
		expect(text).toContain(
			'Y="/Applications/YEN.app/Contents/Resources/bin/yen"',
		);
		expect(text).toContain("/usr/bin/defaults");
		expect(text).toContain("marker=se-cli-contracts");
	});

	test("uses no sudo, no system setting and no process name", () => {
		for (const control of [false, true])
			expect(cliContractsScript(control, builtins, COMMANDS)).not.toMatch(
				/sudo|systemsetup|launchctl|pkill|killall|pgrep -f|python/,
			);
	});

	test("refuses a baseline line that would break its quoting", () => {
		expect(() =>
			cliContractsScript(false, "commands+=(it's)", COMMANDS),
		).toThrow(/^unsafe /);
	});
});

describe("the CLI contract script against the checkout's CLI", () => {
	// The CLI in the app's folder shape, with stand-ins for the bundled
	// binaries and for `defaults`, so no run reads or writes this Mac's
	// preferences or reaches an app.
	const bundles: CliBundle[] = [];
	afterAll(() => {
		for (const b of bundles) b.remove();
	});
	const runBody = (control: boolean) => {
		const app = new CliBundle();
		bundles.push(app);
		app.script(join(app.resources, "bin/fastfetch"), 'echo "fastfetch 2.0"');
		app.script(join(app.resources, "bin/btop"), 'echo "btop 1.4"');
		// The browse launcher, with a stand-in for the file browser it starts.
		cpSync(
			join(ROOT, "yen-terminal/customizations/bin/browse"),
			join(app.resources, "bin/browse"),
		);
		app.script(join(app.resources, "bin/yazi"), "exit 0");
		// The bundled zmx the session commands look for; the directory-mode
		// checks run the digest-named stub each session record names.
		app.script(join(app.resources, "bin/zmx"), "exit 0");
		// The bundle names its executable, as the installed app does, so the
		// web commands look for that process; none runs.
		app.infoPlist({ CFBundleExecutable: "yen" });
		app.script(join(app.contents, "MacOS/yen"), "exit 0");
		mkdirSync(join(app.resources, "yazi-config"), { recursive: true });
		const shells = join(app.resources, "yen/shell-integration");
		mkdirSync(join(shells, "zsh"), { recursive: true });
		mkdirSync(join(shells, "bash"), { recursive: true });
		const overlay = join(ROOT, "yen-terminal/customizations/shell-integration");
		cpSync(
			join(overlay, "zsh/yen-integration.zsh"),
			join(shells, "zsh/yen-integration"),
		);
		cpSync(
			join(overlay, "bash/yen-integration.bash"),
			join(shells, "bash/yen.bash"),
		);
		const defaults = app.script(
			join(app.root, "stub-defaults"),
			[
				'f="$HOME/.defaults-stub"',
				'case "$1" in',
				'  write) printf "%s\\n" "$5" > "$f" ;;',
				'  read) cat "$f" 2> /dev/null || exit 1 ;;',
				'  delete) rm -f "$f" ;;',
				"esac",
			].join("\n"),
		);
		const body = cliContractsBody(
			control,
			builtins,
			{
				app: join(app.root, "YEN.app"),
				dir: join(app.root, "run"),
				defaults,
				// A name no app hears, so the sentinel reaches no app on this Mac.
				// A distributed notification reaches every process of the user, so
				// the name is this run's own: two checkouts running this file at
				// once each heard the other's sentinel and counted 2.
				web: `com.yenchat.yen.webCommand.desk-test-${process.pid}-${control ? "control" : "contract"}`,
			},
			COMMANDS,
		);
		const r = spawnSync("/bin/sh", ["-c", body], {
			encoding: "utf8",
			env: { NODE_ENV: "test", PATH: "/usr/bin:/bin:/usr/sbin:/sbin" },
			timeout: 100_000,
		});
		const record = good(control ? CONTROL : RUN);
		record.cli = {
			...cliOf(keyValues(r.stdout)),
			installed_sha256: must(record.cli).installed_sha256,
		};
		return { r, record };
	};

	test("holds every fact on the contract", () => {
		const { r, record } = runBody(false);
		expect(r.status).toBe(0);
		expect(
			judge(record, planOf(RUN))
				.filter((f) => !f.holds)
				.map((f) => `${f.fact}: ${f.observed}`),
		).toEqual([]);
	});

	test("fails every fact in the control", () => {
		const { r, record } = runBody(true);
		expect(r.status).toBe(0);
		expect(
			judge(record, planOf(CONTROL))
				.filter((f) => f.holds)
				.map((f) => `${f.fact}: ${f.observed}`),
		).toEqual([]);
	});
});

// Ruling Q6: the ECA rows the CLI contract run observes take their outcome
// from a judge table like the ESS one, written by the same writer; a failing
// fact keeps its row pending, because a fail goes to the lead first.

describe("the ECA judge table of the CLI contract runs", () => {
	const ECA_PATH = "rebuild/rows/entry-shell-cli.jsonl";
	type EcaRow = Record<string, unknown> & { id: string; notes?: string };
	const ecaRows = (): EcaRow[] =>
		readFileSync(join(ROOT, ECA_PATH), "utf8")
			.trim()
			.split("\n")
			.map((l) => JSON.parse(l) as EcaRow);
	const CAPTURED_ECA = Object.entries(RUNTIME_CAPTURE_ROW_SETS)
		.filter(([, set]) => set === "entry-shell-cli")
		.map(([id]) => id);
	const RUN = "se-cli-contracts";
	const CONTROL = "se-cli-contracts-control";
	const scf = (fact: string, over: Partial<ScfRow> = {}): ScfRow => ({
		run: RUN,
		session: "cli",
		stage: "run",
		fact,
		result: "holds",
		cause: "none",
		observed: "label yes",
		record: `${SESSIONS_DIR}/${RUN}.json`,
		...over,
	});
	const allHold = (): ScfRow[] => [
		...Object.keys(CLI_FACTS).map((f) => scf(f)),
		...Object.keys(CLI_FACTS).map((f) =>
			scf(f, {
				run: CONTROL,
				result: "fails",
				record: `${SESSIONS_DIR}/${CONTROL}.json`,
			}),
		),
	];

	test("names exactly the 25 rows of the CLI facts that are not privacy or shared facts, each by its fact and the control", () => {
		expect(ECA_FILE).toBe(ECA_PATH);
		expect(Object.keys(ECA_JUDGES).sort()).toEqual(
			Object.keys(CLI_FACTS)
				.filter((f) => !(f in CLI_PRIVACY_ROWS) && !(f in CLI_JOINT_ROWS))
				.map((f) => `ECA-${f}`)
				.sort(),
		);
		expect(Object.keys(ECA_JUDGES)).toHaveLength(25);
		expect(Object.keys(ECA_WAITS)).toEqual(["ECA-init-wrapper-set"]);
		for (const [id, j] of Object.entries(ECA_JUDGES)) {
			if (id in ECA_WAITS) {
				expect(j).toEqual({
					by: [],
					waits: {
						for: "the candidate build that carries 2.000",
						reason: expect.stringContaining("ide-removal"),
					},
				});
				continue;
			}
			expect(j.by).toEqual([
				{ run: RUN, facts: [id.replace(/^ECA-/, "")] },
				{ run: CONTROL, facts: [] },
			]);
			expect(j.waits).toBeUndefined();
		}
	});

	test("leaves the rows the runtime captures own alone", () => {
		expect(CAPTURED_ECA.length).toBeGreaterThan(0);
		for (const id of CAPTURED_ECA) expect(ECA_JUDGES[id]).toBeUndefined();
	});

	test("keeps each authored remark after the outcome", () => {
		expect(Object.keys(ECA_REMARKS).sort()).toEqual([
			"ECA-init-fish",
			"ECA-suggest-hidden-builtin",
			"ECA-suggest-list-baseline",
		]);
		for (const [id, remark] of Object.entries(ECA_REMARKS)) {
			expect(ECA_JUDGES[id]?.remark).toBe(remark);
			expect(
				ecaRows()
					.find((r) => r.id === id)
					?.notes?.endsWith(remark),
			).toBe(true);
		}
		expect(ECA_REMARKS["ECA-init-fish"]).toContain("Code supports fish");
	});

	test("passes a row when its fact holds and both records stand", () => {
		const text = readFileSync(join(ROOT, ECA_PATH), "utf8");
		const rows = ecaText(text, allHold(), new Map())
			.trim()
			.split("\n")
			.map((l) => JSON.parse(l) as EcaRow);
		const row = rows.find((r) => r.id === "ECA-config-reset");
		expect(row).toMatchObject({
			status: "pass",
			evidence: "executed",
			candidate_evidence: `${SESSIONS_DIR}/${RUN}.json, ${SESSIONS_DIR}/${CONTROL}.json`,
			notes: `Judged by ${RUN} (config-reset) and ${CONTROL} (the control stands).`,
		});
		expect(
			rows
				.find((r) => r.id === "ECA-init-fish")
				?.notes?.startsWith("Judged by"),
		).toBe(true);
	});

	test("keeps a row pending, never fail, when its fact fails", () => {
		const scfRows = allHold().map((r) =>
			r.run === RUN && r.fact === "macos-floor"
				? { ...r, result: "fails", observed: "macos-floor.exit 0" }
				: r,
		);
		const got = essJudgment(
			ECA_JUDGES["ECA-macos-floor"] as EssJudge,
			scfRows,
			new Map(),
		);
		expect(got.status).toBe("pending");
		expect(got.notes).toBe(
			`Pending: ${RUN} cli.run.macos-floor fails (macos-floor.exit 0); a fail goes to the lead before it reaches this row.`,
		);
	});

	test("keeps every row pending while the runs await their first record", () => {
		const got = essJudgment(
			ECA_JUDGES["ECA-pane-cwd"] as EssJudge,
			[],
			new Map([[RUN, `awaits its first record: ${CODED}`]]),
		);
		expect(got.status).toBe("pending");
		expect(got.notes).toContain(`${RUN} awaits its first record`);
	});

	test("changes only the 25 rows, and only their outcome fields", () => {
		const text = readFileSync(join(ROOT, ECA_PATH), "utf8");
		const before = new Map(ecaRows().map((r) => [r.id, r]));
		for (const line of ecaText(text, allHold(), new Map()).trim().split("\n")) {
			const row = JSON.parse(line) as EcaRow;
			const old = before.get(row.id) as EcaRow;
			const strip = (r: EcaRow) => {
				const {
					status: _s,
					evidence: _e,
					candidate_evidence: _c,
					notes: _n,
					...rest
				} = r;
				return rest;
			};
			expect(strip(row)).toEqual(strip(old));
			if (!ECA_JUDGES[row.id]) expect(row).toEqual(old);
		}
	});

	test("is what the table gives for the committed records", () => {
		expect(ecaFindings(ROOT)).toEqual([]);
	});

	test("is written by the session writer, and its check is in the receipt", () => {
		const src = readFileSync(
			join(ROOT, "scripts/rebuild/99-guest-sessions.ts"),
			"utf8",
		);
		expect(src).toContain("writeChecked(ECA_FILE, ecaFor(REPO_ROOT));");
		expect(src).toContain('eca=${eca.length === 0 ? "current" : "stale"}');
	});
});

// Ruling Q2: the wrapper rows state what the 1.313 integration does, which
// the candidate keeps: each wrapper passes its own name to the YEN CLI, the
// CLI routes the alias, and the in-app set adds yenide and yenwhy by name.
// The CLI contract run judges them with four more facts.

describe("the wrapper rows (ruling Q2)", () => {
	const ZSH = readFileSync(
		join(
			ROOT,
			"yen-terminal/customizations/shell-integration/zsh/yen-integration.zsh",
		),
		"utf8",
	);
	const BASH = readFileSync(
		join(
			ROOT,
			"yen-terminal/customizations/shell-integration/bash/yen-integration.bash",
		),
		"utf8",
	);
	const CLI = readFileSync(join(ROOT, "yen-cli/bin/yen"), "utf8");
	const row = (id: string) => {
		const r = ECA.find((x) => x.id === `ECA-${id}`);
		return `${r?.contract} ${r?.expected} ${r?.fixture}`;
	};
	const GROUPS = {
		"wrapper-btop": { target: "btop", names: ["btop", "monitor", "resources"] },
		"wrapper-fastfetch": {
			target: "fastfetch",
			names: ["fastfetch", "fetch", "fast"],
		},
		"wrapper-yengit": {
			target: "lazygit",
			names: ["yengit", "lazygit", "gitlazy", "gityen"],
		},
	} as const;
	const NOT_FOUND =
		"YEN CLI not found (YEN_BIN_DIR/YEN_RESOURCES_DIR unavailable)";

	test("each wrapper passes its own name in both integrations, as the row says", () => {
		for (const [id, g] of Object.entries(GROUPS)) {
			const text = row(id);
			for (const name of g.names) {
				expect(ZSH).toContain(
					`${name}() { _yen_run_app_command ${name} "$@"; }`,
				);
				expect(BASH).toContain(
					`function ${name} { _yen_run_app_command ${name} "$@"; }`,
				);
				expect({ id, name, said: text.includes(`\`${name}\``) }).toEqual({
					id,
					name,
					said: true,
				});
			}
			expect(text).toContain("`yen <name> <args>`");
			expect(text).toContain(`\`<name>: ${NOT_FOUND}\``);
			expect(text).toContain(`bin/${g.target}`);
			expect(text).not.toMatch(/\$YEN_BIN_DIR\/yen (btop|fastfetch|yengit) </);
		}
		expect(ZSH).toContain(`"\${app_cmd}: ${NOT_FOUND}"`);
		expect(BASH).toContain(`"\${app_cmd}: ${NOT_FOUND}"`);
	});

	test("the CLI routes each alias, as the rows say", () => {
		expect(CLI).toContain(
			'monitor|resources)\n            # Alias: monitor/resources → btop\n            route_command "btop" "$@"',
		);
		expect(CLI).toContain(
			'fetch|fast)\n            # Alias: fetch/fast → fastfetch\n            route_command "fastfetch" "$@"',
		);
		expect(CLI).toContain(
			'gitlazy|gityen)\n            # Alias: gitlazy/gityen → yengit\n            route_command "yengit" "$@"',
		);
		expect(row("wrapper-btop")).toContain(
			"routes `monitor` and `resources` to `btop`",
		);
		expect(row("wrapper-fastfetch")).toContain(
			"routes `fetch` and `fast` to `fastfetch`",
		);
		expect(row("wrapper-yengit")).toContain(
			"routes `lazygit`, `gitlazy` and `gityen` to `yengit`",
		);
	});

	test("the wrapper set names the yenide and yenwhy stubs, and gives no count", () => {
		const text = row("init-wrapper-set");
		for (const name of [...CLI_WRAPPERS, "yenide", "yenwhy"])
			expect({ name, said: text.includes(name) }).toEqual({ name, said: true });
		expect(ZSH).toContain("yenide() { _yen_retired_command yenide; }");
		expect(ZSH).toContain("yenwhy() { _yen_retired_command yenwhy; }");
		expect(text).toContain(
			"the in-app integrations also define yenide and yenwhy as stubs that print the retired-command line and return 127",
		);
		expect(wrapperSet(true)).toContain("yenide retired-command");
		expect(wrapperSet(false)).not.toContain("yenide");
		expect(text).not.toMatch(/\b\d+ (app )?wrappers\b/);
		expect(text).not.toContain("equals the in-app wrapper list");
	});

	test("the CLI contract run judges the four rows", () => {
		expect(CLI_FACTS["wrapper-btop"]?.map((c) => c.label)).toEqual([
			"zsh-integration-btop.calls",
			"bash-integration-btop.calls",
			"zsh-init-btop.calls",
			"bash-init-btop.calls",
			"zsh-unset-btop.refused",
			"bash-unset-btop.refused",
			"monitor.exit",
			"monitor.bundled",
			"resources.exit",
			"resources.bundled",
		]);
		expect(CLI_FACTS["wrapper-fastfetch"]?.map((c) => c.label)).toEqual([
			"zsh-integration-fastfetch.calls",
			"bash-integration-fastfetch.calls",
			"zsh-init-fastfetch.calls",
			"bash-init-fastfetch.calls",
			"zsh-unset-fastfetch.refused",
			"bash-unset-fastfetch.refused",
			"fetch.exit",
			"fetch.bundled",
			"fast.exit",
			"fast.bundled",
		]);
		expect(CLI_FACTS["wrapper-yengit"]?.map((c) => c.label)).toEqual([
			"zsh-integration-yengit.calls",
			"bash-integration-yengit.calls",
			"zsh-init-yengit.calls",
			"bash-init-yengit.calls",
			"zsh-unset-yengit.refused",
			"bash-unset-yengit.refused",
			"lazygit-route.exit",
			"lazygit-route.bundled",
			"gitlazy-route.exit",
			"gitlazy-route.bundled",
			"gityen-route.exit",
			"gityen-route.bundled",
		]);
		expect(CLI_FACTS["init-wrapper-set"]).toEqual([
			{ label: "set.zsh-integration", expect: "yes" },
			{ label: "set.bash-integration", expect: "yes" },
			{ label: "set.zsh-init", expect: "yes" },
			{ label: "set.bash-init", expect: "yes" },
		]);
		expect(expectOf("wrapper-btop", "zsh-unset-btop.refused")).toBe("3");
		expect(expectOf("wrapper-yengit", "bash-unset-yengit.refused")).toBe("4");
		expect(expectOf("wrapper-btop", "monitor.bundled")).toBe("yes");
		expect(expectOf("wrapper-btop", "monitor.exit")).toBe("0");
	});
});

// The lead's item 1 after S9l: help-and-usage from the Terminal Commands table
// of the commands doc, usage-report with the synthetic report of tests/258,
// and web-fail-closed with a listener, all in the CLI contract run.

describe("the help, usage and web facts of the CLI run", () => {
	test("take the listing from the Terminal Commands table, aliases as primary (alias1, alias2)", () => {
		expect(COMMANDS).toEqual([
			"help (commands)",
			"version",
			"init",
			"pane",
			"usage",
			"sessions",
			"browse",
			"config (settings, prefs, preferences)",
			"config reset",
			"reload",
		]);
		// `y` is a shell function of YEN-launched shells, not a `yen` command.
		expect(COMMANDS).not.toContain("y");
		expect(() => terminalCommands("# no table\n")).toThrow(/Terminal Commands/);
		const script = cliContractsScript(false, builtins, COMMANDS);
		for (const c of COMMANDS) expect(script).toContain(`\n${c}\n`);
	});

	test("read the checks the rows and tests/258 state", () => {
		const labels = (f: string) =>
			CLI_FACTS[f]?.map((c) => `${c.label}=${c.expect}`);
		expect(labels("help-and-usage")).toEqual([
			"help-yen.exit=0",
			"help-help.exit=0",
			"help-long.exit=0",
			"help-short.exit=0",
			"help-commands.exit=0",
			"help.same=yes",
			"help.listed=yes",
		]);
		expect(labels("usage-report")).toEqual([
			"usage.exit=0",
			"usage.text=yes",
			"usage-json.exit=0",
			"usage-json.same=yes",
			"usage-here.exit=0",
			"usage-here.text=yes",
			"usage-missing.exit=1",
			"usage-missing.text=yes",
			"usage-bad.exit=2",
		]);
		expect(labels("web-fail-closed")).toEqual([
			"web-down.count=5",
			"web-script.exit=1",
			"web-bad.count=6",
			"web-help.exit=0",
			"web-help.text=yes",
			"web.posted=0",
			"web.sentinel=1",
		]);
		const script = cliContractsScript(false, builtins, COMMANDS);
		expect(script).toContain("Today: 5,001,234 tokens");
		expect(script).toContain("1,234 tokens today in ~/work");
		expect(script).toContain("Show Token Usage");
		expect(script).toContain("YEN.app is not running");
		expect(script).toContain("com.yenchat.yen.webCommand");
	});
});

// S9m (Phase 5 privacy and reliability): three privacy facts of the CLI run,
// judged into EPV rows by their own table. A fake ssh stands in for every
// connection, so no host key is touched, and nothing answers a real prompt.

describe("the privacy facts of the CLI run", () => {
	const EPV_PATH = "rebuild/rows/entry-privacy.jsonl";
	type EpvRow = Record<string, unknown> & { id: string; notes?: string };
	const epvRows = (): EpvRow[] =>
		readFileSync(join(ROOT, EPV_PATH), "utf8")
			.trim()
			.split("\n")
			.map((l) => JSON.parse(l) as EpvRow);

	test("map each privacy fact to its EPV row", () => {
		expect(CLI_PRIVACY_ROWS).toEqual({
			"privacy-ssh-options": "EPV-ssh-options-fixed",
			"privacy-remote-password": "EPV-remote-no-password",
			"privacy-listing-digest": "EPV-listing-helper-digest",
		});
		for (const f of Object.keys(CLI_PRIVACY_ROWS))
			expect(CLI_FACTS[f]).toBeDefined();
	});

	test("read the checks the rows and tests/172, 173 and 176 state", () => {
		const labels = (f: string) =>
			CLI_FACTS[f]?.map((c) => `${c.label}=${c.expect}`);
		expect(labels("privacy-ssh-options")).toEqual([
			"ssh-list.exit=0",
			"ssh-list.options=yes",
			"ssh-list.stdin=empty",
			"ssh-attach.exit=0",
			"ssh-attach.options=yes",
			"ssh-attach.stdin=yes",
		]);
		expect(labels("privacy-remote-password")).toEqual([
			"pw-list.exit=16",
			"pw-list.prompted=no",
			"pw-list.read=none",
			"pw-attach.exit=16",
			"pw-attach.prompted=yes",
			"pw-attach.read=yes",
			"pw.stored=no",
		]);
		expect(labels("privacy-listing-digest")).toEqual([
			"digest.exit=2",
			"digest.listed=MissingBuild",
			"digest.ran=no",
		]);
	});

	test("send every --host call to the fake ssh and never relax a host key", () => {
		for (const control of [false, true]) {
			const script = cliContractsScript(control, builtins, COMMANDS);
			const hostLines = script.split("\n").filter((l) => l.includes("--host"));
			expect(hostLines.length).toBeGreaterThan(0);
			for (const l of hostLines)
				expect(l).toMatch(/^SB="\$W\/ssh-[a-z]+\/ssh" cli /);
			expect(script).not.toContain("StrictHostKeyChecking=no");
			expect(script).not.toContain("tccutil");
		}
	});

	test("name exactly the three EPV rows, each by its fact and the control", () => {
		expect(EPV_FILE).toBe(EPV_PATH);
		expect(Object.keys(EPV_JUDGES).sort()).toEqual(
			Object.values(CLI_PRIVACY_ROWS).sort(),
		);
		for (const [fact, id] of Object.entries(CLI_PRIVACY_ROWS))
			expect(EPV_JUDGES[id]?.by).toEqual([
				{ run: "se-cli-contracts", facts: [fact] },
				{ run: "se-cli-contracts-control", facts: [] },
			]);
	});

	test("change only the three rows, and only their outcome fields", () => {
		const text = readFileSync(join(ROOT, EPV_PATH), "utf8");
		const before = new Map(epvRows().map((r) => [r.id, r]));
		const hold = Object.keys(CLI_PRIVACY_ROWS).flatMap((fact) =>
			[false, true].map((control) => ({
				run: control ? "se-cli-contracts-control" : "se-cli-contracts",
				session: "cli",
				stage: "run",
				fact,
				result: control ? "fails" : "holds",
				cause: "none",
				observed: "label yes",
				record: `${SESSIONS_DIR}/${control ? "se-cli-contracts-control" : "se-cli-contracts"}.json`,
			})),
		) as ScfRow[];
		const out = epvText(text, hold, new Map()).trim().split("\n");
		expect(out).toHaveLength(before.size);
		for (const line of out) {
			const row = JSON.parse(line) as EpvRow;
			const old = before.get(row.id) as EpvRow;
			const strip = (r: EpvRow) => {
				const {
					status: _s,
					evidence: _e,
					candidate_evidence: _c,
					notes: _n,
					...rest
				} = r;
				return rest;
			};
			expect(strip(row)).toEqual(strip(old));
			if (!EPV_JUDGES[row.id]) expect(row).toEqual(old);
			else expect(row.status).toBe("pass");
		}
	});

	test("is what the table gives for the committed records", () => {
		expect(epvFindings(ROOT)).toEqual([]);
	});

	test("is written by the session writer, and its check is in the receipt", () => {
		const src = readFileSync(
			join(ROOT, "scripts/rebuild/99-guest-sessions.ts"),
			"utf8",
		);
		expect(src).toContain("writeChecked(EPV_FILE, epvFor(REPO_ROOT));");
		expect(src).toContain('epv=${epv.length === 0 ? "current" : "stale"}');
	});
});
