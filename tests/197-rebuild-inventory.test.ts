import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { Row } from "../scripts/lib/rebuild-data";
import {
	computeSummary,
	coverageFindings,
	evidenceFindings,
	FACT_SETS,
	type InventoryData,
	memberships,
	RETIRE_REASONS,
	readInventoryData,
	readSummary,
	summaryFindings,
} from "../scripts/rebuild/70-inventory-coverage";

// Phase 1 of the rebuild plan (_docs/todos.md, "Build YEN directly on
// libghostty") inventories every compiled source file, Info.plist key,
// entitlement, bundle path and pipeline input, and maps each to a behavior,
// caller, owner, disposition (keep, replace with the documented library
// pattern, or retire) and acceptance case. Retire is allowed only for a build
// workaround, a brand rewrite, a compatibility path below the upgrade floor,
// archived code or a duplicate path. _docs/16-rebuild.md → Authored inventory
// owns the rule syntax. Each negative control below must fail for its own
// reason, so a check that passes everything cannot hide here.

const repoRoot = process.cwd();

function problems(data: InventoryData): string[] {
	return coverageFindings(data).map((f) => `${f.where}: ${f.problem}`);
}

/** A copy whose fact map and group list a test may change. */
function copy(data: InventoryData): InventoryData {
	return {
		...data,
		facts: new Map([...data.facts].map(([set, rows]) => [set, [...rows]])),
		groups: data.groups.map((group) => ({ ...group })),
	};
}

function group(data: InventoryData, id: string): Row {
	const found = data.groups.find((row) => row.id === id);
	if (!found) throw new Error(`no group ${id}`);
	return found;
}

/** The patch-plan keys and overlay files the source inventory found unused. */
function unusedInputs(): string[] {
	const summary = JSON.parse(
		readFileSync(join(repoRoot, "rebuild/source-inventory.json"), "utf8"),
	) as { unused: Record<string, string[]> };
	return [
		...(summary.unused.patch_plan ?? []),
		...(summary.unused.overlay_files ?? []),
	];
}

/** How many fact rows each group claims. */
function groupSizes(claims: Map<string, string[]>): Map<string, number> {
	const size = new Map<string, number>();
	for (const ids of claims.values())
		for (const id of ids) size.set(id, (size.get(id) ?? 0) + 1);
	return size;
}

