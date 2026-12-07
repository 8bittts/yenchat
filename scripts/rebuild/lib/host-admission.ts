// The admission order of the tracked host (`_docs/16-rebuild.md` → Upstream
// tracking for the tracked host): every Xcode-side file of the source
// inventory that is not labeled retire, in steps by target and dependency,
// so each step compiles with only the steps before it.
//
// Dependencies come from Swift type names: a file depends on every file of
// its module that declares a type, protocol or alias it names or extends. A
// name declared in several files links to all of them, which can only add
// order, never drop it. Members added in extensions, global functions and
// constants are not resolved; `PRECISION` states this in the record.

import { lexSwift } from "./swift-lex";

export const ADM_SET_FILE = "rows/host-admission.jsonl";
export const ADMISSION_RECORD = "rebuild/host/admission.json";
export const TARGET_ORDER = [
	"project",
	"YEN",
	"DockTilePlugin",
	"YENTests",
	"YENUITests",
];
export const TEST_TARGETS = new Set(["YENTests", "YENUITests"]);
export const PRECISION =
	"Type-level: a Swift file depends on the files of its module that declare a type, protocol or typealias it names or extends; a name declared in several files links to all of them. Members added in extensions, free functions, globals and operators are not resolved. A xib depends on the files declaring its customClass names; ObjC files, headers, asset catalogs, plists, entitlements and project files need only their target.";

/** Modules the SDK provides; any other import is a product the step needs linked first. */
const SDK_MODULES = new Set(
	"AppIntents AppKit ApplicationServices AVFoundation Carbon Cocoa Combine CoreAudio CoreGraphics CoreMedia CoreServices CoreText CoreTransferable CoreVideo CryptoKit Darwin Foundation ImageIO IOSurface Metal MetalKit ObjectiveC Observation os OSLog Photos PhotosUI QuartzCore ScreenCaptureKit Security ServiceManagement Speech SQLite SwiftUI System Testing Translation UniformTypeIdentifiers UserNotifications WebKit XCTest".split(
		" ",
	),
);

export interface AdmFile {
	path: string;
	kind: string;
	targets: string[];
	label: string;
	group: string;
	acceptance: string[];
	text: string | null;
}

export interface SwiftFacts {
	decls: string[];
	refs: string[];
	imports: string[];
}

export function swiftFacts(text: string): SwiftFacts {
	const code = lexSwift(text).code;
	const decls = [
		...code.matchAll(
			/\b(?:class|struct|enum|protocol|actor|typealias)\s+([A-Z][A-Za-z0-9_]*)/g,
		),
	].map((m) => m[1] as string);
	const own = new Set(decls);
	const refs = [
		...new Set(
			[...code.matchAll(/\b([A-Z][A-Za-z0-9_]*)\b/g)].map(
				(m) => m[1] as string,
			),
		),
	].filter((n) => !own.has(n));
	const imports = [
		...code.matchAll(
			/^\s*(?:@testable\s+)?import\s+([A-Za-z_][A-Za-z0-9_]*)/gm,
		),
	].map((m) => m[1] as string);
	return {
		decls: [...own],
		refs: refs.sort(),
		imports: [...new Set(imports)].sort(),
	};
}

export function xibClasses(text: string): string[] {
	return [
		...new Set(
			[...text.matchAll(/customClass="([A-Za-z_][A-Za-z0-9_]*)"/g)].map(
				(m) => m[1] as string,
			),
		),
	].sort();
}

/** The target that admits a file: the first of its targets in `TARGET_ORDER`. */
export function primaryTarget(file: AdmFile): string {
	const order = TARGET_ORDER.filter((t) => file.targets.includes(t));
	return order[0] ?? "project";
}

/** The modules whose declarations a file of `target` can see. */
function visibleModules(target: string): string[] {
	if (target === "YENTests") return ["YENTests", "YEN"];
	return [target];
}

