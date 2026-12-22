import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { makeFixture } from "../scripts/rebuild/lib/fixture-shell";

describe("runtime capture fixture probe", () => {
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
