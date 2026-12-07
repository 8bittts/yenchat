// Facts of a built app and plug-in for the tracked-host comparison
// (`_docs/16-rebuild.md` → Tracked host): the executable and bundle
// identifier from each bundle's Info.plist, the libraries and frameworks its
// executable links, the Swift module the build emitted, and each target's
// compiled Swift files as generated-tree paths. The same reader serves the
// host build and the reference build, so the two sides cannot drift in form.

import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { mustSpawn } from "./budget-host";

export const BUNDLES = ["YEN.app", "DockTilePlugin.plugin"] as const;

export interface BundleFacts {
	bundle_id: string;
	executable: string;
	/** Install names the executable links, without version numbers, sorted. */
	libraries: string[];
	module: string;
}

const ENV: NodeJS.ProcessEnv = {
	NODE_ENV: "production",
	PATH: "/usr/bin:/bin",
};

function plistValue(plist: string, key: string): string {
	const r = mustSpawn(
		"/usr/bin/plutil",
		["-extract", key, "raw", "-o", "-", plist],
		{ env: ENV },
	);
	if (r.status !== 0) throw new Error(`${plist}: no ${key}`);
	return r.stdout.trim();
}

/** Install names from `otool -L`, without the first line or version numbers. */
export function parseOtool(out: string): string[] {
	return out
		.split("\n")
		.slice(1)
		.map((l) => l.trim().replace(/\s+\(compatibility version.*$/, ""))
		.filter(Boolean)
		.sort();
}

/** The facts of one bundle in a products folder; fails closed when it is absent. */
export function bundleFacts(products: string, bundle: string): BundleFacts {
	const contents = join(products, bundle, "Contents");
	const plist = join(contents, "Info.plist");
	if (!existsSync(plist))
		throw new Error(`${bundle}: no Info.plist in the build products`);
	const executable = plistValue(plist, "CFBundleExecutable");
	const binary = join(contents, "MacOS", executable);
	if (!existsSync(binary))
		throw new Error(`${bundle}: no executable ${executable}`);
	const otool = mustSpawn("/usr/bin/otool", ["-L", binary], { env: ENV });
	if (otool.status !== 0) throw new Error(`${bundle}: otool failed`);
	const name = bundle.replace(/\.(app|plugin)$/, "");
	const module = existsSync(join(products, `${name}.swiftmodule`)) ? name : "";
	return {
		bundle_id: plistValue(plist, "CFBundleIdentifier"),
		executable,
		libraries: parseOtool(otool.stdout),
		module,
	};
}

/**
 * A SwiftFileList mapped through `map`, which receives each absolute path; a
 * path the map does not know becomes `unplanned:outside`, so no machine path
 * reaches a record.
 */
export function swiftList(
	file: string,
	map: (abs: string) => string | undefined,
): string[] {
	if (!existsSync(file)) throw new Error(`no Swift file list at ${file}`);
	return readFileSync(file, "utf8")
		.split("\n")
		.filter(Boolean)
		.map((line) => map(line.replace(/\\ /g, " ")) ?? "unplanned:outside")
		.sort();
}

/**
 * The name of a source Xcode generated into a target's DerivedSources folder,
 * such as the asset-symbol file `actool` writes, so a host build and the
 * reference build name it alike; undefined for any other path.
 */
export function derivedName(abs: string): string | undefined {
	const m = /\/DerivedSources\/([^/]+)$/.exec(abs);
	return m ? `derived:${m[1]}` : undefined;
}

/** The generated-tree path of an absolute path inside any checkout's generated tree. */
export function treePath(abs: string): string | undefined {
	const derived = derivedName(abs);
	if (derived) return derived;
	const mark = "/yen-terminal/ghostty/";
	const i = abs.indexOf(mark);
	return i < 0 ? undefined : abs.slice(i + mark.length);
}