export interface Graph {
	deps: Map<string, Set<string>>;
	unresolved: Map<string, string[]>;
	imports: Map<string, string[]>;
	/** Type names declared in more than one file of a module, with those files. */
	ambiguous: Map<string, string[]>;
}

function ambiguousNames(
	index: Map<string, Map<string, string[]>>,
): Map<string, string[]> {
	const out = new Map<string, string[]>();
	for (const [module, names] of index) {
		for (const [name, paths] of names) {
			if (new Set(paths).size > 1)
				out.set(`${module}.${name}`, [...new Set(paths)].sort());
		}
	}
	return out;
}

function declIndex(
	files: AdmFile[],
	facts: Map<string, SwiftFacts>,
): Map<string, Map<string, string[]>> {
	const index = new Map<string, Map<string, string[]>>();
	for (const file of files) {
		const f = facts.get(file.path);
		if (!f) continue;
		for (const target of file.targets) {
			const names = index.get(target) ?? new Map<string, string[]>();
			for (const name of f.decls)
				names.set(name, [...(names.get(name) ?? []), file.path]);
			index.set(target, names);
		}
	}
	return index;
}

function resolveNames(
	file: AdmFile,
	names: string[],
	index: Map<string, Map<string, string[]>>,
): { deps: Set<string>; missing: string[] } {
	const deps = new Set<string>();
	const missing: string[] = [];
	for (const name of names) {
		const found = file.targets
			.flatMap(visibleModules)
			.flatMap((module) => index.get(module)?.get(name) ?? []);
		for (const path of found) if (path !== file.path) deps.add(path);
		if (found.length === 0) missing.push(name);
	}
	return { deps, missing };
}

const NOT_ON_DISK = "no regular source file in the generated tree";

/** Edges and unresolved names of one file that is not Swift with readable text. */
function nonSwiftEdges(
	file: AdmFile,
	index: Map<string, Map<string, string[]>>,
): { deps: Set<string>; missing: string[] } {
	if (file.text === null) {
		const source = file.kind === "swift" || file.kind === "xib";
		return { deps: new Set(), missing: source ? [NOT_ON_DISK] : [] };
	}
	if (file.kind !== "xib") return { deps: new Set(), missing: [] };
	const classes = xibClasses(file.text).filter(
		(n) => !/^NS|^FirstResponder$/.test(n),
	);
	return resolveNames(file, classes, index);
}

/** File-level dependency edges for Swift files and xibs, with what could not be resolved. */
export function buildGraph(files: AdmFile[]): Graph {
	const facts = new Map<string, SwiftFacts>();
	for (const file of files) {
		if (file.kind === "swift" && file.text !== null) {
			facts.set(file.path, swiftFacts(file.text));
		}
	}
	const index = declIndex(files, facts);
	const graph: Graph = {
		deps: new Map(),
		unresolved: new Map(),
		imports: new Map(),
		ambiguous: ambiguousNames(index),
	};
	for (const file of files) {
		const f = facts.get(file.path);
		const edges = f
			? { deps: resolveNames(file, f.refs, index).deps, missing: [] }
			: nonSwiftEdges(file, index);
		graph.deps.set(file.path, edges.deps);
		if (f) graph.imports.set(file.path, f.imports);
		if (edges.missing.length > 0)
			graph.unresolved.set(file.path, edges.missing);
	}
	return graph;
}

/** Iterative Tarjan state, so a deep dependency chain cannot overflow the stack. */
class Tarjan {
	index = new Map<string, number>();
	low = new Map<string, number>();
	onStack = new Set<string>();
	stack: string[] = [];
	work: [string, string[]][] = [];
	out: string[][] = [];
	counter = 0;
	constructor(private readonly deps: Map<string, Set<string>>) {}

	enter(n: string): void {
		this.index.set(n, this.counter);
		this.low.set(n, this.counter);
		this.counter++;
		this.stack.push(n);
		this.onStack.add(n);
		const next = [...(this.deps.get(n) ?? [])].filter((d) => this.deps.has(d));
		this.work.push([n, next.sort()]);
	}

