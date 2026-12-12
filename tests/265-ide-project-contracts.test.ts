import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { existsSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { plain } from "./fixtures/cli-bundle";
import { IdeProject } from "./fixtures/ide-project";
import {
	createIdeTemp,
	IDE_CLI_SLOW_TEST_TIMEOUT_MS,
} from "./fixtures/ide-temp";

const { ideTemp } = createIdeTemp();

// The `yen ide` commands that read a project and its tools, by their contracts
// (_docs/12-commands.md, the EIF rows of rebuild/rows/entry-ide-flags.jsonl).

let p: IdeProject;
beforeEach(() => {
	p = new IdeProject(ideTemp("yen-ide-project-"));
});
afterEach(() => p.remove());

type Json = Record<string, unknown>;
const out = (r: { stdout: string; stderr: string }) =>
	plain(`${r.stdout}${r.stderr}`);
const json = (r: { stdout: string }) => JSON.parse(r.stdout) as Json;
const pick = (from: unknown, ...keys: string[]) =>
	keys.map((k) => (from as Json)[k]);

describe("doctor", () => {
	const report = () => json(p.ide(["doctor", "--format", "json"]));
	const verify = (r: Json) =>
		(r.findings as Json[])
			.filter((f) => f.component === "verify")
			.map((f) => [f.code, f.severity]);
	/** The line of the text report that sums up a component. */
	const LINES = new Map([
		["toolchain", "Toolchain"],
		["verify-security", "Security"],
	]);
	const line = (component: string) =>
		new RegExp(`^ *${LINES.get(component)}: *(.*)$`, "m").exec(
			out(p.ide(["doctor"])),
		)?.[1];

	test(
		"follows the last verify run from never run to its missing report",
		() => {
			p.write({ "package.json": '{"scripts":{"test":"t"}}', "yarn.lock": "" });
			p.commit();
			const state = () => {
				const r = report();
				return [(r.verify as Json).status, verify(r)];
			};
			expect(state()).toEqual(["never-run", [["verify-missing", "warning"]]]);

			p.onPath("yarn", "exit 1");
			p.ide(["verify", "--no-build", "--no-security"]);
			expect(state()).toEqual(["failing", [["verify-failing", "blocker"]]]);

			p.onPath("yarn");
			p.write({ "build.zig": "" });
			p.ide(["verify", "--no-build", "--no-security"]);
			expect(state()).toEqual(["warnings", [["verify-warnings", "warning"]]]);

			const [summary] = pick(report().verify, "summaryReport");
			rmSync(summary as string);
			expect(state()).toEqual([
				"report-missing",
				[["verify-report-missing", "warning"]],
			]);
		},
		{ timeout: IDE_CLI_SLOW_TEST_TIMEOUT_MS },
	);

	test(
		"shows the versions of node and python3 and asks for cargo and rustc",
		() => {
			p.write({ "Cargo.toml": '[package]\nname = "c"\n' });
			p.onPath("node", "echo v98.7.6");
			p.onPath(
				"python3",
				'[ "$1" = --version ] && { echo Python 3.98.7; exit; }; exec /usr/bin/python3 "$@"',
			);
			const rust = () =>
				(report().findings as Json[]).filter((f) =>
					`${f.summary}`.includes("cargo/rustc"),
				).length;
			expect(
				pick(report().toolchain, "nodeCurrentVersion", "pythonCurrentVersion"),
			).toEqual(["98.7.6", "3.98.7"]);
			expect(rust()).toBe(1);
			p.onPath("cargo");
			expect(rust()).toBe(1);
			p.onPath("rustc");
			expect(rust()).toBe(0);
		},
		{ timeout: IDE_CLI_SLOW_TEST_TIMEOUT_MS },
	);

	test(
		"sums up the toolchain and the security steps of the last run",
		() => {
			p.write({
				"package.json": '{"packageManager":"yarn@4.0.0"}',
				"yarn.lock": "",
			});
			p.onPath("yarn", "[ $1 = --version ] && echo 3.1.0; exit 0");
			expect(line("toolchain")).toContain("yarn@4.0.0");
			expect(line("toolchain")).toContain("3.1.0");
			expect(line("verify-security")).toContain("steps=0");
			p.onPath("gitleaks", "exit 1");
			p.ide(["verify", "--quick"]);
			expect(line("verify-security")).toMatch(/blockers=1\b/);
		},
		{ timeout: IDE_CLI_SLOW_TEST_TIMEOUT_MS },
	);
});

describe("fmt, lint and fix say why nothing ran", () => {
	const lint = (env: Record<string, string> = {}, ...args: string[]) => {
		const r = p.ide(["lint", "run", "--changed", "--format", "json", ...args], {
			env,
		});
		const plan = json(r);
		return [r.status, plan.planStatus, plan.status ?? plan.executionStatus];
	};

	test(
		"each reason has its name, and only a run with nothing to do succeeds",
		() => {
			const script = (lintCommand: string) => ({
				"package.json": JSON.stringify({ scripts: { lint: lintCommand } }),
			});
			p.onPath("npm");
			p.onPath("eslint");
			p.write({ "package.json": "{}" });
			const reasons: Record<string, (string | number | unknown)[]> = {};
			reasons["no-candidate"] = lint();
			p.write(script("eslint ."));
			reasons["not-git-worktree"] = lint();
			p.commit();
			reasons["git-missing"] = lint({ PATH: p.without("git") });
			reasons["no-changes"] = lint();
			p.write(script("./own-check"));
			reasons["scope-unavailable"] = lint();
			for (const [reason, [status, plan]] of Object.entries(reasons))
				expect([reason, plan, status]).toEqual([
					reason,
					reason,
					reason === "no-changes" ? 0 : 1,
				]);
			expect(p.calls().filter((c) => c[0] === "eslint")).toEqual([]);
		},
		{ timeout: IDE_CLI_SLOW_TEST_TIMEOUT_MS },
	);

	// BDF-app.changed-files-no-match: the plan dropped a step that has no file
	// before it counted the files, so this read as a scope that YEN cannot find.
	test("changed files that the linter does not read are nothing to do", () => {
		p.onPath("npm");
		p.onPath("eslint");
		p.write({ "package.json": '{"scripts":{"lint":"eslint ."}}' });
		p.commit();
		p.write({ "notes.txt": "changed" });
		expect(lint().slice(0, 2)).toEqual([0, "no-matching-changed-files"]);
	});

	test(
		"a changed-files plan gives each changed file only to the tools that read it",
		() => {
			p.onPath("npm");
			p.write({
				"package.json": '{"scripts":{"lint":"biome check . && eslint ."}}',
			});
			p.commit();
			p.write({ "data.json": "{}" });
			const plan = json(
				p.ide(["lint", "run", "--changed", "--dry-run", "--format", "json"]),
			);
			expect(
				(plan.commands as Json[]).map((c) => [c.label, c.command]),
			).toEqual([["biome-check", "biome check data.json"]]);
		},
		{ timeout: IDE_CLI_SLOW_TEST_TIMEOUT_MS },
	);

	test(
		"a workflow that needs trust runs only with it, and trust_required is true or false",
		() => {
			const workflow = (trust: string) =>
				p.write({
					".yen/workflows/w.toml": `schema_version = 1\nname = "w"\ntrust_required = ${trust}\nstep = "touch ran"\n`,
				});
			const ran = (...args: string[]) => {
				rmSync(p.state, { force: true, recursive: true });
				rmSync(join(p.project, "ran"), { force: true });
				const r = p.ide(["workflow", "run", "w", ...args]);
				return [r.status === 0, existsSync(join(p.project, "ran"))];
			};
			p.write({ "package.json": "{}" });
			workflow("true");
			expect(ran()).toEqual([false, false]);
			expect(ran("--allow-untrusted")).toEqual([true, true]);
			// Only `false` lifts the trust: any other word keeps it.
			workflow("maybe");
			expect(ran()).toEqual([false, false]);
			workflow("false");
			expect(ran()).toEqual([true, true]);
		},
		{ timeout: IDE_CLI_SLOW_TEST_TIMEOUT_MS },
	);
});

describe("verify and test", () => {
	test(
		"run the tests with the package manager of the lockfile",
		() => {
			const LOCKS: [string, string][] = [
				["bun", "bun.lock"],
				["npm", "package-lock.json"],
				["pnpm", "pnpm-lock.yaml"],
				["yarn", "yarn.lock"],
			];
			for (const [name] of LOCKS) p.onPath(name);
			for (const [name, lock] of LOCKS) {
				p.forget();
				p.write({ "package.json": '{"scripts":{"test":"t"}}', [lock]: "" });
				expect(p.ide(["test", "run"]).status).toBe(0);
				const ran = p.calls().filter((c) => c[1] === "test");
				expect([name, ran.map((c) => c[0])]).toEqual([name, [name]]);
				rmSync(join(p.project, lock));
			}
		},
		{ timeout: IDE_CLI_SLOW_TEST_TIMEOUT_MS },
	);

	test(
		"name a toolchain that the Mac does not have",
		() => {
			const PROJECTS = [
				["missing-cargo", "Cargo.toml", "cargo"],
				["missing-swift", "Package.swift", "swift"],
				["missing-zig", "build.zig", "zig"],
			];
			for (const [reason, file, tool] of PROJECTS as [
				string,
				string,
				string,
			][]) {
				p.write({ [file]: "" });
				const PATH = p.without(tool);
				const shown = out(p.ide(["test", "status"], { env: { PATH } }));
				expect([reason, shown.includes(`(${reason})`)]).toEqual([reason, true]);
				p.onPath(tool);
				const found = out(p.ide(["test", "status"]));
				expect([reason, found.includes(reason)]).toEqual([reason, false]);
				rmSync(join(p.project, file));
			}
		},
		{ timeout: IDE_CLI_SLOW_TEST_TIMEOUT_MS },
	);

	// BDF-app.ide-needs-python3: both commands used python3 for their own work
	// before they looked at the project, so `missing-python` was never printed.
	test(
		"name missing-python on a Mac without python3",
		() => {
			p.write({ "setup.py": "" });
			const PATH = p.without("python3", "python");
			const r = p.ide(["test", "status"], { env: { PATH } });
			expect(out(r)).toContain("missing-python");
			const v = p.ide(["verify", "--no-build", "--no-security"], {
				env: { PATH },
			});
			expect([v.status, out(v)]).toEqual([
				0,
				expect.stringContaining("Warnings:       1"),
			]);
			const [summary] = pick(
				json(p.ide(["doctor", "--format", "json"])).verify,
				"summaryReport",
			);
			const skipped = readFileSync(summary as string, "utf8")
				.split("\n")
				.map((row) => row.split("\t"))
				.filter((cols) => cols[1] === "pytest")
				.map((cols) => [cols[2], cols[6]]);
			expect(skipped).toEqual([["127", "python missing"]]);
		},
		IDE_CLI_SLOW_TEST_TIMEOUT_MS,
	);

	test(
		"a watch interval is a number of seconds above zero, also without python3",
		() => {
			p.write({ "package.json": "{}" });
			const PATH = p.without("python3", "python");
			const refused = (interval: string) =>
				out(
					p.ide(
						[
							"verify",
							"--no-build",
							"--no-security",
							"--watch-interval",
							interval,
						],
						{
							env: { PATH },
						},
					),
				).includes(`Invalid watch interval '${interval}'`);
			for (const bad of ["0", "0.0", "00", "-1", "1e2", ".5", "abc"])
				expect([bad, refused(bad)]).toEqual([bad, true]);
			for (const good of ["0.5", "2", "10.25"])
				expect([good, refused(good)]).toEqual([good, false]);
		},
		{ timeout: IDE_CLI_SLOW_TEST_TIMEOUT_MS },
	);

	test("reject a zero watch interval without python3", () => {
		p.write({ "package.json": "{}" });
		const PATH = p.without("python3", "python");
		const zero = p.ide(
			["verify", "--quick", "--no-security", "--watch-interval", "0"],
			{ env: { PATH } },
		);
		expect(zero.status).not.toBe(0);
		expect(out(zero)).toContain("Invalid watch interval '0'");
		const one = p.ide(
			["verify", "--quick", "--no-security", "--watch-interval", "1"],
			{ env: { PATH } },
		);
		expect(out(one)).not.toContain("Invalid watch interval");
	});

	test(
		"--security scans for secrets and --no-security does not",
		() => {
			p.write({ "package.json": "{}" });
			p.onPath("gitleaks");
			const scans = (...args: string[]) => {
				p.forget();
				p.ide(["verify", "--quick", ...args]);
				return p.calls().filter((c) => c[0] === "gitleaks").length;
			};
			expect(scans("--no-security")).toBe(0);
			expect(scans("--security")).toBe(1);
			expect(scans("--no-security", "--security")).toBe(1);
		},
		{ timeout: IDE_CLI_SLOW_TEST_TIMEOUT_MS },
	);
});

describe("language servers", () => {
	const field = (text: string, name: string) =>
		new RegExp(`^ *${name}: +(.*)$`, "m").exec(text)?.[1];

	test(
		"an alias selects its language, its owner and nothing else",
		() => {
			p.write({ "package.json": "{}" });
			const OWNERS: [string, [string, string]][] = [
				["golang", ["go", "managed-gobin"]],
				["py", ["python", "managed-npm-prefix"]],
				["python", ["python", "managed-npm-prefix"]],
				["rs", ["rust", "toolchain-path"]],
				["rust", ["rust", "toolchain-path"]],
				["ts", ["typescript", "managed-npm-prefix"]],
				["zig", ["zig", "toolchain-path"]],
			];
			for (const [alias, [language, owner]] of OWNERS) {
				const r = out(p.ide(["lsp", "install", "status", "--language", alias]));
				const rows = r.split("LANGUAGE")[1]?.match(/^[a-z]+(?= )/gm);
				expect([alias, rows, field(r, "strategy")]).toEqual([
					alias,
					[language],
					owner,
				]);
			}
			expect(
				p.ide(["lsp", "install", "status", "--language", "cobol"]).status,
			).toBe(1);
			expect(p.ide(["lsp", "install", "remove", "go"]).status).toBe(1);
		},
		{ timeout: IDE_CLI_SLOW_TEST_TIMEOUT_MS },
	);

	test(
		"install and update run the manager's command, and --dry-run only prints it",
		() => {
			p.write({ "package.json": "{}" });
			// The command runs in a login shell, so the stand-in comes from a profile.
			p.write({ ".bash_profile": `export PATH='${p.path}':$PATH\n` }, p.home);
			p.onPath("go", `echo "$GOBIN" > '${p.root}/gobin'`);
			for (const mode of ["install", "update"]) {
				p.forget();
				const dry = p.ide(["lsp", "install", mode, "golang", "--dry-run"]);
				expect([dry.status, p.calls()]).toEqual([0, []]);
				expect(p.ide(["lsp", "install", mode, "golang"]).status).toBe(0);
				const [call] = p.calls();
				expect(call?.slice(0, 2)).toEqual(["go", "install"]);
				// The version is pinned and the program stays in the state folder.
				expect(call?.[2]).toMatch(/^golang\.org\/x\/tools\/gopls@v\d/);
				const bin = readFileSync(join(p.root, "gobin"), "utf8");
				expect(bin.startsWith(p.state)).toBe(true);
			}
		},
		{ timeout: IDE_CLI_SLOW_TEST_TIMEOUT_MS },
	);

	test(
		"a project names its server, and ast says which languages it can read",
		() => {
			const PROJECTS: [string, string, string, string][] = [
				["python", "pyproject.toml", "pyright-langserver", "yes"],
				["go", "go.mod", "gopls", "yes"],
				["rust", "Cargo.toml", "rust-analyzer", "no"],
				["swift", "Package.swift", "sourcekit-lsp", "yes"],
				["zig", "build.zig", "zls", "no"],
			];
			for (const [language, file, server, ast] of PROJECTS) {
				p.write({ [file]: "" });
				const lsp = out(p.ide(["lsp", "status"]));
				expect(field(lsp, "Detected language")).toBe(language);
				expect(field(lsp, "Expected server")).toContain(server);
				const tree = out(p.ide(["ast", "status"]));
				expect([field(tree, "Language"), field(tree, "Supported")]).toEqual([
					language,
					ast,
				]);
				if (ast === "no") expect(field(tree, "Guidance")).toContain(server);
				rmSync(join(p.project, file));
			}
		},
		{ timeout: IDE_CLI_SLOW_TEST_TIMEOUT_MS },
	);
});

describe("debug start", () => {
	test(
		"picks the debugger from the file's extension and rejects the others",
		() => {
			p.write({ "package.json": "{}" });
			p.onPath("node");
			const TOOLS: [string, string | null][] = [
				["cjs", "node-inspect"],
				["js", "node-inspect"],
				["jsx", null],
				["mjs", "node-inspect"],
				["py", "python-pdb"],
				["ts", null],
				["tsx", null],
			];
			for (const [ext, tool] of TOOLS) {
				p.write({ [`a.${ext}`]: "x = 1\n" });
				const r = p.ide([
					...["debug", "start", `a.${ext}:1`],
					...["--dry-run", "--format", "json"],
				]);
				const got = r.status === 0 ? json(r).tool : null;
				expect([ext, got]).toEqual([ext, tool]);
				if (!tool) expect(out(r)).toContain("not shipped");
			}
		},
		{ timeout: IDE_CLI_SLOW_TEST_TIMEOUT_MS },
	);

	/** `debug status` from a second shell while the debugger runs. */
	const during = () => {
		p.write({ "a.py": "x = 1\n", "package.json": "{}" });
		expect(p.ide(["debug", "trust"]).status).toBe(0);
		p.onPath(
			"python3",
			`if [ "$1 $2" = "-m pdb" ]; then printf '%s\n' "$$" > '${p.root}/pid-during'; cat '${p.state}'/debug/*/state.env > '${p.root}/state-during'; '${p.resources}/bin/yen' ide debug status --format json > '${p.root}/status-during'; exit 0; fi; exec /usr/bin/python3 "$@"`,
		);
		expect(p.ide(["debug", "start", "a.py:1"]).status).toBe(0);
		const read = (name: string) => readFileSync(join(p.root, name), "utf8");
		return {
			after: json(p.ide(["debug", "status", "--format", "json"])).state,
			recorded: /^status=(.*)$/m.exec(read("state-during"))?.[1],
			recordedPid: /^pid=(.*)$/m.exec(read("state-during"))?.[1],
			self: read("pid-during").trim(),
			shown: JSON.parse(read("status-during")).state,
		};
	};

	test(
		"records launching before the debugger runs and its end after it",
		() => {
			const { after, recorded } = during();
			expect(recorded).toBe("launching");
			expect(after).not.toMatch(/launching|running|stale/);
		},
		{ timeout: IDE_CLI_SLOW_TEST_TIMEOUT_MS },
	);

	// BDF-app.debug-start-reads-stale: the state file never got the process ID
	// that `debug status` needs to call the debugger running.
	test(
		"a debugger in the foreground reads as running",
		() => {
			expect(during().shown).toBe("running");
		},
		{ timeout: IDE_CLI_SLOW_TEST_TIMEOUT_MS },
	);

	test(
		"debug stop in a second shell ends the debugger in the foreground",
		() => {
			p.write({ "a.py": "x = 1\n", "package.json": "{}" });
			expect(p.ide(["debug", "trust"]).status).toBe(0);
			p.onPath(
				"python3",
				`if [ "$1 $2" = "-m pdb" ]; then '${p.resources}/bin/yen' ide debug stop >/dev/null; sleep 1; echo on > '${p.root}/went-on'; exit 0; fi; exec /usr/bin/python3 "$@"`,
			);
			const start = p.ide(["debug", "start", "a.py:1"]);
			expect(existsSync(join(p.root, "went-on"))).toBe(false);
			expect(start.status).not.toBe(0);
			const after = json(p.ide(["debug", "status", "--format", "json"]));
			expect(after.state).not.toMatch(/launching|running|stale/);
		},
		{ timeout: IDE_CLI_SLOW_TEST_TIMEOUT_MS },
	);
});

describe("benchmark run", () => {
	test(
		"--suites runs the named suites with the given samples and no other",
		() => {
			const env = {
				// The server's socket path has to fit in 103 bytes.
				TMPDIR: tmpdir(),
				YEN_IDE_SLO_LSP_START_MS: "60000",
				YEN_IDE_SLO_SEARCH_LATENCY_MS: "60000",
			};
			for (const flag of [
				["--suites", "search,lsp"],
				["--suites=search,lsp"],
			]) {
				const r = p.ide(
					[
						...["benchmark", "run", ...flag, "--samples", "2"],
						...["--write-baseline", "--format", "json"],
					],
					{ env },
				);
				expect(r.status).toBe(0);
				const report = json(r);
				expect(report.requestedSuites).toEqual(["search", "lsp"]);
				const suites = report.suites as Json[];
				expect(suites.map((s) => s.id)).toEqual(["search", "lsp"]);
				for (const s of suites)
					expect((s.measurement as Json).warmSamplesMs).toHaveLength(2);
			}
			const bad = p.ide(["benchmark", "run", "--suites", "nope"]);
			expect(bad.status).toBe(1);
			expect(out(bad)).toContain("Unknown benchmark suite(s): nope");
		},
		{ timeout: IDE_CLI_SLOW_TEST_TIMEOUT_MS },
	);
});
