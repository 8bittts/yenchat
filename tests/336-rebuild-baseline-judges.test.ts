import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { canonicalJsonl, type Row } from "../scripts/lib/rebuild-data";
import {
	buildGapRows,
	GAPS_SET,
	readSides,
} from "../scripts/rebuild/22-baseline-compare";
import {
	parityRows,
	REC_ROWS,
	readReconData,
} from "../scripts/rebuild/71-reconciliation";
import {
	BASELINE_ENTRY_JUDGES,
	type BaselineEvidence,
	entryRowsText,
	gapOutcome,
	parityOutcome,
	readBaselineEvidence,
	statusFindings,
} from "../scripts/rebuild/122-baseline-judges";
import {
	CLI_RECORD,
	CLI_REVERSE,
} from "../scripts/rebuild/lib/guest-cli-check";

// The baseline rows close only on committed records of the signed candidate
// and of 1.313 (`_docs/16-rebuild.md` → Baseline judges). A row passes only
// when its judge finds every clause of its contract in those records; an
// uncovered or broken clause keeps it pending, and each generator's --check
// fails when a committed status differs from what its judge gives. The
// expected statuses below come from reading the committed evidence by hand:
// which per-key values the record's output text holds, which outputs are byte
// equal to 1.313's capture receipts, and which bundle files the signed copy
// shares with the published release.

const root = process.cwd();
const evidence = readBaselineEvidence(root);
const reconData = readReconData(root);
const { ghostty, yen } = readSides();
const rows = (path: string): Row[] =>
	readFileSync(join(root, path), "utf8")
		.trim()
		.split("\n")
		.map((l) => JSON.parse(l) as Row);

const clone = (): BaselineEvidence => structuredClone(evidence);

/** The opted-out rows' statuses that the judge gives on this evidence. */
function optedOut(ev: BaselineEvidence): Map<string, string> {
	const { rows: gaps } = buildGapRows(ghostty, yen, undefined, ev);
	return new Map(
		gaps
			.filter((r) => r.decision === "opted-out")
			.map((r) => [String(r.id), String(r.status)]),
	);
}

/** The REC rows' statuses that the judge gives on this evidence. */
function parity(ev: BaselineEvidence): Map<string, string> {
	const data = { ...reconData, evidence: ev };
	return new Map(parityRows(data).map((r) => [String(r.id), String(r.status)]));
}

const PASSING_GAPS = [
	"GFB-cli.crash-report",
	"GFB-cli.show-config",
	"GFB-config.copy-on-select",
	"GFB-config.macos-titlebar-style",
	"GFB-config.term",
	"GFB-config.window-save-state",
	"GFB-default-keybind.ctrl-backquote.63df797f",
	"GFB-default-keybind.shift-enter.0a5829b5",
	"GFB-default-keybind.super-alt-shift-j.76d224cf",
	"GFB-default-keybind.super-alt-shift-u.6630feda",
	"GFB-default-keybind.super-ctrl-shift-j.fa405b58",
	"GFB-default-keybind.super-ctrl-shift-u.13f54974",
	"GFB-default-keybind.super-shift-u.e819dfa7",
];

const PASSING_PARITY = [
	"REC-shared.applescript",
	"REC-shared.cli",
	"REC-shared.default-keybind",
	"REC-shared.keybind-action",
	"REC-shared.theme",
	"REC-yen-only.theme",
];

const SHIFT_ENTER = "GFB-default-keybind.shift-enter.0a5829b5";
const LACKS_J = "GFB-default-keybind.super-alt-shift-j.76d224cf";

function commandRow(
	ev: BaselineEvidence,
	subject: string,
	record: string,
	app: string,
): Row {
	const row = ev.cliRows.find(
		(r) =>
			r.kind === "command" &&
			r.subject === subject &&
			r.record === record &&
			r.app === app,
	);
	if (!row) throw new Error(`no command row ${subject} ${record} ${app}`);
	return row;
}

function candidateStdout(ev: BaselineEvidence, record: string, id: string) {
	const stdout = ev.records[record]?.commands[id]?.candidate.stdout;
	if (!stdout || stdout.text === null) throw new Error(`no text for ${id}`);
	return stdout;
}

