// The checks the candidate root adds to the clean-root audit
// (`87-candidate-audit.ts`): header copies in the host build's products, the
// compiled sources against the admission plan, and the debug map of the app
// executable.

import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { AuditFinding } from "./build-audit";
import { insideRoot, relativeToRoot } from "./build-audit";
import { CANDIDATE_DIR } from "./candidate-root";
import { pathCounts } from "./candidate-root-build";
import type { HostFile } from "./tracked-host";

export const CANDIDATE_AUDIT = `${CANDIDATE_DIR}/audit.json`;
export const CANDIDATE_CONTROLS = `${CANDIDATE_DIR}/controls.json`;

/** The targets a plain ReleaseLocal build of the scheme compiles. */
const BUILT_TARGETS = ["YEN", "DockTilePlugin"];

/**
 * Header copies in the host build's products (`Build/Products/<config>/include`,
 * where Xcode puts an XCFramework's headers) must be byte copies of the engine
 * tree's own `include/` file.
 */
export function candidateHeaderFindings(
	root: string,
	files: string[],
	engineTree: string,
): AuditFinding[] {
	const copy = /^host\/dd\/Build\/Products\/[^/]+\/include\/(.+)$/;
	const out: AuditFinding[] = [];
	for (const rel of files) {
		const m = copy.exec(rel);
		if (!m?.[1]) continue;
		const source = join(root, engineTree, "include", m[1]);
		const same =
			existsSync(source) &&
			readFileSync(join(root, rel)).equals(readFileSync(source));
		if (!same)
			out.push({
				reason: "foreign-header",
				where: rel,
				detail: `not a byte copy of the engine's include/${m[1]}`,
			});
	}
	return out;
}

/**
 * Compiled Swift sources against the admission plan: a source in the fetched
 * tree that the plan does not admit to a built target, and a source that is
 * neither in the fetched tree nor a file Xcode derives, are stale sources.
 */
export function planSourceFindings(
	compiled: string[],
	plan: HostFile[],
	last: number,
): AuditFinding[] {
	const admitted = new Set(
		plan
			.filter(
				(f) =>
					f.host?.endsWith(".swift") &&
					f.order <= last &&
					f.targets.some((t) => BUILT_TARGETS.includes(t)),
			)
			.map((f) => `src/${f.host}`),
	);
	if (admitted.size === 0)
		return [
			{
				reason: "stale-source",
				where: "plan",
				detail: "the admission plan admits no Swift source",
			},
		];
	const out: AuditFinding[] = [];
	for (const p of compiled) {
		const derived =
			/\/DerivedSources\/[^/]+$/.test(p) &&
			!p.startsWith("src/") &&
			!p.startsWith("/");
		if (admitted.has(p) || derived) continue;
		out.push({
			reason: "stale-source",
			where: p,
			detail: p.startsWith("src/")
				? "compiled, but the admission plan admits no such source to a built target"
				: "compiled from outside the fetched source and not derived by Xcode",
		});
	}
	return out;
}

/**
 * Every source the Swift compiler read, from every SwiftFileList: relative to
 * the root when inside it, absolute otherwise, so a source from outside the
 * root reaches `planSourceFindings` instead of being dropped.
 */
export function compiledSwiftAll(root: string, files: string[]): string[] {
	const out = new Set<string>();
	for (const rel of files.filter((f) => f.endsWith(".SwiftFileList")))
		for (const line of readFileSync(join(root, rel), "utf8").split("\n")) {
			const p = line.trim().replace(/\\ /g, " ");
			if (p.length === 0) continue;
			out.add(insideRoot(p, root) ? relativeToRoot(p, root) : p);
		}
	return [...out].sort();
}

/** The app executable's debug map: object-file entries, and how many name the root. */
export function debugMapFacts(
	exe: string,
	root: string,
): {
	oso: number;
	oso_in_root: number;
	oso_elsewhere: number;
	root_strings: number;
} {
	const r = spawnSync("/usr/bin/nm", ["-a", exe], {
		encoding: "utf8",
		maxBuffer: 256 * 1024 * 1024,
	});
	if (r.status !== 0) throw new Error(`nm -a exited ${r.status}`);
	const paths = (r.stdout ?? "")
		.split("\n")
		.map((l) => / OSO (\/.+)$/.exec(l)?.[1])
		.filter((p): p is string => p !== undefined);
	const inRoot = paths.filter((p) => insideRoot(p, root)).length;
	return {
		oso: paths.length,
		oso_in_root: inRoot,
		oso_elsewhere: paths.length - inRoot,
		root_strings: pathCounts(exe, { root }).root ?? 0,
	};
}
