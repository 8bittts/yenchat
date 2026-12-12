import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
	machinePrivacyContext,
	privacyFindings,
	type Row,
} from "../scripts/lib/rebuild-data";
import { buildOperations } from "../scripts/rebuild/42-adapter-operations";
import {
	buildCapabilities,
	capInputs,
} from "../scripts/rebuild/43-capability-assignments";
import {
	buildTradeoff,
	perCapability,
} from "../scripts/rebuild/44-adapter-tradeoff";
import {
	buildContract,
	contractFindings,
} from "../scripts/rebuild/45-adapter-contract";
import {
	CONFIG_FACETS,
	capabilityFindings,
	type Upstream,
} from "../scripts/rebuild/lib/adapter-cap-derive";
import { ASSIGNMENTS } from "../scripts/rebuild/lib/adapter-capabilities";
import { INVARIANTS } from "../scripts/rebuild/lib/adapter-contract";
import {
	membership,
	type OperationInputs,
	operationFindings,
	type Sources,
} from "../scripts/rebuild/lib/adapter-derive";
import {
	CAPABILITIES_RECORD_FILE,
	CAPABILITIES_SET_FILE,
	CONTRACT_FILE,
	OPERATIONS_RECORD_FILE,
	OPERATIONS_SET_FILE,
	readJsonAt,
	readRowsAt,
	SOURCES_FILE,
	TRADEOFF_FILE,
	UPSTREAM_FILE,
} from "../scripts/rebuild/lib/adapter-model";
import {
	OPERATIONS,
	type Operation,
} from "../scripts/rebuild/lib/adapter-operations";
import { itemSites } from "../scripts/rebuild/lib/adapter-sites";
import { USED_SET_FILE } from "../scripts/rebuild/lib/engine-used";

// The terminal adapter definition and the capability assignment of the
// rebuild plan (_docs/todos.md, Phase 3 second checkbox and the direct backend;
// _docs/16-rebuild.md → Terminal adapter and capability assignment). Every
// committed file must regenerate offline from its generator, each used engine
// item must sit in exactly one adapter operation, each host-owned capability
// must have exactly one assignment, and each negative control below must fail
// for its own reason, so a check that passes everything cannot hide here.

const root = process.cwd();

function committed(path: string): string {
	return readFileSync(join(root, path), "utf8");
}

function opInputs(operations?: Operation[], used?: Row[]): OperationInputs {
	return {
		used: used ?? readRowsAt(root, USED_SET_FILE),
		classes: readRowsAt(root, "rows/engine-classification.jsonl"),
		baseline: readRowsAt(root, "rows/baseline-yen.jsonl"),
		sources: readJsonAt<Sources>(root, SOURCES_FILE),
		...(operations ? { operations } : {}),
	};
}

/** The smallest binding source the action parser accepts: one action. */
const BINDING_FIXTURE =
	"pub const Action = union(enum) {\n    ignore,\n};\npub const Key = @typeInfo(Action)";

const usedIds = readRowsAt(root, USED_SET_FILE)
	.filter((r) => r.used === true)
	.map((r) => String(r.id));

describe("committed adapter files match their generators", () => {
	test("operations rows and record", () => {
		const out = buildOperations(root);
		expect(out.problems).toEqual([]);
		expect(out.rowsText).toBe(committed(`rebuild/${OPERATIONS_SET_FILE}`));
		expect(out.recordText).toBe(committed(OPERATIONS_RECORD_FILE));
	});

	test("capability rows and record", () => {
		const out = buildCapabilities(root);
		expect(out.problems).toEqual([]);
		expect(out.rowsText).toBe(committed(`rebuild/${CAPABILITIES_SET_FILE}`));
		expect(out.recordText).toBe(committed(CAPABILITIES_RECORD_FILE));
	});

	test("tradeoff record", () => {
		expect(buildTradeoff(root)).toBe(committed(TRADEOFF_FILE));
	});

	test("thread and ordering contract", () => {
		const out = buildContract(root);
		expect(out.problems).toEqual([]);
		expect(out.text).toBe(committed(CONTRACT_FILE));
	});
});

