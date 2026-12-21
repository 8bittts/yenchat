import { describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import {
	mkdirSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { installShellIntegration } from "./fixtures/engine-shell";
import { scratch, underScript, zshrc } from "./fixtures/scripted-pane";

// The cursor style that Settings shows is the style the prompt shows, before
// and after the first save. Settings writes `no-cursor`; a config that it
// never saved has no `shell-integration-features` line, so the engine's own
// default must be the same. The engine names the features that are on in
// YEN_SHELL_FEATURES, and its scripts change the cursor only for `cursor`. An
// explicit `cursor` in the user's file still turns the engine's bar on.

const ROOT = join(import.meta.dir, "..");
const PATCH = "shell-integration-cursor-default";
const ESC = "\x1b";
/** DECSCUSR: any request for a cursor shape. */
const SHAPE = new RegExp(`${ESC}\\[\\d* q`, "g");

/** The three places of the pinned engine's Config.zig that the default owns, after the branding pass. */
const UPSTREAM = `/// The style of the cursor.
///
/// Note that shell integration will automatically set the cursor to a bar at
/// a prompt, regardless of this configuration. You can disable that behavior
/// by specifying \`shell-integration-features = no-cursor\` or disabling shell
/// integration entirely.
///
@"cursor-style": terminal.CursorStyle = .block,

/// Available features:
///
///   * \`cursor\` - Set the cursor to a bar at the prompt.
///
///   * \`sudo\` - Set sudo wrapper to preserve terminfo.
@"shell-integration-features": ShellIntegrationFeatures = .{},

pub const Other = packed struct {
    cursor: bool = true,
};

pub const ShellIntegrationFeatures = packed struct {
    cursor: bool = true,
    sudo: bool = false,
    title: bool = true,
};
`;

function patch(source: string) {
	const dir = mkdtempSync(join(tmpdir(), "yen-cursor-default-"));
	try {
		const file = join(dir, "ghostty/src/config/Config.zig");
		mkdirSync(join(dir, "ghostty/src/config"), { recursive: true });
		writeFileSync(file, source);
		const r = spawnSync(
			"/bin/bash",
			[
				"-c",
				'set -euo pipefail; cd "$1"; PATCH_FILE_UTIL="$2/scripts/lib/patch-file.py"; PATCHES_DIR="$2/scripts/lib/patches"; source "$2/scripts/lib/overlay-patch-runtime.sh"; apply_overlay_patch "$3"',
				"t",
				dir,
				ROOT,
				PATCH,
			],
			{ encoding: "utf8" },
		);
		return {
			status: r.status,
			log: `${r.stdout}${r.stderr}`,
			text: readFileSync(file, "utf8"),
		};
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
}

describe("the engine's default for the cursor feature", () => {
	test("is off, in the value and in the option's documentation", () => {
		const r = patch(UPSTREAM);
		expect(r.status, r.log).toBe(0);
		expect(r.text).toContain(
			"pub const ShellIntegrationFeatures = packed struct {\n    cursor: bool = false,\n    sudo: bool = false,\n    title: bool = true,\n",
		);
		expect(r.text).toContain(
			"pub const Other = packed struct {\n    cursor: bool = true,\n",
		);
		expect(r.text).not.toContain("will automatically set the cursor to a bar");
		expect(r.text).toContain("`shell-integration-features = cursor`");
		const again = patch(r.text);
		expect(again.status, again.log).toBe(0);
		expect(again.text).toBe(r.text);
	});

	test("fails closed when the engine moves the feature", () => {
		const r = patch(
			UPSTREAM.replace(
				"ShellIntegrationFeatures = packed struct {\n    cursor",
				"ShellIntegrationFeatures = packed struct {\n    shape: bool = true,\n    cursor",
			),
		);
		expect(r.status).not.toBe(0);
	});

	test("is applied with YEN's other option defaults, and Settings has the same one", () => {
		expect(
			readFileSync(
				join(ROOT, "scripts/lib/overlay-phases/07-patches.sh"),
				"utf8",
			),
		).toMatch(new RegExp(`^apply_overlay_patch ${PATCH}$`, "m"));
		expect(
			readFileSync(
				join(
					ROOT,
					"yen-terminal/overlays/macos/Sources/Features/Settings/ManagedConfigSetting.swift",
				),
				"utf8",
			),
		).toContain('static let defaultShellIntegrationFeatures = "no-cursor"');
	});
});

/** The cursor shapes that a pane with these features asks for in 2 prompts. */
function shapes(shell: "bash" | "zsh", features: string) {
	const { dir, env } = scratch("yen-prompt-cursor-");
	try {
		installShellIntegration(join(dir, "res/shell-integration"));
		const lines = ["true", "echo reached=yes >> $T_DIR/out", "exit"];
		const over = { ...env, YEN_SHELL_FEATURES: features };
		if (shell === "zsh") {
			writeFileSync(
				join(dir, "z/.zshrc"),
				zshrc().replace(/^source .*integration\.zsh"$/m, ""),
			);
			writeFileSync(join(dir, "lines"), `${lines.join("\n")}\n`);
		} else
			writeFileSync(
				join(dir, "bashrc"),
				'source "$YEN_RESOURCES_DIR/shell-integration/bash/yen.bash"\n',
			);
		const pane =
			shell === "zsh"
				? underScript(
						dir,
						{
							...over,
							ZDOTDIR: join(dir, "res/shell-integration/zsh"),
							YEN_ZSH_ZDOTDIR: join(dir, "z"),
						},
						"/bin/zsh -d -i",
					)
				: underScript(
						dir,
						over,
						`/bin/bash --noprofile --rcfile '${join(dir, "bashrc")}' -i`,
						lines,
					);
		expect(pane.out).toEqual({ reached: "yes" });
		expect(pane.tty).toContain(`${ESC}]133;`);
		return new Set(pane.tty.match(SHAPE) ?? []);
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
}

describe("a prompt", () => {
	for (const shell of ["zsh", "bash"] as const) {
		test(`in ${shell} asks for no cursor shape with YEN's default features`, () => {
			expect(shapes(shell, "path,title")).toEqual(new Set());
		}, 70_000);

		test(`in ${shell} shows the engine's bar when the user turns cursor on`, () => {
			expect(shapes(shell, "cursor:blink,path,title")).toContain(`${ESC}[5 q`);
		}, 70_000);
	}
});
