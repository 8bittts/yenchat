import { describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import {
	existsSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	realpathSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import {
	PANE_EPV_JUDGES,
	PANE_JUDGES,
	paneEpvFindingsOf,
	paneEpvText,
	paneFindingsOf,
	paneRowsText,
} from "../scripts/rebuild/104-guest-pane-contracts";
import {
	checksOf,
	configLines,
	endScript,
	exitLeftScript,
	filesOf,
	HOOK_DIRS,
	judgePane,
	LAUNCHES,
	OSC52_DATA_PL,
	OSC52_PL,
	PANE_FACTS,
	PANE_OTHER_ROWS,
	type PaneRecord,
	PC_DIR,
	PC_RECORDS,
	PC_RUNS,
	paneFindings,
	paneLines,
	paneSteps,
	SESSIONS_KEY,
	toolsScript,
	ZSHRC,
} from "../scripts/rebuild/lib/guest-pane-contracts";
import { ECA_JUDGES } from "../scripts/rebuild/lib/guest-sessions-eca";
import { RUNTIME_CAPTURE_ROW_SETS } from "../scripts/rebuild/lib/runtime-capture-judges";

// The pane contracts of the candidate in a guest clone (ruling Q5): the 9 ECA
// rows that need a pane of a running app, and the pane halves of the version
// row (ruling Q3) and the pane-hook row (ruling Q4). Coded and tested here; no
// run has a record yet.

const ROOT = join(import.meta.dir, "..");
const ECA_PATH = "rebuild/rows/entry-shell-cli.jsonl";
type Row = Record<string, unknown> & { id: string };
const ecaRows = (): Row[] =>
	readFileSync(join(ROOT, ECA_PATH), "utf8")
		.trim()
		.split("\n")
		.map((l) => JSON.parse(l) as Row);
const rowOf = (id: string) => {
	const r = ecaRows().find((x) => x.id === id);
	if (!r) throw new Error(`no row ${id}`);
	return r;
};
const PANE_ROWS = [
	"feature-ssh-env",
	"feature-ssh-terminfo",
	"ide-auto-context",
	"ide-auto-history-env",
	"ide-cleanup-on-exit",
	"resources-dir-only",
	"retired-commands",
	"wrapper-bios",
	"yenide-yenwhy",
	"version",
	"pane-hook",
	"resources-missing",
];
const COMMIT = "abc1234";
const record = (id: string, checks: Record<string, string>): PaneRecord => ({
	id,
	control: PC_RUNS[id]?.control ?? false,
	copy: { commit: COMMIT, version: "2.000", exe_sha256: "0".repeat(64) },
	checks,
	steps: Object.fromEntries(
		LAUNCHES.map((_, i) => [`pc-end-${i + 1}`, { [`ended_${i + 1}`]: "yes" }]),
	),
});
const goodChecks = (): Record<string, string> =>
	Object.fromEntries(
		Object.values(PANE_FACTS).flatMap((cs) =>
			cs.map((c) => [
				c.label,
				typeof c.expect === "string" ? c.expect : (c.expect[0] as string),
			]),
		),
	);

describe("the version row (ruling Q3)", () => {
	test("states the bundle's version from its Info.plist, not a literal release", () => {
		const r = rowOf("ECA-version");
		const text = `${r.contract} ${r.expected} ${r.fixture}`;
		expect(String(r.contract)).toContain(
			"print `yen` and the bundle's version",
		);
		expect(text).toContain("CFBundleShortVersionString");
		expect(text).toContain("Info.plist");
		expect(text).not.toContain("1.313");
		expect(text).toContain("YEN_VERSION and TERM_PROGRAM_VERSION");
	});

	test("reads the version from the copy's Info.plist in the pane", () => {
		const main = paneLines("main", false).join("\n");
		expect(main).toContain('/Contents/Info" CFBundleShortVersionString)');
		expect(main).not.toContain("1.313");
	});
});

describe("the pane-hook row (ruling Q4)", () => {
	test("states the shell's own directory and the two forms the judge accepts", () => {
		const r = rowOf("ECA-pane-hook");
		const text = `${r.contract} ${r.expected} ${r.fixture}`;
		expect(text).toContain("as the shell reports it");
		expect(text).toContain("`/tmp`");
		expect(text).toContain("`/private/tmp`");
		expect(text).toContain("nothing else");
		expect(text).toContain("hook payload has no absolute new_cwd");
		expect(text).toContain("hook payload on stdin is not JSON");
	});

	test("accepts the given path or its resolved form, nothing else", () => {
		expect([...HOOK_DIRS]).toEqual(["/tmp", "/private/tmp"]);
		const hookHolds = (dir: string) => {
			const c = goodChecks();
			c["hook.directory"] = dir;
			return judgePane(record("pc-candidate", c)).find(
				(f) => f.fact === "pane-hook",
			)?.holds;
		};
		expect(hookHolds("/tmp")).toBe(true);
		expect(hookHolds("/private/tmp")).toBe(true);
		for (const d of ["/private/tmp/x", "/var", "tmp", "", "/tmp/"])
			expect({ d, holds: hookHolds(d) }).toEqual({ d, holds: false });
	});

	test("builds the payload from the shell's own $PWD after cd /tmp", () => {
		const main = paneLines("main", false);
		const cd = main.indexOf("cd /tmp");
		expect(cd).toBeGreaterThan(-1);
		expect(main[cd + 1]).toContain(`printf '{"new_cwd":"%s"}' "$PWD"`);
	});
});

describe("the pane contract runs (ruling Q5)", () => {
	test("judge the 9 pane rows, the pane halves of version and pane-hook, and resources-missing", () => {
		expect(
			Object.keys(PANE_FACTS)
				.filter((f) => !(f in PANE_OTHER_ROWS))
				.sort(),
		).toEqual([...PANE_ROWS].sort());
		// A pane row passes only when both committed records stand and the
		// candidate's record holds the row's fact; otherwise it stays pending.
		const committed = (id: string) => {
			const path = join(ROOT, PC_RECORDS, `${id}.json`);
			return existsSync(path)
				? (JSON.parse(readFileSync(path, "utf8")) as PaneRecord)
				: null;
		};
		const signed = JSON.parse(
			readFileSync(join(ROOT, "rebuild/build/candidate/signed.json"), "utf8"),
		) as { source: { commit: string } };
		const commit = signed.source.commit.slice(0, 7);
		const candidate = committed("pc-candidate");
		const control = committed("pc-control");
		const stand =
			candidate !== null &&
			control !== null &&
			paneFindings(candidate, commit).length === 0 &&
			paneFindings(control, commit).length === 0;
		const held = new Set(
			candidate
				? judgePane(candidate)
						.filter((f) => f.holds)
						.map((f) => f.fact)
				: [],
		);
		for (const fact of PANE_ROWS)
			expect({ fact, status: rowOf(`ECA-${fact}`).status }).toEqual({
				fact,
				status: stand && held.has(fact) ? "pass" : "pending",
			});
	});

	test("run the candidate and a control of it", () => {
		expect(PC_RUNS).toEqual({
			"pc-candidate": { control: false },
			"pc-control": { control: true },
		});
	});

	test("keep persistent sessions off in every launch", () => {
		const steps = paneSteps("a".repeat(64), false);
		const launches = steps.filter((s) => s.name.startsWith("pc-launch-"));
		expect(launches).toHaveLength(LAUNCHES.length);
		for (const s of launches)
			expect(s.script).toContain(
				`defaults write com.yenchat.yenverify ${SESSIONS_KEY} -bool false`,
			);
	});

	test("hold every fact on a record that keeps the contract", () => {
		expect(
			judgePane(record("pc-candidate", goodChecks())).filter((f) => !f.holds),
		).toEqual([]);
		expect(paneFindings(record("pc-candidate", goodChecks()), COMMIT)).toEqual(
			[],
		);
	});

	for (const [fact, checks] of Object.entries(PANE_FACTS))
		for (const { label } of checks)
			test(`${fact} fails when ${label} gives another value or none`, () => {
				const c = goodChecks();
				c[label] = "other";
				expect(
					judgePane(record("pc-candidate", c)).find((f) => f.fact === fact)
						?.holds,
				).toBe(false);
				delete c[label];
				expect(
					judgePane(record("pc-candidate", c)).find((f) => f.fact === fact)
						?.holds,
				).toBe(false);
			});

	test("a control that holds a fact does not stand", () => {
		expect(paneFindings(record("pc-control", goodChecks()), COMMIT)).toContain(
			"pc-control: the control does not fail version",
		);
	});

	test("a copy of another commit, or a launch not ended by SIGTERM, does not stand", () => {
		const r = record("pc-candidate", goodChecks());
		r.copy.commit = "fffffff";
		r.steps["pc-end-2"] = { ended_2: "no" };
		expect(paneFindings(r, COMMIT)).toEqual([
			"pc-candidate: the copy carries commit fffffff, not abc1234",
			"pc-candidate: launch 2 did not end by SIGTERM",
		]);
	});

	test("every launch, the privacy launch too, must end by SIGTERM", () => {
		const r = record("pc-candidate", goodChecks());
		expect(paneFindings(r, COMMIT)).toEqual([]);
		delete r.steps[`pc-end-${LAUNCHES.length}`];
		expect(paneFindings(r, COMMIT)).toEqual([
			`pc-candidate: launch ${LAUNCHES.length} did not end by SIGTERM`,
		]);
	});

	test("keep only known labels, and read an unsafe value as other", () => {
		expect(
			checksOf({
				"p_hook.directory": "/private/tmp",
				"p_hook.surface": "same",
				"p_bios.calls": "yes; rm",
				p_unknown: "yes",
				version: "x",
			}),
		).toEqual({
			"hook.directory": "/private/tmp",
			"hook.surface": "same",
			"bios.calls": "other",
		});
	});
});

describe("the control of the pane runs", () => {
	test("changes one input of each fact", () => {
		const lines = (label: string, control: boolean) =>
			paneLines(label, control).join("\n");
		for (const label of LAUNCHES.flatMap((l) => l.panes)) {
			if (["sshenv", "sshti", "res", "alias"].includes(label)) continue;
			expect({
				label,
				differs: lines(label, true) !== lines(label, false),
			}).toEqual({
				label,
				differs: true,
			});
		}
		const env = (control: boolean) => filesOf(control)["$HOME/.zshenv"];
		expect(env(false)).toContain("alias '??'='print user-alias'");
		expect(env(true)).not.toContain("user-alias");
		const config = (control: boolean) =>
			paneSteps("a".repeat(64), control)
				.filter((s) => s.name.startsWith("pc-launch-"))
				.map((s) => s.script)
				.join("\n");
		expect(config(false)).toContain("shell-integration-features = ssh-env");
		expect(config(false)).toContain(
			"shell-integration-features = ssh-terminfo",
		);
		expect(config(true)).not.toContain("shell-integration-features");
		expect(config(false)).toContain(`'env = YEN_RESOURCES_DIR=${PC_DIR}/res'`);
		expect(config(true)).not.toContain("YEN_RESOURCES_DIR");
	});
});

describe("the pane run scripts", () => {
	const scratch = realpathSync(mkdtempSync(join(tmpdir(), "pc-")));
	const steps = [
		...paneSteps("a".repeat(64), false),
		...paneSteps("a".repeat(64), true),
	];

	test("each step ends with its marker and parses as sh", () => {
		for (const s of steps) {
			expect(s.script.trim().endsWith(`echo "marker=${s.name}"`)).toBe(true);
			const f = join(scratch, `${s.name}.sh`);
			writeFileSync(f, s.script);
			expect({
				step: s.name,
				rc: spawnSync("/bin/sh", ["-n", f]).status,
			}).toEqual({ step: s.name, rc: 0 });
		}
	});

	test("send no event, kill nothing by name and ask for nothing", () => {
		const all = steps.map((s) => s.script).join("\n");
		for (const bad of [
			/\bsudo\b/,
			/\bpkill\b/,
			/\bkillall\b/,
			/pgrep -f/,
			/python/,
			/System Events/,
			/tccutil/,
		])
			expect({ bad: String(bad), found: bad.test(all) }).toEqual({
				bad: String(bad),
				found: false,
			});
	});

	test("the shell files and every pane's lines parse as zsh", () => {
		for (const control of [false, true])
			for (const [path, text] of Object.entries(filesOf(control))) {
				if (!/\.(lines)$|zsh(rc|env)$/.test(path)) continue;
				const f = join(scratch, "z.zsh");
				writeFileSync(f, text);
				expect({ path, rc: spawnSync("/bin/zsh", ["-n", f]).status }).toEqual({
					path,
					rc: 0,
				});
			}
		expect(ZSHRC).toContain("zle -N zle-line-init _pc_feed");
	});

	test("the listener compiles as JavaScript for Automation", () => {
		const f = join(scratch, "listen.js");
		writeFileSync(
			f,
			filesOf(false)[
				Object.keys(filesOf(false)).find((k) =>
					k.endsWith("listen.js"),
				) as string
			] as string,
		);
		const r = spawnSync("/usr/bin/osacompile", [
			"-l",
			"JavaScript",
			"-o",
			join(scratch, "l.scpt"),
			f,
		]);
		expect(r.status).toBe(0);
	});
});

describe("the ECA rows of the pane runs", () => {
	test("name exactly the 12 rows, each by its fact and the control", () => {
		expect(Object.keys(PANE_JUDGES).sort()).toEqual(
			PANE_ROWS.map((f) => `ECA-${f}`).sort(),
		);
		for (const [id, j] of Object.entries(PANE_JUDGES))
			expect(j.by).toEqual([
				{ run: "pc-candidate", facts: [id.replace(/^ECA-/, "")] },
				{ run: "pc-control", facts: [] },
			]);
	});

	test("share no row with the CLI run's table or the runtime captures", () => {
		for (const id of Object.keys(PANE_JUDGES)) {
			expect(ECA_JUDGES[id]).toBeUndefined();
			expect(RUNTIME_CAPTURE_ROW_SETS[id]).toBeUndefined();
		}
	});

	test("change only the 12 rows, and only their outcome fields", () => {
		const text = readFileSync(join(ROOT, ECA_PATH), "utf8");
		const before = new Map(ecaRows().map((r) => [r.id, r]));
		for (const line of paneRowsText(text, []).trim().split("\n")) {
			const row = JSON.parse(line) as Row;
			const old = before.get(row.id) as Row;
			const strip = (r: Row) => {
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
			if (!PANE_JUDGES[row.id]) expect(row).toEqual(old);
		}
	});

	test("pass a row only when its fact holds and the control stands", () => {
		const good = record("pc-candidate", goodChecks());
		const control = record("pc-control", {});
		const text = readFileSync(join(ROOT, ECA_PATH), "utf8");
		const rows = paneRowsText(text, [good, control], COMMIT)
			.trim()
			.split("\n")
			.map((l) => JSON.parse(l) as Row);
		expect(rows.find((r) => r.id === "ECA-version")).toMatchObject({
			status: "pass",
			evidence: "executed",
		});
		const bad = record("pc-candidate", { ...goodChecks(), "version.cli": "2" });
		const pending = paneRowsText(text, [bad, control], COMMIT)
			.trim()
			.split("\n")
			.map((l) => JSON.parse(l) as Row)
			.find((r) => r.id === "ECA-version");
		expect(pending?.status).toBe("pending");
		expect(String(pending?.notes)).toContain("a fail goes to the lead");
	});

	test("are what the table gives for the committed records", () => {
		expect(paneFindingsOf(ROOT)).toEqual([]);
	});

	test("the new script has its row in the scripts index", () => {
		const index = readFileSync(
			join(ROOT, "scripts/00-scripts-readme.md"),
			"utf8",
		);
		expect(index).toContain(
			"| `rebuild/104-guest-pane-contracts.ts --run <pc-run>",
		);
		expect(index).toContain(
			"| `rebuild/104-guest-pane-contracts.ts [--check]`",
		);
	});
});

describe("the line feeder in an interactive zsh", () => {
	test("runs each line at its own prompt, in order, and the last line ends the shell", () => {
		const d = realpathSync(mkdtempSync(join(tmpdir(), "pc-feed-")));
		for (const sub of ["z", "job", "out", "work/demo"])
			mkdirSync(join(d, sub), { recursive: true });
		writeFileSync(join(d, "z/.zshrc"), `export PC="${d}"\n${ZSHRC}`);
		writeFileSync(
			join(d, "job/demo.lines"),
			[
				"cd /tmp",
				'print -r -- "p_one=$PWD" >> "$_pc_out.txt"',
				"false",
				"_pc_put two $?",
				"exit",
			].join("\n"),
		);
		// script(1) gives zsh a terminal; the loop keeps its input open until zsh has ended.
		const r = spawnSync(
			"/bin/sh",
			[
				"-c",
				`while [ ! -e "${d}/ended" ]; do sleep 0.2; done | { perl -e 'alarm 12; exec @ARGV' /usr/bin/script -q /dev/null /bin/zsh -i > /dev/null 2>&1; rc=$?; : > "${d}/ended"; exit $rc; }`,
			],
			{
				cwd: join(d, "work/demo"),
				env: {
					NODE_ENV: "test",
					HOME: d,
					ZDOTDIR: join(d, "z"),
					TERM: "xterm",
					PATH: "/usr/bin:/bin",
				},
				timeout: 15_000,
			},
		);
		expect(r.status).toBe(0);
		expect(readFileSync(join(d, "out/demo.txt"), "utf8")).toBe(
			"p_one=/tmp\np_two=1\n",
		);
		rmSync(d, { recursive: true, force: true });
	}, 20_000);
});

// The lead's item 1 after S9l: resources-missing runs in the pane run's clone,
// which never installs a YEN.app; the session runs install 1.313 at
// /Applications in their first step, so the CLI copied alone would find it.

describe("the resources-missing fact of the pane run", () => {
	test("reads the exit, the error, the three solutions and the empty Applications folders", () => {
		expect(PANE_FACTS["resources-missing"]).toEqual([
			{ label: "res-missing.no-app", expect: "yes" },
			{ label: "res-missing.exit", expect: "1" },
			{ label: "res-missing.text", expect: "yes" },
			{ label: "res-missing.solutions", expect: "3" },
		]);
	});

	test("runs the copied CLI alone before the first launch, and the control copies its lib too", () => {
		const names = (control: boolean) =>
			paneSteps("a".repeat(64), control).map((s) => s.name);
		const at = names(false).indexOf("pc-resources");
		expect(at).toBeGreaterThan(names(false).indexOf("pc-app"));
		expect(at).toBeLessThan(names(false).indexOf("pc-launch-1"));
		const script = (control: boolean) =>
			paneSteps("a".repeat(64), control).find((s) => s.name === "pc-resources")
				?.script ?? "";
		expect(script(false)).toContain("test ! -e /Applications/YEN.app");
		expect(script(false)).toContain("Error: Cannot locate YEN resources");
		expect(script(false)).toContain("env -i");
		expect(script(false)).not.toContain("YEN_LIB=");
		expect(script(false)).not.toContain('cp -R "$A/lib"');
		expect(script(true)).toContain('cp -R "$A/lib"');
	});
});

// S9m (Phase 5 privacy and reliability), the lead's rulings on P2 and OSC 52:
// a fourth launch with Show Token Usage on and synthetic records, judged into
// EPV-token-sources, and a pane that asks for the clipboard by OSC 52 with
// clipboard-read = deny. The allow control puts the run's own fixture on the
// guest's clipboard with pbcopy, so it proves a reply can be seen. The ask
// case opens a prompt and waits for a person, so nothing is coded for it.

describe("the token and clipboard facts of the pane run", () => {
	const stepOf = (name: string, control: boolean) =>
		paneSteps("a".repeat(64), control).find((x) => x.name === name)?.script ??
		"";

	test("map the token fact to its EPV row and keep the clipboard fact in the record only", () => {
		expect(PANE_OTHER_ROWS).toEqual({
			"token-sources": "EPV-token-sources",
			"clipboard-deny": null,
		});
		expect(PANE_FACTS["token-sources"]).toEqual([
			{ label: "token.report", expect: "yes" },
			{ label: "token.total", expect: "1234" },
			{ label: "token.dir-mode", expect: "700" },
			{ label: "token.file-mode", expect: "600" },
			{ label: "token.text", expect: "absent" },
			{ label: "token.remote", expect: "0" },
			{ label: "token.sampled", expect: "yes" },
		]);
		expect(PANE_FACTS["clipboard-deny"]).toEqual([
			{ label: "clip.ran", expect: "yes" },
			{ label: "clip.data", expect: "none" },
		]);
	});

	test("add a fourth launch with the clip pane, token usage on and the clipboard setting", () => {
		expect(LAUNCHES).toHaveLength(5);
		expect(LAUNCHES[3]?.panes).toEqual(["clip"]);
		const launch = (control: boolean) => stepOf("pc-launch-4", control);
		expect(launch(false)).toContain("'clipboard-read = deny'");
		expect(launch(true)).toContain("'clipboard-read = allow'");
		expect(launch(false)).toContain(
			"defaults write com.yenchat.yenverify com.yenchat.yen.showTokenUsage -bool true",
		);
		for (const n of [1, 2, 3, 5])
			expect(stepOf(`pc-launch-${n}`, false)).toContain(
				"defaults write com.yenchat.yenverify com.yenchat.yen.showTokenUsage -bool false",
			);
		expect(launch(false)).toContain('"$HOME/.claude/projects/-tmp-pv-token"');
		expect(launch(false)).toContain(`"cwd":"/tmp/pv-token"`);
		expect(launch(true)).toContain(`"cwd":"/tmp/pv-record-text-5c1a"`);
	});

	test("watch the token report between the clip pane and the end of the fourth launch", () => {
		const names = paneSteps("a".repeat(64), false).map((x) => x.name);
		const at = names.indexOf("pc-token");
		expect(at).toBe(names.indexOf("pc-panes-4") + 1);
		expect(names[at + 1]).toBe("pc-end-4");
		const script = stepOf("pc-token", false);
		expect(script).toContain('lsof -a -p "$pid" -i -n -P');
		expect(script).toContain("$HOME/.local/state/yen/token-usage.json");
		expect(script).toContain("pv-record-text-5c1a");
	});

	test("ask by OSC 52 in the clip pane; only the control puts a fixture on the clipboard", () => {
		const lines = (control: boolean) => paneLines("clip", control).join("\n");
		expect(lines(true)).toContain("printf 'pv-clip-fixture-3b9d' | pbcopy");
		expect(lines(false)).not.toContain("pbcopy");
		expect(lines(false)).not.toContain("pbpaste");
		expect(OSC52_PL).toContain("\\e]52;c;?\\a");
		expect(filesOf(false)["/Users/Shared/yen-run/pc/bin/osc52.pl"]).toBe(
			OSC52_PL,
		);
	});

	test("judge EPV-token-sources by its fact and the control, and change only that row", () => {
		expect(Object.keys(PANE_EPV_JUDGES)).toEqual(["EPV-token-sources"]);
		expect(PANE_EPV_JUDGES["EPV-token-sources"]?.by).toEqual([
			{ run: "pc-candidate", facts: ["token-sources"] },
			{ run: "pc-control", facts: [] },
		]);
		const path = "rebuild/rows/entry-privacy.jsonl";
		const text = readFileSync(join(ROOT, path), "utf8");
		const before = text.trim().split("\n");
		const after = paneEpvText(text, [], COMMIT).trim().split("\n");
		expect(after).toHaveLength(before.length);
		for (const [i, line] of after.entries()) {
			const row = JSON.parse(line) as Row;
			if (row.id !== "EPV-token-sources") expect(line).toBe(before[i] ?? "");
			else expect(row.status).toBe("pending");
		}
		expect(paneEpvFindingsOf(ROOT)).toEqual([]);
	});

	test("read an OSC 52 reply: no data, the fixture, or other data", () => {
		const dir = mkdtempSync(join(tmpdir(), "yen-osc52-"));
		try {
			const read = (reply: string) => {
				writeFileSync(join(dir, "reply"), reply);
				return spawnSync("perl", ["-e", OSC52_DATA_PL, join(dir, "reply")], {
					encoding: "utf8",
				}).stdout.trim();
			};
			const b64 = Buffer.from("pv-clip-fixture-3b9d").toString("base64");
			expect(read("")).toBe("none");
			expect(read("\u001b]52;c;\u0007")).toBe("none");
			expect(read(`\u001b]52;c;${b64}\u0007`)).toBe("fixture");
			expect(read(`\u001b]52;c;${b64}\u001b\\`)).toBe("fixture");
			expect(read("\u001b]52;c;b3RoZXI=\u0007")).toBe("other");
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	});
});

// The lead's four pane faults after the first pc-candidate and pc-control
// records: each is shown here on both sides without the app, with the
// checkout's CLI and shell integration in plain subprocesses.

/** The checkout's CLI folder; its version comes from public/stable/version.json. */
const CLI_BIN = join(ROOT, "yen-cli/bin");
const bundleVersion = () =>
	(
		JSON.parse(
			readFileSync(join(ROOT, "public/stable/version.json"), "utf8"),
		) as { version: string }
	).version;

describe("the version fact against the real CLI", () => {
	/** Run the main pane's version line in zsh with the given V and print its marker. */
	const versionCli = (v: string, control: boolean) => {
		const line = paneLines("main", control).find((l) =>
			l.includes("version.cli"),
		);
		if (!line) throw new Error("no version.cli line");
		const r = spawnSync(
			"/bin/zsh",
			["-f", "-c", `_pc_put() { print -r -- "p_$1=$2"; }; V=${v}; ${line}`],
			{
				encoding: "utf8",
				env: {
					NODE_ENV: "test",
					HOME: tmpdir(),
					PATH: "/usr/bin:/bin",
					YEN_BIN_DIR: CLI_BIN,
				},
				timeout: 30_000,
			},
		);
		return r.stdout.trim();
	};

	test("the CLI prints more than one line, and the first is yen <version>", () => {
		const r = spawnSync(join(CLI_BIN, "yen"), ["version"], {
			encoding: "utf8",
			timeout: 30_000,
		});
		expect(r.status).toBe(0);
		const lines = r.stdout.split("\n");
		expect(lines[0]).toBe(`yen ${bundleVersion()}`);
		expect(lines.length).toBeGreaterThan(2);
	});

	test("counts all three forms for the bundle's version and none for the control's", () => {
		expect(versionCli(bundleVersion(), false)).toBe("p_version.cli=3");
		const controlV = paneLines("main", true)[0];
		expect(controlV).toBe("V=0.0.0");
		expect(versionCli("0.0.0", true)).toBe("p_version.cli=0");
	});
});

const INTEGRATION_DIR = join(
	ROOT,
	"yen-terminal/customizations/shell-integration/zsh",
);

/**
 * A scratch run in place of the guest's: `pc` stands for the guest's `PC`
 * folder, `home` for its home, which is outside `pc` as in the guest (the CLI
 * does not search down from the home or a folder above it), and `zdot` holds
 * the bundled `.zshenv` beside the real integration, as the engine's ZDOTDIR does.
 */
interface LocalRun {
	pc: string;
	home: string;
	zdot: string;
	tmp: string;
}

function materialize(name: string, control: boolean): LocalRun {
	const base = realpathSync(mkdtempSync(join(tmpdir(), `pc-${name}-`)));
	const run: LocalRun = {
		pc: join(base, "pc"),
		home: join(base, "home"),
		zdot: join(base, "zdot"),
		tmp: join(base, "tmp"),
	};
	for (const dir of [run.home, run.zdot, run.tmp])
		mkdirSync(dir, { recursive: true });
	// The folders the tools step makes, read from its own mkdir line.
	const mk = toolsScript(control)
		.split("\n")
		.find((l) => l.startsWith("mkdir -p "));
	for (const m of (mk ?? "").matchAll(/"([^"]+)"/g))
		mkdirSync((m[1] as string).replace(PC_DIR, run.pc), { recursive: true });
	for (const l of LAUNCHES.flatMap((x) => x.panes))
		mkdirSync(join(run.pc, "work", l), { recursive: true });
	for (const [path, text] of Object.entries(filesOf(control))) {
		const to = path.replace("$HOME", run.home).replace(PC_DIR, run.pc);
		mkdirSync(dirname(to), { recursive: true });
		writeFileSync(to, text.replaceAll(PC_DIR, run.pc), {
			mode: /\/(stub|fake|pathres)\//.test(to) ? 0o755 : 0o644,
		});
	}
	writeFileSync(
		join(run.zdot, ".zshenv"),
		readFileSync(join(INTEGRATION_DIR, ".zshenv")),
	);
	writeFileSync(
		join(run.zdot, "yen-integration"),
		readFileSync(join(INTEGRATION_DIR, "yen-integration.zsh")),
	);
	return run;
}

const dropRun = (run: LocalRun) =>
	rmSync(dirname(run.pc), { recursive: true, force: true });

/**
 * Run a pane's lines, with any extra lines after them, in an interactive zsh
 * under script(1), started through the bundled `.zshenv`; resolves with the
 * exit status once the shell has ended. No app and no window is involved.
 */
async function paneShell(
	run: LocalRun,
	label: string,
	env: Record<string, string>,
	extra: string[] = [],
): Promise<number> {
	const job = join(run.pc, "job", `${label}.lines`);
	if (extra.length > 0)
		writeFileSync(job, `${readFileSync(job, "utf8")}\n${extra.join("\n")}`);
	const ended = join(run.pc, "out", `${label}.ended`);
	const p = Bun.spawn(
		[
			"/bin/sh",
			"-c",
			`while [ ! -e "${ended}" ]; do sleep 0.2; done | { perl -e 'alarm 50; exec @ARGV' /usr/bin/script -q /dev/null /bin/zsh -i > /dev/null 2>&1; rc=$?; : > "${ended}"; exit $rc; }`,
		],
		{
			cwd: join(run.pc, "work", label),
			env: {
				HOME: run.home,
				ZDOTDIR: run.zdot,
				TERM: "xterm",
				PATH: "/usr/bin:/bin:/usr/sbin:/sbin",
				TMPDIR: run.tmp,
				...env,
			},
			stdout: "ignore",
			stderr: "ignore",
		},
	);
	return await p.exited;
}

/** The pane markers a local pane wrote, as the collect step reads them. */
const outChecks = (run: LocalRun, label: string): Record<string, string> => {
	const f = join(run.pc, "out", `${label}.txt`);
	const kv = Object.fromEntries(
		(existsSync(f) ? readFileSync(f, "utf8") : "")
			.split("\n")
			.filter((l) => l.includes("="))
			.map((l) => [l.slice(0, l.indexOf("=")), l.slice(l.indexOf("=") + 1)]),
	);
	return checksOf(kv);
};
const factHolds = (checks: Record<string, string>, fact: string) =>
	judgePane(record("pc-candidate", checks)).find((f) => f.fact === fact)?.holds;

describe("the ide-auto-context fact against the real CLI and integration", () => {
	test("outside a project the root names the folder itself, as the row now states", () => {
		const r = rowOf("ECA-ide-auto-context");
		expect(String(r.expected)).not.toContain("cleared");
		expect(String(r.expected)).toContain(
			"in a folder with no project in or under it, it names that folder",
		);
		expect(toolsScript(false)).toContain(`"${PC_DIR}/none"`);
	});

	test("holds in the candidate's ide pane and fails in the control's", async () => {
		const run = async (control: boolean) => {
			const d = materialize(control ? "ide-control" : "ide", control);
			const rc = await paneShell(d, "ide", { YEN_BIN_DIR: CLI_BIN }, ["exit"]);
			const checks = outChecks(d, "ide");
			dropRun(d);
			return { rc, checks };
		};
		const [candidate, control] = await Promise.all([run(false), run(true)]);
		expect(candidate.rc).toBe(0);
		expect(candidate.checks).toEqual({
			"ide.inside": "yes",
			"ide.outside": "yes",
			"ide.on-detected": "yes",
			"ide.off-detects": "0",
		});
		expect(factHolds(candidate.checks, "ide-auto-context")).toBe(true);
		expect(control.rc).toBe(0);
		expect(control.checks["ide.outside"]).toBe("no");
		expect(factHolds(control.checks, "ide-auto-context")).toBe(false);
	}, 60_000);
});

/** A welcome script that only writes its mark, in a resources folder. */
function markWelcome(dir: string, run: LocalRun, mark: string): void {
	mkdirSync(join(dir, "shell-integration"), { recursive: true });
	writeFileSync(
		join(dir, "shell-integration/yen-welcome.sh"),
		`: > "${run.pc}/out/${mark}"\n`,
	);
}

/** The `env = NAME=value` entries of a launch's config, as the engine applies them after its own variables. */
const configEnv = (lines: string[], run: LocalRun): Record<string, string> =>
	Object.fromEntries(
		lines
			.map((l) => /^env = ([A-Z_]+)=(.*)$/.exec(l))
			.filter((m): m is RegExpExecArray => m !== null)
			.map((m) => [m[1], (m[2] as string).replaceAll(PC_DIR, run.pc)]),
	);

describe("the resources-dir-only fact against the bundled .zshenv", () => {
	const resLaunch = () =>
		LAUNCHES.findIndex((l) => l.panes.includes("res")) + 1;

	test("the res pane has a launch of its own, appended after the others", () => {
		expect(LAUNCHES.at(-1)?.panes).toEqual(["res"]);
		expect(LAUNCHES[0]?.panes).not.toContain("res");
		expect(LAUNCHES.findIndex((l) => l.privacy)).toBe(3);
		const env = (control: boolean) =>
			configLines(resLaunch(), control).filter((l) => l.startsWith("env = "));
		expect(env(false)).toEqual([
			`env = YEN_RESOURCES_DIR=${PC_DIR}/res`,
			`env = PATH=${PC_DIR}/pathres:/usr/bin:/bin:/usr/sbin:/sbin`,
		]);
		expect(env(true)).toEqual([
			`env = PATH=${PC_DIR}/pathres:/usr/bin:/bin:/usr/sbin:/sbin`,
		]);
		for (let n = 1; n < LAUNCHES.length; n++)
			expect(configLines(n, false).join("\n")).not.toContain("env = ");
		for (const control of [false, true])
			expect(filesOf(control)["$HOME/.zshenv"]).not.toContain(
				"YEN_RESOURCES_DIR",
			);
	});

	test("the synthetic copy runs only when YEN_RESOURCES_DIR is set before the shell starts", async () => {
		/** The engine sets the bundle's own folder; a config `env` entry, applied after it, wins. */
		const run = async (name: string, control: boolean, late: boolean) => {
			const d = materialize(name, control);
			const bundle = join(dirname(d.pc), "bundle/yen");
			markWelcome(bundle, d, "welcome-bundle");
			markWelcome(join(d.pc, "res"), d, "welcome-synthetic");
			const env = {
				YEN_RESOURCES_DIR: bundle,
				...(late ? {} : configEnv(configLines(resLaunch(), control), d)),
			};
			// The first record's way: no config entry, and the user's .zshenv sets both after the welcome has run.
			if (late)
				writeFileSync(
					join(d.home, ".zshenv"),
					`export PC="${d.pc}"\nexport YEN_RESOURCES_DIR="$PC/res"; export PATH="$PC/pathres:$PATH"\n`,
				);
			const rc = await paneShell(d, "res", env, ["exit"]);
			const out = {
				rc,
				checks: outChecks(d, "res"),
				bundleRan: existsSync(join(d.pc, "out/welcome-bundle")),
			};
			dropRun(d);
			return out;
		};
		const [candidate, control, late] = await Promise.all([
			run("res", false, false),
			run("res-control", true, false),
			run("res-late", false, true),
		]);
		expect(candidate).toEqual({
			rc: 0,
			checks: { "res.synthetic": "yes", "res.path-unused": "yes" },
			bundleRan: false,
		});
		expect(factHolds(candidate.checks, "resources-dir-only")).toBe(true);
		expect(control).toMatchObject({ rc: 0, bundleRan: true });
		expect(control.checks["res.synthetic"]).toBe("no");
		expect(factHolds(control.checks, "resources-dir-only")).toBe(false);
		expect(late).toMatchObject({ rc: 0, bundleRan: true });
		expect(late.checks["res.synthetic"]).toBe("no");
	}, 60_000);
});

/** The pids of the stand-in CLI's `ide detect` processes of one local run, from a ps snapshot. */
const stubDetects = (run: LocalRun): number[] =>
	spawnSync("/bin/ps", ["-A", "-o", "pid=,command="], { encoding: "utf8" })
		.stdout.split("\n")
		.filter((l) => l.includes(`${run.pc}/stub/yen ide detect`))
		.map((l) => Number.parseInt(l.trim(), 10));

describe("the ide-cleanup-on-exit fact against the real integration", () => {
	test("the exit hooks end a detect that still runs, and one is left when they are removed", async () => {
		const run = async (control: boolean) => {
			const d = materialize(control ? "exit-control" : "exit", control);
			try {
				const rc = await paneShell(d, "exit", { YEN_BIN_DIR: CLI_BIN });
				await Bun.sleep(1000);
				const left = stubDetects(d).length;
				// The end step's own count and cleanup, on the same processes.
				const script = join(d.pc, "out/exit-left.sh");
				writeFileSync(script, exitLeftScript(d.pc));
				const end = Object.fromEntries(
					spawnSync("/bin/sh", [script], { encoding: "utf8", timeout: 20_000 })
						.stdout.split("\n")
						.filter((l) => l.includes("="))
						.map((l) => l.split("=")),
				);
				return { rc, checks: outChecks(d, "exit"), left, end };
			} finally {
				for (const pid of stubDetects(d)) process.kill(pid, "SIGTERM");
				rmSync(join(d.pc, "out/exit-stub.log.block"), { force: true });
				dropRun(d);
			}
		};
		const [candidate, control] = await Promise.all([run(false), run(true)]);
		expect(candidate).toEqual({
			rc: 0,
			checks: { "exit.running": "yes" },
			left: 0,
			end: { "p_exit.left": "0", exit_left_after: "0" },
		});
		expect(control).toEqual({
			rc: 0,
			checks: { "exit.running": "yes" },
			left: 1,
			end: { "p_exit.left": "1", exit_left_after: "0" },
		});
	}, 60_000);

	test("the end step reads the new labels and ends what it counted by pid", () => {
		expect(PANE_FACTS["ide-cleanup-on-exit"]).toEqual([
			{ label: "exit.running", expect: "yes" },
			{ label: "exit.ended", expect: "yes" },
			{ label: "exit.left", expect: "0" },
		]);
		const end = endScript(1);
		expect(end).toContain(exitLeftScript(PC_DIR));
		expect(end).not.toContain("[/]bin/yen ide");
		expect(exitLeftScript(PC_DIR)).not.toContain("/stub/yen ide detect");
		for (const n of [2, 3, 4, 5])
			expect(endScript(n)).not.toContain("exit-left.pids");
	});

	test("only the exit pane writes the stub's block mark", () => {
		for (const control of [false, true])
			for (const label of LAUNCHES.flatMap((l) => l.panes)) {
				const lines = paneLines(label, control).join("\n");
				expect({ label, marks: lines.includes(".block") }).toEqual({
					label,
					marks: label === "exit",
				});
			}
		expect(paneLines("exit", false)[0]).toContain(
			': > "$PC/out/exit-stub.log.block"',
		);
		expect(paneLines("exit", false)[0]).toContain(
			'YEN_STUB_LOG="$PC/out/exit-stub.log"',
		);
	});
});