	lower(node: string, value: number): void {
		this.low.set(node, Math.min(this.low.get(node) as number, value));
	}

	step(): void {
		const [node, pending] = this.work[this.work.length - 1] as [
			string,
			string[],
		];
		const next = pending.shift();
		if (next !== undefined) {
			if (!this.index.has(next)) this.enter(next);
			else if (this.onStack.has(next))
				this.lower(node, this.index.get(next) as number);
			return;
		}
		this.work.pop();
		const parent = this.work[this.work.length - 1];
		if (parent) this.lower(parent[0], this.low.get(node) as number);
		if (this.low.get(node) === this.index.get(node)) {
			this.out.push(popComponent(this.stack, this.onStack, node));
		}
	}

	run(root: string): void {
		if (this.index.has(root)) return;
		this.enter(root);
		while (this.work.length > 0) this.step();
	}
}

/** Strongly connected components (Tarjan, iterative), each sorted, in dependency-first order. */
export function components(
	nodes: string[],
	deps: Map<string, Set<string>>,
): string[][] {
	const tarjan = new Tarjan(deps);
	for (const root of nodes) tarjan.run(root);
	return tarjan.out;
}

function popComponent(
	stack: string[],
	onStack: Set<string>,
	node: string,
): string[] {
	const comp: string[] = [];
	let n: string | undefined;
	do {
		n = stack.pop();
		if (n === undefined) break;
		onStack.delete(n);
		comp.push(n);
	} while (n !== node);
	return comp.sort();
}

/**
 * The level of each file: app and resource files sit one level above their
 * deepest dependency; a test file sits at its deepest dependency's level,
 * because its target builds after the app in the same step.
 */
export function levels(
	files: AdmFile[],
	graph: Graph,
): { level: Map<string, number>; cycles: string[][] } {
	const byPath = new Map(files.map((f) => [f.path, f]));
	const testPath = (p: string) =>
		TEST_TARGETS.has(primaryTarget(byPath.get(p) as AdmFile));
	const comps = components(files.map((f) => f.path).sort(), graph.deps);
	const level = new Map<string, number>();
	for (const comp of comps) {
		const members = new Set(comp);
		const isTest = comp.every(testPath);
		const above = comp
			.flatMap((path) => [...(graph.deps.get(path) ?? [])])
			.filter((dep) => !members.has(dep) && level.has(dep))
			.map(
				(dep) => (level.get(dep) as number) + (isTest || testPath(dep) ? 0 : 1),
			);
		const value = Math.max(0, ...above);
		for (const path of comp) level.set(path, value);
	}
	return { level, cycles: comps.filter((c) => c.length > 1) };
}

export interface Step {
	key: string;
	level: number;
	target: string;
	groups: string[];
	files: AdmFile[];
}

class Buckets {
	parent = new Map<string, string>();
	find(k: string): string {
		let r = k;
		while (this.parent.has(r) && this.parent.get(r) !== r)
			r = this.parent.get(r) as string;
		return r;
	}
	union(a: string, b: string): void {
		const ra = this.find(a);
		const rb = this.find(b);
		if (ra === rb) return;
		const [keep, join] = [ra, rb].sort() as [string, string];
		this.parent.set(join, keep);
	}
}

function bucketKey(level: number, target: string, group: string): string {
	return `L${String(level).padStart(2, "0")}.${target}.${group}`;
}

const isTest = (file: AdmFile) => TEST_TARGETS.has(primaryTarget(file));

