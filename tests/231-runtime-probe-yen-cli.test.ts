import { describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import {
	existsSync,
	mkdirSync,
	readdirSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { makeFixture } from "../scripts/rebuild/lib/fixture-shell";

const ADDENDUM = join(
	import.meta.dir,
	"../yen-terminal/customizations/shell-integration/zsh/yen-integration.zsh",
);

/** The text from the line `start` to the first later line `end`, both included. */
function block(text: string, start: string, end: string): string {
	const lines = text.split("\n");
	const from = lines.indexOf(start);
	const to = lines.indexOf(end, from);
	expect(from).toBeGreaterThanOrEqual(0);
	expect(to).toBeGreaterThan(from);
	return lines.slice(from, to + 1).join("\n");
}

describe("runtime capture fixture probe", () => {
	test("the probe's y runs the stub, never the app's own file browser", () => {
		const fixture = makeFixture();
		try {
			const zshrc = readFileSync(join(fixture.zdotdir, ".zshrc"), "utf8");
			const addendum = readFileSync(ADDENDUM, "utf8");
			const app = join(fixture.home, "app/Contents/Resources");
			const opened = join(fixture.home, "file-browser-opened");
			mkdirSync(join(app, "bin"), { recursive: true });
			writeFileSync(join(app, "bin/browse"), `#!/bin/sh\n: > "${opened}"\n`, {
				mode: 0o755,
			});
			const script = [
				block(addendum, "_yen_bundled() {", "}"),
				block(addendum, "function y() {", "}"),
				block(zshrc, "  if (( ${+functions[y]} )); then", "  fi"),
			].join("\n");
			const r = spawnSync("/bin/zsh", ["-f", "-c", script], {
				encoding: "utf8",
				env: {
					NODE_ENV: "test",
					PATH: "/usr/bin:/bin",
					TMPDIR: fixture.home,
					P1_OUT: fixture.out,
					YEN_BIN_DIR: join(app, "bin"),
					YEN_RESOURCES_DIR: join(app, "yen"),
				},
			});
			expect(r.stderr).toBe("");
			expect(existsSync(opened)).toBe(false);
			expect(readFileSync(join(fixture.out, "shell.txt"), "utf8")).toBe(
				`yen_y_cd_pwd=${join(fixture.out, "tree/a/b")}\n`,
			);
		} finally {
			rmSync(fixture.home, { recursive: true, force: true });
		}
	});

	test("the probe shell records $YEN_BIN_DIR/yen version", () => {
		const fixture = makeFixture();
		try {
			const zshrc = readFileSync(join(fixture.zdotdir, ".zshrc"), "utf8");
			expect(zshrc).toContain('"$YEN_BIN_DIR/yen" version');
			expect(zshrc).toContain("yen_cli_exit=");
			expect(zshrc).toContain("yen_cli_version=");
			expect(zshrc).toContain('"$P1_OUT/probe-env"');
			expect(zshrc).toContain("yen_preexec=");
			expect(zshrc).toContain("yen_chpwd=");
			expect(zshrc).toContain("osc133-hook.txt");
			expect(zshrc).toContain("osc7-spaced.txt");
			expect(zshrc).toContain("yen_cd_spaced_pwd=");
			expect(zshrc).toContain("yen_deferred_init=");
			expect(zshrc).toContain('TERM_PROGRAM=other "$YEN_BIN_DIR/yen" reload');
			expect(zshrc).toContain("yen_reload_other_exit=");
			expect(zshrc).toContain("yen_sudo_fn=");
			const config = readFileSync(
				join(
					fixture.home,
					"Library/Application Support/com.yenchat.yen/config.yen",
				),
				"utf8",
			);
			// The engine's own default list plus sudo. A value it does not know,
			// such as cursor:blink, makes it ignore the whole line.
			expect(config).toContain("shell-integration-features = sudo\n");
			expect(zshrc).toContain("yen_y_fn=");
			expect(zshrc).toContain("fake-resources/bin/browse");
			expect(zshrc).toContain("pane cwd");
		} finally {
			rmSync(fixture.home, { recursive: true, force: true });
		}
	});

	test("the shell features come from the engine: no fixture file sets them", () => {
		const fixture = makeFixture();
		try {
			const files = readdirSync(fixture.home, {
				recursive: true,
				withFileTypes: true,
			}).filter((e) => e.isFile());
			expect(files.length).toBeGreaterThan(0);
			for (const file of files)
				expect(
					readFileSync(join(file.parentPath, file.name), "utf8"),
				).not.toMatch(/YEN_SHELL_FEATURES=/);
		} finally {
			rmSync(fixture.home, { recursive: true, force: true });
		}
	});

	test("the bash entry fixture writes an rcfile marker probe", () => {
		const fixture = makeFixture({ entryShell: "bash" });
		try {
			const bashrc = readFileSync(join(fixture.home, ".bashrc"), "utf8");
			expect(bashrc).toContain("bash-rcfile-marker.txt");
			expect(bashrc).toContain("histfile_exported");
			expect(bashrc).toContain("PROMPT_COMMAND=_p1_bash_probe");
			const config = readFileSync(
				join(
					fixture.home,
					"Library/Application Support/com.yenchat.yen/config.yen",
				),
				"utf8",
			);
			expect(config).toContain("command = direct:/bin/bash --rcfile");
			expect(config).toContain("macos-dock-drop-behavior = new-window");
		} finally {
			rmSync(fixture.home, { recursive: true, force: true });
		}
	});
});
