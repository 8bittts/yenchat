import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { PANE_JUDGES } from "../scripts/rebuild/104-guest-pane-contracts";
import {
	expectOf,
	gtRowsFindingsOf,
	gtRowsText,
} from "../scripts/rebuild/119-guest-tests";
import { ECA_JUDGES } from "../scripts/rebuild/lib/guest-sessions-eca";
import { ESS_JUDGES } from "../scripts/rebuild/lib/guest-sessions-ess";
import {
	ECA_FILE,
	ESS_FILE,
	GT_AWAITS,
	GT_FILES,
	GT_JUDGES,
	GT_RECORDS,
} from "../scripts/rebuild/lib/guest-tests";
import { simulated } from "./fixtures/guest-tests-record";

// The rows the reference-test run judges (`_docs/16-rebuild.md` → Reference
// tests in the guest): the rows that waited for the tools base only because a
// CLI reference test needed a guest, and whose every reference test runs in a
// guest without developer tools.

const ROOT = join(import.meta.dir, "..");
const EXPECT = expectOf(ROOT);

type Row = Record<string, unknown> & {
	id: string;
	notes?: string;
	status: string;
};
const rowsOf = (text: string): Row[] =>
	text
		.trim()
		.split("\n")
		.map((l) => JSON.parse(l) as Row);
const read = (file: string) => readFileSync(join(ROOT, file), "utf8");

const ELIGIBLE: Record<string, string[]> = {
	"ESS-attach-exit-status": ["180"],
	"ESS-reconnecting-mark-cli": ["183"],
	"ESS-remote-attach-failure-under-login": ["182"],
	"ESS-remote-command-fixed-text": ["172"],
	"ESS-remote-kill-stays-local": ["172", "176"],
	"ESS-remote-reconnect-backoff": ["172", "177"],
	"ESS-remote-signals-clean-up": ["172", "177"],
	"ESS-remote-status-in-band": ["182"],
	"ESS-retry-unreachable-flag": ["172", "177"],
	"ESS-tailscale-check-approval": ["184"],
	"ECA-web-removal-boundary": ["258"],
};
const fileOf = (n: string) =>
	Object.keys(GT_FILES).find((f) => f.startsWith(`tests/${n}-`)) as string;

describe("the rows table of the reference-test run", () => {
	test("names the 11 eligible rows, each by the test files of its reference evidence", () => {
		const all = { ...GT_JUDGES[ESS_FILE], ...GT_JUDGES[ECA_FILE] };
		expect(Object.keys(all).sort()).toEqual(Object.keys(ELIGIBLE).sort());
		for (const [id, judge] of Object.entries(all)) {
			expect(judge.by).toEqual([
				{ run: "gt-candidate", facts: (ELIGIBLE[id] as string[]).map(fileOf) },
				{ run: "gt-control", facts: [] },
			]);
			expect(judge.waits).toBeUndefined();
		}
		for (const [file, judges] of Object.entries(GT_JUDGES)) {
			const rows = rowsOf(read(file));
			for (const id of Object.keys(judges)) {
				const row = rows.find((r) => r.id === id);
				expect({ id, found: !!row }).toEqual({ id, found: true });
				// The row's own reference test is among the named files; a second
				// file covers a clause of the expected text the first does not.
				const named = (ELIGIBLE[id] as string[]).map(fileOf);
				for (const ref of String(row?.reference_evidence).split(/,\s*/))
					expect({ id, ref, named: named.includes(ref) }).toEqual({
						id,
						ref,
						named: true,
					});
			}
		}
	});

	test("is the only table that judges its rows", () => {
		for (const id of Object.keys(GT_JUDGES[ESS_FILE] ?? {}))
			expect(ESS_JUDGES[id]).toBeUndefined();
		for (const id of Object.keys(GT_JUDGES[ECA_FILE] ?? {})) {
			expect(ECA_JUDGES[id]).toBeUndefined();
			expect(PANE_JUDGES[id]).toBeUndefined();
		}
	});

	test("leaves the rows whose reference tests need developer tools or the app waiting for the tools base", () => {
		for (const id of [
			"ESS-cli-kill-local",
			"ESS-cli-porcelain",
			"ESS-inherited-zmx-session-dropped",
			"ESS-remote-exit-0",
			"ESS-remote-exit-1",
			"ESS-zmx-daemon-clean-exit",
			"ESS-tailscale-states",
		])
			expect({ id, waits: ESS_JUDGES[id]?.waits?.for }).toEqual({
				id,
				waits: "the tools base",
			});
	});

	test("the committed rows are what the table gives, and wait for the run while it has no record", () => {
		expect(gtRowsFindingsOf(ROOT, EXPECT)).toEqual([]);
		for (const [file, judges] of Object.entries(GT_JUDGES))
			for (const id of Object.keys(judges)) {
				const row = rowsOf(read(file)).find((r) => r.id === id) as Row;
				expect(row.status).toBe("pending");
				expect(row.notes).toBe(
					`Pending: gt-candidate awaits its first record: ${GT_AWAITS}.`,
				);
				expect(row.notes).not.toContain("tools base");
			}
	});
});