describe("baseline judges on the committed records", () => {
	test("the opted-out rows the records prove pass, and every other opted-out row stays pending", () => {
		const got = optedOut(evidence);
		expect(got.size).toBe(38);
		const passing = [...got].filter(([, s]) => s === "pass").map(([id]) => id);
		expect(passing.sort()).toEqual([...PASSING_GAPS].sort());
		for (const [id, status] of got)
			if (!PASSING_GAPS.includes(id))
				expect([id, status]).toEqual([id, "pending"]);
	});

	test("a Swift-handled default keybind stays pending even when the engine lists its key", () => {
		const comma = rows(GAPS_SET).find(
			(r) => r.id === "GFB-default-keybind.super-comma.1a9c80ab",
		) as Row;
		expect(comma.status).toBe("pending");
		expect(String(comma.notes)).toContain("open_config:os_open");
	});

	test("the signed-app opted-out rows stay pending, each with the clause it lacks", () => {
		for (const row of rows(GAPS_SET).filter(
			(r) => r.decision === "opted-out" && r.check === "signed-app",
		)) {
			expect([row.id, row.status]).toEqual([row.id, "pending"]);
			expect(String(row.notes)).toStartWith("Pending: ");
		}
	});

	test("the REC rows the records prove pass, and the rest stay pending", () => {
		const got = parity(evidence);
		expect(got.size).toBe(13);
		const passing = [...got].filter(([, s]) => s === "pass").map(([id]) => id);
		expect(passing.sort()).toEqual([...PASSING_PARITY].sort());
	});

	test("REC-shared.config stays pending on its two source-only keys", () => {
		const row = rows(REC_ROWS).find((r) => r.id === "REC-shared.config") as Row;
		expect(row.status).toBe("pending");
		expect(String(row.notes)).toContain("config.link");
		expect(String(row.notes)).toContain("config.quick-terminal-size");
	});

	test("the three entry rows stay pending and name what no record holds", () => {
		const notes = (id: string) =>
			String(
				[
					...rows("rebuild/rows/entry-workspace.jsonl"),
					...rows("rebuild/rows/inventory-acceptance.jsonl"),
				].find((r) => r.id === id)?.notes,
			);
		expect(Object.keys(BASELINE_ENTRY_JUDGES).sort()).toEqual([
			"EWS-config-launch-no-write",
			"IAC-config-default-overrides",
			"IAC-engine-cli-actions",
		]);
		expect(notes("IAC-engine-cli-actions")).toContain("app-list-themes");
		expect(notes("IAC-config-default-overrides")).toContain("global");
		expect(notes("IAC-config-default-overrides")).toContain(
			"write-screen-file",
		);
		expect(notes("EWS-config-launch-no-write")).toContain("modification time");
	});

	test("the committed rows are what the judges give", () => {
		const gaps = buildGapRows(ghostty, yen, undefined, evidence).rows;
		expect(
			statusFindings(
				GAPS_SET,
				readFileSync(join(root, GAPS_SET), "utf8"),
				canonicalJsonl(gaps),
			),
		).toEqual([]);
		const rec = parityRows({ ...reconData, evidence });
		expect(
			statusFindings(
				REC_ROWS,
				readFileSync(join(root, REC_ROWS), "utf8"),
				canonicalJsonl(rec),
			),
		).toEqual([]);
		for (const path of [
			"rebuild/rows/entry-workspace.jsonl",
			"rebuild/rows/inventory-acceptance.jsonl",
		]) {
			const text = readFileSync(join(root, path), "utf8");
			expect(
				statusFindings(path, text, entryRowsText(text, evidence, path)),
			).toEqual([]);
		}
	});
});