describe("authored inventory on the committed data", () => {
	test("covers every fact row exactly once, with no finding", () => {
		const data = readInventoryData(repoRoot);
		expect(problems(data)).toEqual([]);
		expect(evidenceFindings(repoRoot, data)).toEqual([]);
	});

	test("each of the six fact sets is present and every row has one group", () => {
		const data = readInventoryData(repoRoot);
		expect([...data.facts.keys()].sort()).toEqual(
			[
				"bundle-entitlements",
				"bundle-info-plist",
				"bundle-paths",
				"change-inputs",
				"source-dependencies",
				"source-files",
			].sort(),
		);
		const claims = memberships(data);
		for (const set of FACT_SETS) {
			const rows = data.facts.get(set) ?? [];
			expect(rows.length).toBeGreaterThan(0);
			for (const row of rows) {
				expect(claims.get(`${set}:${row.id}`)?.length).toBe(1);
			}
		}
	});

	test("the committed summary equals the counts the rules give", () => {
		const data = readInventoryData(repoRoot);
		expect(summaryFindings(data, readSummary(repoRoot))).toEqual([]);
		const total = [...data.facts.values()].reduce((n, r) => n + r.length, 0);
		const summary = computeSummary(data) as {
			totals: { rows: number; rows_by_disposition: Record<string, number> };
		};
		const by = summary.totals.rows_by_disposition;
		expect(summary.totals.rows).toBe(total);
		expect((by.keep ?? 0) + (by.replace ?? 0) + (by.retire ?? 0)).toBe(total);
	});

	test("dispositions and retire reasons are exactly the plan's", () => {
		expect([...RETIRE_REASONS].sort()).toEqual(
			[
				"build-workaround",
				"brand-rewrite",
				"below-upgrade-floor",
				"archived-code",
				"duplicate-path",
				"not-in-product",
				"product-decision",
			].sort(),
		);
		const data = readInventoryData(repoRoot);
		expect(data.groups.length).toBeGreaterThan(0);
		for (const row of data.groups) {
			expect(["keep", "replace", "retire"]).toContain(String(row.disposition));
		}
	});

	test("no group that claims an overlay phase the engine or zmx build runs says retire", () => {
		// The candidate's engine is built from a mirror that every overlay phase
		// rewrote (lib/clean-root.ts runs apply-overlays.sh), and the zmx build
		// hashes the brand-rewrite phases into its input id (48-vendor-zmx.sh).
		const text = (p: string) => readFileSync(join(repoRoot, p), "utf8");
		expect(text("scripts/rebuild/lib/clean-root.ts")).toContain(
			'cd "$1/yen-terminal" && bash apply-overlays.sh',
		);
		const list = /OVERLAY_PHASES=\(([^)]*)\)/.exec(
			text("yen-terminal/apply-overlays.sh"),
		);
		const phases = [...(list?.[1] ?? "").matchAll(/"([^"]+\.sh)"/g)].map(
			(m) => `phase:scripts/lib/overlay-phases/${m[1]}`,
		);
		expect(phases.length).toBe(8);
		const zmx = text("scripts/48-vendor-zmx.sh");
		const hashed = phases.filter((p) => zmx.includes(`"${p.slice(6)}"`));
		expect(hashed.length).toBeGreaterThan(0);
		const claimed = new Map<string, string>();
		for (const row of readInventoryData(repoRoot).groups) {
			const keys = JSON.stringify(row.rules ?? []);
			for (const p of phases)
				if (keys.includes(`"${p}"`)) claimed.set(p, String(row.id));
		}
		expect([...claimed.keys()].sort()).toEqual([...phases].sort());
		const retired = readInventoryData(repoRoot)
			.groups.filter((row) => row.disposition === "retire")
			.map((row) => String(row.id));
		const wrong = [...claimed]
			.filter(([, id]) => retired.includes(id))
			.map(([p, id]) => `${id} claims ${p}`);
		expect(wrong).toEqual([]);
	});

	test("each patch-plan key or overlay that changed nothing has a group of its own", () => {
		const unused = unusedInputs();
		expect(unused.length).toBeGreaterThan(0);
		const data = readInventoryData(repoRoot);
		const changes = data.facts.get("change-inputs") ?? [];
		const claims = memberships(data);
		const size = groupSizes(claims);
		for (const key of unused) {
			const row = changes.find((r) => r.key === key);
			if (!row) throw new Error(`no change-input row ${key}`);
			const [owner] = claims.get(`change-inputs:${row.id}`) ?? [];
			expect(owner).toBeDefined();
			expect(size.get(String(owner))).toBe(1);
			expect(
				String(group(data, String(owner)).drop ?? "").length,
			).toBeGreaterThan(0);
		}
	});
});

