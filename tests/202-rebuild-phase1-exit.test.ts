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
import {
	keptLatestPane,
	keptLatestPaneProblems,
	type ShellRun,
} from "../scripts/rebuild/lib/kept-latest-pane";
import {
	REPLAY_CACHE_ENV,
	REPLAY_PREPARE,
} from "../scripts/rebuild/lib/reference-replay";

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
		const ctx = proofContext(root);
		const findings = defectFindings(ctx, DEFECTS, knownIds(root));
		expect(findings).toEqual([]);
		const output = defectOutput(reconData.commit, DEFECTS);
		expect(output.rowsText).toBe(committed(BDF_ROWS));
		expect(output.recordText).toBe(committed(BDF_RECORD));
		expect(digestOf(BDF_RECORD)).toBe(sha256(committed(BDF_ROWS)));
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

	describe("a mirror citation is read from the reference replay", () => {
		// A baseline defect is a fact about 1.313, so a citation of the generated
		// tree is proven on the replay of the reference tree at app.commit, by the
		// source-files digest. The checkout's live generated tree, which follows
		// later patches, is never read for it.
		const generic = "src/renderer/generic.zig";
		const cited = () => {
			const proof = DEFECTS.flatMap(
				(d) => d.shown_by as Parameters<typeof checkProof>[1][],
			).find(
				(p) => p.kind === "line" && p.root === "mirror" && p.path === generic,
			);
			if (!proof) throw new Error("no defect cites the renderer");
			return proof;
		};

		test("a live tree that differs in a cited file does not change the result", () => {
			const ctx = proofContext(root);
			expect(checkProof(ctx, cited())).toBeNull();
			// The live tree holds the background-image patch, so its copy is not the reference's.
			const dir = mkdtempSync(join(tmpdir(), "yen-202-live-"));
			try {
				const file = join(dir, "yen-terminal/ghostty", generic);
				mkdirSync(dirname(file), { recursive: true });
				writeFileSync(file, "// a later patch\n");
				expect(checkProof({ ...ctx, root: dir }, cited())).toBeNull();
			} finally {
				rmSync(dir, { recursive: true, force: true });
			}
			expect(defectFindings(ctx, DEFECTS, knownIds(root, prereqIds))).toEqual(
				[],
			);
		});

		test("a citation whose text is not in the replay is a finding", () => {
			const proof = { ...cited(), text: "not in the reference renderer" };
			expect(checkProof(proofContext(root), proof)).toContain("does not hold");
		});

		test("a replay file that is not the inventory's bytes is a finding", () => {
			const ctx = proofContext(root);
			const sources = new Map(ctx.sources);
			sources.set(generic, sha256("other bytes"));
			expect(checkProof({ ...ctx, sources }, cited())).toBe(
				`mirror file ${generic} is missing from the reference replay or differs from the source inventory`,
			);
			const empty = mkdtempSync(join(tmpdir(), "yen-202-replay-"));
			try {
				expect(checkProof({ ...ctx, replay: empty }, cited())).toBe(
					`mirror file ${generic} is missing from the reference replay or differs from the source inventory`,
				);
			} finally {
				rmSync(empty, { recursive: true, force: true });
			}
		});

		test("without the replay the check fails and names the command that prepares it", () => {
			const saved = process.env[REPLAY_CACHE_ENV];
			const cache = mkdtempSync(join(tmpdir(), "yen-202-cache-"));
			process.env[REPLAY_CACHE_ENV] = cache;
			try {
				expect(() => proofContext(root)).toThrow(
					"reference replay unavailable",
				);
				expect(() => proofContext(root)).toThrow(REPLAY_PREPARE);
			} finally {
				if (saved === undefined) delete process.env[REPLAY_CACHE_ENV];
				else process.env[REPLAY_CACHE_ENV] = saved;
				rmSync(cache, { recursive: true, force: true });
			}
		});
	});

	describe("the kept latest pane is a rule over the committed shell records", () => {
		const row = () =>
			DEFECTS.find((d) => d.id === "BDF-app.kept-latest-pane") as Row;
		type P = Parameters<typeof checkProof>[1];
		const proofs = () => row().shown_by as P[];
		const DOOMED =
			"8: pane doomed, session 6A0013C4-98DD-4950-ACA3-31A44B400DA2, opened earlier, closed earlier, held by yen 3084 41u, used by none";
		/** The first look before the cycles: the terminals the app holds, and those of them no child of the app runs on. */
		const HELD = "12.2|0,2,4,6,8,10|8";
		const HELD_USED = "12.1|0,2,4,6,8,10|none";
		const NONE_HELD = "12.2|0,2,4,6,10|none";
		/** One shell run: its first look and settled count before the cycles, its cycle panes' open seconds, and how the quit after the cycles ended. */
		const run = (
			name: string,
			app: "release" | "candidate",
			before: string,
			opened: number[],
			end: string,
			middle = "none",
			first = before === "none" ? NONE_HELD : HELD,
		): ShellRun => ({
			name,
			app,
			seen: {
				"au-cycles": {
					"before.sockets": "5",
					before_1: first,
					"before.kept": before,
					"middle.kept": middle,
					...Object.fromEntries(
						opened.map((t, i) => [`cycle_${i + 1}`, `${t}|gone|absent`]),
					),
				},
				"au-end-2": { ended_by: end },
			},
		});
		const keeps = [
			run("r-kept", "release", DOOMED, [56.7, 3.0, 7.0], "quit-timeout"),
			run("c-kept", "candidate", DOOMED, [53.4, 2.7], "quit-timeout"),
			run("r-none", "release", "none", [2.6, 4.3], "quit"),
		];

		test("the row cites the rule and no value typed from a run", () => {
			expect(proofs().filter((p) => p.kind === "rule")).toEqual([
				{ kind: "rule", rule: "kept-latest-pane" },
			]);
			const typed = proofs().filter(
				(p) =>
					(p.kind === "field" &&
						p.path.startsWith("rebuild/guest/automation/")) ||
					(p.kind === "command" && p.output.includes("KEPT|")),
			);
			expect(typed).toEqual([]);
		});

		test("records that keep the claim pass, and say what they show", () => {
			expect(keptLatestPane(keeps)).toEqual({
				problems: [],
				shows:
					"held at the first look before the cycles: release 1 of 2, candidate 1 of 1; the quit after the cycles timed out in 2 of 2 runs that held it and ended the app in 1 of 1 that held none",
			});
		});

		test("a record that breaks any part of the claim fails it", () => {
			const swap = (i: number, r: ShellRun) =>
				keptLatestPane(keeps.map((x, j) => (j === i ? r : x))).problems;
			expect(
				swap(1, run("c-kept", "candidate", DOOMED, [53.4], "quit")),
			).toEqual([
				"c-kept: held the remote case's terminal at the first look, and the quit after the cycles ended by quit",
			]);
			expect(
				swap(2, run("r-none", "release", "none", [2.6], "quit-timeout")),
			).toEqual([
				"r-none: held no closed terminal at the first look, and the quit after the cycles ended by quit-timeout",
			]);
			expect(
				swap(
					0,
					run("r-kept", "release", DOOMED, [56.7], "quit-timeout", DOOMED),
				),
			).toEqual([`r-kept: the count after ten cycles kept ${DOOMED}`]);
			expect(
				swap(1, run("c-kept", "candidate", "none", [2.5], "quit")),
			).toEqual([
				"no shell run of the candidate held the remote case's terminal at the first look",
			]);
			const other = DOOMED.replace("pane doomed", "pane 20");
			expect(
				swap(1, run("c-kept", "candidate", other, [53.4], "quit-timeout")),
			).toContain(
				`c-kept: the count before the cycles kept ${other}, not the remote case's pane alone or nothing`,
			);
			expect(keptLatestPane(keeps.slice(0, 2)).problems).toEqual([
				"no shell run held no closed terminal at the first look, so no quit shows what such a launch does",
			]);
		});

		test("the first look decides the quit, not the settled count", () => {
			const swap = (i: number, r: ShellRun) =>
				keptLatestPane(keeps.map((x, j) => (j === i ? r : x))).problems;
			// Held at the first look and let go before the count settled: the quit still timed out.
			const letGo = run(
				"c-kept",
				"candidate",
				"none",
				[53.4],
				"quit-timeout",
				"none",
				HELD,
			);
			expect(swap(1, letGo)).toEqual([]);
			// Held at the first look while a child of the app still ran on it, kept alone later.
			const used = run(
				"r-kept",
				"release",
				DOOMED,
				[56.7],
				"quit-timeout",
				"none",
				HELD_USED,
			);
			expect(swap(0, used)).toEqual([]);
			// Held at the first look, let go, and the quit ended the app.
			expect(
				swap(
					1,
					run("c-kept", "candidate", "none", [53.4], "quit", "none", HELD),
				),
			).toEqual([
				"c-kept: held the remote case's terminal at the first look, and the quit after the cycles ended by quit",
			]);
			// Not held at the first look, kept later, and the quit timed out.
			expect(
				swap(
					2,
					run(
						"r-none",
						"release",
						DOOMED,
						[2.6],
						"quit-timeout",
						"none",
						NONE_HELD,
					),
				),
			).toEqual([
				"r-none: held no closed terminal at the first look, and the quit after the cycles ended by quit-timeout",
			]);
		});

		test("how long a cycle pane took to open is no part of the claim", () => {
			// A launch that kept the pane may open its first cycle pane sooner than
			// one that kept nothing, so the rule and the row claim no open time.
			const quick = run(
				"c-kept",
				"candidate",
				DOOMED,
				[4.0, 2.7],
				"quit-timeout",
			);
			expect(
				keptLatestPane(keeps.map((x, j) => (j === 1 ? quick : x))).problems,
			).toEqual([]);
			expect(String(row().defect)).not.toMatch(/late/);
			expect(String(row().notes)).not.toMatch(/opens later|opened later/);
		});

		test("the proof reads the committed records, and a missing one fails it", () => {
			const ctx = proofContext(root);
			const rule = { kind: "rule", rule: "kept-latest-pane" } as P;
			expect(checkProof(ctx, rule)).toBe(
				keptLatestPaneProblems(root).join("; ") || null,
			);
			const empty = mkdtempSync(join(tmpdir(), "yen-202-kept-"));
			try {
				expect(checkProof({ ...ctx, root: empty }, rule)).toContain(
					"the shell record au-shell-release-1 is missing",
				);
			} finally {
				rmSync(empty, { recursive: true, force: true });
			}
		});
	});

	describe("a resolver proof runs the static web target resolver on each build's CLI", () => {
		// `yen web` from a bundle with any name: 1.313's CLI, read from the
		// reference replay, names a target only for YEN.app; the candidate's CLI
		// targets the executable its own bundle declares. The generator builds the
		// bundle in a temporary folder and runs scripts/rebuild/lib/web-target.ts.
		type P = Parameters<typeof checkProof>[1];
		const ID = "BDF-app.cli-web-untargeted-from-renamed-copy";
		const resolvers = () =>
			((DEFECTS.find((d) => d.id === ID)?.shown_by ?? []) as P[]).filter(
				(p) => p.kind === "resolver",
			) as Extract<P, { kind: "resolver" }>[];

		test("the row holds a resolver proof of each build, and each holds", () => {
			const ctx = proofContext(root);
			const proofs = resolvers();
			expect(proofs.some((p) => p.root === "app" && p.target === "none")).toBe(
				true,
			);
			expect(
				proofs.some((p) => p.root === "checkout" && p.target === "own"),
			).toBe(true);
			for (const proof of proofs)
				expect([proof, checkProof(ctx, proof)]).toEqual([proof, null]);
		});

		test("1.313's CLI from a renamed bundle targets nothing, and the candidate's targets that bundle", () => {
			const ctx = proofContext(root);
			const renamed = (r: "app" | "checkout", target: "own" | "none"): P => ({
				kind: "resolver",
				root: r,
				bundle: "YEN 2.app",
				executable: "yen",
				target,
			});
			expect(checkProof(ctx, renamed("app", "none"))).toBeNull();
			expect(checkProof(ctx, renamed("checkout", "own"))).toBeNull();
			expect(checkProof(ctx, renamed("app", "own"))).toBe(
				"the app CLI from YEN 2.app targets nothing, not YEN 2.app/Contents/MacOS/yen",
			);
			expect(checkProof(ctx, renamed("checkout", "none"))).toBe(
				"the checkout CLI from YEN 2.app targets YEN 2.app/Contents/MacOS/yen, not nothing",
			);
		});

		test("the reference CLI comes from the replay, and a missing one is a finding", () => {
			const ctx = proofContext(root);
			const proof: P = {
				kind: "resolver",
				root: "app",
				bundle: "YEN.app",
				executable: "yen",
				target: "own",
			};
			expect(checkProof(ctx, proof)).toBeNull();
			const empty = mkdtempSync(join(tmpdir(), "yen-202-replay-"));
			try {
				expect(checkProof({ ...ctx, replay: empty }, proof)).toBe(
					"the app CLI yen-cli/commands/core/web is missing from the reference replay",
				);
				// The checkout CLI is read from the checkout, never from the replay.
				expect(
					checkProof({ ...ctx, replay: empty }, { ...proof, root: "checkout" }),
				).toBeNull();
			} finally {
				rmSync(empty, { recursive: true, force: true });
			}
		});
	});

	describe("the fixes the operator ruled carry a proof that reads the candidate", () => {
		// The operator ruled four 1.313 behaviors defects to fix, and accepted
		// what the candidate already does. A fix row must then fail when the
		// candidate stops doing it: a citation or search of the checkout, or a
		// rule over the candidate's run records.
		type P = Parameters<typeof checkProof>[1];
		const RULED = [
			"BDF-app.split-opacity-line-dropped",
			"BDF-app.icon-cache-key-removed",
			"BDF-app.dock-tile-record-never-written",
			"BDF-app.copies-share-release-folder",
		];
		const row = (id: string) => DEFECTS.find((d) => d.id === id) as Row;
		const proofs = (id: string) => row(id).shown_by as P[];
		const readsCandidate = (p: P) =>
			((p.kind === "line" || p.kind === "search") && p.root === "checkout") ||
			p.kind === "rule";

		test("each ruled row is a fix, and one of its proofs reads the candidate", () => {
			for (const id of RULED) {
				expect(row(id).action).toBe("fix");
				expect(proofs(id).some(readsCandidate)).toBe(true);
				// The ruled rows say nothing a renewed build makes false.
				expect(JSON.stringify(row(id))).not.toMatch(/No build with/);
			}
		});

		describe("a search of the checkout finds exactly the listed lines", () => {
			const search = () => {
				const found = proofs("BDF-app.split-opacity-line-dropped").find(
					(p) => p.kind === "search" && p.root === "checkout",
				);
				if (found?.kind !== "search") throw new Error("no checkout search");
				return found;
			};

			test("the committed search holds, and the candidate's Settings sources skip no split opacity line", () => {
				expect(search().matches).toEqual([]);
				expect(checkProof(proofContext(root), search())).toBeNull();
			});

			test("a Settings source that skips the line again is a finding", () => {
				const ctx = proofContext(root);
				const dir = mkdtempSync(join(tmpdir(), "yen-202-search-"));
				try {
					// A folder with no Swift file proves nothing, so it fails.
					expect(checkProof({ ...ctx, root: dir }, search())).toBe(
						`checkout folder ${search().dir} holds no Swift file`,
					);
					const file = join(dir, search().dir, "Skip.swift");
					mkdirSync(dirname(file), { recursive: true });
					writeFileSync(
						file,
						`let a = 1\nif key == ${search().text} { continue }\n`,
					);
					expect(checkProof({ ...ctx, root: dir }, search())).toBe(
						`search for ${search().text} found [${search().dir}/Skip.swift:2], not []`,
					);
				} finally {
					rmSync(dir, { recursive: true, force: true });
				}
			});
		});

		describe("the Dock tile record is a rule over the committed guest CLI records", () => {
			const rule = { kind: "rule", rule: "icon-record" } as P;
			const RECORDS = [
				"rebuild/guest/cli/cli-parity.json",
				"rebuild/guest/cli/cli-reverse.json",
			];
			type Launch = {
				after: { pref_keys: { key: string; value_sha256: string }[] };
			};
			type Rec = { launches: Record<string, Record<string, Launch>> };
			/** A tree holding the committed records, with `edit` applied to the first. */
			const withRecords = (
				edit: (r: Rec) => void,
				body: (dir: string) => void,
			) => {
				const dir = mkdtempSync(join(tmpdir(), "yen-202-icon-"));
				try {
					RECORDS.forEach((path, i) => {
						const r = JSON.parse(committed(path)) as Rec;
						if (i === 0) edit(r);
						mkdirSync(dirname(join(dir, path)), { recursive: true });
						writeFileSync(join(dir, path), JSON.stringify(r));
					});
					body(dir);
				} finally {
					rmSync(dir, { recursive: true, force: true });
				}
			};
			const firstLaunch = (r: Rec) => Object.keys(r.launches)[0] as string;
			const launches = (path: string) =>
				Object.keys((JSON.parse(committed(path)) as Rec).launches).length;

			test("the row is executed and its rule holds on the committed records", () => {
				const dock = row("BDF-app.dock-tile-record-never-written");
				expect(dock.evidence).toBe("executed");
				expect(dock.shown_by).toContainEqual(rule);
				expect(checkProof(proofContext(root), rule)).toBeNull();
			});

			test("a missing record fails the rule", () => {
				const empty = mkdtempSync(join(tmpdir(), "yen-202-icon-"));
				try {
					expect(
						checkProof({ ...proofContext(root), root: empty }, rule),
					).toContain(`the guest CLI record ${RECORDS[0]} is missing`);
				} finally {
					rmSync(empty, { recursive: true, force: true });
				}
			});

			test("a candidate launch that stored no icon record fails the rule", () => {
				withRecords(
					(r) => {
						const after = r.launches[firstLaunch(r)]?.candidate?.after;
						if (!after) throw new Error("no candidate launch");
						after.pref_keys = after.pref_keys.filter(
							(p) => !p.key.startsWith("CustomYENIcon"),
						);
					},
					(dir) => {
						const n = launches(RECORDS[0] as string);
						expect(
							checkProof({ ...proofContext(root), root: dir }, rule),
						).toContain(
							`${RECORDS[0]}: ${n - 1} of ${n} candidate launches stored CustomYENIcon2`,
						);
					},
				);
			});

			test("a 1.313 launch that stored the record fails the rule", () => {
				withRecords(
					(r) => {
						const id = firstLaunch(r);
						const by = r.launches[id];
						const icon = by?.candidate?.after.pref_keys.find(
							(p) => p.key === "CustomYENIcon2",
						);
						if (!by?.release || !icon) throw new Error("no launch pair");
						by.release.after.pref_keys.push(icon);
					},
					(dir) => {
						const r = JSON.parse(committed(RECORDS[0] as string)) as Rec;
						expect(
							checkProof({ ...proofContext(root), root: dir }, rule),
						).toContain(
							`${RECORDS[0]}: launch ${firstLaunch(r)}: 1.313 stored CustomYENIcon2`,
						);
					},
				);
			});
		});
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