/** App and resource files in buckets by level, target and group; a cycle across buckets merges them. */
function appSteps(
	files: AdmFile[],
	level: Map<string, number>,
	cycles: string[][],
): Step[] {
	const keyOf = new Map<string, string>();
	for (const file of files)
		keyOf.set(
			file.path,
			bucketKey(
				level.get(file.path) as number,
				primaryTarget(file),
				file.group,
			),
		);
	const buckets = new Buckets();
	for (const cycle of cycles) {
		const keys = cycle
			.map((p) => keyOf.get(p))
			.filter((k): k is string => k !== undefined);
		for (const k of keys.slice(1)) buckets.union(keys[0] as string, k);
	}
	const merged = new Map<string, AdmFile[]>();
	const joined = new Set<string>();
	for (const file of files) {
		const own = keyOf.get(file.path) as string;
		const root = buckets.find(own);
		if (root !== own) joined.add(root);
		merged.set(root, [...(merged.get(root) ?? []), file]);
	}
	// A step that holds a dependency cycle across groups is named for the cycle.
	const named = (key: string) => {
		if (!joined.has(key)) return key;
		const [l, target, group] = key.split(".");
		return `${l}.${target}.cycle-${group}`;
	};
	const out: Step[] = [...merged].map(([key, members]) => ({
		key: named(key),
		level: level.get((members[0] as AdmFile).path) as number,
		target: key.split(".")[1] as string,
		groups: [...new Set(members.map((m) => m.group))].sort(),
		files: members,
	}));
	out.sort(
		(a, b) =>
			a.level - b.level ||
			TARGET_ORDER.indexOf(a.target) - TARGET_ORDER.indexOf(b.target) ||
			a.key.localeCompare(b.key),
	);
	return out;
}

/**
 * Each test cycle joins the step of its latest dependency, so a step moves
 * code with its tests; a test with no dependency gets a step of its own.
 */
function placeTests(
	tests: AdmFile[],
	out: Step[],
	graph: Graph,
	level: Map<string, number>,
): void {
	const byPath = new Map(tests.map((f) => [f.path, f]));
	const stepOf = new Map<string, number>();
	out.forEach((step, i) => {
		for (const f of step.files) stepOf.set(f.path, i);
	});
	const testDeps = new Map(
		tests.map((f) => [
			f.path,
			new Set([...(graph.deps.get(f.path) ?? [])].filter((d) => byPath.has(d))),
		]),
	);
	for (const comp of components(tests.map((f) => f.path).sort(), testDeps)) {
		const members = new Set(comp);
		const at = Math.max(
			-1,
			...comp.flatMap((p) =>
				[...(graph.deps.get(p) ?? [])]
					.filter((d) => !members.has(d) && stepOf.has(d))
					.map((d) => stepOf.get(d) as number),
			),
		);
		const files = comp.map((p) => byPath.get(p) as AdmFile);
		const step =
			at >= 0 ? (out[at] as Step) : ownStep(files[0] as AdmFile, out, level);
		step.files.push(...files);
		step.groups = [
			...new Set([...step.groups, ...files.map((f) => f.group)]),
		].sort();
		const index = out.indexOf(step);
		for (const p of comp) stepOf.set(p, index);
	}
}

function ownStep(file: AdmFile, out: Step[], level: Map<string, number>): Step {
	const key = bucketKey(
		level.get(file.path) as number,
		primaryTarget(file),
		file.group,
	);
	const found = out.find((s) => s.key === key);
	if (found) return found;
	const step: Step = {
		key,
		level: level.get(file.path) as number,
		target: primaryTarget(file),
		groups: [file.group],
		files: [],
	};
	out.push(step);
	return step;
}

/** Steps in admission order, with every dependency cycle inside one step. */
export function steps(
	files: AdmFile[],
	graph: Graph,
): { steps: Step[]; cycles: string[][] } {
	const { level, cycles } = levels(files, graph);
	const out = appSteps(
		files.filter((f) => !isTest(f)),
		level,
		cycles,
	);
	placeTests(files.filter(isTest), out, graph, level);
	for (const step of out)
		step.files.sort((a, b) => a.path.localeCompare(b.path));
	return { steps: out, cycles };
}

