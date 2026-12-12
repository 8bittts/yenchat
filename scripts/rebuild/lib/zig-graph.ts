// The files the reference build's Zig steps read, from the Zig caches the
// build left in the generated tree, each checked against the bytes on disk.

import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { buildRootSpellings } from "./xcode-graph";
import {
	readZigManifests,
	type ZigCacheManifest,
	zigContentDigest,
} from "./zig-cache";

export interface ZigUse {
	/** Tree-relative path; `zig-pkg/<package>/...` for a dependency. */
	path: string;
	unit: string;
}

export interface ZigGraph {
	manifests: number;
	unfinalized: number;
	uses: ZigUse[];
	/** Tree inputs whose content digest was recomputed and matched. */
	verifiedFiles: number;
	toolchainInputs: number;
	generatedInputs: number;
	systemInputs: number;
}

/** Zig's cache prefixes in a build: 1 is the Zig library, 2 the local cache, 3 the global cache, 4 the build root. */
const PREFIX_LIB = 1;
const PREFIX_ROOT = 4;
const C_SOURCE = /\.(c|cc|cpp|cxx|m|mm)$/;

function treePath(
	prefix: number,
	path: string,
	buildRoots: string[],
): string | null {
	if (prefix === PREFIX_ROOT) return path;
	if (prefix !== 0) return null;
	const root = buildRoots.find((r) => path.startsWith(`${r}/`));
	return root ? path.slice(root.length + 1) : null;
}

/** Name the step by what it compiled: its root Zig file, a C object, or a run step. */
function unitOf(paths: string[]): string {
	const zigRoot = paths.find((p) => p.endsWith(".zig"));
	if (zigRoot) return `zig:compile:${zigRoot}`;
	if (paths.some((p) => C_SOURCE.test(p))) return "zig:c-object";
	return "zig:run-step";
}

class DigestCheck {
	private seen = new Map<string, string>();
	constructor(private tree: string) {}

	check(rel: string, expected: string): void {
		let actual = this.seen.get(rel);
		if (actual === undefined) {
			const path = join(this.tree, rel);
			if (!existsSync(path))
				throw new Error(`zig build input missing from the tree: ${rel}`);
			actual = zigContentDigest(readFileSync(path));
			this.seen.set(rel, actual);
		}
		if (actual !== expected) {
			throw new Error(
				`zig build input ${rel} differs from the bytes the build read`,
			);
		}
	}

	get count(): number {
		return this.seen.size;
	}
}

function addManifest(
	manifest: ZigCacheManifest,
	buildRoots: string[],
	digests: DigestCheck,
	graph: ZigGraph,
): void {
	const resolved = manifest.inputs.map((input) => ({
		input,
		rel: input.isDirectory
			? null
			: treePath(input.prefix, input.path, buildRoots),
	}));
	const unit = unitOf(resolved.flatMap((r) => (r.rel ? [r.rel] : [])));
	for (const { input, rel } of resolved) {
		if (rel) {
			if (!input.metadataOnly) digests.check(rel, input.digest);
			graph.uses.push({ path: rel, unit });
		} else if (input.prefix === PREFIX_LIB) graph.toolchainInputs += 1;
		else if (input.prefix === 2 || input.prefix === 3)
			graph.generatedInputs += 1;
		else graph.systemInputs += 1;
	}
}

export function readZigGraph(tree: string, buildRoot: string): ZigGraph {
	const graph: ZigGraph = {
		manifests: 0,
		unfinalized: 0,
		uses: [],
		verifiedFiles: 0,
		toolchainInputs: 0,
		generatedInputs: 0,
		systemInputs: 0,
	};
	const digests = new DigestCheck(tree);
	const roots = buildRootSpellings(buildRoot);
	for (const cache of [".zig-cache", ".yen-zig-global-cache"]) {
		for (const manifest of readZigManifests(join(tree, cache))) {
			graph.manifests += 1;
			if (!manifest.finalized) graph.unfinalized += 1;
			addManifest(manifest, roots, digests, graph);
		}
	}
	graph.verifiedFiles = digests.count;
	return graph;
}
