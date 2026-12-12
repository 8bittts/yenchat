import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { join } from "node:path";
import { type Json, LiveIde, out } from "./fixtures/ide-live";
import {
	createIdeTemp,
	IDE_CLI_SLOW_TEST_TIMEOUT_MS,
} from "./fixtures/ide-temp";

const { ideTemp } = createIdeTemp();

// A live debugger and a tracked container by their contracts
// (_docs/12-commands.md, the EIF rows of rebuild/rows/entry-ide-flags.jsonl).

let p: LiveIde;
beforeEach(() => {
	p = new LiveIde(ideTemp("yen-ide-debug-"));
});
afterEach(() => p.remove());

describe("a managed debug session", () => {
	const SOURCE = `def inner(value):
    doubled = value * 2
    again = doubled + 1
    return again


def outer():
    first = inner(21)
    return first


outer()
`;
	beforeEach(() => {
		p.write({ "main.py": SOURCE });
		p.ok(["debug", "trust"]);
		p.ok(["debug", "start", "main.py:2", "--managed"]);
	});
	afterEach(() => {
		p.call(["debug", "stop"]);
	});

	const at = (r: Json) =>
		/main\.py:(\d+)/.exec(`${(r.session as Json).lastStopLocation}`)?.[1];
	const move = (...words: string[]) => at(p.json(["debug", ...words]));

	test(
		"a short verb does what its long verb does",
		() => {
			/** Where each verb leaves the program, and what the debugger said. */
			const walk = (verbs: string[]) =>
				verbs.map((verb) => {
					const r = p.json(["debug", verb]);
					return [at(r), (r.outputExcerpt as string[]).join("\n")];
				});
			const long = walk(["stack", "out", "next", "step", "continue"]);
			p.ok(["debug", "stop"]);
			p.ok(["debug", "start", "main.py:2", "--managed"]);
			expect(walk(["bt", "finish", "n", "s", "c"])).toEqual(long);
			// The stack names the frames from the program to the stopped line.
			expect(long[0]?.[1]).toMatch(/outer\(\)[\s\S]*inner\(/);
			// `out` runs to the function's return, and `next` goes on in its caller.
			expect(long.slice(1, 3).map(([line]) => line)).toEqual(["4", "9"]);
		},
		{ timeout: IDE_CLI_SLOW_TEST_TIMEOUT_MS },
	);

	test(
		"inspect, breakpoints and watches act on the live program",
		() => {
			expect(
				JSON.stringify(p.json(["debug", "inspect", "value + 1"])),
			).toContain("22");
			/** Each action, such as `watch-add`, answers with the session after it. */
			const act = (action: string, ...words: string[]): Json[] => {
				const { session } = p.json(["debug", ...action.split("-"), ...words]);
				return action.startsWith("watch")
					? session.watches
					: session.breakpoints;
			};
			const before = act("breakpoint-list");
			for (const [unbreak, unwatch] of [
				["breakpoint-remove", "watch-remove"],
				...["rm", "delete"].map((v) => [`breakpoint-${v}`, `watch-${v}`]),
			] as [string, string][]) {
				const points = act("breakpoint-add", "main.py:9");
				expect(points.slice(0, -1)).toEqual(before);
				expect(points.at(-1)?.location).toBe("main.py:9");
				expect(act(unbreak, `${points.at(-1)?.id}`)).toEqual(before);

				const [watch, ...others] = act("watch-add", "value * 10");
				expect([watch?.expression, others]).toEqual(["value * 10", []]);
				expect(watch?.lastValue).toMatch(/\b210\b/);
				expect(act(unwatch, `${watch?.id}`)).toEqual([]);
			}
			expect(act("watch-list")).toEqual([]);
			// The program stops at a new breakpoint.
			p.ok(["debug", "breakpoint", "add", "main.py:9"]);
			expect(move("continue")).toBe("9");
		},
		{ timeout: IDE_CLI_SLOW_TEST_TIMEOUT_MS },
	);

	test(
		"transcript --tail, the dashboard and the list of trusted roots",
		() => {
			p.ok(["debug", "inspect", "value"]);
			const all = p.ok(["debug", "transcript"]).stdout.trimEnd().split("\n");
			const tail = p.ok(["debug", "transcript", "--tail", "3"]).stdout;
			expect(tail.trimEnd().split("\n")).toEqual(all.slice(-3));
			const boards = ["tui", "ui", "dashboard"].map((verb) =>
				out(p.ok(["debug", verb])),
			);
			for (const board of boards) {
				expect(board).toContain("main.py:2");
				expect(board).toContain("doubled = value * 2");
			}
			for (const verb of ["trusted", "list-trusted"])
				expect(out(p.ok(["debug", verb]))).toContain(p.project);
			p.ok(["debug", "untrust"]);
			expect(out(p.ok(["debug", "list-trusted"]))).not.toContain(p.project);
		},
		{ timeout: IDE_CLI_SLOW_TEST_TIMEOUT_MS },
	);

	test(
		"the named actions are the only ones a session takes",
		() => {
			for (const [group, sub] of [
				["breakpoint", "toggle"],
				["watch", "toggle"],
			] as [string, string][])
				expect(p.call(["debug", group, sub]).status).toBe(1);
			expect(
				p.call(["debug", "start", "main.py:2", "--tool", "gdb"]).status,
			).toBe(1);
		},
		{ timeout: IDE_CLI_SLOW_TEST_TIMEOUT_MS },
	);
});

describe("debug status --devcontainer", () => {
	const hash = (text: string) =>
		createHash("sha256").update(text).digest("hex");
	const SPEC = { name: "c", workspaceFolder: "/work" };
	/** A container that YEN started and tracks, seen through a stand-in. */
	const track = (identity: string) => {
		p.write({ ".devcontainer/devcontainer.json": JSON.stringify(SPEC) });
		p.write({ "app.js": "let a = 1;\n", "package.json": "{}" });
		p.write(
			{
				[`devcontainer/${hash(identity)}/state.env`]: [
					"status=running",
					`root=${p.project}`,
					`cli=${join(p.path, "devcontainer")}`,
					`spec=${join(p.project, ".devcontainer/devcontainer.json")}`,
					"unsafe=none",
					"started_at=2026-01-01T00:00:00Z",
					"health=healthy",
					"workspace_folder=/work",
					"forward_ports=",
					"",
				].join("\n"),
			},
			p.state,
		);
	};
	const container = (works: boolean) =>
		p.onPath(
			"devcontainer",
			works
				? '[ "$1" = exec ] && { shift 3; exec "$@"; }; echo 1.0.0'
				: '[ "$1" = exec ] && exit 1; echo 1.0.0',
		);
	const env = () => {
		const cli = join(p.path, "devcontainer");
		return {
			YEN_IDE_DEVCONTAINER_CMD: cli,
			YEN_IDE_REMOTE_DEVCONTAINER_CMD: cli,
		};
	};
	const context = (...target: string[]) => {
		const s = p.json(["debug", "status", ...target, "--devcontainer"], env());
		const c = s.devcontainerContext as Json;
		return [s.executionTarget, c.health, c.debugExecutionAvailable];
	};

	test(
		"the target is the workspace unless the user names the container",
		() => {
			container(true);
			track(p.project);
			p.ok(["devcontainer", "trust"], env());
			expect(p.json(["debug", "status"], env()).executionTarget).toBe(
				"workspace",
			);
			expect(context()).toEqual(["devcontainer", "healthy", true]);
		},
		{ timeout: IDE_CLI_SLOW_TEST_TIMEOUT_MS },
	);

	test(
		"a container that runs no command is unhealthy and takes no debugger",
		() => {
			container(false);
			track(p.project);
			p.ok(["devcontainer", "trust"], env());
			expect(context()).toEqual(["devcontainer", "unhealthy", false]);
		},
		{ timeout: IDE_CLI_SLOW_TEST_TIMEOUT_MS },
	);

	test(
		"a container on another host says what failed: the link, the command or the spec",
		() => {
			const remote = `ssh://dev@example.test${p.project}`;
			const ssh = (body: string) => p.onPath("ssh", body);
			const PASS = '[ "$1" = -p ] && shift 2; shift; exec "$@"';
			ssh(PASS);
			container(true);
			track(remote);
			p.ok(["devcontainer", "trust", remote], env());
			const health = () => context(remote).slice(1);
			expect(health()).toEqual(["tracked-remote", true]);
			container(false);
			expect(health()).toEqual(["remote-exec-failed", false]);
			container(true);
			p.write({
				".devcontainer/devcontainer.json": JSON.stringify({
					...SPEC,
					workspaceFolder: "/moved",
				}),
			});
			expect(health()).toEqual(["spec-drift", false]);
		},
		{ timeout: IDE_CLI_SLOW_TEST_TIMEOUT_MS },
	);
});
