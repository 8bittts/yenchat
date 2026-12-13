import { describe, expect, test } from "bun:test";
import { readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { makeFixture } from "../scripts/rebuild/lib/fixture-shell";

const repoRoot = join(import.meta.dir, "..");

describe("runtime capture fixture probe", () => {
	test("yen web status treats the signed verify copy as a running YEN app", () => {
		const web = readFileSync(
			join(repoRoot, "yen-cli/commands/core/web"),
			"utf8",
		);
		expect(web).toContain("pgrep -x yenverify");
		expect(web).toContain("/YENVerify.app/Contents/MacOS/yenverify");
		expect(web).toContain("*/YENVerify.app/Contents/Resources)");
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
			expect(zshrc).toContain('"$YEN_BIN_DIR/yen" web status');
			expect(zshrc).toContain("yen_web_status_exit=");
			expect(zshrc).toContain('TERM_PROGRAM=other "$YEN_BIN_DIR/yen" reload');
			expect(zshrc).toContain("yen_reload_other_exit=");
			expect(zshrc).toContain("yen_welcome_nested=");
			expect(zshrc).toContain("yen_sudo_fn=");
			const config = readFileSync(
				join(
					fixture.home,
					"Library/Application Support/com.yenchat.yen/config.yen",
				),
				"utf8",
			);
			expect(config).toContain(
				"shell-integration-features = cursor:blink,path,title,sudo",
			);
			expect(zshrc).toContain("yen_y_fn=");
			expect(zshrc).toContain("fake-resources/bin/browse");
			expect(zshrc).toContain("web open");
			expect(zshrc).toContain("yen_web_open_exit=");
			expect(zshrc).toContain("web open --split");
			expect(zshrc).toContain("yen_web_reload_split_closed_exit=");
			expect(zshrc).toContain("web back --target split");
			expect(zshrc).toContain("yen_web_back_split_closed_exit=");
			expect(zshrc).toContain("yen_web_close_automatic_exit=");
			expect(zshrc).toContain("pane cwd");
			expect(zshrc).toContain("_p1_link_lines");
			expect(zshrc).toContain("link-lines-printed");
			expect(zshrc).toContain("link-term-size.txt");
			expect(zshrc).toContain("https://link-fixture.invalid/");
			expect(zshrc).toContain("mailto:fixture@link-fixture.invalid");
			expect(zshrc).not.toContain("terminal-link-fixture@yen.chat");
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
