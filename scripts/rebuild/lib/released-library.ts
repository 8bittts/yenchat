// The released libghostty-vt in an app without the engine: the facts of it in a
// candidate's receipt, and the check that a folder still holds the pinned files.
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { surfaces } from "../68-linked-engines";
import { digestTree, fileDigest } from "./build-root";
import type { Family } from "./linked-engines";
import { releaseZip, SLICE, staticApp, type VTPin } from "./vt-static";

/** The released library of a built app, as a receipt without the engine names it. */
export interface LibraryRecord {
	version: string;
	/** The digest of the archive that the app links. */
	archive: string;
	/** The engine families that the app's executable holds. */
	engines: Family[];
	/** Why the files or the link are not the pinned release's. */
	findings: string[];
}

export interface FileFinding {
	path: string;
	detail: "missing" | "changed" | "undeclared";
}

/**
 * Each file of the library in the folder `release` that is not the pinned
 * release's own. The signed archive beside it is the reference, so its digest
 * must be the pin.
 */
export function libraryFindings(release: string, pin: VTPin): FileFinding[] {
	const zip = releaseZip(pin);
	const digest = fileDigest(join(release, zip));
	if (digest !== pin.signed[zip]?.sha256)
		return [{ path: zip, detail: digest ? "changed" : "missing" }];
	const fresh = mkdtempSync(join(tmpdir(), "yen-vt-release-"));
	try {
		const r = spawnSync("/usr/bin/unzip", [
			"-q",
			join(release, zip),
			`${SLICE}/*`,
			"-d",
			fresh,
		]);
		if (r.status !== 0) throw new Error(`unzip ${zip} exited ${r.status}`);
		return treeFindings(join(fresh, SLICE), join(release, SLICE));
	} finally {
		rmSync(fresh, { recursive: true, force: true });
	}
}

function treeFindings(want: string, have: string): FileFinding[] {
	const pinned = new Map(digestTree(want).map((f) => [f.name, f.sha256]));
	const found = new Map(
		(existsSync(have) ? digestTree(have) : []).map((f) => [f.name, f.sha256]),
	);
	return [
		...[...pinned].flatMap(([path, sha256]): FileFinding[] => {
			if (!found.has(path)) return [{ path, detail: "missing" }];
			return found.get(path) === sha256 ? [] : [{ path, detail: "changed" }];
		}),
		...[...found.keys()]
			.filter((path) => !pinned.has(path))
			.map((path): FileFinding => ({ path, detail: "undeclared" })),
	];
}

/** The facts of the library in the folder `release` that a build linked into `app`. */
export function libraryRecord(
	app: string,
	release: string,
	pin: VTPin,
): LibraryRecord {
	const archive = fileDigest(join(release, SLICE, "libghostty-vt.a"));
	if (!archive) throw new Error("the build kept no released library");
	const { engines, findings } = staticApp(app, surfaces());
	return {
		version: pin.version,
		archive,
		engines,
		findings: [
			...libraryFindings(release, pin).map((f) => `${f.detail} ${f.path}`),
			...findings,
		],
	};
}

/** Why a receipt does not show that the app holds the library this tree pins, and no other engine. */
export function libraryRecordFindings(r: LibraryRecord, pin: VTPin): string[] {
	return [
		...(r.version === pin.version && r.archive === pin.macos.library
			? []
			: ["the app links another release of the library than this tree pins"]),
		...(r.engines.length === 1 && r.engines[0] === "release-static"
			? []
			: [
					`the app does not hold the released library alone: ${r.engines.join(", ") || "no engine"}`,
				]),
		...(r.findings.length === 0
			? []
			: [`the library was refused: ${r.findings.join("; ")}`]),
	];
}
