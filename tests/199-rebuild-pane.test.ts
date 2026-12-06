import { describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
	type Row,
	readRegistry,
	sha256,
	validateRowSetFile,
} from "../scripts/lib/rebuild-data";
import { buildRecord } from "../scripts/rebuild/90-pane-record";
import {
	CAPABILITY_SET,
	codeLines,
	EVIDENCE_DIR,
	FRAMES,
	ownedCode,
	PANE_DIR,
	PANE_RECORD,
	type PaneReport,
	proofHolds,
	REPORT_FILE,
	unexpectedPaneFiles,
} from "../scripts/rebuild/lib/pane";

// The throwaway pane answers whether one terminal pane works on the released
// libghostty-vt (_docs/16-rebuild.md → Throwaway pane). These checks run
// offline on the committed evidence: a capability row may claim `executed`
// only for a proof the committed report holds, may cite only release symbols
// that exist, and the record's line counts and digests must match the
// committed files. Each check has a negative control.

const repoRoot = process.cwd();

function text(path: string): string {
	return readFileSync(join(repoRoot, path), "utf8");
}

function jsonl(path: string): Row[] {
	return text(path)
		.split("\n")
		.filter(Boolean)
		.map((line) => JSON.parse(line) as Row);
}

const setText = text(`rebuild/${CAPABILITY_SET}`);
const capabilities = jsonl(`rebuild/${CAPABILITY_SET}`);
const report = JSON.parse(text(REPORT_FILE)) as PaneReport;
const record = JSON.parse(text(PANE_RECORD)) as {
	capabilities: { set_sha256: string; rows: number };
	frames: { name: string; sha256: string }[];
	headless: { report_sha256: string; checks_failed: number };
	library: { versions_match: boolean };
	owned_code: { files: Record<string, number>; total: number };
};
const releaseIds = new Set(
	jsonl("rebuild/rows/vt-release.jsonl").map((r) => String(r.id)),
);
const evidenceRoot = join(repoRoot, EVIDENCE_DIR);

/** Rows whose `executed` claim names no proof, or a proof the report lacks. */
function proofProblems(rows: Row[], r: PaneReport): string[] {
	const problems: string[] = [];
	for (const row of rows) {
		const proof = row.proof as string[];
		if (row.evidence === "executed" && proof.length === 0)
			problems.push(`${row.id}: executed without proof`);
		if (row.evidence !== "executed" && proof.length > 0)
			problems.push(`${row.id}: proof on a row that is not executed`);
		for (const ref of proof) {
			if (!proofHolds(r, ref, evidenceRoot))
				problems.push(`${row.id}: ${ref} does not hold`);
		}
	}
	return problems;
}

function unknownEsr(rows: Row[], known: Set<string>): string[] {
	return rows.flatMap((row) =>
		(row.esr as string[])
			.filter((id) => !known.has(id))
			.map((id) => `${row.id}: ${id}`),
	);
}

function hostLineProblems(rows: Row[], code: Record<string, number>): string[] {
	return rows
		.filter(
			(row) =>
				(row.host_code as string[]).reduce(
					(sum, file) => sum + (code[file] ?? Number.NaN),
					0,
				) !== row.host_lines,
		)
		.map((row) => String(row.id));
}

describe("pane capability set", () => {
	const spec = readRegistry(repoRoot).sets.find(
		(s) => s.name === "pane-capabilities",
	);

	test("is registered, valid and matches the digest in the record", () => {
		expect(spec?.id_prefix).toBe("PAN");
		if (!spec) return;
		const { rows, findings } = validateRowSetFile(repoRoot, spec);
		expect(findings).toEqual([]);
		expect(rows.length).toBe(record.capabilities.rows);
		expect(sha256(setText)).toBe(record.capabilities.set_sha256);
	});

	test("a changed set no longer matches the recorded digest", () => {
		const changed = setText.replace('"state":"works"', '"state":"partial"');
		expect(changed).not.toBe(setText);
		expect(sha256(changed)).not.toBe(record.capabilities.set_sha256);
	});

	test("every executed row names proof the committed report holds", () => {
		expect(capabilities.some((r) => r.evidence === "executed")).toBe(true);
		expect(proofProblems(capabilities, report)).toEqual([]);
	});

	test("a missing check, field or frame fails the proof", () => {
		const row = capabilities.find((r) => r.id === "PAN-search") as Row;
		const forged = [
			{ ...row, proof: ["check:no-such-check"] },
			{ ...row, proof: ["field:measurements.no_such_field"] },
			{ ...row, proof: ["frame:frame-9.png"] },
			{ ...row, proof: [] },
		];
		expect(proofProblems(forged, report)).toHaveLength(4);
		const failed: PaneReport = {
			...report,
			checks: report.checks.map((c) => ({ ...c, ok: false })),
		};
		expect(proofProblems([row], failed).length).toBeGreaterThan(0);
	});

	test("every cited ESR ID exists in the release surface", () => {
		expect(
			capabilities.flatMap((r) => r.esr as string[]).length,
		).toBeGreaterThan(0);
		expect(unknownEsr(capabilities, releaseIds)).toEqual([]);
	});

	test("an ESR ID the release does not declare is caught", () => {
		const forged = [
			{
				...(capabilities[0] as Row),
				esr: ["ESR-function.ghostty-surface-new"],
			},
		];
		expect(unknownEsr(forged, releaseIds)).toHaveLength(1);
	});
});

