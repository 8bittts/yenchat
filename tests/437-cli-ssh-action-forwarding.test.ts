import { afterEach, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { CliBundle } from "./fixtures/cli-bundle";
import { installShellIntegration } from "./fixtures/engine-shell";
import { underScript, zshrc } from "./fixtures/scripted-pane";

// The engine's shell integration of every shell wraps `ssh` as
// `"$YEN_BIN_DIR/yen" +ssh [--forward-env=false] [--terminfo=false] -- ARGS`
// when an ssh feature is on, and YEN_BIN_DIR is Resources/bin, where the YEN
// CLI lives. The `+ssh` and `+ssh-cache` actions belong to the app
// executable, so the CLI hands them over with every argument unchanged: it
// adds no ssh option and changes none. Every other engine action, such as
// `yen +list-themes`, belongs to the app executable as well, and the engine
// decides which actions exist and which are hidden.

const ROOT = join(import.meta.dir, "..");
const bundles: CliBundle[] = [];
afterEach(() => {
	for (const b of bundles.splice(0)) b.remove();
});

/** A bundle whose app executable records its arguments and exits with 7. */
function bundle(): CliBundle {
	const app = new CliBundle();
	bundles.push(app);
	app.infoPlist({ CFBundleExecutable: "yen" });
	app.stub(join(app.contents, "MacOS/yen"), "app", "exit 7");
	return app;
}

describe("yen +ssh and +ssh-cache", () => {
	for (const args of [
		["+ssh", "--terminfo=false", "--", "mini", "-p", "2222", "uptime"],
		["+ssh", "--forward-env=false", "--terminfo=false", "--", "host"],
		["+ssh-cache", "--host=user@mini"],
		["+ssh-cache", "--clear"],
	])
		test(`hands ${args.join(" ")} to the app executable unchanged`, () => {
			const app = bundle();
			const r = app.run(args);
			expect(r.status).toBe(7);
			expect(app.calls()).toEqual([["app", ...args]]);
		});

	test("fails with a message and runs nothing when the bundle cannot name its executable", () => {
		const app = new CliBundle();
		bundles.push(app);
		const r = app.run(["+ssh", "--", "mini"]);
		expect(r.status).toBe(1);
		expect(r.stderr).toContain("+ssh");
		expect(app.calls()).toEqual([]);
	});

	test("and every other action are the privileged-action surface baseline", () => {
		const out = join(mkdtempSync(join(bundle().root, "surface-")), "s.txt");
		const r = spawnSync(
			"/bin/bash",
			[
				"-c",
				'source "$1"; snapshot_privileged_action_surface "$2" "$3" "$4"',
				"t",
				join(ROOT, "scripts/lib/privileged-surface-utils.sh"),
				out,
				join(ROOT, "yen-cli/bin/yen"),
				join(
					ROOT,
					"yen-terminal/overlays/macos/Sources/Features/App Intents/IntentPermission.swift",
				),
			],
			{ encoding: "utf8" },
		);
		expect(r.status, r.stderr).toBe(0);
		const snapshot = readFileSync(out, "utf8");
		const baseline = readFileSync(
			join(ROOT, "scripts/lib/privileged-action-surface-baseline.txt"),
			"utf8",
		).replace(/^(#.*)?\n/gm, "");
		expect(snapshot).toContain("cli-case:+*->app-action\n");
		expect(snapshot).toBe(baseline);
	});
});

describe("every engine action", () => {
	for (const args of [
		["+list-themes", "--plain"],
		["+list-fonts", "--family=JetBrains Mono"],
		["+list-keybinds", "--default", "--plain"],
		["+list-colors"],
		["+list-actions", "--docs"],
		["+edit-config"],
		["+validate-config", "--config-file=/tmp/a b\n$(id).yen"],
		["+show-face", "--string=é 漢"],
		["+help"],
		["+not-an-action", "", "+list-fonts"],
	])
		test(`${args[0]} goes to the app executable unchanged`, () => {
			const app = bundle();
			const r = app.run(args);
			expect(r.status).toBe(7);
			expect(app.calls()).toEqual([["app", ...args]]);
		});

	test("keeps standard input, output and error", () => {
		const app = bundle();
		app.script(
			join(app.contents, "MacOS/yen"),
			"cat; echo problem >&2; exit 3",
		);
		const r = app.run(["+list-colors"], { input: "a\0b\n" });
		expect([r.status, r.stdout, r.stderr]).toEqual([3, "a\0b\n", "problem\n"]);
	});

	test("is a plus sign and a name of lowercase letters and hyphens", () => {
		const app = bundle();
		for (const word of [
			"+",
			"+-",
			"+List-Themes",
			"+LIST",
			"+list_themes",
			"+list themes",
			"+list-themes\n",
			"+../yen",
			"+é",
			"++list-themes",
		]) {
			const r = app.run([word]);
			expect([word, r.status]).toEqual([word, 1]);
			expect(r.stdout).toContain("Unknown command:");
		}
		expect(app.calls()).toEqual([]);
	});
});

describe("the engine's zsh ssh wrapper in a YEN pane", () => {
	test("reaches the app executable through the CLI", () => {
		const app = bundle();
		const dir = app.root;
		for (const sub of ["work", "tmp", "z"])
			mkdirSync(join(dir, sub), { recursive: true });
		const shells = join(app.resources, "yen/shell-integration");
		installShellIntegration(shells);
		writeFileSync(
			join(dir, "z/.zshrc"),
			zshrc().replace(/^source .*integration\.zsh"$/m, ""),
		);
		writeFileSync(join(dir, "lines"), "ssh mini -p 2222\nexit 0\n");
		const pane = underScript(
			dir,
			{
				HOME: app.home,
				NODE_ENV: "test",
				PATH: "/usr/bin:/bin",
				TERM: "xterm",
				TMPDIR: join(dir, "tmp"),
				T_DIR: dir,
				TERM_PROGRAM: "yen",
				TERM_PROGRAM_VERSION: "2.0.0",
				YEN_BIN_DIR: join(app.resources, "bin"),
				YEN_RESOURCES_DIR: join(app.resources, "yen"),
				YEN_SHELL_FEATURES: "path,ssh-env,title",
				YEN_ZSH_ZDOTDIR: join(dir, "z"),
				ZDOTDIR: join(shells, "zsh"),
			},
			"/bin/zsh -d -i",
		);
		expect(pane.status).toBe(0);
		expect(app.calls()).toEqual([
			["app", "+ssh", "--terminfo=false", "--", "mini", "-p", "2222"],
		]);
	}, 70_000);
});
