// The source corpus of the 1.313 app's persisted state
// (`_docs/16-rebuild.md` → Upgrade from 1.313): the tracked code that ships in
// the bundle and the generated mirror's inherited and patched files that the
// reference build compiled. A mirror file counts only when its bytes equal the
// `source-files` row of the reference build, so a drifted mirror fails
// instead of changing the inventory.

import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { type Row, sha256 } from "../../lib/rebuild-data";
import { langOf, type SourceText } from "./upgrade-extract";

export const MIRROR_DIR = "yen-terminal/ghostty";

/** Tracked roots whose files ship in the app bundle or run from it. */
const TRACKED_ROOTS = [
	"yen-terminal/overlays/macos/Sources",
	"yen-terminal/overlays/src/termio",
	"yen-cli/bin",
	"yen-cli/commands",
	"yen-cli/lib",
	"yen-terminal/customizations/shell-integration",
	"yen-terminal/customizations/bin",
];

/** A tracked file path a test may serve from a fixture copy. */
export interface TrackedReader {
	list(): string[];
	read(path: string): string;
}

export function gitTracked(root: string): TrackedReader {
	const result = spawnSync("git", ["-C", root, "ls-files", "-z"], {
		encoding: "utf8",
		maxBuffer: 64 * 1024 * 1024,
	});
	if (result.status !== 0) throw new Error("git ls-files failed");
	const files = result.stdout.split("\0").filter((p) => p.length > 0);
	return {
		list: () => files,
		read: (path) => readFileSync(join(root, path), "utf8"),
	};
}

/**
 * The files of one commit, so the inventory describes the reference release
 * even after main moves on.
 */
export function gitCommitTracked(root: string, commit: string): TrackedReader {
	const listing = spawnSync(
		"git",
		["-C", root, "ls-tree", "-r", "-z", "--name-only", commit],
		{ encoding: "utf8", maxBuffer: 64 * 1024 * 1024 },
	);
	if (listing.status !== 0) throw new Error(`git ls-tree ${commit} failed`);
	const files = listing.stdout.split("\0").filter((p) => p.length > 0);
	const cache = new Map<string, string>();
	return {
		list: () => files,
		read: (path) => {
			const cached = cache.get(path);
			if (cached !== undefined) return cached;
			const shown = spawnSync(
				"git",
				["-C", root, "show", `${commit}:${path}`],
				{
					encoding: "utf8",
					maxBuffer: 64 * 1024 * 1024,
				},
			);
			if (shown.status !== 0)
				throw new Error(`git show ${commit}:${path} failed`);
			cache.set(path, shown.stdout);
			return shown.stdout;
		},
	};
}

function shellLike(path: string): boolean {
	if (langOf(path)) return true;
	// The CLI's commands, the bin wrappers and zsh's `.zshenv` have none.
	return /^(yen-cli\/bin\/|yen-cli\/commands\/|yen-terminal\/customizations\/(bin|shell-integration)\/)/.test(
		path,
	);
}

export function trackedCorpus(reader: TrackedReader): SourceText[] {
	const texts: SourceText[] = [];
	for (const path of reader.list().sort()) {
		if (!TRACKED_ROOTS.some((root) => path.startsWith(`${root}/`))) continue;
		if (!shellLike(path)) continue;
		texts.push({
			path,
			lang: langOf(path) ?? "shell",
			text: reader.read(path),
		});
	}
	if (texts.length === 0) throw new Error("tracked corpus is empty");
	return texts;
}

const RUNTIME_UNIT = /^(?:xcode:(?:YEN|DockTilePlugin)|zig:compile)(?::|$)/;

/** The mirror rows the reference app compiled that no overlay file supplies. */
export function mirrorRows(sourceRows: Row[]): Row[] {
	return sourceRows.filter((row) => {
		const path = String(row.path);
		const mechanisms = (row.mechanisms as string[] | undefined) ?? [];
		const units = (row.units as string[] | undefined) ?? [];
		return (
			row.root === "mirror" &&
			row.origin !== "removed" &&
			(path.endsWith(".swift") || path.endsWith(".zig")) &&
			!mechanisms.some((m) => m.startsWith("overlay:")) &&
			units.some((u) => RUNTIME_UNIT.test(u))
		);
	});
}

export interface MirrorCorpus {
	texts: SourceText[];
	/** Paths whose bytes differ from the reference row, or that are missing. */
	drifted: string[];
}

export function mirrorCorpus(
	repoRoot: string,
	sourceRows: Row[],
): MirrorCorpus {
	const texts: SourceText[] = [];
	const drifted: string[] = [];
	for (const row of mirrorRows(sourceRows)) {
		const rel = String(row.path);
		const full = join(repoRoot, MIRROR_DIR, rel);
		if (!existsSync(full)) {
			drifted.push(rel);
			continue;
		}
		const bytes = readFileSync(full);
		if (sha256(bytes) !== row.sha256) {
			drifted.push(rel);
			continue;
		}
		const lang = langOf(rel);
		if (lang) {
			texts.push({
				path: `${MIRROR_DIR}/${rel}`,
				lang,
				text: bytes.toString("utf8"),
			});
		}
	}
	return { texts, drifted };
}

export function readSourceRows(repoRoot: string): Row[] {
	return readFileSync(join(repoRoot, "rebuild/rows/source-files.jsonl"), "utf8")
		.split("\n")
		.filter((line) => line.length > 0)
		.map((line) => JSON.parse(line) as Row);
}
