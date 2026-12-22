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
});
