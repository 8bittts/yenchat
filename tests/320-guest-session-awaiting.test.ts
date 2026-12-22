import { afterAll, describe, expect, test } from "bun:test";
import {
	mkdirSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import {
	caseRows,
	checkCases,
	readCases,
} from "../scripts/rebuild/lib/guest-sessions-check";
import {
	AWAITING,
	SESSIONS_DIR,
	SESSIONS_ROWS,
} from "../scripts/rebuild/lib/guest-sessions-plan";

// A session run that has a committed record no longer awaits one
// (`_docs/16-rebuild.md` → Session contracts and faults in the guest): it
// leaves `AWAITING`, so `99 --check` fails when that record goes missing.

const ROOT = join(import.meta.dir, "..");
const files = readCases(ROOT);
const committed = files.map((f) => (JSON.parse(f.text) as { id: string }).id);
const PIN_FILES = [
	"rebuild/reference.json",
	"rebuild/captures/reference-artifact-files.jsonl",
	"rebuild/build/candidate/root.json",
	"rebuild/build/candidate/pack.json",
	"rebuild/build/candidate/audit.json",
	"rebuild/build/candidate/signed.json",
];

describe("a session run with a committed record", () => {
	const temp = mkdtempSync(join(tmpdir(), "yen-320-"));
	afterAll(() => rmSync(temp, { recursive: true, force: true }));
	// A copy of the committed records and pins, with the rows they give, so
	// the only change between two copies is the record that is left out.
	const copyWithout = (run: string | null) => {
		const root = join(temp, run ?? "all");
		const put = (path: string, text: string) => {
			mkdirSync(dirname(join(root, path)), { recursive: true });
			writeFileSync(join(root, path), text);
		};
		for (const path of PIN_FILES)
			put(path, readFileSync(join(ROOT, path), "utf8"));
		const kept = files.filter((f) => f.path !== `${SESSIONS_DIR}/${run}.json`);
		for (const f of kept) put(f.path, f.text);
		put(SESSIONS_ROWS, caseRows(kept));
		return checkCases(root, []);
	};

	test("is not listed as awaiting its first record", () => {
		expect(committed.length).toBeGreaterThan(0);
		expect(committed.filter((run) => run in AWAITING)).toEqual([]);
	});

	test("passes the check in a full copy of the records", () => {
		const report = copyWithout(null);
		expect(report.errors).toEqual([]);
		expect(report.status).toBe(0);
	});

	test("fails the check when that record goes missing", () => {
		for (const run of committed) {
			const report = copyWithout(run);
			expect([run, report.status]).toEqual([run, 1]);
			expect(report.errors).toContain(
				`FAIL ${run}: 0 committed records, not 1`,
			);
		}
	});
});
