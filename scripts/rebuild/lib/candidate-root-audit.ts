// The checks the candidate root adds to the clean-root audit
// (`87-candidate-audit.ts`): header copies in the host build's products, the
// compiled sources against the tracked ones, and the debug map of the app
// executable.

import { spawnSync } from "node:child_process";
import {
	appendFileSync,
	copyFileSync,
	existsSync,
	mkdirSync,
	readFileSync,
	rmSync,
	statSync,
	utimesSync,
} from "node:fs";
import { dirname, join } from "node:path";
import type { AuditFinding } from "./build-audit";
import { insideRoot, relativeToRoot } from "./build-audit";
import { engineArchive } from "./build-maps";
import { CANDIDATE_DIR } from "./candidate-root";
import { HOST_BUNDLE, HOST_WORK, pathCounts } from "./candidate-root-build";
import type { CandidateRecord } from "./candidate-root-check";
import { libraryFindings } from "./released-library";
import { ASSET_SYMBOLS, REF_TREE } from "./tracked-host";
import { RELEASE_DIR, releaseZip, SLICE, type VTPin, vtPin } from "./vt-static";

export const CANDIDATE_AUDIT = `${CANDIDATE_DIR}/audit.json`;
export const CANDIDATE_CONTROLS = `${CANDIDATE_DIR}/controls.json`;

/** The targets a plain ReleaseLocal build of the scheme compiles. */
export const BUILT_TARGETS = ["YEN"];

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

/** A source Xcode generates in the root: a file directly in a DerivedSources folder. */
function derivedInRoot(path: string): boolean {
	return (
		/\/DerivedSources\/[^/]+$/.test(path) &&
		!path.startsWith("src/") &&
		!path.startsWith("/")
	);
}

/**
 * The compiled Swift sources against the built targets' expected ones
 * (`expectedSwift` over the fetched tree): a compiled source that is not
 * expected is stale, and an expected source must be compiled.
 */
export function sourceListFindings(
	compiled: string[],
	expected: string[],
): AuditFinding[] {
	const want = new Set(
		expected.filter((p) => p !== ASSET_SYMBOLS).map((p) => `src/${p}`),
	);
	const have = new Set(compiled);
	const finding = (where: string, detail: string): AuditFinding => ({
		reason: "stale-source",
		where,
		detail,
	});
	if (want.size === 0)
		return [finding("src", "git tracks no Swift source for a built target")];
	return [
		...compiled
			.filter((p) => !want.has(p) && !derivedInRoot(p))
			.map((p) =>
				finding(
					p,
					p.startsWith("src/")
						? "compiled, but git tracks no such source for a built target"
						: "compiled from outside the fetched source and not derived by Xcode",
				),
			),
		...[...want]
			.filter((p) => !have.has(p))
			.map((p) => finding(p, "tracked for a built target, but not compiled")),
	];
}

/**
 * Every source the Swift compiler read, from every SwiftFileList: relative to
 * the root when inside it, absolute otherwise, so a source from outside the
 * root reaches `sourceListFindings` instead of being dropped.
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

/** The released library's pins in the source of a root without the engine; null in a root that built one. */
export function releasedPin(root: string): VTPin | null {
	const { engine, library } = JSON.parse(
		readFileSync(join(root, "root.json"), "utf8"),
	) as Partial<Pick<CandidateRecord, "engine" | "library">>;
	if (!engine === !library)
		throw new Error(
			"the root's record must name either its engine or the released library",
		);
	return library ? vtPin(join(root, "src")) : null;
}

/** The released library that the app of a root without the engine links. */
export const linkedLibrary = (root: string, description: string) =>
	engineArchive(root, description, /\/libghostty-vt\.a$/);

/**
 * A root without the engine: each file of the released library as the pinned
 * archive holds it, the app's link of that library, and no engine tree.
 */
export function libraryAuditFindings(
	root: string,
	description: string,
	pin: VTPin,
): AuditFinding[] {
	const release = join(HOST_WORK, RELEASE_DIR);
	const linked = linkedLibrary(root, description);
	const foreign = (where: string, detail: string): AuditFinding => ({
		reason: "foreign-library",
		where,
		detail,
	});
	return [
		...libraryFindings(join(root, release), pin).map(
			({ path, detail }): AuditFinding => ({
				reason: path.startsWith("Headers/")
					? "foreign-header"
					: "foreign-library",
				where: join(release, path === releaseZip(pin) ? "" : SLICE, path),
				detail: `${detail}: not the file of the pinned release`,
			}),
		),
		...(linked
			? linked.sha256 === pin.macos.library
				? []
				: [foreign(linked.path, "the app links another library than the pin")]
			: [
					foreign(
						`${HOST_BUNDLE}/Contents/MacOS/yen`,
						"the link names no released library",
					),
				]),
		...(existsSync(join(root, "src", REF_TREE))
			? [foreign(`src/${REF_TREE}`, "the root holds an engine tree")]
			: []),
	];
}

export interface HeaderControl {
	change: string;
	apply: () => void;
	undo: () => void;
}

/** Put other bytes in a header that the app compiled against, with the header's own time, so only its content differs. */
function headerControl(
	root: string,
	header: string,
	change: string,
	replace: (header: string) => void,
): HeaderControl {
	const keep = join(root, "tmp/header.keep");
	const { mtime } = statSync(header);
	return {
		change,
		apply() {
			mkdirSync(dirname(keep), { recursive: true });
			copyFileSync(header, keep);
			replace(header);
			utimesSync(header, mtime, mtime);
		},
		undo() {
			copyFileSync(keep, header);
			utimesSync(header, mtime, mtime);
			rmSync(keep);
		},
	};
}

export const engineHeaderControl = (
	root: string,
	products: string,
	vtHeader: string,
): HeaderControl =>
	headerControl(
		root,
		join(root, products, "include/yen.h"),
		"the engine header the host compiles against is replaced by the libghostty-vt header of the release source",
		(header) => copyFileSync(vtHeader, header),
	);

export const releasedHeaderControl = (root: string): HeaderControl =>
	headerControl(
		root,
		join(root, HOST_WORK, RELEASE_DIR, SLICE, "Headers/ghostty/vt.h"),
		"a line is added to the released header that the app compiles against",
		(header) => appendFileSync(header, "\n"),
	);
