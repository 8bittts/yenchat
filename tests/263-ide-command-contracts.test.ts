import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { type ChildProcess, spawn } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, realpathSync } from "node:fs";
import { join } from "node:path";
import { plain } from "./fixtures/cli-bundle";
import { IdeProject } from "./fixtures/ide-project";
import {
	createIdeTemp,
	IDE_CLI_SLOW_TEST_TIMEOUT_MS,
} from "./fixtures/ide-temp";

const { ideTemp } = createIdeTemp();

// `yen ide` commands by their contracts (_docs/12-commands.md, the EIF rows of
// rebuild/rows/entry-ide-flags.jsonl): the flags, aliases and words that no
// other test passes. Each test has a project, a home and a state folder of its own.

let p: IdeProject;
beforeEach(() => {
	p = new IdeProject(ideTemp("yen-ide-command-"));
	p.write({ "package.json": '{"name":"fixture"}\n' });
	p.commit();
});
afterEach(() => p.remove());

const out = (r: { stdout: string; stderr: string }) =>
	plain(`${r.stdout}${r.stderr}`);

describe("help, detect and explain", () => {
	test("help, --help and -h print one usage text that names every command", () => {
		const forms = ["help", "--help", "-h"].map((f) => p.ide([f]));
		expect(forms.map((r) => r.status)).toEqual([0, 0, 0]);
		expect(new Set(forms.map((r) => r.stdout)).size).toBe(1);
		const text = forms[0]?.stdout ?? "";
		for (const name of [
			"detect",
			"doctor",
			"env",
			"lsp",
			"share",
			"debug",
			"ports",
			"search",
			"gate",
			"workflow",
			"pr-review",
			"non-interference",
		])
			expect(text).toMatch(new RegExp(`^  ${name}\\b`, "m"));
		const ports = p.ide(["ports", "--help"]);
		expect(ports.status).toBe(0);
		for (const name of ["ps", "clean", "watch"])
			expect(out(ports)).toMatch(new RegExp(`^  ${name}\\b`, "m"));
	});

	test("detect --quiet and -q resolve the project and print nothing", () => {
		expect(p.ide(["detect"]).stdout).toContain(p.project);
		for (const flag of ["--quiet", "-q"]) {
			const r = p.ide(["detect", flag]);
			expect([flag, r.status, r.stdout, r.stderr]).toEqual([flag, 0, "", ""]);
		}
	});

	test("explain names the --status and the files that the captured --output names", () => {
		const log = join(p.root, "log.txt");
		p.write(
			{
				"log.txt":
					"x\nsrc/a.ts:12:3 bad\nsee https://a.example:80\nlib/b.py:7\n",
			},
			p.root,
		);
		for (const flag of ["--output", "--output-file"]) {
			const r = p.ide([
				"explain",
				"--status",
				"127",
				flag,
				log,
				"maek",
				"test",
			]);
			expect(r.status).toBe(0);
			expect(out(r)).toMatch(/Command: +maek test\n/);
			expect(out(r)).toMatch(/Exit status: +127\n/);
			expect(out(r)).toContain("Run: command -v maek");
			const refs = out(r)
				.split("Top file references:\n")[1]
				?.trim()
				.split(/\n */);
			expect(refs).toEqual(["- src/a.ts:12:3", "- lib/b.py:7"]);
		}
		const none = p.ide(["explain", "--status", "2", "make"]);
		expect(out(none)).not.toContain("Top file references");
	});
});

