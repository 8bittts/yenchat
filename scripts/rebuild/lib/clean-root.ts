// What `86-candidate-root.ts` needs to build in a clean root
// (`_docs/16-rebuild.md` → Clean-root builds and maps): the isolation listing
// of the operator's caches and checkouts, the steps that turn the engine
// archive into the mirror, and the facts of the toolchain.

import { dirname } from "node:path";
import {
	attributeChanges,
	type LocationListing,
	listingChanges,
	listLocation,
	recordableName,
	type watchedLocations,
} from "./build-root";
import { mustRun } from "./host";

type Watched = ReturnType<typeof watchedLocations>;

export function listAll(watched: Watched): Map<string, LocationListing | null> {
	return new Map(watched.map((w) => [w.label, listLocation(w.path)]));
}

export interface IsolationRow {
	location: string;
	present: boolean;
	entries_before: number;
	entries_after: number;
	added: number;
	removed: number;
	changed: number;
	named_changes: string[];
	/** Files under added or changed entries written during the build. */
	written_files: number;
	/** Of those, the files that hold the root's path. */
	files_naming_root: number;
}

export function isolationRows(
	watched: Watched,
	before: Map<string, LocationListing | null>,
	after: Map<string, LocationListing | null>,
	since: { ms: number; needles: string[] },
): IsolationRow[] {
	return watched.map((w) => {
		const b = before.get(w.label) ?? null;
		const a = after.get(w.label) ?? null;
		const c = listingChanges(b, a);
		const all = [...c.added, ...c.removed, ...c.changed];
		const who = attributeChanges(
			w.path,
			[...c.added, ...c.changed],
			since.ms,
			since.needles,
		);
		return {
			...who,
			location: w.label,
			present: a !== null,
			entries_before: b?.size ?? 0,
			entries_after: a?.size ?? 0,
			added: c.added.length,
			removed: c.removed.length,
			changed: c.changed.length,
			named_changes: all.filter((n) => recordableName(n, w.names)).sort(),
		};
	});
}

/**
 * The per-user cache folder follows neither HOME nor TMPDIR; Xcode writes its
 * plug-in and SDK stat caches there. Every other location fails when a file
 * written there during the build holds the root's path. A change no written
 * file attributes to the root is another process on the shared Mac; the row
 * keeps its counts.
 */
export const UNREDIRECTABLE = "per-user cache folder";

export function isolationFailures(rows: IsolationRow[]): string[] {
	return rows
		.filter((r) => r.location !== UNREDIRECTABLE)
		.filter((r) => r.files_naming_root > 0)
		.map(
			(r) =>
				`${r.location}: ${r.files_naming_root} of ${r.written_files} files written during the build hold the root's path`,
		);
}

/** The root's path as a file may hold it: given, resolved, and with or without /private. */
export function rootSpellings(root: string): string[] {
	const out = new Set([root]);
	for (const p of [...out]) {
		if (p.startsWith("/private/")) out.add(p.slice("/private".length));
		else out.add(`/private${p}`);
	}
	return [...out];
}

/** The mirror as a vendor update leaves it: extract, strip agent files, prepare the engine, version stamp. */
export const NEUTRALIZE = `set -euo pipefail
export YEN_TERMINAL="$1/yen-terminal"
for fn in write_atomic_text_file neutralize_vendored_agent_files; do
  body="$(/usr/bin/sed -n "/^$fn() {/,/^}/p" "$1/scripts/10-update-ghostty.sh")"
  [ -n "$body" ] || { echo "ERROR: $fn not found" >&2; exit 1; }
  eval "$body"
done
mkdir -p "$1/.extract"
tar -xzf "$2" -C "$1/.extract"
mv "$1/.extract/ghostty-$3" "$1/yen-terminal/ghostty"
rmdir "$1/.extract"
neutralize_vendored_agent_files
(cd "$1/yen-terminal" && bash prepare-engine.sh)
(cd "$1" && bash scripts/02-sync-versions.sh)
echo "MIRROR_READY"
`;

export function toolchainFacts(env: NodeJS.ProcessEnv): Record<string, string> {
	const out = (cmd: string, args: string[]) =>
		mustRun(cmd, args, { env }).trim();
	const xcode = out("/usr/bin/xcodebuild", ["-version"]);
	return {
		zig: out("zig", ["version"]),
		xcode_build: /Build version (\S+)/.exec(xcode)?.[1] ?? "",
		sdk_build: out("/usr/bin/xcrun", [
			"--sdk",
			"macosx",
			"--show-sdk-build-version",
		]),
		sdk_version: out("/usr/bin/xcrun", [
			"--sdk",
			"macosx",
			"--show-sdk-version",
		]),
		swift:
			/swiftlang-[\d.]+/.exec(out("/usr/bin/swift", ["--version"]))?.[0] ?? "",
	};
}

export function zigDir(): string {
	const exe = mustRun("/bin/sh", ["-c", "command -v zig"]).trim();
	return dirname(exe);
}
