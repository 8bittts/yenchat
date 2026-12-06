import { expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { stripVTControlCharacters } from "node:util";

const banner = "yen-terminal/customizations/shell-integration/yen-welcome.sh";

test("the welcome logo and text start in the prompt column", () => {
	const run = spawnSync("sh", [banner], {
		encoding: "utf8",
		env: {
			NODE_ENV: "test",
			PATH: "/usr/bin:/bin",
			YEN_RESOURCES_DIR: "public/stable",
		},
	});
	expect(run.status).toBe(0);
	const lines = stripVTControlCharacters(run.stdout)
		.split("\n")
		.filter(Boolean);
	expect(lines.length).toBe(6);
	for (const line of lines) expect(line).toMatch(/^\S/);
});