describe("the tradeoff counts each upstream group once", () => {
	type Caps = Parameters<typeof perCapability>[0];
	const upstream = readJsonAt<Upstream>(root, UPSTREAM_FILE);
	const caps = readRowsAt(root, CAPABILITIES_SET_FILE) as Caps;

	test("the totals are the sums of the measured groups the rows name", () => {
		const record = JSON.parse(committed(TRADEOFF_FILE)) as {
			direct_vt_replaces: {
				all_platforms_total: number;
				macos_estimate_by_recommended_source: Record<string, number>;
				macos_estimate_total: number;
			};
		};
		let all = 0;
		let macos = 0;
		for (const c of caps)
			for (const g of Object.keys(c.comparator_lines)) {
				const group = upstream.groups[g];
				if (!group) throw new Error(`no measured group ${g}`);
				all += group.host_lines;
				macos += group.host_lines - group.other_platform_lines;
			}
		const replaces = record.direct_vt_replaces;
		expect(macos).toBeGreaterThan(0);
		expect(replaces.all_platforms_total).toBe(all);
		expect(replaces.macos_estimate_total).toBe(macos);
		expect(
			Object.values(replaces.macos_estimate_by_recommended_source).reduce(
				(a, n) => a + n,
				0,
			),
		).toBe(macos);
	});

	test("a group counted for two capabilities fails", () => {
		const twice = caps.map((c) =>
			c.id === "CAP-cli"
				? { ...c, comparator_lines: { ...c.comparator_lines, renderer: 1 } }
				: c,
		) as Caps;
		expect(() => perCapability(twice, upstream)).toThrow(
			/upstream group renderer is counted for CAP-\S+ and CAP-\S+/,
		);
	});

	test("a group the measurement lacks fails", () => {
		const unknown = caps.map((c) =>
			c.id === "CAP-cli" ? { ...c, comparator_lines: { printing: 1 } } : c,
		) as Caps;
		expect(() => perCapability(unknown, upstream)).toThrow(
			"CAP-cli names no measured group printing",
		);
	});
});

describe("each used engine item is in exactly one operation", () => {
	test("the committed rows hold every used item once", () => {
		const rows = readRowsAt(root, OPERATIONS_SET_FILE).filter(
			(r) => r.row_kind === "operation",
		);
		const items = rows.flatMap((r) => r.items as string[]);
		expect(usedIds.length).toBeGreaterThan(0);
		expect([...items].sort()).toEqual([...usedIds].sort());
		expect(new Set(items).size).toBe(items.length);
	});

	test("every unused item has an excluded row with a reason", () => {
		const excluded = readRowsAt(root, OPERATIONS_SET_FILE).filter(
			(r) => r.row_kind === "excluded",
		);
		const unused = readRowsAt(root, USED_SET_FILE).filter(
			(r) => r.used === false,
		);
		const items = excluded.flatMap((r) => r.items as string[]);
		expect([...items].sort()).toEqual(unused.map((r) => String(r.id)).sort());
		for (const r of excluded)
			expect(String(r.reason).length).toBeGreaterThan(0);
	});

	test("dropping an item from its operation leaves it in none", () => {
		const target = OPERATIONS.find(
			(o) => (o.select.functions ?? []).length > 1,
		);
		if (!target) throw new Error("no operation selects two functions");
		const dropped = (target.select.functions as string[])[0] as string;
		const ops = OPERATIONS.map((o) =>
			o.key === target.key
				? {
						...o,
						select: {
							...o.select,
							functions: (o.select.functions as string[]).slice(1),
						},
					}
				: o,
		);
		const problems = operationFindings(opInputs(ops));
		const id = `ESU-function.${dropped.replaceAll("_", "-")}`;
		expect(problems).toContain(`${id}: in no adapter operation`);
	});

	test("selecting an item twice puts it in two operations", () => {
		const [a, b] = OPERATIONS.filter(
			(o) => (o.select.functions ?? []).length > 0,
		) as [Operation, Operation];
		const twice = (a.select.functions as string[])[0] as string;
		const ops = OPERATIONS.map((o) =>
			o.key === b.key
				? {
						...o,
						select: {
							...o.select,
							functions: [...(o.select.functions ?? []), twice],
						},
					}
				: o,
		);
		const id = `ESU-function.${twice.replaceAll("_", "-")}`;
		const member = membership(opInputs(ops));
		expect(member.get(id)?.length).toBe(2);
		expect(
			operationFindings(opInputs(ops)).some((p) =>
				p.startsWith(`${id}: in 2 operations`),
			),
		).toBe(true);
	});

	test("a new call from a fixture file is in no operation", () => {
		const used = readRowsAt(root, USED_SET_FILE);
		const unused = used.find(
			(r) => r.kind === "function" && r.used === false,
		) as Row;
		const fixture = {
			path: "macos/Sources/YEN/Fixture.swift",
			owner: "yen" as const,
			code: `func f(_ s: yen_surface_t) { ${unused.mirror_name}(s) }`,
			lines: [`func f(_ s: yen_surface_t) { ${unused.mirror_name}(s) }`],
			literals: [],
		};
		const asUsed = { ...unused, used: true, sites_yen: 1 };
		const sites = itemSites(
			{ header: "", binding: BINDING_FIXTURE, cli: "", files: [fixture] },
			[asUsed],
		);
		expect(sites[String(unused.id)]).toEqual([
			{ path: fixture.path, count: 1 },
		]);
		const withCall = used.map((r) => (r.id === unused.id ? asUsed : r));
		expect(operationFindings(opInputs(undefined, withCall))).toContain(
			`${unused.id}: in no adapter operation`,
		);
	});
});

