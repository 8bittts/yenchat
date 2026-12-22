// Shared readers for the rebuild data (`_docs/16-rebuild.md`): the registry's
// rows by set name, every row by ID, and the write-or-check step a generator
// ends with.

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

/** The file of one registered set; a set the registry lacks is an error. */
export function setPath(root: string, name: string): string {
	const spec = readRegistry(root).sets.find((set) => set.name === name);
	if (!spec) throw new Error(`set ${name} is not registered`);
	return `rebuild/${spec.file}`;
}

/** The committed rows of one registered set. */
export function setRows(root: string, name: string): Row[] {
	const path = join(root, setPath(root, name));
	return existsSync(path) ? parseRows(readFileSync(path, "utf8")) : [];
}

/** The commit of the reference release's app (`rebuild/reference.json`). */
export function appCommit(root: string): string {
	const reference = JSON.parse(
		readFileSync(join(root, "rebuild/reference.json"), "utf8"),
	) as { app: { commit: string } };
	return reference.app.commit;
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
		else writeChecked(path, text, root);
	}
	return stale;
}
