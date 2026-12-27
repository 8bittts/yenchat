import { expect, setDefaultTimeout, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { ENGINE_DIR } from "../scripts/lib/third-party-components";
import {
	ANSWERS_FILE,
	fixedAnswers,
} from "../scripts/rebuild/135-vt-config-answers";
import { REPO_ROOT } from "../scripts/rebuild/lib/host";
import { CRASHES } from "../scripts/rebuild/lib/vt-config-cases";
import {
	COMMANDS_FILE,
	configFields,
	configurationCommands,
	configurationValues,
	VALUES_FILE,
} from "../scripts/rebuild/lib/vt-config-keys";
import { Oracle } from "../scripts/rebuild/lib/vt-config-oracle";
import {
	configUsage,
	USAGE_FILE,
} from "../scripts/rebuild/lib/vt-config-usage";

setDefaultTimeout(120_000);

const read = (path: string) => readFileSync(join(REPO_ROOT, path), "utf8");

test("the Swift settings match the pinned engine source", () => {
	expect(configFields()).toHaveLength(214);
	expect(read(VALUES_FILE) === configurationValues()).toBe(true);
	expect(read(COMMANDS_FILE) === configurationCommands()).toBe(true);
});

test("the table of readers covers every setting and matches the sources", () => {
	const table = JSON.parse(read(USAGE_FILE));
	expect(Object.keys(table)).toHaveLength(214);
	expect(table).toEqual(configUsage());
});

test("the first config file is the engine's template", () => {
	const engine = read(`${ENGINE_DIR}/src/config/config-template`);
	const swift = read("yen-vt/Sources/YenVT/ConfigurationTemplate.swift");
	const text = swift.split('"""\n')[1]?.replace(/^ {8}/gm, "").trimEnd();
	expect(engine.length).toBeGreaterThan(1000);
	expect(text).toBe(engine.trimEnd().replace("{[path]s}", "\\(path)"));
});

test("the recorded answers are still the engine's", async () => {
	expect(read(ANSWERS_FILE) === (await fixedAnswers())).toBe(true);
});

test("the lines without an answer still stop the engine", async () => {
	const oracle = new Oracle();
	try {
		await oracle.prepare();
		const answers = await oracle.all(CRASHES.map((line) => ({ in: line })));
		expect(answers.map(({ err }) => err)).toEqual(CRASHES.map(() => "crash"));
	} finally {
		oracle.close();
	}
});
