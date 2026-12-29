import { expect, setDefaultTimeout, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { ENGINE_DIR } from "../scripts/lib/third-party-components";
import {
	ANSWERS_FILE,
	CHAINS_FILE,
	chainedFiles,
	fixedAnswers,
} from "../scripts/rebuild/139-vt-config-answers";
import { REPO_ROOT } from "../scripts/rebuild/lib/host";
import { GUIDE_LINK } from "../scripts/rebuild/lib/vt-cli-help";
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
	ACTIONS_FILE,
	actionUsage,
	answered,
	configUsage,
	engineActions,
	proven,
	USAGE_FILE,
	type Usage,
} from "../scripts/rebuild/lib/vt-config-usage";
import {
	NOT_ON_MACOS,
	OPEN_ACTIONS,
	OPEN_KEYS,
	OPTED_OUT,
	type Open,
} from "../scripts/rebuild/lib/vt-open-answers";
import type { Proof } from "../scripts/rebuild/lib/vt-proofs";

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

test.each(["window-position-x", "window-position-y"])(
	"window position evidence for %s stops at the configured value",
	(key) => {
		const table: Record<string, Usage> = JSON.parse(read(USAGE_FILE));
		expect(table[key]).toMatchObject({
			shows: "arrival",
			by: ["TerminalController.swift showWindow"],
			tests: ["TypedConfigTests.changedSettingsAreTheEngineValues"],
		});
	},
);

test("the table of actions covers every action and matches the sources", () => {
	const table = JSON.parse(read(ACTIONS_FILE));
	expect(Object.keys(table)).toHaveLength(89);
	expect(table).toEqual(actionUsage());
});

test("an answer needs code, and work that is done leaves the open list", () => {
	const open = [{ owner: "x", need: "y", names: ["title"] }];
	expect(() => answered("title", [], [])).toThrow("No code applies title");
	expect(answered("title", [], open)).toMatchObject({ answer: "open" });
	expect(answered("title", ["A.swift b"], [])).toMatchObject({
		answer: "works",
	});
	expect(() => answered("title", ["A.swift b"], open)).toThrow("remove it");
});

test("work that is done names a test that exists", () => {
	const proof = (test: string): Proof[] => [
		{ shows: "effect", tests: [test], names: ["title"] },
	];
	const real = "HostSettingsTests.aConfiguredTitleHidesTheTitlesOfPrograms";
	expect(proven("title", "works", proof(real))).toEqual({
		shows: "effect",
		tests: [real],
	});
	expect(() => proven("title", "works", [])).toThrow("No test proves title");
	expect(() => proven("title", "works", proof(`${real}2`))).toThrow(
		"is not a test",
	);
	expect(() => proven("title", "open", proof(real))).toThrow("title is open");
	for (const file of [USAGE_FILE, ACTIONS_FILE]) {
		const rows: Usage[] = Object.values(JSON.parse(read(file)));
		const done = rows.filter(({ answer }) => answer === "works");
		expect(done.length).toBeGreaterThan(70);
		expect(done.filter(({ tests }) => !tests?.length)).toEqual([]);
	}
});

test("the open work names each setting and action 1 time", () => {
	const names = (list: Open[]) => list.flatMap(({ names }) => names);
	const [keys, actions] = [names(OPEN_KEYS), names(OPEN_ACTIONS)];
	expect(new Set(keys).size).toBe(keys.length);
	expect(new Set(actions).size).toBe(actions.length);
	const known = new Set([
		...configFields().map(({ key }) => key),
		...engineActions(),
	]);
	const all = [...keys, ...actions, ...OPTED_OUT, ...Object.keys(NOT_ON_MACOS)];
	expect(all.filter((name) => !known.has(name))).toEqual([]);
});

test("the first config file is the engine's template with the address of the manual", () => {
	const engine = read(`${ENGINE_DIR}/src/config/config-template`);
	const swift = read("yen-vt/Sources/YenVT/ConfigurationTemplate.swift");
	const text = swift.split('"""\n')[1]?.replace(/^ {8}/gm, "").trimEnd();
	expect(engine.length).toBeGreaterThan(1000);
	expect(engine).toMatch(GUIDE_LINK.engine);
	expect(text).toBe(
		engine
			.trimEnd()
			.replace("{[path]s}", "\\(path)")
			.replace(GUIDE_LINK.engine, GUIDE_LINK.yen),
	);
});

test("the recorded answers are still the engine's", async () => {
	expect(read(ANSWERS_FILE) === (await fixedAnswers())).toBe(true);
});

test("a quoted palette title stops at its first closing quote", async () => {
	const oracle = new Oracle();
	try {
		await oracle.prepare();
		const result = await oracle.ask({
			in: 'command-palette-entry = title:"a"b\\",action:new_tab',
		});
		expect(result).toEqual({
			out: { "command-palette-entry+": ['title:"a",action:"new_tab"'] },
			err: [],
		});
	} finally {
		oracle.close();
	}
});

test("the files that start with a chain are the generator's", () => {
	expect(read(CHAINS_FILE) === chainedFiles()).toBe(true);
	expect(JSON.parse(read(CHAINS_FILE))).toHaveLength(60);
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