describe("the rows judged from simulated records", () => {
	const both = () => [
		simulated("gt-candidate", EXPECT),
		simulated("gt-control", EXPECT),
	];

	test("pass every row when both records stand and every named test passed", () => {
		for (const [file, judges] of Object.entries(GT_JUDGES)) {
			const rows = rowsOf(gtRowsText(file, read(file), both(), EXPECT));
			for (const id of Object.keys(judges)) {
				const row = rows.find((r) => r.id === id) as Row;
				expect({ id, status: row.status, evidence: row.evidence }).toEqual({
					id,
					status: "pass",
					evidence: "executed",
				});
				expect(row.candidate_evidence).toBe(
					`${GT_RECORDS}/gt-candidate.json, ${GT_RECORDS}/gt-control.json`,
				);
			}
		}
	});

	test("change no other row of either file", () => {
		for (const [file, judges] of Object.entries(GT_JUDGES)) {
			const before = rowsOf(read(file));
			const after = rowsOf(gtRowsText(file, read(file), both(), EXPECT));
			expect(after.map((r) => r.id)).toEqual(before.map((r) => r.id));
			for (const [i, row] of after.entries())
				if (!judges[row.id]) expect(row).toEqual(before[i] as Row);
		}
	});

	test("keep a row pending when a test of one of its files failed", () => {
		const [candidate, control] = both();
		const f = candidate?.files.find((x) => x.file === fileOf("177"));
		if (!f || !candidate || !control) throw new Error("no simulated file");
		f.exit = 1;
		(f.tests[0] as { result: string }).result = "failed";
		const rows = rowsOf(
			gtRowsText(ESS_FILE, read(ESS_FILE), [candidate, control], EXPECT),
		);
		const backoff = rows.find(
			(r) => r.id === "ESS-remote-reconnect-backoff",
		) as Row;
		expect(backoff.status).toBe("pending");
		expect(backoff.notes).toContain(
			`gt-candidate tests.run.${fileOf("177")} fails`,
		);
		expect(
			(rows.find((r) => r.id === "ESS-attach-exit-status") as Row).status,
		).toBe("pass");
	});

	test("keep every row pending when the control does not stand", () => {
		const [candidate, control] = both();
		if (!candidate || !control) throw new Error("no simulated record");
		for (const f of control.files) for (const t of f.tests) t.result = "passed";
		for (const [file, judges] of Object.entries(GT_JUDGES)) {
			const rows = rowsOf(
				gtRowsText(file, read(file), [candidate, control], EXPECT),
			);
			for (const id of Object.keys(judges)) {
				const row = rows.find((r) => r.id === id) as Row;
				expect(row.status).toBe("pending");
				expect(row.notes).toMatch(
					/^Pending: gt-control has \d+ findings in 119-guest-tests\.ts --check\.$/,
				);
			}
		}
	});
});

describe("the scripts readme", () => {
	test("has the generator's two rows", () => {
		const readme = read("scripts/00-scripts-readme.md");
		expect(readme).toContain(
			"| `rebuild/119-guest-tests.ts --run <gt-run> --ssh <t> --tar <tar>`",
		);
		expect(readme).toContain("| `rebuild/119-guest-tests.ts [--check]`");
	});
});