describe("pane record", () => {
	const code = ownedCode(join(repoRoot, PANE_DIR));

	test("owned-code counts equal the committed source", () => {
		expect(record.owned_code.files).toEqual(code);
		expect(record.owned_code.total).toBe(
			Object.values(code).reduce((a, b) => a + b, 0),
		);
		expect(hostLineProblems(capabilities, code)).toEqual([]);
	});

	test("an added source line changes the count", () => {
		const source = text(`${PANE_DIR}/Sources/Pane/Pane.swift`);
		expect(codeLines(`${source}\nlet extra = 1\n`)).toBe(codeLines(source) + 1);
		expect(codeLines(`${source}\n// a comment\n\n`)).toBe(codeLines(source));
		const inflated = { ...code, "Sources/Pane/Pane.swift": 1 };
		expect(hostLineProblems(capabilities, inflated).length).toBeGreaterThan(0);
	});

	test("the report and frames match their recorded digests", () => {
		expect(sha256(text(REPORT_FILE))).toBe(record.headless.report_sha256);
		expect(record.headless.checks_failed).toBe(0);
		expect(record.frames.map((f) => f.name)).toEqual(FRAMES);
		for (const frame of record.frames) {
			const bytes = readFileSync(join(evidenceRoot, frame.name));
			expect(sha256(bytes)).toBe(frame.sha256);
		}
		expect(record.library.versions_match).toBe(true);
	});

	test("a changed report fails its digest", () => {
		const changed = text(REPORT_FILE).replace('"title": "', '"title": "x');
		expect(changed).not.toBe(text(REPORT_FILE));
		expect(sha256(changed)).not.toBe(record.headless.report_sha256);
	});

	test("the package folder tracks only its sources, README and evidence", () => {
		const listed = spawnSync(
			"git",
			["-C", repoRoot, "ls-files", "-z", "--", PANE_DIR],
			{ encoding: "utf8" },
		);
		expect(listed.status).toBe(0);
		const tracked = listed.stdout
			.split("\0")
			.filter(Boolean)
			.map((path) => path.slice(PANE_DIR.length + 1));
		expect(tracked).toContain("Sources/Pane/Pane.swift");
		expect(unexpectedPaneFiles(tracked)).toEqual([]);
	});

	test("a committed build folder, framework or stray file is reported", () => {
		const stray = [
			".build/index-build/arm64-apple-macosx/debug/index/db/v13/data.mdb",
			"GhosttyVt.xcframework/Info.plist",
			"Sources/Pane/notes.txt",
			"evidence/frame-9.png",
		];
		expect(unexpectedPaneFiles(["Sources/Pane/Pane.swift", ...stray])).toEqual(
			stray,
		);
	});

	test("build output in the package folder does not change the owned-code count", () => {
		const counted = Object.keys(code);
		expect(counted.some((file) => file.startsWith(".build/"))).toBe(false);
		expect(
			counted.some((file) => file.startsWith("GhosttyVt.xcframework/")),
		).toBe(false);
	});

	test("the committed record is what the generator writes now", () => {
		expect(JSON.parse(text(PANE_RECORD))).toEqual(buildRecord());
	});

	test("committed screen text holds only the synthetic prompt and paths", () => {
		const reportText = text(REPORT_FILE);
		expect(reportText).not.toMatch(/\/Users\/|\/private\/|\/var\/folders\//);
		const screen = report.screen_text as string[];
		expect(screen.some((line) => line.startsWith("pane$ "))).toBe(true);
		const prompts = screen.filter((line) => line.includes("$ "));
		expect(prompts.every((line) => line.startsWith("pane$ "))).toBe(true);
	});
});
