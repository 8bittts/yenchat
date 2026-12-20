import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { ADOPTION_LIMIT } from "../scripts/rebuild/lib/guest-sessions-plan";

// The entry-sessions (ESS) rows that the session-case records judge
// (`_docs/16-rebuild.md` → Session contracts and faults in the guest).

const ROOT = join(import.meta.dir, "..");
const ESS_FILE = "rebuild/rows/entry-sessions.jsonl";

type EssRow = Record<string, unknown> & {
	id: string;
	status: string;
	expected: string;
	fixture: string;
};

const essRows = (): EssRow[] =>
	readFileSync(join(ROOT, ESS_FILE), "utf8")
		.trim()
		.split("\n")
		.map((l) => JSON.parse(l) as EssRow);

const rowOf = (id: string): EssRow => {
	const row = essRows().find((r) => r.id === id);
	if (!row) throw new Error(`no row ${id}`);
	return row;
};

describe("the orphan adoption row", () => {
	test("states the adoption limit and the sessions past it, not fixed counts", () => {
		const row = rowOf("ESS-orphan-adoption-after-crash");
		expect(row.expected).toContain(`adoption limit (${ADOPTION_LIMIT})`);
		expect(row.expected).toContain("past the limit");
		expect(row.expected).toContain("after the grace");
		expect(`${row.expected} ${row.fixture}`).not.toMatch(
			/\bexactly \d+|\bthe other \d+|\b\d+ persistent panes/,
		);
		expect(row.fixture).toContain(
			"more persistent panes than the adoption limit",
		);
	});
});
