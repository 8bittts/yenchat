import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { spawn, spawnSync } from "node:child_process";
import { readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { LiveIde, out, until } from "./fixtures/ide-live";
import {
	createIdeTemp,
	IDE_CLI_SLOW_TEST_TIMEOUT_MS,
} from "./fixtures/ide-temp";

const { ideTemp } = createIdeTemp();

// A live language server by its contracts
// (_docs/12-commands.md, the EIF rows of rebuild/rows/entry-ide-flags.jsonl).

let p: LiveIde;
beforeEach(() => {
	p = new LiveIde(ideTemp("yen-ide-server-"));
});
afterEach(() => p.remove());

describe("a language server", () => {
	const log = () => join(p.root, "lsp.log");
	const override = () => ({
		LSP_LOG: log(),
		YEN_IDE_LSP_SERVER_CMD: `python3 ${join(import.meta.dir, "fixtures/lsp-recorder.py")}`,
		YEN_IDE_LSP_SERVER_EXTENSIONS: ".ts",
		YEN_IDE_LSP_SERVER_LABEL: "recorder",
		YEN_IDE_LSP_SERVER_LANGUAGE_ID: "typescript",
	});
	const state = (env: Record<string, string>) => {
		const text = p.ok(["lsp", "status", "--format", "env"], env).stdout;
		const get = (name: string) =>
			new RegExp(`YEN_IDE_LSP_${name}='([^']*)'`).exec(text)?.[1];
		return [get("STATE"), get("PROTOCOL_STATUS"), get("RESOLUTION_STATUS")];
	};
	beforeEach(() => {
		p.write({
			"a.ts": "export const one = 1;\nconsole.log(one);\n",
			"package.json": "{}",
		});
		p.ok(["lsp", "trust"]);
	});
	afterEach(() => {
		rmSync(`${log()}.hold`, { force: true });
		p.call(["lsp", "stop"], override());
	});

	/** `lsp start` in the background, with the server held until the test removes the hold file. */
	const startHeld = (env: Record<string, string>) => {
		writeFileSync(`${log()}.hold`, "");
		const start = spawn(join(p.resources, "bin/yen"), ["ide", "lsp", "start"], {
			cwd: p.project,
			env: {
				...env,
				HOME: p.home,
				NODE_ENV: "test",
				PATH: `${p.path}:/usr/bin:/bin:/usr/sbin:/sbin`,
				TMPDIR: p.sockets,
				YEN_IDE_STATE_DIR: p.state,
			},
			stdio: "ignore",
		});
		return new Promise((done) => start.on("close", done));
	};

	test(
		"waits for the server's first answer as long as YEN_IDE_LSP_INIT_TIMEOUT says",
		async () => {
			// Held past the 8-second default, released inside the given limit.
			const ended = startHeld({
				...override(),
				YEN_IDE_LSP_INIT_TIMEOUT: "60",
			});
			await Bun.sleep(9_000);
			rmSync(`${log()}.hold`);
			expect(await ended).toBe(0);
			expect(state(override())).toEqual(["running", "ready", "override"]);
		},
		{ timeout: IDE_CLI_SLOW_TEST_TIMEOUT_MS },
	);

	test(
		"fails the start when the server does not answer within YEN_IDE_LSP_INIT_TIMEOUT",
		async () => {
			// A start that reaches its wait late, as on a loaded host: the first
			// `mktemp`, just before the server is launched, takes 4 seconds.
			p.onPath(
				"mktemp",
				'[ -e "$0.slow" ] || { : > "$0.slow"; /bin/sleep 4; }\nexec /usr/bin/mktemp "$@"',
			);
			// The server answers 4 seconds after initialize reaches it: past the
			// 1-second limit and inside the 8-second default, so only a start
			// that applies the limit fails. No timer here races the start.
			const ended = startHeld({
				...override(),
				LSP_INIT_DELAY: "4",
				YEN_IDE_LSP_INIT_TIMEOUT: "1",
			});
			rmSync(`${log()}.hold`);
			expect(await ended).toBe(1);
			expect(state(override())[1]).not.toBe("ready");
		},
		{ timeout: IDE_CLI_SLOW_TEST_TIMEOUT_MS },
	);

	test(
		"goes from starting to ready to stopped, and says how it was found",
		async () => {
			const env = override();
			expect(state(env)).toEqual(["stopped", "inactive", "override"]);
			// The server stays held while the checks below run, and on a busy
			// machine they can take longer than the 8-second default for its
			// first answer, so the start gets a limit no hold reaches.
			const ended = startHeld({ ...env, YEN_IDE_LSP_INIT_TIMEOUT: "100" });
			expect(await until(() => state(env)[1] === "booting")).toBe(true);
			// The daemon itself records that its server has not answered yet.
			const file = /LSP_STATE_FILE='([^']+)'/.exec(
				p.ok(["lsp", "status", "--format", "env"], env).stdout,
			)?.[1];
			const recorded = /^status=(.*)$/m.exec(readFileSync(`${file}`, "utf8"));
			expect(recorded?.[1]).toBe("starting");
			const early = p.call(["lsp", "hover", "a.ts:1:1"], env);
			expect([early.status, out(early).includes("booting")]).toEqual([1, true]);
			rmSync(`${log()}.hold`);
			expect(await ended).toBe(0);
			expect(state(env)).toEqual(["running", "ready", "override"]);
			p.ok(["lsp", "stop"], env);
			expect(state(env).slice(0, 2)).toEqual(["stopped", "inactive"]);

			expect(state({})[2]).toBe("unavailable-server");
			p.onPath("typescript-language-server");
			expect(state({})[2]).toBe("resolved");
		},
		{ timeout: IDE_CLI_SLOW_TEST_TIMEOUT_MS },
	);

	test(
		"gets the position that the user gives, in each form",
		() => {
			const env = override();
			p.ok(["lsp", "start"], env);
			const asked = (...args: string[]) => {
				rmSync(log(), { force: true });
				const text = out(p.ok(["lsp", ...args], env));
				const sent = JSON.parse(
					readFileSync(log(), "utf8").split("\n")[0] ?? "",
				);
				const { position, range, context } = sent.params;
				return {
					context,
					method: sent.method,
					position: position ?? range.start,
					text,
				};
			};
			// The user counts from 1 and the protocol from 0.
			const place = { character: 13, line: 0 };
			const FORMS = [
				["a.ts:1:14"],
				["--file", "a.ts", "--line", "1", "--col", "14"],
				["--file", "a.ts", "--line", "1", "--column", "14"],
			];
			const METHODS: [string, string][] = [
				["code-actions", "codeAction"],
				["codeactions", "codeAction"],
				["definition", "definition"],
				["hover", "hover"],
				["references", "references"],
				["refs", "references"],
			];
			for (const form of FORMS)
				for (const [verb, method] of METHODS) {
					const got = asked(verb, ...form);
					expect([verb, got.method, got.position]).toEqual([
						verb,
						`textDocument/${method}`,
						place,
					]);
				}
			expect(asked("refs", "a.ts:1:14").text).toMatch(/^Results: +2$/m);
			for (const flag of ["--exclude-declaration", "--no-declaration"]) {
				const { context, text } = asked("references", "a.ts:1:14", flag);
				expect([flag, context.includeDeclaration]).toEqual([flag, false]);
				expect(text).toContain("a.ts:2:13");
				expect(text).toMatch(/^Results: +1$/m);
			}
			expect(p.call(["lsp", "rename", "a.ts:1:14"], env).status).toBe(1);
		},
		{ timeout: IDE_CLI_SLOW_TEST_TIMEOUT_MS },
	);
});

describe("the limit for the server's first answer", () => {
	const limit = (value: string | undefined) => {
		const r = spawnSync(
			"/bin/bash",
			[
				"-c",
				'source "$1"; lsp_init_timeout_seconds',
				"_",
				join(import.meta.dir, "../yen-cli/lib/ide/lsp.sh"),
			],
			{
				encoding: "utf8",
				env: {
					NODE_ENV: "test",
					PATH: "/usr/bin:/bin",
					...(value === undefined ? {} : { YEN_IDE_LSP_INIT_TIMEOUT: value }),
				},
			},
		);
		expect(r.status).toBe(0);
		return r.stdout;
	};

	test.each(["1", "60", "3600"])("takes %s whole seconds", (value) => {
		expect(limit(value)).toBe(`${value}\n`);
	});

	test.each([
		["unset", undefined],
		["empty", ""],
		["zero", "0"],
		["negative", "-5"],
		["not a number", "abc"],
		["a fraction", "1.5"],
		["a leading zero", "010"],
		["a space", " 10"],
		["above 3600", "3601"],
		["far above 3600", "99999"],
	] as const)("falls back to the 8-second default when %s", (_name, value) => {
		expect(limit(value)).toBe("8\n");
	});
});
