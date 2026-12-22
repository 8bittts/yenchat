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
	PANE_FAMILY,
	PANE_JUDGES,
	paneEpvText,
	paneRowsText,
} from "../scripts/rebuild/104-guest-pane-contracts";
import {
	checksOf,
	configLines,
	filesOf,
	HOOK_DIRS,
	judgePane,
	LAUNCHES,
	OSC52_DATA_PL,
	PANE_FACTS,
	PANE_OTHER_ROWS,
	type PaneRecord,
	PC_DIR,
	PC_RUNS,
	paneFindings,
	paneLines,
	paneSteps,
	SESSIONS_KEY,
	toolsScript,
	ZSHRC,
} from "../scripts/rebuild/lib/guest-pane-contracts";
import { staleRows } from "../scripts/rebuild/lib/guest-run-family";
import { ECA_JUDGES } from "../scripts/rebuild/lib/guest-sessions-eca";
import { RUNTIME_CAPTURE_JUDGES } from "../scripts/rebuild/lib/runtime-capture-judges";
import { CliBundle } from "./fixtures/cli-bundle";
import { installShellIntegration } from "./fixtures/engine-shell";

// The pane contracts of the candidate in a guest clone (ruling Q5): the ECA
// rows that need a pane of a running app, and the pane halves of the version
// row (ruling Q3) and the pane-hook row (ruling Q4).

const ROOT = join(import.meta.dir, "..");
const ECA_PATH = "rebuild/rows/entry-shell-cli.jsonl";
type Row = Record<string, unknown> & { id: string };
const _ecaRows = (): Row[] =>
	readFileSync(join(ROOT, ECA_PATH), "utf8")
		.trim()
		.split("\n")
		.map((l) => JSON.parse(l) as Row);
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

const brokenChecks = (): Record<string, string> =>
	Object.fromEntries(
		Object.keys(goodChecks()).map((label) => [label, "broken"]),
	);

const factHolds = (checks: Record<string, string>, fact: string) =>
	judgePane(record("pc-candidate", checks)).find((f) => f.fact === fact)?.holds;

describe("the pane-hook row", () => {
	test("accepts the given path or its resolved form, nothing else", () => {
		expect([...HOOK_DIRS]).toEqual(["/tmp", "/private/tmp"]);
		const hookHolds = (dir: string) =>
			factHolds({ ...goodChecks(), "hook.directory": dir }, "pane-hook");
		expect(hookHolds("/tmp")).toBe(true);
		expect(hookHolds("/private/tmp")).toBe(true);
		for (const d of ["/private/tmp/x", "/var", "tmp", "", "/tmp/"])
			expect({ d, holds: hookHolds(d) }).toEqual({ d, holds: false });
	});
});