describe("history and replay", () => {
	test("replay last prints the newest entry, --exec runs one, and clear empties the project's list", () => {
		p.ide(["history", "add", "touch", "one.txt"]);
		p.ide(["history", "add", "touch", "two.txt"]);
		for (const which of ["last", "1"])
			expect(p.ide(["replay", which]).stdout).toBe("touch two.txt\n");
		expect(existsSync(join(p.project, "two.txt"))).toBe(false);
		expect(p.ide(["replay", "--exec", "2"]).status).toBe(0);
		expect(existsSync(join(p.project, "one.txt"))).toBe(true);
		expect(existsSync(join(p.project, "two.txt"))).toBe(false);
		expect(p.ide(["history", "add"]).status).toBe(1);
		const cleared = p.ide(["history", "clear"]);
		expect(out(cleared)).toContain(`Cleared history for ${p.project}`);
		expect(out(p.ide(["history"]))).toContain("No project history");
		expect(p.ide(["replay", "last"]).status).not.toBe(0);
	});
});

describe("--project and --path", () => {
	test(
		"act on the named project from another folder",
		() => {
			const other = join(p.root, "other");
			p.write(
				{
					"a.py": "def needle():\n    pass\n",
					"pyproject.toml": "[project]\nname='o'\n",
				},
				other,
			);
			p.commit(other);
			for (const args of [
				["ast", "status"],
				["benchmark", "status"],
				["debug", "status"],
				["lsp", "status"],
				["test", "status"],
				["search", "needle"],
			])
				for (const flag of ["--project", "--path"]) {
					const r = p.ide([...args, flag, other]);
					const label = [...args, flag].join(" ");
					expect([label, r.status]).toEqual([label, 0]);
					expect([label, out(r).includes(other)]).toEqual([label, true]);
					expect([label, out(r).includes(p.project)]).toEqual([label, false]);
				}
		},
		{ timeout: IDE_CLI_SLOW_TEST_TIMEOUT_MS },
	);
});

describe("env load", () => {
	const files = { ".env": "GOOD='a b'\nexport NEXT=2\nB C=3\nRUN=$(id)\n" };

	test("--force skips the trust check and --report lists each line it refused", () => {
		p.write(files);
		const refused = p.ide(["env", "load"]);
		expect(refused.status).toBe(1);
		expect(out(refused)).not.toContain("export");
		const report = join(p.root, "report.txt");
		const forced = p.ide(["env", "load", "--force", "--report", report]);
		expect(forced.status).toBe(0);
		expect(forced.stdout).toContain("export GOOD='a b'\n");
		expect(forced.stdout).toContain("export NEXT='2'\n");
		expect(forced.stdout).not.toContain("B C");
		const lines = readFileSync(report, "utf8").trim().split("\n");
		expect(lines.map((l) => l.split("\t").slice(1, 3))).toContainEqual([
			join(p.project, ".env"),
			"3",
		]);
		expect(p.ide(["env", "load", "--force", "--strict"]).status).toBe(1);
		expect(out(p.ide(["env", "status"]))).toMatch(/Trusted: +no/);
	});

	test("on a terminal o and once load one time, a and always trust, and another answer blocks", () => {
		p.write({ ".env": "GOOD=1\n" });
		const trusted = () => /Trusted: +yes/.test(out(p.ide(["env", "status"])));
		for (const answer of ["n", "", "maybe"]) {
			const r = p.ideOnTerminal(["env", "load"], answer);
			expect([answer, r.stdout.includes("export GOOD")]).toEqual([
				answer,
				false,
			]);
		}
		for (const answer of ["o", "once"]) {
			const r = p.ideOnTerminal(["env", "load"], answer);
			expect([answer, r.stdout.includes("export GOOD='1'")]).toEqual([
				answer,
				true,
			]);
			expect(trusted()).toBe(false);
		}
		for (const answer of ["a", "always"]) {
			const r = p.ideOnTerminal(["env", "load"], answer);
			expect([answer, r.stdout.includes("export GOOD='1'")]).toEqual([
				answer,
				true,
			]);
			expect(trusted()).toBe(true);
			p.ide(["env", "untrust"]);
		}
	});
});

