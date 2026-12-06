// Shared readers for the Phase 1 exit records (`_docs/16-rebuild.md` → Phase 1
// exit records): the registry's rows by set name, every row by ID, and the
// write-or-check step each exit generator ends with.

import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { type Row, readRegistry } from "../../lib/rebuild-data";
import { writeChecked } from "./checked-write";

function parseRows(text: string): Row[] {
	return text
		.split("\n")
		.filter((line) => line.length > 0)
		.map((line) => JSON.parse(line) as Row);
}

/** The committed rows of one registered set; a set the registry lacks is an error. */
export function setRows(root: string, name: string): Row[] {
	const spec = readRegistry(root).sets.find((set) => set.name === name);
	if (!spec) throw new Error(`set ${name} is not registered`);
	const path = join(root, "rebuild", spec.file);
	return existsSync(path) ? parseRows(readFileSync(path, "utf8")) : [];
}

/** Every row of every registered set, by ID, with the name of its set. */
export function allRows(root: string): Map<string, { set: string; row: Row }> {
	const out = new Map<string, { set: string; row: Row }>();
	for (const spec of readRegistry(root).sets) {
		const path = join(root, "rebuild", spec.file);
		if (!existsSync(path)) continue;
		for (const row of parseRows(readFileSync(path, "utf8"))) {
			out.set(String(row.id), { set: spec.name, row });
		}
	}
	return out;
}

/** Every row of every `acceptance` set, by ID. */
export function acceptanceRows(root: string): Map<string, Row> {
	const out = new Map<string, Row>();
	for (const spec of readRegistry(root).sets) {
		if (spec.kind !== "acceptance") continue;
		for (const row of setRows(root, spec.name)) out.set(String(row.id), row);
	}
	return out;
}

/**
 * Write each output, or with `check` only compare it with the committed
 * bytes. Returns the number of files that differed.
 */
export function writeOrCheck(
	root: string,
	outputs: [string, string][],
	check: boolean,
): number {
	let stale = 0;
	for (const [path, text] of outputs) {
		const full = join(root, path);
		if (existsSync(full) && readFileSync(full, "utf8") === text) continue;
		stale += 1;
		if (check) console.error(`STALE ${path}`);
		else writeChecked(path, text);
	}
	return stale;
}
