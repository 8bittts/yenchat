import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { Row } from "../scripts/lib/rebuild-data";
import {
	appCommit,
	readRows,
	STATE_ROWS,
} from "../scripts/rebuild/60-persisted-state";
import { floorRows } from "../scripts/rebuild/61-below-floor";
import {
	ACCEPTANCE_ROWS,
	acceptanceOutput,
	readCoverage,
	readFloorCoverage,
} from "../scripts/rebuild/63-upgrade-acceptance";
import { CLI_LIB } from "../scripts/rebuild/lib/guest-upgrade";
import {
	CLI_DIR,
	controlResults,
	type Row as JudgedRow,
	judgeRow,
	type UpgradeRecord,
} from "../scripts/rebuild/lib/guest-upgrade-judge";
import {
	CONTROL_RUN,
	judgeRows,
	readUpgradeRecords,
	upgradeOutcomes,
} from "../scripts/rebuild/lib/upgrade-outcomes";

// YEN 2.000 ships without `yen ide` and `yen agents`, so the records those
// commands kept under ~/.config/yen/ide and ~/.config/yen/agents are no longer
// state the candidate reads: it must leave them untouched. The must-carry rows
// that had the candidate's CLI read them are retired by the ide-removal
// decision, and each gets a must-not-touch successor. A 1.313 shell that a
// session keeps alive still calls `yen ide detect` on `cd`; in 2.000 the
// bundled CLI answers with the retired stub, so the shell exports no project
// and keeps running (`_docs/16-rebuild.md` → Retired rows).

const root = join(import.meta.dir, "..");
const IDE_STATE = ["home.agents", "home.ide-records", "home.ide-trust"];
const byId = (rows: Row[]) => new Map(rows.map((r) => [String(r.id), r]));
const upg = () => byId(readRows(root, ACCEPTANCE_ROWS));

describe("IDE state after an upgrade to 2.000", () => {
	test("the 1.313 locations stay in the inventory, and 2.000 must not touch them", () => {
		const ups = byId(readRows(root, STATE_ROWS));
		for (const key of IDE_STATE)
			expect(ups.get(`UPS-${key}`)?.carry).toBe("must-not-touch");
	});

	test("the must-carry rows are retired by the decision, and their successors wait for a 2.000 run", () => {
		const rows = upg();
		for (const key of IDE_STATE) {
			expect(rows.get(`UPG-${key}`)).toMatchObject({
				carry: "must-carry",
				retirement: "ide-removal",
				status: "not-applicable",
			});
			const next = rows.get(`UPG-${key}.after-ide-removal`);
			expect(next).toMatchObject({
				carry: "must-not-touch",
				cites: [`UPS-${key}`],
				status: "pending",
			});
			expect(String(next?.expected)).toContain("equal the fixture manifest");
			expect(String(next?.notes)).toContain("ide-removal");
		}
	});

	test("the generator writes exactly the committed rows", () => {
		const output = acceptanceOutput(
			appCommit(root),
			readRows(root, STATE_ROWS),
			readCoverage(root),
			readFloorCoverage(root),
			floorRows(),
			(rows) => upgradeOutcomes(root, rows),
		);
		expect(output.rowsText).toBe(
			readFileSync(join(root, ACCEPTANCE_ROWS), "utf8"),
		);
	}, 60_000);
});

describe("the kept 1.313 shell reaching the 2.000 stub", () => {
	const KEPT: JudgedRow = {
		carry: "must-carry",
		check: "signed-app",
		cites: [],
		id: "UPG-kept-shell-cli",
	};
	const record = (kept: Record<string, string>, file = CLI_LIB) =>
		({
			cli_pins: { file, release: "rel", candidate: "cand" },
			kept_cli: {
				cli_lib_sha256: "cand",
				root_bin_dir: CLI_DIR,
				root_pid: "700",
				root_project: "empty",
				...kept,
			},
			run: "up-test",
			sessions: { kept_pid: 700 },
		}) as unknown as UpgradeRecord;
	const judge = (r: UpgradeRecord) =>
		judgeRow(
			KEPT,
			{ main: r, floorRelease: null, floorCandidate: null, coverage: {} },
			"",
		);

	test("states the silent outcome", () => {
		const row = upg().get("UPG-kept-shell-cli");
		expect(row?.status).toBe("pending");
		expect(String(row?.expected)).toContain("retired stub");
		expect(String(row?.expected)).toContain("YEN_PROJECT_ROOT");
		expect(String(row?.expected)).not.toContain("exports that folder");
	});

	test("the harness pins the file that answers the call in 2.000", () => {
		expect(CLI_LIB).toBe("Contents/Resources/bin/yen");
	});

	test("passes when the kept shell exports no project through the candidate's CLI", () => {
		expect(judge(record({})).outcome).toBe("pass");
	});

	test("fails when the shell exports a project or the retired command runs", () => {
		expect(judge(record({ root_project: "project" })).reason).toContain(
			"YEN_PROJECT_ROOT",
		);
		expect(
			judge(
				record({
					watch_1:
						"ide detect --cached --format env|yes|0.4|/Applications/YEN.app/Contents/Resources/commands/core/ide",
				}),
			).reason,
		).toContain("commands/core/ide");
		expect(judge(record({ root_pid: "701" })).reason).toContain(
			"another shell answered",
		);
	});

	test("waits on a record whose candidate predates the IDE removal", () => {
		const v = judge(record({}, "Contents/Resources/lib/ide/common.sh"));
		expect(v.outcome).toBe("pending");
		expect(v.reason).toContain("predates the IDE removal");
		const committed = judgeRows(root, [KEPT]).verdicts[0];
		expect(committed?.outcome).toBe("pending");
	});

	test("the daemon-kill control still fails the row because another shell answered", () => {
		const { controls } = judgeRows(root, [KEPT]);
		expect(controls).not.toBeNull();
		const result = controlResults(controls ?? [], CONTROL_RUN).find(
			(c) => c.fault === "daemon-kill",
		);
		expect(result?.failed).toContain("UPG-kept-shell-cli");
		expect(Object.keys(readUpgradeRecords(root))).toContain(CONTROL_RUN);
	});
});