describe("gate", () => {
	const LOW = "echo low";
	const MEDIUM = "git push origin main";
	const HIGH = "git reset --hard HEAD";
	const RISKS = {
		low: LOW,
		medium: MEDIUM,
		high: HIGH,
		critical: "mkfs /dev/none",
	};
	const asks = (args: string[], command: string) => {
		const r = p.ide([
			"gate",
			"--dry-run",
			...args,
			"--",
			...command.split(" "),
		]);
		expect([0, 1]).toContain(r.status as number);
		if (r.status === 1)
			expect(out(r)).toContain("Command denied by approval gate");
		return r.status === 1;
	};
	const asked = (args: string[] = []) =>
		Object.entries(RISKS)
			.filter(([, command]) => asks(args, command))
			.map(([risk]) => risk);

	const ALL = ["low", "medium", "high", "critical"];
	const MODES: [string[], string[]][] = [
		[["prompt-all"], ALL],
		[["prompt-medium", "strict"], ALL.slice(1)],
		[["prompt-high", "auto", "default", "no-such-mode"], ALL.slice(2)],
		[["disabled", "off", "allow", "none"], []],
	];

	test(
		"asks for the risks that the policy mode names, from --policy and from the project",
		() => {
			for (const [modes, risks] of MODES)
				for (const mode of modes) {
					expect([mode, asked(["--policy", mode])]).toEqual([mode, risks]);
					p.write({ ".yen/policy.toml": `gate_mode = "${mode}"\n` });
					expect([mode, asked()]).toEqual([mode, risks]);
					p.write({ ".yen/policy.toml": "" });
				}
			expect(asked()).toEqual(["high", "critical"]);
		},
		{ timeout: IDE_CLI_SLOW_TEST_TIMEOUT_MS },
	);

	test("--risk-override replaces the level and refuses another word", () => {
		expect(asks(["--risk-override", "low"], HIGH)).toBe(false);
		expect(asks(["--risk-override", "medium"], LOW)).toBe(false);
		for (const level of ["high", "critical"])
			expect([level, asks(["--risk-override", level], LOW)]).toEqual([
				level,
				true,
			]);
		const bad = p.ide(["gate", "--risk-override", "huge", "--", "echo", "x"]);
		expect(bad.status).toBe(1);
		expect(out(bad)).toContain("Invalid --risk-override");
	});

	test("an allowlisted command and -y run without a question, and a dry run starts nothing", () => {
		const made = () => existsSync(join(p.project, "made"));
		const risky = ["--policy", "prompt-all", "--", "touch", "made"];
		expect(p.ide(["gate", ...risky]).status).toBe(1);
		expect(p.ide(["gate", "--dry-run", "-y", ...risky]).status).toBe(0);
		expect(made()).toBe(false);
		expect(p.ide(["gate", "-y", ...risky]).status).toBe(0);
		expect(made()).toBe(true);
		const list = join(p.root, "allow");
		p.write({ allow: "^git reset --hard HEAD$\n" }, p.root);
		expect(asks(["--allowlist", list], HIGH)).toBe(false);
		expect(asks(["--allowlist", list], `${HIGH}~1`)).toBe(true);
	});

	test("on a terminal y and yes approve and any other answer denies", () => {
		const run = (answer: string) => {
			const name = `made-${answer || "empty"}`;
			p.ideOnTerminal(
				["gate", "--policy", "prompt-all", "--", "touch", name],
				answer,
			);
			return existsSync(join(p.project, name));
		};
		for (const answer of ["y", "yes"])
			expect([answer, run(answer)]).toEqual([answer, true]);
		for (const answer of ["", "n", "yep"])
			expect([answer, run(answer)]).toEqual([answer, false]);
	});
});