describe("each host-owned capability has exactly one assignment", () => {
	const inputs = capInputs(root);

	test("the committed rows cover the classification and the facets", () => {
		const rows = readRowsAt(root, CAPABILITIES_SET_FILE);
		const caps = rows.filter((r) => r.kind === "capability").map((r) => r.id);
		expect([...caps].sort()).toEqual(
			inputs.hostOwned.map((c) => `CAP-${c}`).sort(),
		);
		const facets = rows
			.filter((r) => r.kind === "config-facet")
			.map((r) => r.id);
		expect([...facets].sort()).toEqual(
			CONFIG_FACETS.map((f) => `CAP-configuration.${f}`).sort(),
		);
		for (const r of rows) expect(r.status).toBe("proposed");
	});

	test("removing one assignment fails", () => {
		const assignments = ASSIGNMENTS.filter((a) => a.key !== "renderer");
		expect(capabilityFindings({ ...inputs, assignments })).toContain(
			"capability renderer: 0 rows, not exactly one",
		);
	});

	test("a capability added to the classification fails", () => {
		const hostOwned = [...inputs.hostOwned, "printing"];
		expect(capabilityFindings({ ...inputs, hostOwned })).toContain(
			"capability printing: 0 rows, not exactly one",
		);
	});

	test("a direct-vt option whose files import engine internals fails", () => {
		const assignments = ASSIGNMENTS.map((a) =>
			a.key === "renderer"
				? {
						...a,
						options: a.options.map((o) =>
							o.groups.includes("renderer")
								? { ...o, mode: "direct-vt" as const }
								: o,
						),
					}
				: a,
		);
		expect(capabilityFindings({ ...inputs, assignments })).toContain(
			"CAP-renderer: option Upstream engine code is direct-vt but its files import engine internals",
		);
	});

	test("every extracted-host option reuses code that imports the VT core", () => {
		for (const r of readRowsAt(root, CAPABILITIES_SET_FILE)) {
			for (const o of r.options as {
				mode: string;
				groups: string[];
				imports_engine_internals: boolean;
			}[]) {
				if (o.imports_engine_internals) expect(o.mode).toBe("extracted-host");
			}
		}
	});
});

describe("the contract keeps its evidence", () => {
	const sources = readJsonAt<Sources>(root, SOURCES_FILE);

	test("an unresolved source line fails", () => {
		const broken = INVARIANTS.map((inv, i) =>
			i === 0 ? { ...inv, cites: ["noSuchCite" as never] } : inv,
		);
		expect(contractFindings(broken, sources)).toContain(
			`${INVARIANTS[0]?.key}: cite noSuchCite unresolved`,
		);
	});

	test("an unverified invariant without its settling run fails", () => {
		const broken = INVARIANTS.map((inv) =>
			inv.evidence === "unverified" ? { ...inv, settle_by: undefined } : inv,
		);
		const key = INVARIANTS.find((inv) => inv.evidence === "unverified")?.key;
		expect(contractFindings(broken, sources)).toContain(
			`${key}: unverified without the run that settles it`,
		);
	});
});

describe("privacy", () => {
	const files = [
		`rebuild/${OPERATIONS_SET_FILE}`,
		`rebuild/${CAPABILITIES_SET_FILE}`,
		SOURCES_FILE,
		OPERATIONS_RECORD_FILE,
		UPSTREAM_FILE,
		CAPABILITIES_RECORD_FILE,
		TRADEOFF_FILE,
		CONTRACT_FILE,
	];
	for (const file of files) {
		test(file, () => {
			const found = privacyFindings(
				committed(file),
				file,
				machinePrivacyContext(),
			).map((f) => `${f.where}: ${f.problem}`);
			expect(found).toEqual([]);
		});
	}
});
