import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { spawn } from "node:child_process";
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

	test(
		"goes from starting to ready to stopped, and says how it was found",
		async () => {
			const env = override();
			expect(state(env)).toEqual(["stopped", "inactive", "override"]);
			writeFileSync(`${log()}.hold`, "");
			const start = spawn(
				join(p.resources, "bin/yen"),
				["ide", "lsp", "start"],
				{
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
				},
			);
			const ended = new Promise((done) => start.on("close", done));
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
