// The app that hosts the native tests reads the config that YEN.xctestplan
// names. When that file is missing, the host's terminal starts in the
// inherited folder and macOS can ask for access to it during a run, so the
// lane runner writes the file before it starts xcodebuild.

import { afterAll, expect, test } from "bun:test";
import {
	existsSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
	runTestHost,
	TEST_HOST_CONFIG,
} from "../scripts/rebuild/50-native-lanes";

const scratch = mkdtempSync(join(tmpdir(), "yen-453-"));
afterAll(() => rmSync(scratch, { recursive: true, force: true }));

const show = (config: string) =>
	runTestHost(["/bin/cat", config], {}, config).stdout.toString();

test("a missing config exists by the time the test host starts", () => {
	const config = join(scratch, "new/testing_config.yen");
	expect(show(config)).toBe("working-directory = /tmp/YEN\n");
});

test("a config that exists is left as it is", () => {
	const config = join(scratch, "testing_config.yen");
	writeFileSync(config, "font-size = 9\n");
	expect(show(config)).toBe("font-size = 9\n");
});

test("the file is the one the test plan names, and xcodebuild starts only through it", () => {
	const root = join(import.meta.dir, "..");
	const plan = join(root, "yen-app/derivations/macos/YEN.xctestplan.diff");
	expect(existsSync(plan)).toBe(true);
	expect(readFileSync(plan, "utf8").replaceAll("\\/", "/")).toContain(
		`"${TEST_HOST_CONFIG}"`,
	);
	const runner = readFileSync(
		join(root, "scripts/rebuild/50-native-lanes.ts"),
		"utf8",
	);
	expect(runner.match(/\["xcodebuild"/g)).toHaveLength(1);
	expect(runner).toMatch(/runTestHost\(\s*\["xcodebuild"/);
});
