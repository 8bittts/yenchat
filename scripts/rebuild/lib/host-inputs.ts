// The tracked files a host build reads, as one digest
// (`_docs/16-rebuild.md` → Candidate root).
//
// `54-tracked-build.ts` stamps its work folder with the digest of the tree it
// built from, and the candidate's receipt carries it. A record made from
// other sources is then never read as proof for this tree.

import { spawnSync } from "node:child_process";
import { lstatSync, readFileSync, readlinkSync } from "node:fs";
import { join } from "node:path";
import { canonicalJson, sha256 } from "../../lib/rebuild-data";
import { HOST_DIR, MODEL_FILE, OVERLAYS } from "./tracked-host";

export interface HostInputs {
	/** Tracked files under the input paths. */
	files: number;
	/** `sha256:` digest over each file's path and content digest. */
	sha256: string;
}

/** The stamp of one configuration's last build in a `54` work folder. */
export interface WorkStamp extends HostInputs {
	/** The xcodebuild action that ran. */
	action: string;
	/** The options that make this a scratch build (`--trace-tools`), or null. */
	scratch: string | null;
}

/** The action that builds the app and its test bundle. */
export const TEST_ACTION = "build-for-testing";

/** The options of `54` whose build is not the tracked project with its pinned tools. */
export function scratchOption(args: string[]): string | null {
	const given = ["--without-engine", "--vt-release", "--trace-tools"].filter(
		(option) => args.includes(option),
	);
	return given.join(" ") || null;
}

export function stampFile(configuration: string): string {
	return `host-inputs.${configuration}.json`;
}

/** The phase script that runs the bundle driver through its view. */
const BUNDLE_PHASE = "scripts/rebuild/lib/tracked-bundle.sh";

interface Model {
	bundle: { scripts: { view: { from: string }[] }[] };
}

/**
 * The tracked paths a host build reads: the host folder, the overlays, the
 * bundle phase script, each source of the bundle driver's view, and the
 * sources and pins of the direct pane. The
 * view's `.git` link is not a tracked file, and `yen-app/engine.json` and
 * `yen-app/share.json` declare the engine artifact and the made resources by digest.
 */
export function hostInputPaths(root: string): string[] {
	const model = JSON.parse(
		readFileSync(join(root, MODEL_FILE), "utf8"),
	) as Model;
	const view = model.bundle.scripts
		.flatMap((s) => s.view.map((v) => v.from))
		.filter((p) => p !== ".git");
	return [
		...new Set([
			HOST_DIR,
			OVERLAYS,
			BUNDLE_PHASE,
			"scripts/lib/yen-zstd.zig",
			"scripts/rebuild/lib/history-decoder.ts",
			"scripts/rebuild/lib/vt-pin.ts",
			"scripts/rebuild/lib/vt-static.ts",
			"yen-vt/Shader",
			"yen-vt/Sources",
			"yen-vt/shader-inputs.json",
			"yen-vt/vt-inputs.json",
			...view,
		]),
	].sort();
}

/** One digest over `[path, content digest]` pairs, whatever their order. */
export function inputsDigest(entries: [string, string][]): HostInputs {
	const lines = entries
		.map(([path, digest]) => `${path}\t${digest}\n`)
		.sort()
		.join("");
	return { files: entries.length, sha256: `sha256:${sha256(lines)}` };
}

/** The release's version file, which the host build copies into the app. */
export const VERSION_FILE = "public/stable/version.json";

/**
 * The digest of one input file. Packaging writes the image's digest and the day
 * into `sha256` and `releaseDate` of the version file after the build, so both
 * are left out: otherwise the candidate's records would not stand in the
 * release's commit.
 */
export function inputDigest(path: string, data: string | Buffer): string {
	if (path !== VERSION_FILE) return sha256(data);
	const release = JSON.parse(data.toString()) as Record<string, unknown>;
	return sha256(canonicalJson({ ...release, sha256: "", releaseDate: "" }));
}

/** Why no candidate may be built with this version file: the app would ship another image's digest or day. */
export function packagedFindings(text: string): string[] {
	const release = JSON.parse(text) as Record<string, unknown>;
	return release.sha256 === "" && release.releaseDate === ""
		? []
		: [
				`${VERSION_FILE} must hold an empty sha256 and releaseDate, because the app ships this file: empty both after a version bump, else restore public/stable from the candidate's commit`,
			];
}

function entryDigest(root: string, path: string): string {
	const full = join(root, path);
	const stat = lstatSync(full, { throwIfNoEntry: false });
	if (!stat) return "missing";
	if (stat.isSymbolicLink()) return `link:${readlinkSync(full)}`;
	return inputDigest(path, readFileSync(full));
}

/** The digest of this tree's host inputs: each tracked file's bytes as the working tree holds them. */
export function hostInputs(root: string): HostInputs {
	const listed = spawnSync(
		"git",
		["ls-files", "-z", "--", ...hostInputPaths(root)],
		{ cwd: root, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 },
	);
	if (listed.status !== 0)
		throw new Error(`git ls-files: ${listed.stderr.trim()}`);
	const files = listed.stdout.split("\0").filter((p) => p !== "");
	if (files.length === 0)
		throw new Error("no tracked host input; the digest would prove nothing");
	return inputsDigest(files.map((p) => [p, entryDigest(root, p)]));
}
