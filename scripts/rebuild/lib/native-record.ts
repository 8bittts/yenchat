// Declared native tests and where each comes from (`_docs/16-rebuild.md` ->
// Native test record). The compiled mirror file names the identifier; the
// tracked overlay file at the app commit, or the upstream source-inventory
// row, names its origin. Pure functions, so tests/195 checks them offline.

import { type DeclaredTest, declaredTests } from "./swift-tests";

export const TEST_TARGETS: Record<string, string> = {
	"xcode:YENTests:membership": "YENTests",
	"xcode:YENUITests:membership": "YENUITests",
};

export const SOURCE_KINDS = [
	"tracked",
	"tracked-branded",
	"upstream-mirror",
] as const;

export interface SourceRow {
	path: string;
	root: string;
	kind: string;
	origin: string;
	mechanisms: string[];
	units: string[];
	upstream_path: string | null;
}

export interface DeclaredSource {
	/** Repo path of the tracked overlay, or `macos/...` in the generated tree. */
	source: string;
	source_kind: (typeof SOURCE_KINDS)[number];
	source_reason: string | null;
}

export type DeclaredTestRow = DeclaredTest &
	DeclaredSource & {
		target: string;
		/** In the built bundle's Swift Testing listing; null when not listed. */
		compiled: boolean | null;
	};

export const OVERLAY_ROOT = "yen-terminal/overlays/";

export function overlayPath(row: SourceRow): string | null {
	const overlay = row.mechanisms.find((m) => m.startsWith("overlay:"));
	return overlay ? `${OVERLAY_ROOT}${overlay.slice("overlay:".length)}` : null;
}

function testKey(t: DeclaredTest): string {
	return `${t.suite}/${t.test}`;
}

/** Where one declared test comes from. */
export function sourceOf(
	test: DeclaredTest,
	row: SourceRow,
	tracked: DeclaredTest[] | null,
): DeclaredSource {
	const overlay = overlayPath(row);
	if (overlay && tracked) {
		const same = tracked.some((t) => testKey(t) === testKey(test));
		if (same)
			return { source: overlay, source_kind: "tracked", source_reason: null };
		const steps = row.mechanisms.filter((m) => !m.startsWith("overlay:"));
		return {
			source: overlay,
			source_kind: "tracked-branded",
			source_reason: `renamed in the generated tree by ${steps.join(", ") || "an unknown step"}`,
		};
	}
	return {
		source: row.path,
		source_kind: "upstream-mirror",
		source_reason: `upstream test compiled from the mirror (${row.origin}${row.upstream_path ? ` from ${row.upstream_path}` : ""})`,
	};
}

export interface DeclareInput {
	sources: SourceRow[];
	readMirror: (path: string) => string;
	readTracked: (path: string) => string | null;
	/** `Suite/function` names compiled into the bundle, or null without a listing. */
	compiled: Set<string> | null;
}

function compiledFlag(
	t: DeclaredTest,
	target: string,
	compiled: Set<string> | null,
): boolean | null {
	if (!compiled || target !== "YENTests" || t.framework !== "swift-testing")
		return null;
	const base = t.test.slice(0, t.test.indexOf("("));
	return compiled.has(`${t.suite}/${base}`);
}

/** XCTestCase subclasses across files, repeated until no file adds one. */
function xctestBases(texts: string[]): Set<string> {
	const bases = new Set<string>();
	let size = -1;
	while (bases.size !== size) {
		size = bases.size;
		for (const text of texts) declaredTests(text, bases);
	}
	return bases;
}

/** Every test the YENTests and YENUITests sources declare, with its origin. */
export function declaredFromSources(input: DeclareInput): DeclaredTestRow[] {
	const out: DeclaredTestRow[] = [];
	const rows = input.sources
		.filter((r) => r.root === "mirror" && r.kind === "swift")
		.filter(
			(r) => r.origin !== "removed" && r.units.some((u) => u in TEST_TARGETS),
		)
		.sort((a, b) => (a.path < b.path ? -1 : 1));
	const texts = new Map(rows.map((r) => [r.path, input.readMirror(r.path)]));
	const bases = new Map<string, Set<string>>();
	for (const target of Object.values(TEST_TARGETS)) {
		const own = rows.filter((r) =>
			r.units.some((u) => TEST_TARGETS[u] === target),
		);
		bases.set(target, xctestBases(own.map((r) => texts.get(r.path) ?? "")));
	}
	for (const row of rows) {
		const unit = row.units.find((u) => u in TEST_TARGETS) ?? "";
		const target = TEST_TARGETS[unit] ?? "";
		const overlay = overlayPath(row);
		const trackedText = overlay ? input.readTracked(overlay) : null;
		if (overlay && trackedText === null)
			throw new Error(`${overlay} is not tracked at the app commit`);
		const tracked =
			trackedText === null
				? null
				: declaredTests(trackedText, new Set(bases.get(target)));
		const mirrorText = texts.get(row.path) ?? "";
		for (const test of declaredTests(mirrorText, new Set(bases.get(target)))) {
			out.push({
				...test,
				...sourceOf(test, row, tracked),
				target,
				compiled: compiledFlag(test, target, input.compiled),
			});
		}
	}
	return out;
}
