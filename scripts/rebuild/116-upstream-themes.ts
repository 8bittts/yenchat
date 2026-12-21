// The upstream theme files at the engine pin (`_docs/16-rebuild.md` → Session
// contracts and faults in the guest, the `117-theme-set.ts` paragraph). The engine's build.zig.zon pins the theme collection as the
// `iterm2_themes` package by its Zig hash, and the fetch unpacks it to
// `zig-pkg/<hash>/` in the generated mirror. This generator lists every file
// of that folder by name, digest and size, with the pin and the engine commit
// of `yen-terminal/VENDOR_INFO.txt`, into a committed record, so the offline
// half of 117-theme-set.ts reads committed records only.
//
// The mirror is untracked, so a worktree names the canonical one with
// `--mirror`. The check fails closed: an absent mirror, a zon file without the
// pin, an absent or empty package folder, or a folder inside it is a finding,
// never a pass.
//
// Usage:
//   bun scripts/rebuild/116-upstream-themes.ts [--mirror <engine mirror>]           # write the record
//   bun scripts/rebuild/116-upstream-themes.ts [--mirror <engine mirror>] --check   # compare it with the mirror

import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { canonicalJson } from "../lib/rebuild-data";
import { writeChecked } from "./lib/checked-write";
import { argValue, REPO_ROOT } from "./lib/host";

export const UPSTREAM_THEMES_RECORD = "rebuild/tracked/upstream-themes.json";
export const THEME_PACKAGE = "iterm2_themes";
export const VENDOR_INFO = "yen-terminal/VENDOR_INFO.txt";
const GENERATOR = "scripts/rebuild/116-upstream-themes.ts";

export interface ThemePin {
	name: string;
	url: string;
	hash: string;
}

export interface UpstreamTheme {
	name: string;
	sha256: string;
	size: number;
}

export interface UpstreamRecord {
	engine_commit: string;
	generator: string;
	package: ThemePin;
	files: UpstreamTheme[];
}

/** The url and hash of the theme package in the engine's build.zig.zon. */
export function themePin(zon: string): ThemePin {
	const m =
		/\.iterm2_themes\s*=\s*\.\{([^}]*)\}/.exec(zon)?.[1] ??
		(() => {
			throw new Error("build.zig.zon has no iterm2_themes dependency");
		})();
	const url = /\.url\s*=\s*"([^"]+)"/.exec(m)?.[1];
	const hash = /\.hash\s*=\s*"([^"]+)"/.exec(m)?.[1];
	if (!url || !hash || !/^[A-Za-z0-9_-]+$/.test(hash))
		throw new Error("the iterm2_themes dependency has no url or hash");
	return { name: THEME_PACKAGE, url, hash };
}

/** The engine commit that VENDOR_INFO.txt records. */
export function engineCommitOf(vendorInfo: string): string {
	const commit = /^Commit: ([0-9a-f]{40})$/m.exec(vendorInfo)?.[1];
	if (!commit) throw new Error("VENDOR_INFO.txt names no engine commit");
	return commit;
}

const byBytes = (a: string, b: string) =>
	Buffer.compare(Buffer.from(a), Buffer.from(b));

/** Every file of the pinned theme package in the mirror; throws when anything is absent or empty. */
export function upstreamThemes(mirror: string): {
	package: ThemePin;
	files: UpstreamTheme[];
} {
	const zonPath = join(mirror, "build.zig.zon");
	if (!existsSync(zonPath))
		throw new Error(`no engine mirror at ${mirror} (no build.zig.zon)`);
	const pin = themePin(readFileSync(zonPath, "utf8"));
	const dir = join(mirror, "zig-pkg", pin.hash);
	if (!existsSync(dir))
		throw new Error(`no theme package ${pin.hash} in the mirror's zig-pkg`);
	const files = readdirSync(dir)
		.sort(byBytes)
		.map((name) => {
			const path = join(dir, name);
			if (!statSync(path).isFile())
				throw new Error(`theme package entry ${name} is not a file`);
			const bytes = readFileSync(path);
			return {
				name,
				sha256: createHash("sha256").update(bytes).digest("hex"),
				size: bytes.length,
			};
		});
	if (files.length === 0)
		throw new Error(`theme package ${pin.hash} holds no theme file`);
	return { package: pin, files };
}

/** The record the mirror and the vendor info give. */
export function upstreamRecord(
	mirror: string,
	vendorInfo: string,
): UpstreamRecord {
	const { package: pin, files } = upstreamThemes(mirror);
	return {
		engine_commit: engineCommitOf(vendorInfo),
		generator: GENERATOR,
		package: pin,
		files,
	};
}

/** A finding when the mirror cannot be read or the committed record differs from what it gives. */
export function recordFindings(
	mirror: string,
	vendorInfo: string,
	committed: UpstreamRecord,
): string[] {
	let fresh: UpstreamRecord;
	try {
		fresh = upstreamRecord(mirror, vendorInfo);
	} catch (e) {
		return [`cannot read the upstream themes: ${(e as Error).message}`];
	}
	return canonicalJson(fresh) === canonicalJson(committed)
		? []
		: [
				`${UPSTREAM_THEMES_RECORD} is stale: run bun ${GENERATOR} --mirror <engine mirror>`,
			];
}

/** The committed record. */
export function readUpstreamRecord(root = REPO_ROOT): UpstreamRecord {
	return JSON.parse(
		readFileSync(join(root, UPSTREAM_THEMES_RECORD), "utf8"),
	) as UpstreamRecord;
}

function main(): void {
	const mirror =
		argValue("--mirror") ?? join(REPO_ROOT, "yen-terminal/ghostty");
	const vendorInfo = readFileSync(join(REPO_ROOT, VENDOR_INFO), "utf8");
	if (!process.argv.includes("--check")) {
		writeChecked(
			UPSTREAM_THEMES_RECORD,
			canonicalJson(upstreamRecord(mirror, vendorInfo)),
		);
	}
	const committed = existsSync(join(REPO_ROOT, UPSTREAM_THEMES_RECORD))
		? readUpstreamRecord()
		: null;
	const findings = committed
		? recordFindings(mirror, vendorInfo, committed)
		: [`${UPSTREAM_THEMES_RECORD} is missing`];
	for (const f of findings) console.error(`FAIL ${f}`);
	const receipt = `upstream-themes|files=${committed?.files.length ?? 0} package=${committed?.package.hash ?? "none"} findings=${findings.length}`;
	if (findings.length > 0) console.error(`FAIL|${receipt}`);
	else console.log(`RAN|${receipt}`);
	process.exitCode = findings.length > 0 ? 1 : 0;
}

if (import.meta.main) main();
