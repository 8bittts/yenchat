import { describe, expect, test } from "bun:test";
import { readFileSync, rmSync } from "node:fs";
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
			expect(zshrc).toContain("yen_deferred_init=");
		} finally {
			rmSync(fixture.home, { recursive: true, force: true });
		}
	});
});
