// The one list of the upstream files the tracked host took
// (`_docs/16-rebuild.md` → Upstream tracking for the tracked host): each line
// pins an upstream file by its git blob and names the file YEN keeps for it.
// `34-inherited-manifest.ts` writes it, `35-inherited-bump.ts` compares it
// with a new upstream revision, and `53-tracked-host.ts` holds the host to it.

import { underPrefix } from "./host-git";

export const MANIFEST_TSV = "rebuild/host/inherited-files.tsv";

/** The host field of a file that only the engine build uses. */
export const IN_ENGINE = "engine";

/**
 * Upstream paths the tracked host can inherit. `macos/` is the app project;
 * the two headers are what the app compiles against; the rest are sources of
 * resources the bundle ships (locales, shell integration, terminfo, shell
 * completions and editor syntax, shaders). Engine source outside these paths
 * reaches the host only through the pinned engine artifact.
 */
export const HOST_SCOPE = [
	"macos/",
	"include/ghostty.h",
	"include/module.modulemap",
	"images/Ghostty.icon/",
	"po/",
	"src/extra/",
	"src/renderer/shaders/",
	"src/shell-integration/",
	"src/terminfo/",
];

export interface ManifestEntry {
	/** Path in the upstream repository. */
	path: string;
	blob: string;
	/** The repository file YEN keeps for it, or `IN_ENGINE`. */
	host: string;
}

export interface ParsedManifest {
	revision: string;
	scope: string[];
	entries: ManifestEntry[];
}

function byPath(entries: Iterable<ManifestEntry>): ManifestEntry[] {
	return [...entries].sort((a, b) => (a.path < b.path ? -1 : 1));
}

export function renderManifestTsv(
	revision: string,
	entries: ManifestEntry[],
): string {
	return [
		"# The upstream files the tracked host took (_docs/16-rebuild.md -> Upstream tracking for the tracked host).",
		"# Written by scripts/rebuild/34-inherited-manifest.ts; change a line with its --set and --drop.",
		"# Fields: upstream path, git blob at the revision, the file YEN keeps for it (engine: the engine build uses it).",
		`# revision=${revision}`,
		`# scope=${HOST_SCOPE.join(" ")}`,
		...byPath(entries).map((e) => [e.path, e.blob, e.host].join("\t")),
		"",
	].join("\n");
}

export function parseManifestTsv(text: string): ParsedManifest {
	const revision = text.match(/^# revision=([0-9a-f]{40})$/m)?.[1];
	if (!revision)
		throw new Error("inherited manifest has no '# revision=<commit>' line");
	const scope =
		text
			.match(/^# scope=(.+)$/m)?.[1]
			?.split(" ")
			.filter(Boolean) ?? [];
	if (scope.length === 0)
		throw new Error("inherited manifest has no '# scope=<prefixes>' line");
	const entries = new Map<string, ManifestEntry>();
	for (const line of text.split("\n")) {
		if (!line || line.startsWith("#")) continue;
		const [path, blob, host, extra] = line.split("\t");
		if (!path || !blob || !host || extra !== undefined || entries.has(path))
			throw new Error(`inherited manifest row: ${line}`);
		entries.set(path, { path, blob, host });
	}
	if (entries.size === 0) throw new Error("inherited manifest has no rows");
	return { revision, scope, entries: [...entries.values()] };
}

/** The list after `--set <upstream path>=<host file>` and `--drop <upstream path>`. */
export function editEntries(
	entries: ManifestEntry[],
	set: string[],
	drop: string[],
): ManifestEntry[] {
	const out = new Map(entries.map((e) => [e.path, e]));
	for (const path of drop)
		if (!out.delete(path)) throw new Error(`--drop ${path}: not in the list`);
	for (const pair of set) {
		const at = pair.indexOf("=");
		const path = pair.slice(0, at);
		const host = pair.slice(at + 1);
		if (at < 1 || !host)
			throw new Error(`--set ${pair}: want <upstream path>=<host file>`);
		if (!HOST_SCOPE.some((prefix) => underPrefix(path, prefix)))
			throw new Error(`--set ${path}: outside the host's upstream scope`);
		out.set(path, { path, blob: out.get(path)?.blob ?? "", host });
	}
	return byPath(out.values());
}

/** The list pinned at the blobs of an upstream tree. */
export function refreshManifest(
	entries: ManifestEntry[],
	upstream: Map<string, string>,
): { entries: ManifestEntry[]; findings: string[] } {
	const findings: string[] = [];
	const out: ManifestEntry[] = [];
	for (const e of entries) {
		const blob = upstream.get(e.path);
		if (blob) out.push({ ...e, blob });
		else findings.push(`${e.path}: not in the upstream tree at the revision`);
	}
	return { entries: out, findings };
}