describe("controls: a broken fact keeps the row pending and fails the check", () => {
	const committedGaps = readFileSync(join(root, GAPS_SET), "utf8");
	const committedRec = readFileSync(join(root, REC_ROWS), "utf8");
	const gapCheck = (ev: BaselineEvidence) =>
		statusFindings(
			GAPS_SET,
			committedGaps,
			canonicalJsonl(buildGapRows(ghostty, yen, undefined, ev).rows),
		);
	const recCheck = (ev: BaselineEvidence) =>
		statusFindings(
			REC_ROWS,
			committedRec,
			canonicalJsonl(parityRows({ ...reconData, evidence: ev })),
		);

	test("a command whose apps do not agree (keybind judge)", () => {
		const ev = clone();
		commandRow(
			ev,
			"app-list-keybinds-default",
			CLI_RECORD,
			"candidate",
		).agrees = "no";
		expect(optedOut(ev).get(SHIFT_ENTER)).toBe("pending");
		expect(parity(ev).get("REC-shared.default-keybind")).toBe("pending");
		expect(gapCheck(ev)).toContain(
			`${GAPS_SET}: ${SHIFT_ENTER} is pass, its judge gives pending`,
		);
		expect(recCheck(ev)).toContain(
			`${REC_ROWS}: REC-shared.default-keybind is pass, its judge gives pending`,
		);
	});

	test("a command difference with a cause (digest-chain judge)", () => {
		const ev = clone();
		commandRow(ev, "app-show-config-docs", CLI_REVERSE, "release").cause =
			"icon-record";
		expect(optedOut(ev).get("GFB-config.copy-on-select")).toBe("pending");
		expect(gapCheck(ev).length).toBeGreaterThan(0);
	});

	test("a default keybind removed from the candidate's output", () => {
		const ev = clone();
		const stdout = candidateStdout(
			ev,
			CLI_REVERSE,
			"app-list-keybinds-default",
		);
		stdout.text = (stdout.text as string).replace(
			"keybind = shift+enter=text:\\x0d\n",
			"",
		);
		expect(optedOut(ev).get(SHIFT_ENTER)).toBe("pending");
		expect(gapCheck(ev)).toContain(
			`${GAPS_SET}: ${SHIFT_ENTER} is pass, its judge gives pending`,
		);
	});

	test("a key YEN lacks that the candidate's output binds", () => {
		const ev = clone();
		const stdout = candidateStdout(ev, CLI_RECORD, "app-list-keybinds-default");
		stdout.text = `${stdout.text}keybind = super+alt+shift+j=write_screen_file:open,plain\n`;
		expect(optedOut(ev).get(LACKS_J)).toBe("pending");
		expect(gapCheck(ev).length).toBeGreaterThan(0);
	});

	test("an output that no longer equals 1.313's capture receipt", () => {
		const ev = clone();
		const help = ev.receipts["+help"];
		if (!help) throw new Error("no +help receipt");
		help.sha256 = "0".repeat(64);
		expect(parity(ev).get("REC-shared.cli")).toBe("pending");
		expect(recCheck(ev).length).toBeGreaterThan(0);
	});

	test("a capture that no longer binds the committed baseline-yen set", () => {
		const ev = clone();
		ev.yenSetBound = false;
		expect(optedOut(ev).get("GFB-config.term")).toBe("pending");
	});

	test("a bundle file of the signed copy that differs from the release (file judge)", () => {
		const ev = clone();
		ev.signedFiles.set("Contents/Resources/YEN.sdef", "0".repeat(64));
		expect(parity(ev).get("REC-shared.applescript")).toBe("pending");
		expect(recCheck(ev)).toContain(
			`${REC_ROWS}: REC-shared.applescript is pass, its judge gives pending`,
		);
	});

	test("a theme the candidate's list no longer holds (theme judge)", () => {
		const ev = clone();
		ev.themes.candidate = ev.themes.candidate.filter((n) => n !== "YEN");
		expect(parity(ev).get("REC-yen-only.theme")).toBe("pending");
		expect(recCheck(ev).length).toBeGreaterThan(0);
	});

	test("a theme listing with a second cause", () => {
		const ev = clone();
		commandRow(ev, "app-list-themes", CLI_RECORD, "candidate").cause =
			"engine-themes,icon-record";
		expect(parity(ev).get("REC-shared.theme")).toBe("pending");
	});

	test("a refused action whose message differs from 1.313's probe (tier judge)", () => {
		const ev = clone();
		const probe = ev.receipts["probe +crash-report"];
		if (!probe) throw new Error("no probe receipt");
		probe.stderr_sha256 = "0".repeat(64);
		expect(optedOut(ev).get("GFB-cli.crash-report")).toBe("pending");
		expect(gapCheck(ev).length).toBeGreaterThan(0);
	});

	test("a record that does not stand in 98's check", () => {
		const ev = clone();
		ev.cliFindings = ["rebuild/guest/cli/cli-parity.json: a finding"];
		expect([...optedOut(ev).values()].every((s) => s === "pending")).toBe(true);
		// Only the file judge reads no command record.
		expect(
			[...parity(ev)].filter(([, s]) => s === "pass").map(([id]) => id),
		).toEqual(["REC-shared.applescript"]);
	});

	test("a record of another candidate than the signed one", () => {
		const ev = clone();
		const rec = ev.records[CLI_REVERSE];
		if (!rec) throw new Error("no reverse record");
		rec.apps.candidate.tar_sha256 = "0".repeat(64);
		expect(optedOut(ev).get(SHIFT_ENTER)).toBe("pending");
	});

	test("an entry row whose committed status differs from its judge fails the check", () => {
		const path = "rebuild/rows/inventory-acceptance.jsonl";
		const text = readFileSync(join(root, path), "utf8");
		const flipped = text.replace(
			/("id":"IAC-engine-cli-actions".*?"status":)"pending"/,
			'$1"pass"',
		);
		expect(flipped).not.toBe(text);
		expect(
			statusFindings(path, flipped, entryRowsText(flipped, evidence, path)),
		).toContain(
			`${path}: IAC-engine-cli-actions is pass, its judge gives pending`,
		);
	});

	test("a judged entry row missing from its file fails closed", () => {
		const path = "rebuild/rows/entry-workspace.jsonl";
		const text = readFileSync(join(root, path), "utf8")
			.split("\n")
			.filter((l) => !l.includes('"id":"EWS-config-launch-no-write"'))
			.join("\n");
		expect(() => entryRowsText(text, evidence, path)).toThrow(
			"EWS-config-launch-no-write",
		);
	});

	test("an opted-out row and a parity row judged with no members or no item", () => {
		expect(parityOutcome([], evidence).status).toBe("pending");
		expect(
			gapOutcome(
				{ surface: "menu", decision: "opted-out" },
				undefined,
				undefined,
				evidence,
			).status,
		).toBe("pending");
	});
});