describe("non-interference", () => {
	/** Each metric's spellings and its documented limit. */
	const METRICS: [string[], number][] = [
		[["key-to-echo-p95-ms", "key_to_echo_p95_ms", "p95"], 16],
		[["key-to-echo-p99-ms", "key_to_echo_p99_ms", "p99"], 25],
		[["search-latency-ms", "search_latency_ms", "search"], 250],
		[["lsp-start-ms", "lsp_start_ms", "lsp"], 1500],
		[["verify-duration-ms", "verify_duration_ms", "verify"], 4000],
		[
			["orchestration-latency-ms", "orchestration_latency_ms", "orchestration"],
			1200,
		],
		[["startup-regression-ms", "startup_regression_ms", "startup"], 150],
		[["idle-cpu-overhead-pct", "idle_cpu_overhead_pct", "cpu"], 2],
		[["idle-extra-rss-mib", "idle_extra_rss_mib", "rss"], 250],
	];
	const record = (metric: string, value: string) =>
		p.ide([
			"non-interference",
			"record",
			"--metric",
			metric,
			"--value",
			value,
			"--source",
			"test",
		]);

	test(
		"every spelling of a metric records one name against that metric's limit",
		() => {
			for (const [names, limit] of METRICS)
				for (const name of names) {
					expect([name, out(record(name, String(limit)))]).toEqual([
						name,
						expect.not.stringContaining("breach"),
					]);
					expect(out(record(name, String(limit + 1)))).toContain(
						`breach (${names[0]}=${limit + 1}, threshold=${limit})`,
					);
				}
			const bad = record("bogus", "1");
			expect(bad.status).toBe(1);
			for (const [names] of METRICS)
				expect(out(bad)).toContain(names[0] as string);
			expect(record("cpu", "x").status).toBe(1);
		},
		{ timeout: IDE_CLI_SLOW_TEST_TIMEOUT_MS },
	);

	const status = (...args: string[]) =>
		out(p.ide(["non-interference", "status", ...args]));

	test(
		"freezes when breaches spend the error budget, and by hand",
		() => {
			for (let i = 0; i < 19; i++) record("cpu", "1");
			record("cpu", "9");
			expect(status("--window-days", "7")).toContain("Window: 7 day(s)");
			expect(status("--window-days", "7")).toMatch(
				/Samples: 20 \| Breaches: 1 /,
			);
			expect(status()).toContain("Feature freeze: inactive");
			record("cpu", "9");
			expect(status()).toContain("Feature freeze: active (mode=auto)");
			p.ide(["non-interference", "freeze", "--reason", "by hand"]);
			expect(status()).toContain("Feature freeze: active (mode=manual)");
			expect(status()).toContain("Freeze reason: by hand");
		},
		{ timeout: IDE_CLI_SLOW_TEST_TIMEOUT_MS },
	);

	test("unfreeze ends a freeze made by hand", () => {
		p.ide(["non-interference", "freeze", "--reason", "by hand"]);
		expect(p.ide(["non-interference", "unfreeze"]).status).toBe(0);
		expect(status()).toContain("Feature freeze: inactive");
	});
});

describe("search", () => {
	test(
		"a singular source name selects what its plural does, and an unknown one is refused",
		() => {
			p.write({ "needle.ts": "export function needle() {\n\treturn 1;\n}\n" });
			p.ide(["history", "add", "echo", "needle"]);
			const rows = (sources: string) => {
				const r = p.ide(["search", "needle", "--sources", sources]);
				expect([sources, r.status]).toEqual([sources, 0]);
				return out(r)
					.split("\n")
					.filter((l) => /^\d+ /.test(l));
			};
			const PAIRS: [string, string, number][] = [
				["file", "files", 1],
				["symbol", "symbols", 1],
				["content", "contents", 1],
				["diagnostic", "diagnostics", 0],
				["action", "actions", 0],
			];
			for (const [one, many, least] of PAIRS) {
				const found = rows(one);
				expect([one, found.length >= least]).toEqual([one, true]);
				expect(rows(many)).toEqual(found);
				for (const row of found) expect(row.split(/ +/)[1]).toBe(one);
			}
			const scores = rows("content,history,file,symbol").map((l) =>
				Number.parseInt(l, 10),
			);
			expect(scores.length).toBeGreaterThanOrEqual(4);
			expect(scores).toEqual([...scores].sort((a, b) => b - a));
			const bad = p.ide(["search", "needle", "--sources", "bogus"]);
			expect(bad.status).toBe(1);
			expect(out(bad)).toContain("Unknown search source 'bogus'");
		},
		{ timeout: IDE_CLI_SLOW_TEST_TIMEOUT_MS },
	);
});

