// bun scripts/rebuild/136-vt-config-answers.ts [--live <folder> [--files <N>] [--seed <N>]]
// Writes the engine's answers that ConfigurationValuesTests.swift compares with the new reader.
import assert from "node:assert/strict";
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { ENGINE_DIR } from "../lib/third-party-components";
import { REPO_ROOT } from "./lib/host";
import { fixedCases, fuzzCases } from "./lib/vt-config-cases";
import { Oracle } from "./lib/vt-config-oracle";

export const ANSWERS_FILE = "yen-vt/Tests/YenVTTests/ConfigurationAnswers.json";

export async function fixedAnswers() {
	const oracle = new Oracle();
	try {
		const record = await oracle.record(fixedCases());
		return `${JSON.stringify(record, null, "\t")}\n`;
	} finally {
		oracle.close();
	}
}

function bundledThemes() {
	const folder = join(REPO_ROOT, ENGINE_DIR, "zig-out/share/yen/themes");
	const themes = Object.fromEntries(
		readdirSync(folder).map((name, i) => [
			`bundled-${i}`,
			readFileSync(join(folder, name), "latin1"),
		]),
	);
	assert(Object.keys(themes).length > 1000, "The bundled themes are missing");
	return themes;
}

async function liveAnswers(folder: string, files: number, seed: number) {
	const oracle = new Oracle();
	try {
		const themes = bundledThemes();
		const themed = Object.keys(themes).map((name) => ({
			in: `theme = $HOME/.themes/${name}`,
		}));
		const cases = [...themed, ...fuzzCases(files, seed)];
		const record = await oracle.record(cases, themes);
		const stopped = record.cases.filter((item) => item.err === "crash");
		assert.deepEqual(stopped, [], "The engine stopped on a new kind of line");
		writeFileSync(
			join(folder, "ConfigurationAnswers.live.json"),
			JSON.stringify(record),
		);
		const errors = record.cases.flatMap((item) => item.err).length;
		console.log(
			`${themed.length} themes and ${files} files, ${errors} errors from the engine`,
		);
	} finally {
		oracle.close();
	}
}

if (import.meta.main) {
	const { values } = parseArgs({
		options: {
			live: { type: "string" },
			files: { type: "string", default: "3000" },
			seed: { type: "string", default: "1" },
		},
	});
	if (values.live)
		await liveAnswers(values.live, Number(values.files), Number(values.seed));
	else writeFileSync(join(REPO_ROOT, ANSWERS_FILE), await fixedAnswers());
}
