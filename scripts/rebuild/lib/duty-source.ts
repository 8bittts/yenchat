// Read the repository facts the build-responsibility generators need: tracked
// file text, the source inventory's mirror paths, the vendor manifest's tool
// folders and a committed row set. Nothing here reads the generated tree.

import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { Row } from "../../lib/rebuild-data";
import type { DutySource } from "./duty-model";
import { git } from "./host";

export function readRows(root: string, set: string): Row[] {
	return readFileSync(join(root, "rebuild/rows", set), "utf8")
		.split("\n")
		.filter(Boolean)
		.map((line) => JSON.parse(line) as Row);
}

/** Tool folders of `scripts/lib/vendor-manifest.sh`: the first field of each entry. */
export function vendorTools(manifest: string): string[] {
	return [
		...manifest.matchAll(/^\s*"([a-z0-9-]+)\|(?:binary|source-built)\|/gm),
	]
		.map((m) => m[1] as string)
		.sort();
}

export function repoSource(root: string): DutySource {
	const files = new Set(git(["ls-files"], root).split("\n").filter(Boolean));
	const tracked = (path: string): boolean => {
		if (files.has(path)) return true;
		const dir = `${path.replace(/\/$/, "")}/`;
		for (const f of files) if (f.startsWith(dir)) return true;
		return false;
	};
	return {
		read: (path) =>
			files.has(path) ? readFileSync(join(root, path), "utf8") : null,
		tracked,
		mirrorPaths: readRows(root, "source-files.jsonl")
			.filter((r) => r.root === "mirror")
			.map((r) => String(r.path)),
		vendorTools: vendorTools(
			readFileSync(join(root, "scripts/lib/vendor-manifest.sh"), "utf8"),
		),
		bundleRows: readRows(root, "bundle-paths.jsonl"),
	};
}