describe("workflow", () => {
	test(
		"ls, native and exec are list, discover and run, and discovery runs nothing",
		() => {
			p.write({
				".yen/workflows/demo.toml":
					'schema_version = 1\nname = "demo"\ndescription = "Demo"\nstep = "touch ran"\n',
				"package.json":
					'{"name":"fixture","scripts":{"build":"touch built"}}\n',
			});
			p.ide(["workflow", "trust"]);
			const same = (a: string, b: string) => {
				const [x, y] = [p.ide(["workflow", a]), p.ide(["workflow", b])];
				expect([x.status, y.status]).toEqual([0, 0]);
				expect(y.stdout).toBe(x.stdout);
				return out(x);
			};
			expect(same("list", "ls")).toMatch(/^demo +1 +\S+ +1 +Demo/m);
			expect(same("discover", "native")).toContain("package.json   yes");
			expect(out(p.ide(["workflow", "show", "demo"]))).toContain("touch ran");
			expect(existsSync(join(p.project, "ran"))).toBe(false);
			expect(existsSync(join(p.project, "built"))).toBe(false);
			const ran = p.ide(["workflow", "exec", "demo"]);
			expect(ran.status, out(ran)).toBe(0);
			expect(existsSync(join(p.project, "ran"))).toBe(true);
		},
		{ timeout: IDE_CLI_SLOW_TEST_TIMEOUT_MS },
	);
});

describe("open", () => {
	const plan = (editor: string, ...flags: string[]) => {
		const r = p.ide(
			["open", "a.ts:3:2", "--dry-run", "--format", "json", ...flags],
			{ env: { EDITOR: editor } },
		);
		return {
			plan: r.status === 0 ? JSON.parse(r.stdout) : null,
			status: r.status,
		};
	};
	const file = () => realpathSync(join(p.project, "a.ts"));

	test(
		"gives each editor its own way to name a line, and waits only where the editor can",
		() => {
			p.write({ "a.ts": "1\n2\n3\n" });
			const at = `${file()}:3:2`;
			const cursor = ["+call cursor(3,2)", file()];
			const EDITORS: [string, string[], string[] | null][] = [
				["code", ["code", "--goto", at], ["code", "--wait", "--goto", at]],
				["zed", ["zed", at], ["zed", "--wait", at]],
				["vim", ["vim", ...cursor], null],
				["vi", ["vi", ...cursor], null],
				["nvim", ["nvim", ...cursor], null],
				["hx", ["hx", at], null],
				["helix", ["helix", at], null],
				[
					"xcode",
					["xed", "--line", "3", file()],
					["xed", "--wait", "--line", "3", file()],
				],
			];
			for (const name of [
				"code",
				"zed",
				"vim",
				"vi",
				"nvim",
				"hx",
				"helix",
				"xcode",
				"xed",
			])
				p.onPath(name);
			for (const [editor, argv, waiting] of EDITORS) {
				const plainly = plan(editor).plan;
				expect([editor, plainly.command.argv]).toEqual([editor, argv]);
				const waits = plan(editor, "--wait").plan;
				expect([editor, waits.command.argv]).toEqual([editor, waiting ?? argv]);
				expect([editor, waits.editor.waitApplied]).toEqual([
					editor,
					waiting !== null,
				]);
			}
			expect(p.calls()).toEqual([]);
		},
		{ timeout: IDE_CLI_SLOW_TEST_TIMEOUT_MS },
	);

	test("refuses a file and an editor that are not there", () => {
		expect(plan("vim").status).not.toBe(0);
		p.write({ "a.ts": "1\n" });
		expect(plan("no-such-editor").status).not.toBe(0);
	});
});

