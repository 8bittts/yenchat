import { describe, expect, test } from "bun:test";
import {
	mkdirSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { type Row, sha256 } from "../scripts/lib/rebuild-data";
import {
	ATTRIBUTIONS,
	groupCoverage,
	parityRows,
	REC_RECORD,
	REC_ROWS,
	type ReconData,
	readReconData,
	reconcile,
	trackedFiles,
} from "../scripts/rebuild/71-reconciliation";
import {
	BDF_RECORD,
	BDF_ROWS,
	checkProof,
	DEFECTS,
	defectFindings,
	defectOutput,
	knownIds,
	proofContext,
} from "../scripts/rebuild/72-baseline-defects";
import {
	MPR_RECORD,
	MPR_ROWS,
	PREREQS,
	type PrereqData,
	prerequisiteFindings,
	prerequisiteOutput,
	prerequisiteRows,
	readPrereqData,
} from "../scripts/rebuild/73-manual-prerequisites";

// The Phase 1 exit of the rebuild plan (_docs/todos.md, "Build YEN directly
// on libghostty") reconciles every source and feature with a matrix row and
// marks baseline defects and manual prerequisites explicitly
// (_docs/16-rebuild.md → Phase 1 exit records). Each set must regenerate from
// its generator to the committed bytes and digest, and each negative control
// below must fail for its own reason, so a check that passes everything
// cannot hide here.

const root = process.cwd();
const reconData = readReconData(root);
const prereqData = readPrereqData(root);
const prereqIds = PREREQS.map((pre) => `MPR-${pre.key}`);

function committed(path: string): string {
	return readFileSync(join(root, path), "utf8");
}

function digestOf(recordPath: string): string {
	return (JSON.parse(committed(recordPath)) as { set_digest: string })
		.set_digest;
}

function problems(data: ReconData, rec?: Row[]): string[] {
	return reconcile(data, rec).findings.map((f) => `${f.where}: ${f.problem}`);
}

function withGroup(
	data: ReconData,
	id: string,
	change: Partial<Row>,
): ReconData {
	const groups = data.inventory.groups.map((group) =>
		group.id === id ? { ...group, ...change } : group,
	);
	return { ...data, inventory: { ...data.inventory, groups } };
}

describe("committed exit sets regenerate from their generators", () => {
	test("reconciliation rows and record", () => {
		const result = reconcile(reconData);
		expect(result.findings).toEqual([]);
		expect(result.rowsText).toBe(committed(REC_ROWS));
		expect(result.recordText).toBe(committed(REC_RECORD));
		expect(digestOf(REC_RECORD)).toBe(sha256(committed(REC_ROWS)));
	});

	test("baseline defect rows and record, with every proof re-checked", () => {
		const output = defectOutput(reconData.commit, DEFECTS);
		expect(output.rowsText).toBe(committed(BDF_ROWS));
		expect(output.recordText).toBe(committed(BDF_RECORD));
		expect(digestOf(BDF_RECORD)).toBe(sha256(committed(BDF_ROWS)));
		const findings = defectFindings(
			proofContext(root),
			DEFECTS,
			knownIds(root),
		);
		expect(findings).toEqual([]);
	});

	test("manual prerequisite rows and record", () => {
		const rows = prerequisiteRows(prereqData);
		expect(prerequisiteFindings(prereqData, rows)).toEqual([]);
		const output = prerequisiteOutput(prereqData, rows);
		expect(output.rowsText).toBe(committed(MPR_ROWS));
		expect(output.recordText).toBe(committed(MPR_RECORD));
		expect(digestOf(MPR_RECORD)).toBe(sha256(committed(MPR_ROWS)));
	});
});

describe("reconciliation fails on an unreconciled source, group or feature", () => {
	test("a tracked source file no fact row names and no rule attributes", () => {
		const data = {
			...reconData,
			tracked: [
				...reconData.tracked,
				"yen-terminal/overlays/macos/Sources/App/Unlisted.swift",
			],
		};
		expect(problems(data)).toContain(
			"yen-terminal/overlays/macos/Sources/App/Unlisted.swift: uncovered tracked file: no fact row names it and no attribution rule matches it",
		);
	});

	test("an attribution rule that matches no tracked file", () => {
		const rules = [
			...ATTRIBUTIONS,
			{
				id: "stale",
				group: "INV-release-pipeline",
				paths: ["scripts/lib/gone.sh"],
				reason: "A rule left behind after its file was deleted.",
			},
		];
		const result = trackedFiles(reconData, groupCoverage(reconData), rules);
		expect(result.findings.map((f) => `${f.where}: ${f.problem}`)).toContain(
			"attribution stale: matches no tracked file",
		);
	});

	test("a group with neither acceptance nor drop leaves its fact rows uncovered", () => {
		const found = problems(
			withGroup(reconData, "INV-dock-tile", { acceptance: [] }),
		);
		expect(found).toContain(
			"INV-dock-tile: uncovered group: no live acceptance row and no recorded drop",
		);
		expect(
			found.some(
				(p) =>
					p.startsWith("bundle-info-plist:") &&
					p.includes("uncovered fact row"),
			),
		).toBe(true);
	});

	test("a not-applicable acceptance row does not cover a group", () => {
		const notApplicable = [...reconData.acceptance.values()].find(
			(row) => row.status === "not-applicable",
		);
		expect(notApplicable).toBeDefined();
		const found = problems(
			withGroup(reconData, "INV-dock-tile", {
				acceptance: [notApplicable?.id],
			}),
		);
		expect(found).toContain(
			"INV-dock-tile: uncovered group: no live acceptance row and no recorded drop",
		);
	});

	test("a Ghostty feature whose gap row is gone", () => {
		const gap = reconData.gaps.find((row) => row.gap === "lacks") as Row;
		const data = {
			...reconData,
			gaps: reconData.gaps.filter((row) => row !== gap),
		};
		expect(
			problems(data).some((p) =>
				p.startsWith(`${gap.ghostty_id}: uncovered ghostty feature`),
			),
		).toBe(true);
	});

	test("a surface without its parity row", () => {
		const rec = parityRows(reconData).filter(
			(row) => row.id !== "REC-yen-only.palette",
		);
		const found = problems(reconData, rec);
		expect(
			found.some((p) =>
				p.includes("uncovered yen feature (yen-only on palette)"),
			),
		).toBe(true);
	});

	test("a documented heading whose exemption is gone", () => {
		const exemption = reconData.entry.exemptions.find((row) =>
			String(row.item).startsWith("EDH-"),
		) as Row;
		const entry = {
			...reconData.entry,
			exemptions: reconData.entry.exemptions.filter((row) => row !== exemption),
		};
		expect(problems({ ...reconData, entry })).toContain(
			`${exemption.item}: uncovered documented feature: no entry row cites it and no exemption names it`,
		);
	});

	test("empty inputs fail closed", () => {
		const data = { ...reconData, tracked: [], ghostty: [] };
		const found = problems(data);
		expect(found).toContain("tracked: no tracked files");
		expect(found).toContain("baseline: empty baseline capture");
	});
});

describe("manual prerequisites", () => {
	function withRow(row: Row): PrereqData {
		const acceptance = new Map(prereqData.acceptance);
		acceptance.set(String(row.id), row);
		return { ...prereqData, acceptance };
	}

	for (const check of ["human", "hardware"]) {
		test(`an acceptance row with check ${check} and no prerequisite fails`, () => {
			const data = withRow({
				check,
				expected: "The result looks right.",
				fixture: "A plain fixture.",
				id: "EWS-negative-control",
				status: "pending",
			});
			expect(prerequisiteFindings(data, prerequisiteRows(data))).toContainEqual(
				{
					where: "EWS-negative-control",
					problem: `check ${check} names no manual prerequisite`,
				},
			);
		});
	}

	test("a test the reference skipped for another reason names no prerequisite", () => {
		const data = {
			...prereqData,
			skipped: [
				...prereqData.skipped,
				{ id: "NTD-negative-control", reason: "Test skipped: needs a printer" },
			],
		};
		expect(prerequisiteFindings(data, prerequisiteRows(data))).toContainEqual({
			where: "NTD-negative-control",
			problem: "a test the reference skipped names no manual prerequisite",
		});
	});

	test("every human and hardware row and every reference skip is listed", () => {
		const named = new Set(
			prerequisiteRows(prereqData).flatMap((row) => row.needed_for as string[]),
		);
		const manual = [...prereqData.acceptance.values()].filter(
			(row) => row.check === "human" || row.check === "hardware",
		);
		expect(manual.length).toBeGreaterThan(0);
		expect(prereqData.skipped.length).toBeGreaterThan(0);
		for (const row of [...manual, ...prereqData.skipped])
			expect(named.has(String(row.id))).toBe(true);
	});
});

describe("baseline defects", () => {
	const known = knownIds(root, prereqIds);
	const base = DEFECTS.find(
		(row) => row.id === "BDF-app.split-opacity-line-dropped",
	) as Row;

	function findingsFor(row: Row): string[] {
		return defectFindings(proofContext(root), [row], known).map(
			(f) => f.problem,
		);
	}

	test("a row without a citation or a command fails", () => {
		expect(findingsFor({ ...base, shown_by: [] })).toContain(
			"no citation, search, row count, field or command shows the defect",
		);
	});

	test("a citation whose line does not hold the quoted text fails", () => {
		const shown_by = [
			{
				kind: "line",
				root: "app",
				path: "yen-terminal/overlays/macos/Sources/Features/Settings/ManagedConfigDocument.swift",
				line: 145,
				text: 'if key == "unfocused-split-opacity" { continue }',
			},
		];
		expect(
			findingsFor({ ...base, shown_by }).some((p) =>
				p.includes(":145 does not hold"),
			),
		).toBe(true);
	});

	test("a row count that no longer holds fails", () => {
		const shown_by = [
			{
				kind: "rows",
				set: "native-tests-not-executed",
				where: { lane: null, reason: "no lane selects it" },
				count: 74,
			},
		];
		expect(findingsFor({ ...base, shown_by })).toContain(
			"native-tests-not-executed has 75 matching rows, not 74",
		);
	});

	test("a mirror file a later shipping change moved on is read at the reference commit", () => {
		// The generated mirror follows the overlays, so a shipping fix after the
		// reference changes its copy. The reference's bytes are then the overlay
		// file at the app commit, accepted only by the recorded digest.
		const path =
			"macos/Sources/Features/GitDrawer/GitDrawerSnapshotService.swift";
		const real = proofContext(root);
		const digest = real.sources.get(path);
		if (!digest) throw new Error("the source inventory lost the file");
		const dir = mkdtempSync(join(tmpdir(), "yen-202-mirror-"));
		try {
			const file = join(dir, "yen-terminal/ghostty", path);
			mkdirSync(dirname(file), { recursive: true });
			writeFileSync(file, "// a later shipping change\n");
			const ctx = {
				...real,
				root: dir,
				sources: new Map([[path, digest]]),
				allowMissingMirror: false,
			};
			const proof = {
				kind: "line",
				root: "mirror",
				path,
				line: 70,
				text: 'gitExecutableURL = URL(fileURLWithPath: "/usr/bin/git")',
			} as Parameters<typeof checkProof>[1];
			expect(checkProof(ctx, proof)).toBeNull();
			// The digest decides: another recorded digest refuses the same bytes.
			expect(
				checkProof(
					{ ...ctx, sources: new Map([[path, sha256("other bytes")]]) },
					proof,
				),
			).toContain("is missing or differs from the reference");
			// A file absent from the mirror is not replaced.
			rmSync(file);
			expect(checkProof(ctx, proof)).toContain(
				"is missing or differs from the reference",
			);
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	});

	test("an executed row needs a run's output and a touched row must exist", () => {
		const found = findingsFor({
			...base,
			evidence: "executed",
			touches: ["UPG-no-such-row"],
		});
		expect(found).toContain("executed without a run's output among its proofs");
		expect(found).toContain("touches names unknown row UPG-no-such-row");
	});
});
