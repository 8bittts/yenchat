// The overlay replay of the reference tree (`_docs/16-rebuild.md` → Source
// inventory): the pipeline at the reference app commit, run on the verified
// engine archive. A fact about the 1.313 reference is read from this replay,
// never from the live generated tree, which follows later patches.
//
// `05-source-inventory.ts` replays into its own work folder and keeps the
// trace. The readers of reference text (`37`, `60`, `61`, `72`, `14`) use a
// cached copy outside the repository, keyed by the app commit and the archive
// digest and verified by the digest of its whole tree and of the trace script
// before each use; each file they read must also carry its `source-files`
// digest. Only this file's command makes the cache, from the verified engine
// archive it is given; nothing is fetched, and nothing falls back to the
// live tree.
//
// Usage: bun scripts/rebuild/lib/reference-replay.ts --engine-archive <verified archive>
// Prints RAN|reference-replay|files=<n> tree=<digest>, or FAIL and exit 1.

import {
	existsSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	renameSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { canonicalJson, sha256 } from "../../lib/rebuild-data";
import { freshDir, gitShow, mustRun, REPO_ROOT, run } from "./host";
import { parseTrace, type Trace } from "./overlay-trace";
import { treeDigests } from "./tree";

/** The folder that holds the cache; only this variable moves it. */
export const REPLAY_CACHE_ENV = "YEN_REFERENCE_REPLAY_CACHE";
/** The one command that prepares the cache. */
export const REPLAY_PREPARE =
	"bun scripts/rebuild/lib/reference-replay.ts --engine-archive <verified engine archive>";
const TRACE_SCRIPT = "scripts/rebuild/lib/trace-overlays.sh";

const MIRROR = "yen-terminal/ghostty";
const MANIFEST = "manifest.json";

/** The repository paths the replica takes from the reference app commit. */
export const REPLICA_PATHS = [
	"scripts",
	"yen-cli",
	"yen-pdfthumb",
	"yen-svgthumb",
	"yen-terminal",
	"yen-thumbcommon",
	"yen-vidthumb",
];

/** The fields of `rebuild/reference.json` the replay reads. */
export interface ReplayReference {
	app: { commit: string };
	release: { record_commit: string; record_path: string };
	engine: {
		commit: string;
		source_archive_url: string;
		source_archive_sha256: string;
	};
}

/** Unpack the engine archive into a new folder under `work`. */
export function extract(
	archive: string,
	work: string,
	label: string,
	commit: string,
): string {
	const dir = freshDir(work, label);
	mustRun("tar", ["-xzf", archive, "-C", dir]);
	const root = join(dir, `ghostty-${commit}`);
	if (!existsSync(root))
		throw new Error("engine archive did not unpack to ghostty-<commit>");
	return root;
}

/** A scratch copy of the pipeline at the reference app commit, on a pristine engine tree. */
export function prepareReplica(
	work: string,
	reference: ReplayReference,
	archive: string,
): string {
	const replica = join(freshDir(work, "replica"), "repo");
	mkdirSync(replica, { recursive: true });
	const tarPath = join(
		work,
		`replica-${reference.app.commit.slice(0, 12)}.tar`,
	);
	mustRun("git", [
		"archive",
		"-o",
		tarPath,
		reference.app.commit,
		...REPLICA_PATHS,
	]);
	mustRun("tar", ["-xf", tarPath, "-C", replica]);
	mkdirSync(join(replica, "public/stable"), { recursive: true });
	writeFileSync(
		join(replica, reference.release.record_path),
		gitShow(reference.release.record_commit, reference.release.record_path),
	);
	renameSync(
		extract(archive, work, "replica-engine", reference.engine.commit),
		join(replica, MIRROR),
	);
	return replica;
}

/** Run the replica's overlay pipeline under the trace and return the trace. */
export function runTrace(work: string, replica: string): Trace {
	const tracePath = join(work, "overlay-trace.tsv");
	for (const dir of ["home", "tmp"])
		mkdirSync(join(work, dir), { recursive: true });
	const result = run(
		"/bin/bash",
		[join(REPO_ROOT, TRACE_SCRIPT), replica, tracePath],
		{
			env: {
				NODE_ENV: "production",
				// Bytecode files would make two replays of one reference differ.
				PYTHONDONTWRITEBYTECODE: "1",
				PATH: "/opt/homebrew/bin:/usr/bin:/bin:/usr/sbin:/sbin",
				HOME: join(work, "home"),
				TMPDIR: join(work, "tmp"),
				LC_ALL: "C",
			},
		},
	);
	writeFileSync(join(work, "overlay-trace.log"), result.stdout + result.stderr);
	if (result.status !== 0)
		throw new Error(
			`overlay replay failed (exit ${result.status}); see overlay-trace.log in the work directory`,
		);
	return parseTrace(tracePath);
}

/** The cache folder name of one reference: its app commit and engine archive. */
export function replayKey(reference: ReplayReference): string {
	return `replay-${reference.app.commit.slice(0, 12)}-${reference.engine.source_archive_sha256.slice(0, 12)}`;
}

/** The cache root: the variable, or the user's cache folder. */
export function replayCacheRoot(): string {
	return (
		process.env[REPLAY_CACHE_ENV] ??
		join(homedir(), "Library/Caches/yen-rebuild/reference-replay")
	);
}

interface ReplayManifest {
	app_commit: string;
	archive_sha256: string;
	files: number;
	/** The script that ran the replay; another version could replay otherwise. */
	trace_script_sha256: string;
	tree_sha256: string;
}

function traceScriptSha256(): string {
	return sha256(readFileSync(join(REPO_ROOT, TRACE_SCRIPT)));
}

/** One digest over every path and file digest of the replica. */
function replicaDigest(replica: string): { files: number; sha256: string } {
	const tree = treeDigests(replica);
	const lines = [...tree].map(([path, digest]) => `${path}\t${digest}`);
	return { files: tree.size, sha256: sha256(lines.join("\n")) };
}

/** Record the digest of the replica under `dir/repo`. */
export function writeReplayManifest(
	dir: string,
	reference: ReplayReference,
): void {
	const digest = replicaDigest(join(dir, "repo"));
	const manifest: ReplayManifest = {
		app_commit: reference.app.commit,
		archive_sha256: reference.engine.source_archive_sha256,
		files: digest.files,
		trace_script_sha256: traceScriptSha256(),
		tree_sha256: digest.sha256,
	};
	writeFileSync(join(dir, MANIFEST), canonicalJson(manifest));
}

/** The replica root of a cache folder, or a thrown reason it cannot be used. */
export function verifyReplayCache(
	dir: string,
	reference: ReplayReference,
): string {
	const path = join(dir, MANIFEST);
	if (!existsSync(path))
		throw new Error(`reference replay cache ${dir} has no ${MANIFEST}`);
	const manifest = JSON.parse(readFileSync(path, "utf8")) as ReplayManifest;
	if (
		manifest.app_commit !== reference.app.commit ||
		manifest.archive_sha256 !== reference.engine.source_archive_sha256 ||
		manifest.trace_script_sha256 !== traceScriptSha256()
	)
		throw new Error(
			`reference replay cache ${dir} holds another reference or was made by another trace script; remove it and prepare it again with \`${REPLAY_PREPARE}\``,
		);
	const replica = join(dir, "repo");
	const digest = existsSync(replica) ? replicaDigest(replica) : null;
	if (
		!digest ||
		digest.sha256 !== manifest.tree_sha256 ||
		digest.files !== manifest.files
	)
		throw new Error(
			`reference replay cache ${dir} changed after it was written; remove it and make it again from the engine archive`,
		);
	return replica;
}

/** Make the cache folder from a verified engine archive. */
function makeReplayCache(
	dir: string,
	cacheRoot: string,
	reference: ReplayReference,
	archive: string,
): void {
	if (!existsSync(archive))
		throw new Error(`the reference engine archive is missing: ${archive}`);
	if (sha256(readFileSync(archive)) !== reference.engine.source_archive_sha256)
		throw new Error(
			`the engine archive ${archive} does not match the reference digest ${reference.engine.source_archive_sha256}`,
		);
	mkdirSync(cacheRoot, { recursive: true });
	const work = mkdtempSync(join(cacheRoot, ".work-"));
	try {
		const replica = prepareReplica(work, reference, archive);
		runTrace(work, replica);
		const staged = join(work, "cache");
		mkdirSync(staged);
		renameSync(replica, join(staged, "repo"));
		writeReplayManifest(staged, reference);
		// A reader sees the folder only once it is whole; when another run made
		// it first, the rename fails and that copy is the one verified.
		try {
			renameSync(staged, dir);
		} catch (error) {
			if (!existsSync(join(dir, MANIFEST))) throw error;
		}
	} finally {
		rmSync(work, { recursive: true, force: true });
	}
}

const verified = new Map<string, string>();

/**
 * The replica root of the reference replay for the repository at `repoRoot`:
 * a verified cache, or, given `archive`, a cache made now from it. Throws
 * when neither exists, naming the command that prepares it.
 */
export function referenceReplayRoot(
	repoRoot: string,
	opts: { cacheRoot?: string; archive?: string } = {},
): string {
	const reference = JSON.parse(
		readFileSync(join(repoRoot, "rebuild/reference.json"), "utf8"),
	) as ReplayReference;
	const cacheRoot = opts.cacheRoot ?? replayCacheRoot();
	const dir = join(cacheRoot, replayKey(reference));
	const known = verified.get(dir);
	if (known) return known;
	if (!existsSync(dir)) {
		if (!opts.archive)
			throw new Error(
				`reference replay unavailable: no cache at ${dir}; prepare it with \`${REPLAY_PREPARE}\` (the archive's sha256 is ${reference.engine.source_archive_sha256}; no network)`,
			);
		makeReplayCache(dir, cacheRoot, reference, opts.archive);
	}
	const replica = verifyReplayCache(dir, reference);
	verified.set(dir, replica);
	return replica;
}

/**
 * The reference's bytes for a generated-tree path, from the replay, accepted
 * only by its `source-files` digest; null when the replay lacks the file or
 * holds other bytes.
 */
export function replayBytes(
	replay: string,
	path: string,
	digest: string,
): Buffer | null {
	const full = join(replay, MIRROR, path);
	if (!existsSync(full)) return null;
	const bytes = readFileSync(full);
	return sha256(bytes) === digest ? bytes : null;
}

function main(): void {
	const index = process.argv.indexOf("--engine-archive");
	const archive = index >= 0 ? process.argv[index + 1] : undefined;
	if (!archive) throw new Error(`usage: ${REPLAY_PREPARE}`);
	const replica = referenceReplayRoot(REPO_ROOT, { archive });
	const manifest = JSON.parse(
		readFileSync(join(replica, "..", MANIFEST), "utf8"),
	) as ReplayManifest;
	console.log(
		`RAN|reference-replay|files=${manifest.files} tree=${manifest.tree_sha256}`,
	);
}

if (import.meta.main) {
	try {
		main();
	} catch (error) {
		console.error(`FAIL|reference-replay|${(error as Error).message}`);
		process.exit(1);
	}
}