describe("ports", () => {
	/** One process as lsof prints it: a line for each field, with the field's letter first. */
	const field = (tag: "p" | "c" | "u" | "n", value: string | number) =>
		`${tag}${value}`;
	const listen = (pid: number, command: string, port: number) => [
		field("p", pid),
		field("c", command),
		field("u", 501),
		field("n", `TCP *:${port} (LISTEN)`),
	];
	/** Above the largest process number of macOS, so no process has them. */
	const GONE = 4_190_001;
	const OTHER = 4_190_002;
	const children: ChildProcess[] = [];
	afterEach(() => {
		for (const c of children.splice(0)) c.kill("SIGKILL");
	});

	/** Make lsof report `pid` as the dev server on port 3000. */
	const serve = (pid: number) => {
		const app = join(p.root, "app");
		mkdirSync(app, { recursive: true });
		p.write(
			{
				"next.config.js": "",
				"package.json": '{"name":"app","scripts":{"dev":"next dev"}}',
			},
			app,
		);
		const all = [
			...listen(pid, "node", 3000),
			...listen(OTHER, "Weather", 4000),
		];
		const folders = [
			field("p", pid),
			field("n", app),
			field("p", OTHER),
			field("n", "/"),
		];
		p.onPath(
			"lsof",
			`if [[ "$*" == *"-d cwd"* ]]; then printf '%s\\n' '${folders.join("' '")}'; else printf '%s\\n' '${all.join("' '")}'; fi`,
		);
		p.onPath("docker", "exit 1");
	};

	test(
		"the table and the detail of a port show what lsof reports, and --all adds other programs",
		() => {
			serve(GONE);
			for (const [view, args] of [
				["table", []],
				["detail", ["3000"]],
			] as [string, string[]][]) {
				const shown = out(p.ide(["ports", ...args]));
				for (const fact of ["3000", "node", String(GONE)])
					expect([view, fact, shown.includes(fact)]).toEqual([
						view,
						fact,
						true,
					]);
				expect(shown).not.toContain("4000");
			}
			expect(out(p.ide(["ports", "--all"]))).toContain("4000");
			expect(p.ide(["ports", "3999"]).status).not.toBe(0);
			const json = JSON.parse(p.ide(["ports", "--json"]).stdout);
			expect(JSON.stringify(json)).toContain(String(GONE));
		},
		{ timeout: IDE_CLI_SLOW_TEST_TIMEOUT_MS },
	);

	test(
		"--yes ends the process and says success, error or info",
		() => {
			const start = (body: string) => {
				const child = spawn("/bin/bash", ["-c", body], { stdio: "ignore" });
				children.push(child);
				return child;
			};
			const end = (pid: number) => {
				serve(pid);
				const r = p.ide(["ports", "3000", "--yes"]);
				return [r.status, out(r)] as const;
			};
			const server = start("exec sleep 60").pid as number;
			const deaf = start("trap '' TERM; while :; do sleep 0.1; done")
				.pid as number;
			const CASES: [string, number, string][] = [
				["success", server, `Terminated PID ${server} on port 3000.`],
				["error", deaf, `PID ${deaf} did not exit after SIGTERM.`],
				["info", GONE, `PID ${GONE} is no longer running.`],
			];
			for (const [kind, pid, message] of CASES) {
				const [status, text] = end(pid);
				expect([kind, text.includes(message)]).toEqual([kind, true]);
				if (kind !== "info")
					expect([kind, status === 0]).toEqual([kind, kind === "success"]);
			}
		},
		{ timeout: IDE_CLI_SLOW_TEST_TIMEOUT_MS },
	);
});