describe("authored inventory negative controls", () => {
	test("a new fact row that no group matches is reported", () => {
		const data = copy(readInventoryData(repoRoot));
		data.facts.get("source-files")?.push({
			id: "SRC-ffffffffffff",
			root: "mirror",
			path: "src/no-such-area/new.zig",
			origin: "inherited",
			mechanisms: [],
		});
		expect(problems(data)).toEqual([
			"source-files:SRC-ffffffffffff: no group matches this row",
		]);
	});

	// A rule that names only a source root would claim every later file of
	// that root. The mirror and the repository hold many features, so a new
	// file there must be reported, not join the nearest group.
	test("a new source of another tool in the repository gets no group", () => {
		for (const [root, path] of [
			["repo", "yen-newtool/main.swift"],
			["mirror", "macos/Sources/Features/NewThing/New.swift"],
		]) {
			const data = copy(readInventoryData(repoRoot));
			data.facts.get("source-files")?.push({
				id: "SRC-eeeeeeeeeeee",
				root,
				path,
				origin: "yen-owned",
				mechanisms: [],
				units: ["tool:yen-newtool:swift"],
			});
			expect(problems(data)).toEqual([
				"source-files:SRC-eeeeeeeeeeee: no group matches this row",
			]);
		}
	});

	test("a row that two groups match is reported once per row", () => {
		const data = copy(readInventoryData(repoRoot));
		data.groups.push({
			...group(data, "INV-macos-scratchpad"),
			id: "INV-zz-dup",
		});
		const sources = (data.facts.get("source-files") ?? []).filter((r) =>
			String(r.path).startsWith("macos/Sources/Features/Scratchpad/"),
		);
		const overlays = (data.facts.get("change-inputs") ?? []).filter((r) =>
			String(r.key).startsWith("overlay:macos/Sources/Features/Scratchpad/"),
		);
		expect(sources.length + overlays.length).toBeGreaterThan(0);
		const found = problems(data);
		expect(found.length).toBe(sources.length + overlays.length);
		for (const line of found) {
			expect(line).toContain(
				"matched by 2 groups: INV-macos-scratchpad, INV-zz-dup",
			);
		}
	});

	test("a group that matches nothing is reported", () => {
		const data = copy(readInventoryData(repoRoot));
		data.groups.push({
			...group(data, "INV-macos-scratchpad"),
			id: "INV-zz-empty",
			rules: [{ set: "source-files", where: { path: "src/no-such-area/**" } }],
		});
		expect(problems(data)).toEqual(["INV-zz-empty: group matches no fact row"]);
	});

	test("a retire without an allowed reason is reported", () => {
		const data = copy(readInventoryData(repoRoot));
		const target = group(data, "INV-gtk-runtime");
		target.retire_reason = "unused";
		expect(problems(data)).toEqual([
			'INV-gtk-runtime: retire without an allowed reason ("unused")',
		]);
		target.retire_reason = undefined;
		expect(problems(data)).toEqual([
			"INV-gtk-runtime: retire without an allowed reason (null)",
		]);
	});

	test("a cited acceptance or pattern ID that does not exist is reported", () => {
		const data = copy(readInventoryData(repoRoot));
		const keep = group(data, "INV-macos-scratchpad");
		keep.acceptance = [...(keep.acceptance as string[]), "ESS-no-such-row"];
		const replace = group(data, "INV-vt-library-source");
		replace.pattern = [
			...(replace.pattern as string[]),
			"ESR-function.no-such-symbol",
			"ESC-function.no-such-item",
		];
		expect(problems(data)).toEqual([
			"INV-macos-scratchpad: cites unknown acceptance ESS-no-such-row",
			"INV-vt-library-source: cites unknown release item ESR-function.no-such-symbol",
			"INV-vt-library-source: cites unknown pattern ESC-function.no-such-item",
		]);
	});

	test("a replace without a library pattern, or citing a host-owned item, is reported", () => {
		const data = copy(readInventoryData(repoRoot));
		const hostOwned = [...data.classification.values()].find(
			(row) => row.provider === "host-owned",
		);
		if (!hostOwned) throw new Error("no host-owned classification row");
		group(data, "INV-embedder-runtime").pattern = [];
		group(data, "INV-vt-library-source").pattern = [String(hostOwned.id)];
		expect(problems(data)).toEqual([
			"INV-embedder-runtime: replace without a library pattern",
			`INV-vt-library-source: cites ${hostOwned.id}, which the library does not provide (host-owned)`,
		]);
	});

	test("a group with neither acceptance nor a recorded drop is reported", () => {
		const data = copy(readInventoryData(repoRoot));
		const target = group(data, "INV-gtk-runtime");
		target.acceptance = [];
		target.drop = undefined;
		expect(problems(data)).toEqual([
			"INV-gtk-runtime: no acceptance and no recorded decision to drop",
		]);
	});

	test("an empty fact set or an empty group set fails closed", () => {
		const base = readInventoryData(repoRoot);
		const noFacts = copy(base);
		noFacts.facts.set("bundle-entitlements", []);
		expect(problems(noFacts)).toContain("bundle-entitlements: empty fact set");
		const noGroups = copy(base);
		noGroups.groups = [];
		const found = problems(noGroups);
		expect(found).toContain("inventory-groups: no inventory groups");
		expect(
			found.some((line) => line.endsWith("no group matches this row")),
		).toBe(true);
	});

	test("a stale or missing summary is reported", () => {
		const data = readInventoryData(repoRoot);
		const committed = readSummary(repoRoot);
		if (committed === null) throw new Error("no committed summary");
		const stale = committed.replace(
			/"members": (\d+)/,
			(_, n) => `"members": ${Number(n) + 1}`,
		);
		expect(stale).not.toBe(committed);
		expect(summaryFindings(data, stale).map((f) => f.problem)).toEqual([
			"summary counts differ from the counts the rules give",
		]);
		expect(summaryFindings(data, null).map((f) => f.problem)).toEqual([
			"missing summary record",
		]);
	});

	test("an added acceptance row whose reference evidence does not exist is reported", () => {
		const data = copy(readInventoryData(repoRoot));
		const [first] = [...data.acceptance.values()].filter((row) =>
			String(row.id).startsWith("IAC-"),
		);
		if (!first) throw new Error("no IAC rows");
		data.acceptance = new Map(data.acceptance);
		data.acceptance.set(String(first.id), {
			...first,
			reference_evidence: "tests/no-such-file.test.ts",
		});
		expect(evidenceFindings(repoRoot, data)).toEqual([
			{
				where: String(first.id),
				problem: "reference evidence tests/no-such-file.test.ts does not exist",
			},
		]);
	});
});
