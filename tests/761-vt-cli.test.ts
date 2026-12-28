import { expect, setDefaultTimeout, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { cliFiles } from "../scripts/rebuild/138-vt-cli-answers";
import { REPO_ROOT } from "../scripts/rebuild/lib/host";

setDefaultTimeout(180_000);

test("the recorded command line answers, theme preview, help texts and terminfo entry are still the engine's", async () => {
	const files = Object.entries(await cliFiles());
	expect(files).toHaveLength(4);
	for (const [path, text] of files)
		expect([
			path,
			readFileSync(join(REPO_ROOT, path), "utf8") === text,
		]).toEqual([path, true]);
});