describe("the pane contract runs", () => {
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

	test("each fact fails when one of its checks gives another value or none", () => {
		const missed: string[] = [];
		for (const [fact, checks] of Object.entries(PANE_FACTS))
			for (const { label } of checks) {
				const c = goodChecks();
				c[label] = "other";
				const other = factHolds(c, fact);
				delete c[label];
				if (other !== false || factHolds(c, fact) !== false)
					missed.push(`${fact}: ${label}`);
			}
		expect(missed).toEqual([]);
	});

	test("a control that holds a fact does not stand", () => {
		expect(paneFindings(record("pc-control", goodChecks()), COMMIT)).toContain(
			"pc-control: the control does not fail version",
		);
	});

	test("a control fails a fact by the value it broke, not by a check that never ran", () => {
		const wrong = brokenChecks();
		expect(paneFindings(record("pc-control", wrong), COMMIT)).toEqual([]);
		const { "clip.data": _, ...rest } = wrong;
		expect(paneFindings(record("pc-control", rest), COMMIT)).toEqual([
			"pc-control: the control has no clip.data",
		]);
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
				"p_ti-miss.term": "yes; rm",
				p_unknown: "yes",
				version: "x",
			}),
		).toEqual({
			"hook.directory": "/private/tmp",
			"hook.surface": "same",
			"ti-miss.term": "other",
		});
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
	test("share no row with the CLI run's table or the runtime captures", () => {
		for (const id of Object.keys(PANE_JUDGES)) {
			expect(ECA_JUDGES[id]).toBeUndefined();
			expect(RUNTIME_CAPTURE_JUDGES[id]).toBeUndefined();
		}
	});

	test("pass a row only when its fact holds and the control stands", () => {
		const good = record("pc-candidate", goodChecks());
		const control = record("pc-control", brokenChecks());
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
		expect(staleRows(PANE_FAMILY, ROOT)).toEqual([]);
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

// S9m (Phase 5 privacy and reliability), the lead's rulings on P2 and OSC 52:
// a fourth launch with Show Token Usage on and synthetic records, judged into
// EPV-token-sources, and a pane that asks for the clipboard by OSC 52 with
// clipboard-read = deny. The allow control puts the run's own fixture on the
// guest's clipboard with pbcopy, so it proves a reply can be seen. The ask
// case opens a prompt and waits for a person, so nothing is coded for it.

describe("the token and clipboard facts of the pane run", () => {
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

	test("change only the token row", () => {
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

	test("counts all three forms for the bundle's version and none for the control's", () => {
		expect(versionCli(bundleVersion(), false)).toBe("p_version.cli=3");
		const controlV = paneLines("main", true)[0];
		expect(controlV).toBe("V=0.0.0");
		expect(versionCli("0.0.0", true)).toBe("p_version.cli=0");
	});
});

/**
 * A scratch run in place of the guest's: `pc` stands for the guest's `PC`
 * folder, `home` for its home, which is outside `pc` as in the guest (the CLI
 * does not search down from the home or a folder above it), and `zdot` is the
 * zsh folder of the shell integration the bundle ships, the engine's ZDOTDIR.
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
		zdot: join(base, "shells/zsh"),
		tmp: join(base, "tmp"),
	};
	for (const dir of [run.home, run.tmp]) mkdirSync(dir, { recursive: true });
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
			mode: /\/stub\//.test(to) ? 0o755 : 0o644,
		});
	}
	installShellIntegration(dirname(run.zdot));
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

/**
 * The app executable's `+ssh` action as `src/cli/ssh.zig` of the pinned engine
 * runs `ssh`: the options, the TERM, the install over a control master, the
 * cache line and the warning. It stands in for the app, which no test starts.
 */
const SSH_ACTION = `shift
env=yes terminfo=yes
while [[ "$1" == --* ]]; do
  case "$1" in
    --) shift; break ;;
    --forward-env=false) env=no ;;
    --terminfo=false) terminfo=no ;;
    *) exit 2 ;;
  esac
  shift
done
cache="$HOME/.local/state/yen/ssh_cache" term=xterm-256color dest=
if [[ $terminfo == yes ]]; then
  dest=$(ssh -G "$@" | awk '$1 == "user" { u = $2 } $1 == "hostname" { h = $2 } END { print u "@" h }')
  if grep -q "^$dest|" "$cache" 2> /dev/null; then term=xterm-yen; dest=
  elif echo terminfo | ssh -o ControlMaster=yes -o ControlPersist=no -o ControlPath=/x -o ClearAllForwardings=yes "$@" -T "sh -c tic"; then term=xterm-yen
  else echo "Warning: failed to install terminfo: InstallFailed" >&2; dest=; fi
fi
send=()
[[ $env == yes ]] && send=(-o SendEnv=COLORTERM -o SendEnv=TERM_PROGRAM -o SendEnv=TERM_PROGRAM_VERSION)
TERM=$term ssh "\${send[@]}" "$@" || exit
if [[ -n "$dest" ]]; then mkdir -p "\${cache%/*}"; echo "$dest|1|1" >> "$cache"; fi`;

describe("the ssh facts through the shipped shell integration and CLI", () => {
	const PANES = {
		sshenv: "feature-ssh-env",
		sshti: "feature-ssh-terminfo",
	} as const;
	const run = async (pane: keyof typeof PANES, control: boolean) => {
		const d = materialize(pane, control);
		const app = new CliBundle();
		app.infoPlist({ CFBundleExecutable: "yen" });
		app.script(join(app.contents, "MacOS/yen"), SSH_ACTION);
		const n = LAUNCHES.findIndex((l) => l.panes.includes(pane)) + 1;
		const features = configLines(n, control)
			.filter((l) => l.startsWith("shell-integration-features = "))
			.map((l) => l.split(" = ")[1]);
		const rc = await paneShell(
			d,
			pane,
			{
				TERM: "xterm-yen",
				YEN_BIN_DIR: join(app.resources, "bin"),
				YEN_RESOURCES_DIR: join(app.resources, "yen"),
				YEN_SHELL_FEATURES: ["path", "title", ...features].join(","),
			},
			["exit"],
		);
		const checks = outChecks(d, pane);
		dropRun(d);
		app.remove();
		return { rc, checks };
	};

	for (const [pane, fact] of Object.entries(PANES))
		test(`${fact} holds for the engine's options and fails with no ssh feature`, async () => {
			const [candidate, control] = await Promise.all([
				run(pane as keyof typeof PANES, false),
				run(pane as keyof typeof PANES, true),
			]);
			const wanted = Object.fromEntries(
				(PANE_FACTS[fact] ?? [])
					.filter((c) => !c.label.startsWith("main."))
					.map((c) => [c.label, c.expect as string]),
			);
			expect(candidate).toEqual({ rc: 0, checks: wanted });
			expect(control.rc).toBe(0);
			expect(
				factHolds({ ...control.checks, "main.ssh-function": "no" }, fact),
			).toBe(false);
		}, 60_000);
});