/** What a step needs that no earlier step created: its target and each product module it imports. */
export function stepNeeds(
	step: Step,
	graph: Graph,
	seen: Set<string>,
): string[] {
	const needs: string[] = [];
	for (const file of step.files) {
		for (const target of file.targets) needs.push(`target:${target}`);
		for (const module of graph.imports.get(file.path) ?? []) {
			if (!SDK_MODULES.has(module)) needs.push(`module:${module}`);
		}
	}
	const fresh = [...new Set(needs)].filter((n) => !seen.has(n)).sort();
	for (const n of fresh) seen.add(n);
	return fresh;
}

const RESOURCE_KINDS = new Set([
	"xib",
	"png",
	"json",
	"pdf",
	"m4a",
	"icns",
	"sdef",
	"plist",
	"entitlements",
]);

export function stepRow(
	step: Step,
	order: number,
	needs: string[],
	owner: string,
): Record<string, unknown> {
	const tests = step.files.filter((f) => TEST_TARGETS.has(primaryTarget(f)));
	const resources = step.files.filter(
		(f) => !tests.includes(f) && RESOURCE_KINDS.has(f.kind),
	);
	const code = step.files.filter(
		(f) => !tests.includes(f) && !resources.includes(f),
	);
	return {
		acceptance: [...new Set(step.files.flatMap((f) => f.acceptance))].sort(),
		evidence: "source-inspected",
		files: code.map((f) => f.path),
		groups: step.groups,
		id: `ADM-${step.key.replace(/INV-/g, "")}`,
		level: step.level,
		needs,
		order,
		owner,
		resources: resources.map((f) => f.path),
		shared: step.files
			.filter((f) => f.targets.length > 1)
			.map((f) => `${f.path} (${f.targets.join(", ")})`),
		target: step.target,
		targets: [...new Set(step.files.flatMap((f) => f.targets))].sort(),
		tests: tests.map((f) => f.path),
	};
}

function stepIndex(rows: Record<string, unknown>[]): Map<string, number> {
	const stepOf = new Map<string, number>();
	for (const row of rows) {
		for (const path of admittedPaths(row)) stepOf.set(path, Number(row.order));
	}
	return stepOf;
}

function admittedPaths(row: Record<string, unknown>): string[] {
	return ["files", "tests", "resources"].flatMap(
		(field) => (row[field] as string[] | undefined) ?? [],
	);
}

/** Each file's dependencies must sit in its own step or an earlier one. */
export function orderFindings(
	rows: Record<string, unknown>[],
	graph: Graph,
): string[] {
	const stepOf = stepIndex(rows);
	const findings: string[] = [];
	for (const [path, deps] of graph.deps) {
		const own = stepOf.get(path);
		if (own === undefined) continue;
		for (const dep of deps) {
			const at = stepOf.get(dep) ?? 0;
			if (at > own)
				findings.push(`${path} (step ${own}) depends on ${dep} (step ${at})`);
		}
	}
	return findings;
}

function fileFindings(file: AdmFile, n: number): string[] {
	const findings: string[] = [];
	if (file.label === "retire" && n > 0)
		findings.push(`${file.path}: labeled retire but admitted in a step`);
	if (file.label !== "retire" && n === 0)
		findings.push(`${file.path}: in no step`);
	if (n > 1) findings.push(`${file.path}: in ${n} steps`);
	return findings;
}

/** The admission check: each non-retired universe file in exactly one step, no retired file in any. */
export function admissionFindings(
	universe: AdmFile[],
	rows: Record<string, unknown>[],
): string[] {
	const count = new Map<string, number>();
	for (const path of rows.flatMap(admittedPaths))
		count.set(path, (count.get(path) ?? 0) + 1);
	const findings = universe.flatMap((file) =>
		fileFindings(file, count.get(file.path) ?? 0),
	);
	const known = new Set(universe.map((f) => f.path));
	for (const path of count.keys()) {
		if (!known.has(path))
			findings.push(`${path}: admitted but not in the source inventory`);
	}
	if (rows.length === 0) findings.push("no admission steps");
	return findings;
}
