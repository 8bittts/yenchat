import { describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import {
	chmodSync,
	existsSync,
	mkdirSync,
	readFileSync,
	realpathSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { sha256 } from "../scripts/lib/rebuild-data";
import { checkoutCli } from "../scripts/rebuild/28-guest-run";
import {
	APP_PATH,
	CLI_PROBES,
	cliExtractScript,
	PROBE_COMMAND_LIMIT_SECONDS,
	PROBES,
	probeScript,
	RUN_DIR,
	systemToolsScript,
} from "../scripts/rebuild/lib/guest-run";
import {
	createIdeTemp,
	IDE_CLI_SLOW_TEST_TIMEOUT_MS,
} from "./fixtures/ide-temp";

// On a Mac without the Command Line Tools, every name below in /usr/bin is a
// shim: running it opens the system dialog that offers to install the tools,
// then exits non-zero. The commands a pane runs without the user asking
// (the first-prompt detect, and the opt-in env and history hooks) must never
// start one. Each test puts a recording stub for every shim name first on
// PATH, so a call by name writes to a log instead of reaching a real tool.
const DEVELOPER_TOOL_SHIMS = [
	"ar",
	"as",
	"asa",
	"bison",
	"bm4",
	"c++",
	"c++filt",
	"c89",
	"c99",
	"cc",
	"clang",
	"clang++",
	"clangd",
	"cmpdylib",
	"codesign_allocate",
	"cpp",
	"ctags",
	"ctf_insert",
	"DeRez",
	"dsymutil",
	"dwarfdump",
	"dyld_info",
	"flex",
	"flex++",
	"g++",
	"gatherheaderdoc",
	"gcc",
	"gcov",
	"GetFileInfo",
	"git",
	"git-receive-pack",
	"git-shell",
	"git-upload-archive",
	"git-upload-pack",
	"gm4",
	"gnumake",
	"gperf",
	"hdxml2manxml",
	"headerdoc2html",
	"indent",
	"install_name_tool",
	"ld",
	"lex",
	"libtool",
	"lipo",
	"lldb",
	"llvm-g++",
	"llvm-gcc",
	"lorder",
	"m4",
	"make",
	"mig",
	"nm",
	"nmedit",
	"objdump",
	"otool",
	"pagestuff",
	"pip3",
	"python3",
	"ranlib",
	"ResMerger",
	"resolveLinks",
	"Rez",
	"rpcgen",
	"segedit",
	"SetFile",
	"size",
	"sourcekit-lsp",
	"SplitForks",
	"strings",
	"strip",
	"swift",
	"swiftc",
	"unifdef",
	"unifdefall",
	"vtool",
	"xcrun",
	"xml2man",
	"yacc",
];

const { ideTemp } = createIdeTemp();
const repoRoot = process.cwd();
const yenBin = join(repoRoot, "yen-cli/bin/yen");
const integrationDir = join(
	repoRoot,
	"yen-terminal/customizations/shell-integration",
);

interface Sandbox {
	base: string;
	home: string;
	env: Record<string, string>;
	shimLog: string;
}

function createSandbox(prefix: string): Sandbox {
	const base = realpathSync(ideTemp(prefix));
	const stubs = join(base, "stubs");
	const home = join(base, "home é x");
	const tmp = join(base, "tmp");
	const shimLog = join(base, "shim-calls.log");
	for (const dir of [stubs, home, tmp]) mkdirSync(dir, { recursive: true });
	writeFileSync(shimLog, "", "utf8");
	for (const name of DEVELOPER_TOOL_SHIMS) {
		const stub = join(stubs, name);
		writeFileSync(
			stub,
			'#!/bin/sh\nprintf "%s %s\\n" "${0##*/}" "$*" >> "$YEN_TEST_SHIM_LOG"\nexit 1\n',
			"utf8",
		);
		chmodSync(stub, 0o755);
	}
	return {
		base,
		home,
		shimLog,
		env: {
			HOME: home,
			LANG: "en_US.UTF-8",
			NODE_ENV: "test",
			PATH: `${stubs}:/usr/bin:/bin:/usr/sbin:/sbin`,
			TMPDIR: tmp,
			YEN_TEST_SHIM_LOG: shimLog,
		},
	};
}

function shimCalls(sandbox: Sandbox): string[] {
	return readFileSync(sandbox.shimLog, "utf8").split("\n").filter(Boolean);
}

function touch(path: string): void {
	mkdirSync(join(path, ".."), { recursive: true });
	writeFileSync(path, "", "utf8");
}

function runYen(
	sandbox: Sandbox,
	cwd: string,
	args: string[],
	extraEnv: Record<string, string> = {},
) {
	return spawnSync("/bin/bash", [yenBin, ...args], {
		cwd,
		encoding: "utf8",
		env: { ...sandbox.env, ...extraEnv, NODE_ENV: "test" },
	});
}

function parseExports(stdout: string): Record<string, string> {
	const values: Record<string, string> = {};
	for (const line of stdout.split("\n")) {
		const match = /^export ([A-Z_]+)='(.*)'$/.exec(line);
		if (match?.[1] !== undefined && match[2] !== undefined) {
			values[match[1]] = match[2];
		}
	}
	return values;
}

/** `local://` plus the path with every byte outside RFC 3986 unreserved characters and "/" percent-encoded. */
function localIdentity(path: string): string {
	let encoded = "";
	for (const byte of Buffer.from(path, "utf8")) {
		const char = String.fromCharCode(byte);
		encoded += /^[A-Za-z0-9_.~/-]$/.test(char)
			? char
			: `%${byte.toString(16).toUpperCase().padStart(2, "0")}`;
	}
	return `local://${encoded}`;
}

function detect(
	sandbox: Sandbox,
	cwd: string,
	extraEnv: Record<string, string> = {},
) {
	const result = runYen(
		sandbox,
		cwd,
		["ide", "detect", "--cached", "--format", "env"],
		extraEnv,
	);
	expect(result.stderr).toBe("");
	expect(result.status).toBe(0);
	return parseExports(result.stdout);
}

describe("the first-prompt detect starts no developer-tool shim", () => {
	test("in a home folder with no project marker", () => {
		const sandbox = createSandbox("yen-ide-nodevtools-home-");
		mkdirSync(join(sandbox.home, "Documents", "notes"), { recursive: true });
		mkdirSync(join(sandbox.home, "Library", "Caches"), { recursive: true });

		const values = detect(sandbox, sandbox.home);

		expect(values.YEN_PROJECT_ROOT).toBe(sandbox.home);
		expect(values.YEN_PROJECT_TYPES).toBe("generic");
		expect(values.YEN_PROJECT_WORKSPACE_IDENTITY).toBe(
			localIdentity(sandbox.home),
		);
		expect(shimCalls(sandbox)).toEqual([]);
	});

	// macOS asks the user before a program may read Desktop, Documents and
	// Downloads, so the search must not enter the home folder from above.
	test("the descendant scan never starts at the home folder or above it", () => {
		const sandbox = createSandbox("yen-ide-nodevtools-home-scan-");
		const project = join(sandbox.home, "Documents", "app");
		touch(join(project, "package.json"));
		const link = join(sandbox.base, "home-link");
		symlinkSync(sandbox.home, link);

		const roots = {
			home: detect(sandbox, sandbox.home).YEN_PROJECT_ROOT,
			above: detect(sandbox, sandbox.base).YEN_PROJECT_ROOT,
			linkedHome: detect(sandbox, sandbox.home, { HOME: link })
				.YEN_PROJECT_ROOT,
			below: detect(sandbox, join(sandbox.home, "Documents")).YEN_PROJECT_ROOT,
			noHome: detect(sandbox, sandbox.home, {
				HOME: join(sandbox.base, "absent"),
				XDG_STATE_HOME: join(sandbox.base, "state"),
			}).YEN_PROJECT_ROOT,
		};

		expect(roots).toEqual({
			home: sandbox.home,
			above: sandbox.base,
			linkedHome: sandbox.home,
			below: project,
			noHome: project,
		});
	});

	// ~/Library holds other apps' data, which macOS asks about too.
	test("the descendant scan never starts at the Library folder of the home, and starts below it", () => {
		const sandbox = createSandbox("yen-ide-nodevtools-library-scan-");
		const library = join(sandbox.home, "Library");
		const project = join(library, "Scripts", "app");
		touch(join(project, "package.json"));
		const link = join(sandbox.base, "library-link");
		symlinkSync(library, link);
		const elsewhere = join(sandbox.base, "other", "Library");
		touch(join(elsewhere, "app", "package.json"));
		const root = (folder: string) => detect(sandbox, folder).YEN_PROJECT_ROOT;

		expect({
			library: root(library),
			linked: root(link),
			below: root(join(library, "Scripts")),
			elsewhere: root(elsewhere),
		}).toEqual({
			library,
			linked: library,
			below: project,
			elsewhere: join(elsewhere, "app"),
		});
	});

	// These folders lead to every home and every volume. The test asks the
	// function alone, so nothing searches the Mac that runs it.
	test("the descendant scan never starts at a system folder that leads to the homes or the volumes", () => {
		const sandbox = createSandbox("yen-ide-nodevtools-system-scan-");
		const volume = join(sandbox.base, "Volumes");
		mkdirSync(volume);
		const asked = [
			...["/", "/System", "/System/Volumes", "/System/Volumes/Data"],
			...["/Volumes", "/usr", "/System/Library", volume],
		];
		for (const home of [sandbox.home, join(sandbox.base, "absent"), ""]) {
			const result = spawnSync(
				"/bin/bash",
				[
					"-c",
					'source "$1"; shift; for d in "$@"; do ide_detect_skips_folder "$d" && echo "$d"; done; echo asked',
					"ask",
					join(repoRoot, "yen-cli/lib/ide/common.sh"),
					...asked,
				],
				{
					encoding: "utf8",
					env: { ...sandbox.env, HOME: home, NODE_ENV: "test" },
					timeout: 20_000,
				},
			);
			expect(result.stdout.trim().split("\n"), result.stderr).toEqual([
				...asked.slice(0, 5),
				"asked",
			]);
		}
	});

	test("in a folder with a project marker", () => {
		const sandbox = createSandbox("yen-ide-nodevtools-marker-");
		const project = join(sandbox.home, "app");
		touch(join(project, "package.json"));

		const values = detect(sandbox, project);

		expect(values.YEN_PROJECT_ROOT).toBe(project);
		expect(values.YEN_PROJECT_TYPES).toBe("node");
		expect(values.YEN_PROJECT_WORKSPACE_IDENTITY).toBe(localIdentity(project));
		expect(shimCalls(sandbox)).toEqual([]);
	});

	test(
		"the descendant scan keeps its depth bound and its unique-match rule",
		() => {
			const sandbox = createSandbox("yen-ide-nodevtools-scan-");
			const cases: { name: string; files: string[]; root: string }[] = [
				{ name: "depth1", files: ["p/package.json"], root: "p" },
				{ name: "depth3", files: ["a/b/p/go.mod"], root: "a/b/p" },
				{ name: "depth5", files: ["a/b/c/d/p/Cargo.toml"], root: "a/b/c/d/p" },
				{ name: "depth6", files: ["a/b/c/d/e/p/Makefile"], root: "" },
				{
					name: "two",
					files: ["p1/package.json", "p2/x/pyproject.toml"],
					root: "",
				},
				{
					name: "nested",
					files: ["p/package.json", "p/sub/q/go.mod"],
					root: "p",
				},
				{
					name: "ignored",
					files: [
						"node_modules/x/package.json",
						"tmp-1/go.mod",
						"build/Makefile",
					],
					root: "",
				},
				{
					name: "devcontainer",
					files: ["a/svc/.devcontainer/devcontainer.json"],
					root: "a/svc",
				},
				{
					name: "hidden",
					files: [".config/p/requirements.txt"],
					root: ".config/p",
				},
				{ name: "spaced", files: ["my app/é/build.zig"], root: "my app/é" },
			];
			for (const scanCase of cases) {
				const start = join(sandbox.home, scanCase.name);
				mkdirSync(start, { recursive: true });
				for (const file of scanCase.files) touch(join(start, file));
				const expected = scanCase.root ? join(start, scanCase.root) : start;

				const values = detect(sandbox, start);

				expect({ name: scanCase.name, root: values.YEN_PROJECT_ROOT }).toEqual({
					name: scanCase.name,
					root: expected,
				});
			}
			expect(shimCalls(sandbox)).toEqual([]);
		},
		IDE_CLI_SLOW_TEST_TIMEOUT_MS,
	);

	test(
		"the descendant scan matches marker names exactly and treats marker-named folders and links by type",
		() => {
			const sandbox = createSandbox("yen-ide-nodevtools-names-");
			const cases: {
				name: string;
				start?: string;
				build: (start: string) => void;
				root: string;
			}[] = [
				{
					name: "lowercase-makefile",
					build: (start) => touch(join(start, "p", "makefile")),
					root: "",
				},
				{
					name: "uppercase-package",
					build: (start) => touch(join(start, "p", "PACKAGE.JSON")),
					root: "",
				},
				{
					// A folder named like a marker is no marker, but the scan walks it.
					name: "marker-folder",
					build: (start) => {
						mkdirSync(join(start, "p", "package.json"), { recursive: true });
						touch(join(start, "p", "package.json", "q", "go.mod"));
					},
					root: "p/package.json/q",
				},
				{
					// A link named like a marker counts even when its target is missing.
					name: "broken-link",
					build: (start) => {
						mkdirSync(join(start, "p"), { recursive: true });
						symlinkSync(join(start, "missing"), join(start, "p", "go.mod"));
					},
					root: "p",
				},
				{
					// An ignored name skips a folder below the start, not the start itself.
					name: "ignored-start",
					start: "ignored-start/build",
					build: (start) => touch(join(start, "p", "package.json")),
					root: "p",
				},
			];
			for (const scanCase of cases) {
				const start = join(sandbox.home, scanCase.start ?? scanCase.name);
				mkdirSync(start, { recursive: true });
				scanCase.build(start);
				const expected = scanCase.root ? join(start, scanCase.root) : start;

				const values = detect(sandbox, start);

				expect({ name: scanCase.name, root: values.YEN_PROJECT_ROOT }).toEqual({
					name: scanCase.name,
					root: expected,
				});
			}
			expect(shimCalls(sandbox)).toEqual([]);
		},
		IDE_CLI_SLOW_TEST_TIMEOUT_MS,
	);

	test("the descendant scan gives up past its directory budget", () => {
		const sandbox = createSandbox("yen-ide-nodevtools-budget-");
		// Two equal trees, because the cached detect keys on the folder alone.
		const starts = ["within", "past"].map((name) => {
			const start = join(sandbox.home, name);
			for (const dir of ["a", "b", "c"]) {
				mkdirSync(join(start, dir), { recursive: true });
			}
			touch(join(start, "p", "package.json"));
			return start;
		});
		const [withinStart = "", pastStart = ""] = starts;

		// The scan visits the start folder and its four children: five folders.
		const within = detect(sandbox, withinStart, {
			YEN_IDE_DETECT_MAX_DIRS: "5",
		});
		const past = detect(sandbox, pastStart, { YEN_IDE_DETECT_MAX_DIRS: "4" });

		expect(within.YEN_PROJECT_ROOT).toBe(join(withinStart, "p"));
		expect(past.YEN_PROJECT_ROOT).toBe(pastStart);
		expect(shimCalls(sandbox)).toEqual([]);
	});
});

describe("the opt-in prompt hooks start no developer-tool shim", () => {
	test("history add and env load in a folder with no project marker", () => {
		const sandbox = createSandbox("yen-ide-nodevtools-hooks-");
		mkdirSync(join(sandbox.home, "Documents"), { recursive: true });

		const history = runYen(sandbox, sandbox.home, [
			"ide",
			"history",
			"add",
			"ls -la",
		]);
		const env = runYen(sandbox, sandbox.home, [
			"ide",
			"env",
			"load",
			sandbox.home,
		]);

		expect(history.status).toBe(0);
		expect(env.status).toBe(0);
		expect(
			existsSync(join(sandbox.home, ".config", "yen", "ide", "history")),
		).toBe(true);
		expect(shimCalls(sandbox)).toEqual([]);
	});
});

describe("the shell integration's first prompt starts no developer-tool shim", () => {
	function firstPrompt(shell: "bash" | "zsh") {
		const sandbox = createSandbox(`yen-ide-nodevtools-${shell}-`);
		const shellDir = join(sandbox.base, "shell");
		const resources = join(sandbox.base, "resources");
		mkdirSync(shellDir, { recursive: true });
		mkdirSync(resources, { recursive: true });
		writeFileSync(
			join(resources, "version.json"),
			JSON.stringify({ version: "1.2.3", notes: "test" }),
			"utf8",
		);
		const env = {
			...sandbox.env,
			YEN_BIN_DIR: join(repoRoot, "yen-cli/bin"),
			YEN_RESOURCES_DIR: resources,
			YEN_WELCOME_SHOWN: "1",
			NODE_ENV: "test" as const,
		};
		const report = [
			'printf "root=%s\\n" "$YEN_PROJECT_ROOT"',
			'printf "identity=%s\\n" "$YEN_PROJECT_WORKSPACE_IDENTITY"',
		];
		if (shell === "zsh") {
			const script = [
				`source ${JSON.stringify(join(integrationDir, "zsh/yen-integration.zsh"))} >/dev/null`,
				`cd ${JSON.stringify(sandbox.home)}`,
				"_yen_deferred_init >/dev/null",
				'for _ in {1..400}; do _yen_ide_apply_detect; [[ -n "$YEN_PROJECT_ROOT" ]] && break; sleep 0.025; done',
				...report,
			].join("\n");
			return {
				sandbox,
				result: spawnSync("/bin/zsh", ["-f", "-ic", script], {
					cwd: sandbox.home,
					encoding: "utf8",
					env,
				}),
			};
		}
		writeFileSync(
			join(shellDir, "yen-integration.bash"),
			readFileSync(join(integrationDir, "bash/yen-integration.bash"), "utf8"),
			"utf8",
		);
		writeFileSync(
			join(shellDir, "bash-preexec.sh"),
			"precmd_functions=()\npreexec_functions=()\n",
			"utf8",
		);
		const script = [
			`source ${JSON.stringify(join(shellDir, "yen-integration.bash"))} >/dev/null`,
			`cd ${JSON.stringify(sandbox.home)}`,
			"__yen_ide_start_detect",
			'for _ in {1..400}; do __yen_ide_apply_detect; [[ -n "$YEN_PROJECT_ROOT" ]] && break; sleep 0.025; done',
			...report,
		].join("\n");
		return {
			sandbox,
			result: spawnSync("/bin/bash", ["--noprofile", "--norc", "-ic", script], {
				cwd: sandbox.home,
				encoding: "utf8",
				env,
			}),
		};
	}

	for (const shell of ["zsh", "bash"] as const) {
		test(
			`${shell} applies the detect result with no shim call`,
			() => {
				const { sandbox, result } = firstPrompt(shell);

				expect(result.status).toBe(0);
				expect(result.stdout).toContain(`root=${sandbox.home}\n`);
				expect(result.stdout).toContain(
					`identity=${localIdentity(sandbox.home)}\n`,
				);
				expect(shimCalls(sandbox)).toEqual([]);
			},
			IDE_CLI_SLOW_TEST_TIMEOUT_MS,
		);
	}
});

describe("the guest probe runs the checkout's CLI beside the installed app", () => {
	// A signed bundle that ships with macOS, for the installed-app check.
	const signedApp = "/System/Applications/Calculator.app";

	function git(cwd: string, args: string[]) {
		const result = spawnSync("git", args, {
			cwd,
			encoding: "utf8",
			env: {
				GIT_AUTHOR_NAME: "Test",
				GIT_AUTHOR_EMAIL: "test@example.invalid",
				GIT_COMMITTER_NAME: "Test",
				GIT_COMMITTER_EMAIL: "test@example.invalid",
				GIT_CONFIG_GLOBAL: "/dev/null",
				GIT_CONFIG_NOSYSTEM: "1",
				HOME: cwd,
				NODE_ENV: "test",
				PATH: "/usr/bin:/bin",
			},
		});
		expect(result.status).toBe(0);
		return result.stdout;
	}

	function fakeCheckout(): string {
		const repo = realpathSync(ideTemp("yen-ide-nodevtools-repo-"));
		git(repo, ["init", "-q"]);
		const files: Record<string, string> = {
			"yen-cli/bin/yen": "#!/bin/bash\necho fixed\n",
			"yen-cli/lib/ide/common.sh": "fixed_common\n",
			"yen-cli/commands/core/ide": "fixed_ide\n",
		};
		for (const path of Object.keys(files)) touch(join(repo, path));
		for (const [path, text] of Object.entries(files)) {
			writeFileSync(join(repo, path), text, "utf8");
		}
		chmodSync(join(repo, "yen-cli/bin/yen"), 0o755);
		git(repo, ["add", "-A"]);
		git(repo, ["commit", "-q", "-m", "cli"]);
		return repo;
	}

	/** Run the unpack step with its guest paths moved into a scratch folder. */
	function runExtract(
		cli: ReturnType<typeof checkoutCli>,
		archive: Buffer,
		files = cli.record.files,
		app = signedApp,
	) {
		const runDir = join(
			realpathSync(ideTemp("yen-ide-nodevtools-guest-")),
			"run",
		);
		mkdirSync(runDir, { recursive: true });
		writeFileSync(join(runDir, "cli.tgz"), archive);
		const script = cliExtractScript(cli.record.archive_sha256, files)
			.replaceAll(APP_PATH, app)
			.replaceAll(RUN_DIR, runDir);
		const result = spawnSync("/bin/sh", ["-c", script], {
			encoding: "utf8",
			env: { NODE_ENV: "test", PATH: "/usr/bin:/bin" },
		});
		return { result, runDir };
	}

	test("the fixed probes run the reference probes' command with the checkout's CLI", () => {
		expect([...CLI_PROBES].sort()).toEqual([
			"ide-detect-fixed",
			"ide-detect-fixed-project",
		]);
		const installed = `"${APP_PATH}/Contents/Resources/bin/yen"`;
		const checkout = `"${RUN_DIR}/cli/yen-cli/bin/yen"`;
		expect(PROBES["ide-detect"]).toBe(
			`cd "$HOME" && ${installed} ide detect --cached --format env`,
		);
		expect(PROBES["ide-detect-fixed"]).toBe(
			PROBES["ide-detect"]?.replace(installed, checkout),
		);
		expect(PROBES["ide-detect-fixed-project"]).toBe(
			PROBES["ide-detect-project"]?.replace(installed, checkout),
		);
	});

	test("the unpack step proves every file and the untouched installed app", () => {
		const cli = checkoutCli(fakeCheckout());
		expect(Object.keys(cli.record.files).sort()).toEqual([
			"bin/yen",
			"commands/core/ide",
			"lib/ide/common.sh",
		]);
		expect(cli.record.files["lib/ide/common.sh"]).toBe(
			sha256("fixed_common\n"),
		);

		const { result, runDir } = runExtract(cli, cli.archive);

		expect(result.stderr).toBe("");
		expect(result.status).toBe(0);
		expect(result.stdout).toContain("cli_files_checked=3\n");
		expect(result.stdout).toContain("installed_codesign=verified\n");
		expect(result.stdout).toContain("marker=cli\n");
		expect(
			readFileSync(join(runDir, "cli/yen-cli/lib/ide/common.sh"), "utf8"),
		).toBe("fixed_common\n");
	});

	test("the unpack step fails on an archive with another digest", () => {
		const cli = checkoutCli(fakeCheckout());
		const other = Buffer.concat([cli.archive, Buffer.from("x")]);

		const { result } = runExtract(cli, other);

		expect(result.status).not.toBe(0);
		expect(result.stdout).not.toContain("cli_archive=verified");
	});

	test("the unpack step fails when an unpacked file differs from the checkout", () => {
		const cli = checkoutCli(fakeCheckout());
		const files = {
			...cli.record.files,
			"lib/ide/common.sh": sha256("other\n"),
		};

		const { result } = runExtract(cli, cli.archive, files);

		expect(result.status).not.toBe(0);
		expect(result.stdout).toContain("cli_archive=verified");
		expect(result.stdout).not.toContain("marker=cli");
	});

	test("the unpack step fails when the installed app does not verify", () => {
		const cli = checkoutCli(fakeCheckout());
		const unsigned = join(
			realpathSync(ideTemp("yen-ide-nodevtools-app-")),
			"YEN.app",
		);
		touch(join(unsigned, "Contents", "Info.plist"));

		const { result } = runExtract(cli, cli.archive, cli.record.files, unsigned);

		expect(result.status).not.toBe(0);
		expect(result.stdout).toContain("cli_files_checked=3\n");
		expect(result.stdout).not.toContain("installed_codesign=verified");
	});

	test(
		"a probe command that runs past the limit ends with SIGALRM and names its last step",
		() => {
			const scratch = realpathSync(ideTemp("yen-ide-nodevtools-limit-"));
			const slow = join(scratch, "slow.sh");
			writeFileSync(slow, "wait_here() {\n  sleep 5\n}\nwait_here\n", "utf8");
			const script = probeScript("control", 5, true);
			expect(script).toContain(
				` ${PROBE_COMMAND_LIMIT_SECONDS} '/usr/bin/true' > "${RUN_DIR}/probe-stdout.txt"`,
			);
			const limited = script
				.replace(
					` ${PROBE_COMMAND_LIMIT_SECONDS} '/usr/bin/true' >`,
					` 1 '/bin/bash ${slow}' >`,
				)
				.replaceAll(RUN_DIR, scratch);

			const result = spawnSync("/bin/sh", ["-c", limited], {
				encoding: "utf8",
				env: { NODE_ENV: "test", PATH: "/usr/bin:/bin" },
			});

			expect(result.status).toBe(0);
			expect(result.stdout).toContain("probe_exit=142\n");
			expect(result.stdout).toMatch(/probe_trace_tail=[^\n]*\+wait_here:2;/);
			expect(result.stdout).toContain("probe_identity=0\n");
			expect(result.stdout).toContain("marker=probe\n");
		},
		IDE_CLI_SLOW_TEST_TIMEOUT_MS,
	);

	test("the system-tools step names every file with the shim's digest and records find", () => {
		const usrBin = realpathSync(ideTemp("yen-ide-nodevtools-usrbin-"));
		for (const name of ["git", "python3", "xcrun"]) {
			writeFileSync(join(usrBin, name), "shim\n", "utf8");
		}
		writeFileSync(join(usrBin, "find"), "find\n", "utf8");
		writeFileSync(join(usrBin, "secret"), "shim\n", "utf8");
		chmodSync(join(usrBin, "secret"), 0o000);

		const result = spawnSync("/bin/sh", ["-c", systemToolsScript(usrBin)], {
			encoding: "utf8",
			env: { NODE_ENV: "test", PATH: "/usr/bin:/bin" },
		});

		expect(result.stderr).toBe("");
		expect(result.status).toBe(0);
		expect(result.stdout).toBe(
			[
				`git_sha256=${sha256("shim\n")}`,
				`find_sha256=${sha256("find\n")}`,
				"shim_count=3",
				"shim_names=git,python3,xcrun",
				"marker=system-tools",
				"",
			].join("\n"),
		);
		expect(() => systemToolsScript("/usr/bin; true")).toThrow("unsafe folder");
	});

	test("the unpack step refuses an unsafe path or an empty file list", () => {
		const digest = "0".repeat(64);
		expect(() => cliExtractScript(digest, { "../x": digest })).toThrow(
			"unsafe CLI path",
		);
		expect(() => cliExtractScript(digest, {})).toThrow("no CLI file digests");
		expect(() => cliExtractScript("bad", { "bin/yen": digest })).toThrow(
			"bad CLI archive digest",
		);
	});

	test("a checkout whose CLI differs from HEAD is refused", () => {
		const repo = fakeCheckout();
		writeFileSync(join(repo, "yen-cli/lib/ide/common.sh"), "edited\n", "utf8");

		expect(() => checkoutCli(repo)).toThrow("yen-cli differs from HEAD");
	});
});
