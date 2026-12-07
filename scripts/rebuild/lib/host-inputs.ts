// The tracked files a host build reads, as one digest
// (`_docs/16-rebuild.md` → Phase 3 exit check → Recorded builds).
//
// `54-tracked-build.ts` stamps its work folder with the digest of the tree it
// built from. A record of that folder's bundle (`57 --snapshot`,
// `58 --signatures`) carries the stamp, and `58 --check` compares it with the
// tree. A record made from other sources is then never read as proof for
// this tree: its rows are open until the build is recorded again.

import { spawnSync } from "node:child_process";
import { existsSync, lstatSync, readFileSync, readlinkSync } from "node:fs";
import { join } from "node:path";
import { sha256 } from "../../lib/rebuild-data";
import { HOST_DIR, MODEL_FILE, OVERLAYS, REF_TREE } from "./tracked-host";

export interface HostInputs {
	/** Tracked files under the input paths. */
	files: number;
	/** `sha256:` digest over each file's path and content digest. */
	sha256: string;
}

/** The stamp of one configuration's last build in a `54` work folder. */
export interface WorkStamp extends HostInputs {
	/** What the build left out of the committed plan (`--drop`, `--drop-test`, a partial `--through`), or null. */
	scratch: string | null;
}

export function stampFile(configuration: string): string {
	return `host-inputs.${configuration}.json`;
}

/** The phase script that runs the bundle driver through its view. */
const BUNDLE_PHASE = "scripts/rebuild/lib/tracked-bundle.sh";
/** Rebuild data helpers live in `scripts/lib/`, which the view links, but no build reads them. */
const NOT_INPUT = /^scripts\/lib\/rebuild-[^/]*\.ts$/;

interface Model {
	bundle: { scripts: { view: { from: string }[] }[] };
}

/**
 * The tracked paths a host build reads: the host folder, the overlays, the
 * bundle phase script and each source of the bundle driver's view. The
 * view's `.git` link and its generated-tree sources (the engine artifact,
 * which `yen-app/engine*.json` declare by digest) are not tracked files.
 */
export function hostInputPaths(root: string): string[] {
	const model = JSON.parse(
		readFileSync(join(root, MODEL_FILE), "utf8"),
	) as Model;
	const view = model.bundle.scripts
		.flatMap((s) => s.view.map((v) => v.from))
		.filter((p) => p !== ".git" && !`${p}/`.startsWith(`${REF_TREE}/`));
	return [...new Set([HOST_DIR, OVERLAYS, BUNDLE_PHASE, ...view])].sort();
}

/** One digest over `[path, content digest]` pairs, whatever their order. */
export function inputsDigest(entries: [string, string][]): HostInputs {
	const lines = entries
		.map(([path, digest]) => `${path}\t${digest}\n`)
		.sort()
		.join("");
	return { files: entries.length, sha256: `sha256:${sha256(lines)}` };
}

function entryDigest(full: string): string {
	const stat = lstatSync(full, { throwIfNoEntry: false });
	if (!stat) return "missing";
	if (stat.isSymbolicLink()) return `link:${readlinkSync(full)}`;
	return sha256(readFileSync(full));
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
	const files = listed.stdout
		.split("\0")
		.filter((p) => p !== "" && !NOT_INPUT.test(p));
	if (files.length === 0)
		throw new Error("no tracked host input; the digest would prove nothing");
	return inputsDigest(files.map((p) => [p, entryDigest(join(root, p))]));
}

/** Why a work folder's stamp is no record of the tree with inputs `now`, or null. */
export function stampProblem(
	stamp: WorkStamp | null,
	now: HostInputs,
): string | null {
	if (!stamp)
		return "no host-input stamp; build the folder with 54-tracked-build.ts first";
	if (stamp.scratch)
		return `the last build was a scratch build (${stamp.scratch}); build again from the whole plan`;
	if (stamp.sha256 !== now.sha256)
		return "the folder was built from other host inputs than this tree holds (a scratch edit, or a change since the build); build again";
	return null;
}

/** The inputs a work folder's bundle of one configuration was built from; throws unless they are this tree's. */
export function workInputs(
	root: string,
	work: string,
	configuration: string,
): HostInputs {
	const path = join(work, stampFile(configuration));
	const stamp = existsSync(path)
		? (JSON.parse(readFileSync(path, "utf8")) as WorkStamp)
		: null;
	const problem = stampProblem(stamp, hostInputs(root));
	if (problem || !stamp) throw new Error(`${path}: ${problem}`);
	return { files: stamp.files, sha256: stamp.sha256 };
}

/** Why a record made from `recorded` is no proof for the tree with inputs `current`, or null. */
export function inputsProblem(
	recorded: HostInputs | undefined,
	current: HostInputs,
): string | null {
	if (!recorded) return "The record names no host inputs";
	if (recorded.sha256 !== current.sha256)
		return "The record was made from other host inputs than this tree holds";
	return null;
}
