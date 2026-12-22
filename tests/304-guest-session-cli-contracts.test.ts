import { afterAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { cpSync, mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { canonicalJson } from "../scripts/lib/rebuild-data";
import { keyValues } from "../scripts/rebuild/lib/guest-remote";
import {
	type CaseFile,
	caseFindings,
	caseRows,
} from "../scripts/rebuild/lib/guest-sessions-check";
import {
	baselineBuiltins,
	cliContractsBody,
	cliContractsScript,
	terminalCommands,
} from "../scripts/rebuild/lib/guest-sessions-cli";
import {
	ECA_FILE,
	ECA_JUDGES,
	ecaFindings,
	ecaText,
} from "../scripts/rebuild/lib/guest-sessions-eca";
import {
	EPV_FILE,
	EPV_JUDGES,
	epvFindings,
	epvText,
} from "../scripts/rebuild/lib/guest-sessions-epv";
import type { ScfRow } from "../scripts/rebuild/lib/guest-sessions-ess";
import {
	judge,
	type SessionCaseRecord,
} from "../scripts/rebuild/lib/guest-sessions-judge";
import { cliOf } from "../scripts/rebuild/lib/guest-sessions-parse";
import {
	CLI_FACTS,
	CLI_PRIVACY_ROWS,
	SESSION_RUNS,
	SESSIONS_DIR,
	type SessionPlan,
} from "../scripts/rebuild/lib/guest-sessions-plan";
import { RUNTIME_CAPTURE_ROW_SETS } from "../scripts/rebuild/lib/runtime-capture-judges";
import { CliBundle } from "./fixtures/cli-bundle";
import { installShellIntegration } from "./fixtures/engine-shell";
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
const _ECA = rowsOf("entry-shell-cli.jsonl");
const _expectOf = (fact: string, label: string) =>
	CLI_FACTS[fact]?.find((c) => c.label === label)?.expect;

type Change = (r: SessionCaseRecord) => void;

describe("each check of each CLI fact", () => {
	test("fails its fact when it gives another value or was never printed", () => {
		const missed: string[] = [];
		for (const [fact, checks] of Object.entries(CLI_FACTS)) {
			expect([fact, holds(good(), fact)]).toEqual([fact, true]);
			for (const { label } of checks) {
				const [wrong, absent] = [good(), good()];
				must(wrong.cli).checks[label] = "other";
				delete must(absent.cli).checks[label];
				if (holds(wrong, fact) || holds(absent, fact))
					missed.push(`${fact}: ${label}`);
			}
		}
		expect(missed).toEqual([]);
	});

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
		// The browse launcher, with a stand-in for the file browser it starts.
		cpSync(
			join(ROOT, "yen-terminal/customizations/bin/browse"),
			join(app.resources, "bin/browse"),
		);
		app.script(join(app.resources, "bin/yazi"), "exit 0");
		// The bundled zmx the session commands look for; the directory-mode
		// checks run the digest-named stub each session record names.
		app.script(join(app.resources, "bin/zmx"), "exit 0");
		mkdirSync(join(app.resources, "yazi-config"), { recursive: true });
		installShellIntegration(join(app.resources, "yen/shell-integration"));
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

// The rows of the shell and CLI and of privacy that the CLI contract run
// judges take their outcome from their own tables, by the writer of
// tests/293; a failing fact keeps its row pending.

describe("the rows the CLI contract runs judge", () => {
	const tables = [
		{ file: ECA_FILE, judges: ECA_JUDGES, write: ecaText },
		{ file: EPV_FILE, judges: EPV_JUDGES, write: epvText },
	];
	const allHold = Object.keys(CLI_FACTS).flatMap((fact) =>
		[RUN, CONTROL].map(
			(run): ScfRow => ({
				run,
				session: "cli",
				stage: "run",
				fact,
				result: run === RUN ? "holds" : "fails",
				cause: "none",
				observed: "label yes",
				record: `${SESSIONS_DIR}/${run}.json`,
			}),
		),
	);

	test("pass when each fact holds and both records stand, and the other rows stay", () => {
		for (const { file, judges, write } of tables) {
			const text = readFileSync(join(ROOT, file), "utf8");
			const old = text.trim().split("\n");
			const now = write(text, allHold, new Map()).trim().split("\n");
			expect(now).toHaveLength(old.length);
			let judged = 0;
			for (const [i, line] of now.entries()) {
				const row = JSON.parse(line) as { id: string; status: string };
				if (!judges[row.id]) expect(line).toBe(must(old[i]));
				else expect([row.id, row.status]).toEqual([row.id, "pass"]);
				if (judges[row.id]) judged++;
			}
			expect(judged).toBe(Object.keys(judges).length);
		}
	});

	test("leave the rows the runtime captures own alone", () => {
		const captured = Object.entries(RUNTIME_CAPTURE_ROW_SETS)
			.filter(([, set]) => set === "entry-shell-cli")
			.map(([id]) => id);
		expect(captured.length).toBeGreaterThan(0);
		for (const id of captured) expect(ECA_JUDGES[id]).toBeUndefined();
	});

	test("are what the tables give for the committed records", () => {
		expect([ecaFindings(ROOT), epvFindings(ROOT)]).toEqual([[], []]);
	});
});

describe("the help and usage facts of the CLI run", () => {
	test("take the listing from the Terminal Commands table, aliases as primary (alias1, alias2)", () => {
		const doc = [
			"",
			"## Terminal Commands",
			"",
			"| Command | Description | Public |",
			"|---------|-------------|--------|",
			"| `help` (`commands`) | Listing | Yes |",
			"| `y` | Browser; only in YEN-launched shells | Yes |",
			"| `config` (`settings`, `prefs`), `config reset` | Config | Yes |",
			"| `suggest` | Hidden | No |",
			"",
			"## Next",
		].join("\n");
		expect(terminalCommands(doc)).toEqual([
			"help (commands)",
			"config (settings, prefs)",
			"config reset",
		]);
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
		expect(() => terminalCommands("# no table\n")).toThrow(/Terminal Commands/);
	});
});

// A fake ssh stands in for every connection, so no host key is touched and
// nothing answers a real prompt.

describe("the privacy facts of the CLI run", () => {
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
});
