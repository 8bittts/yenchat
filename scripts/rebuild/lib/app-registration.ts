// A scratch build leaves its app products in the user's LaunchServices
// database: Xcode's RegisterWithLaunchServices step records each one, and the
// record outlives the scratch folder. A second copy of the app's bundle
// identifier can then be opened in place of the installed app, and a copy
// that was removed or changed shows the "damaged" dialog. Every rebuild
// script that builds an app unregisters what lies under its work folder.

import { spawnSync } from "node:child_process";
import { existsSync, realpathSync } from "node:fs";

export const LSREGISTER =
	"/System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister";

/** The registered bundle paths of a database dump that are `dir` or lie under it. */
export function registeredUnder(dump: string, dir: string): string[] {
	const out = new Set<string>();
	for (const line of dump.split("\n")) {
		const m = /^path:\s+(\/.*?)(?: \(0x[0-9a-f]+\))?$/.exec(line);
		if (m?.[1] && `${m[1]}/`.startsWith(`${dir}/`)) out.add(m[1]);
	}
	return [...out].sort();
}

function dump(): string {
	const r = spawnSync(LSREGISTER, ["-dump"], {
		encoding: "utf8",
		maxBuffer: 1024 * 1024 * 1024,
	});
	if (r.status !== 0 || !/^path:\s+\//m.test(r.stdout))
		throw new Error(`lsregister -dump: exit ${r.status}, no bundle path read`);
	return r.stdout;
}

/**
 * Remove `dir` and every bundle under it from the LaunchServices database and
 * return the removed paths. Fails closed: the database is read again, and a
 * path that is still registered throws.
 */
export function unregisterUnder(dir: string): string[] {
	if (!existsSync(dir)) return [];
	const real = realpathSync(dir);
	const found = registeredUnder(dump(), real);
	// Nested bundles first, so a parent's removal never hides a child.
	for (const path of [...found].reverse())
		spawnSync(LSREGISTER, ["-u", path], { encoding: "utf8" });
	const left = found.length > 0 ? registeredUnder(dump(), real) : [];
	if (left.length > 0)
		throw new Error(`still registered with LaunchServices: ${left.join(", ")}`);
	return found;
}
