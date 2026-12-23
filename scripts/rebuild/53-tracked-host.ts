// Write and check the tracked host (`_docs/16-rebuild.md` → Tracked host).
// The inherited copies under yen-app/inherited/ are the source; this script
// writes their derivation diffs, the composed-folder links, the rendered
// project and, when the engine artifact exists, the engine declarations.
//
// Usage: bun scripts/rebuild/53-tracked-host.ts --write [--ghostty-repo <blobless upstream clone>]
//        bun scripts/rebuild/53-tracked-host.ts --write --to <revision> --ghostty-repo <clone>
//        bun scripts/rebuild/53-tracked-host.ts --check
//
// --to only merges inherited copies. Leave the old manifest for 35, then
// refresh the pin with 34 and run --write --ghostty-repo <clone>, because the
// repository does not hold the new blobs yet.
//
// --write needs no generated tree: each derivation is the diff from the
// pinned upstream blob to the copy, and the blob's bytes come from the
// committed copy and derivation, verified by the pinned blob id; the clone
// is needed only for a blob the repository does not hold, as after a pin
// change. --check renders the project again and checks every copy against
// its pin and every derivation; when the generated tree exists it also
// checks the engine artifact and its 2 headers. --write records the engine
// library's bytes; --check admits a rebuilt library as 54 does
// (`admitEngine`), because each build of one source gives other bytes.

import { spawnSync } from "node:child_process";
import {
	copyFileSync,
	existsSync,
	lstatSync,
	mkdirSync,
	readdirSync,
	readFileSync,
	readlinkSync,
	rmSync,
	symlinkSync,
	unlinkSync,
	writeFileSync,
} from "node:fs";
import { dirname, join, relative } from "node:path";
import { canonicalJson } from "../lib/rebuild-data";
import { admitEngine, ENGINE_LIBRARY } from "./lib/candidate-root";
import { writeChecked } from "./lib/checked-write";
import { argValue, REPO_ROOT } from "./lib/host";
import { listTree, readBlobs, resolveCommit } from "./lib/host-git";
import { MANIFEST_TSV, parseManifestTsv } from "./lib/host-inherited";
import { mergeCopies } from "./lib/inherited-merge";
import { applyDiff, gitBlobId, makeDiff } from "./lib/tracked-diff";
import {
	agreementFindings,
	COMPOSED,
	DERIVATIONS_DIR,
	derivationPath,
	ENGINE_FILE,
	ENGINE_SHARE,
	ENGINE_SHARE_FILE,
	type EngineDecl,
	engineFindings,
	engineOnDisk,
	type HostFile,
	hostPlan,
	INHERITED_DIR,
	linkTarget,
	MODEL_FILE,
	PBXPROJ,
	REF_TREE,
	VIEW_SOURCES,
} from "./lib/tracked-host";
import { type ProjectModel, renderProject } from "./lib/tracked-project";

export interface Loaded {
	plan: HostFile[];
	model: ProjectModel;
}

export function loadPlan(root: string): Loaded {
	const { entries } = parseManifestTsv(
		readFileSync(join(root, MANIFEST_TSV), "utf8"),
	);
	const model = JSON.parse(
		readFileSync(join(root, MODEL_FILE), "utf8"),
	) as ProjectModel;
	return { plan: hostPlan(root, entries), model };
}

/** The targets whose Resources phase holds an asset catalog. */
export function catalogTargets(model: ProjectModel): string[] {
	return model.bundle.resources
		.filter((r) => r.type === "folder.assetcatalog")
		.map((r) => r.target);
}

/** Text outputs `--write` produces and `--check` compares; the engine declarations only when the generated tree exists, which `engine` is then read from. */
function renderedOutputs(
	root: string,
	loaded: Loaded,
	engine: EngineDecl | null,
): [string, string][] {
	const out: [string, string][] = [[PBXPROJ, renderProject(loaded.model)]];
	if (engine) {
		out.push([ENGINE_FILE, canonicalJson(engine)]);
		out.push([
			ENGINE_SHARE_FILE,
			canonicalJson(engineOnDisk(root, ENGINE_SHARE)),
		]);
	}
	return out;
}

function readDeclaration(root: string, file: string): EngineDecl {
	return JSON.parse(readFileSync(join(root, file), "utf8")) as EngineDecl;
}

/** The artifact on disk with the library as declared: `admitEngine` alone judges the library. */
function engineExceptLibrary(root: string): EngineDecl {
	const declared = readDeclaration(root, ENGINE_FILE).files.find(
		(f) => f.path === ENGINE_LIBRARY,
	);
	const disk = engineOnDisk(root);
	return {
		...disk,
		files: disk.files.map((f) =>
			f.path === ENGINE_LIBRARY && declared ? declared : f,
		),
	};
}

function gitBytes(root: string, args: string[]): Buffer | null {
	const r = spawnSync("git", args, { cwd: root, maxBuffer: 64 * 1024 * 1024 });
	return r.status === 0 ? r.stdout : null;
}

/** The upstream text a copy and its derivation reverse to, or null. */
function reversed(copy: Buffer | null, diff: Buffer | null): Buffer | null {
	if (!copy || !diff) return null;
	try {
		return Buffer.from(
			applyDiff(copy.toString("utf8"), diff.toString("utf8"), true),
		);
	} catch {
		return null;
	}
}

/**
 * The bytes of a patched copy's pinned upstream blob, accepted only by its
 * blob id. Sources, in order: the working copy and derivation, the git
 * object itself, the copy and derivation at HEAD (a copy unchanged at HEAD
 * is the blob), then the upstream clone. No source fails closed.
 */
export function upstreamBytes(
	root: string,
	f: HostFile,
	upstream: string | null,
): Buffer {
	const want = f.upstreamBlob as string;
	const host = f.host;
	const diff = derivationPath(f.path);
	const disk = (p: string) =>
		existsSync(join(root, p)) ? readFileSync(join(root, p)) : null;
	const candidates: (() => Buffer | null)[] = [
		() => reversed(disk(host), disk(diff)),
		() => gitBytes(root, ["cat-file", "blob", want]),
		() => gitBytes(root, ["show", `HEAD:${host}`]),
		() =>
			reversed(
				gitBytes(root, ["show", `HEAD:${host}`]),
				gitBytes(root, ["show", `HEAD:${diff}`]),
			),
		() => (upstream ? (readBlobs(upstream, [want]).get(want) ?? null) : null),
	];
	for (const next of candidates) {
		const bytes = next();
		if (bytes && gitBlobId(bytes) === want) return bytes;
	}
	throw new Error(
		`${f.path}: no source holds upstream blob ${want}; pass --ghostty-repo <blobless upstream clone>`,
	);
}

/** Each patched copy's derivation path and text, from the copy and its pinned upstream blob. */
export function derivationTexts(
	root: string,
	upstream: string | null,
	loaded: Loaded = loadPlan(root),
): [string, string][] {
	return loaded.plan
		.filter((f) => f.cls === "inherited-patched")
		.map((f) => {
			const diff = makeDiff(
				upstreamBytes(root, f, upstream),
				readFileSync(join(root, f.host)),
				f.upstreamPath as string,
				f.path,
			);
			if (!diff) throw new Error(`${f.path}: equal to its upstream blob`);
			return [derivationPath(f.path), diff];
		});
}

/** Make the composed entry at `f.link` a link to, or a copy of, its host file. */
function writeLink(root: string, f: HostFile): void {
	const at = join(root, f.link as string);
	const host = join(root, f.host);
	const want = linkTarget(f.link as string, f.host);
	const stat = lstatSync(at, { throwIfNoEntry: false });
	if (f.regular) {
		if (stat?.isFile() && readFileSync(at).equals(readFileSync(host))) return;
	} else if (stat?.isSymbolicLink() && readlinkSync(at) === want) return;
	if (stat) unlinkSync(at);
	mkdirSync(dirname(at), { recursive: true });
	if (f.regular) copyFileSync(host, at);
	else symlinkSync(want, at);
}

/** Remove a derivation and each folder the removal leaves empty, up to the derivations folder. */
function removeDerivation(root: string, path: string): void {
	rmSync(join(root, path));
	let dir = dirname(path);
	while (dir !== DERIVATIONS_DIR && readdirSync(join(root, dir)).length === 0) {
		rmSync(join(root, dir), { recursive: true });
		dir = dirname(dir);
	}
}

/** Write the derivations, links and rendered outputs; the copies are the source and stay as they are. */
export function writeHost(root: string, upstream: string | null): void {
	const loaded = loadPlan(root);
	const texts = derivationTexts(root, upstream, loaded);
	const stale = staleDerivations(root, loaded.plan);
	for (const s of stale) removeDerivation(root, s.slice(0, s.indexOf(": ")));
	for (const [path, text] of texts) {
		// Upstream text, not generated data: the privacy check would flag an
		// English word such as a key name, and the blob check proves the bytes.
		mkdirSync(dirname(join(root, path)), { recursive: true });
		writeFileSync(join(root, path), text);
	}
	const links = loaded.plan.filter((f) => f.link);
	for (const f of links) writeLink(root, f);
	const tree = existsSync(join(root, REF_TREE)) ? join(root, REF_TREE) : null;
	const engine = tree ? engineOnDisk(root) : null;
	for (const [path, text] of renderedOutputs(root, loaded, engine))
		writeChecked(path, text, root);
	console.log(
		`RAN|tracked-host|write files=${loaded.plan.length} derivations=${texts.length} removed=${stale.length} links=${links.length} engine=${tree ? "written" : "absent"}`,
	);
}

function underTree(path: string): boolean {
	return path.startsWith(`${REF_TREE}/`);
}

/** The authority of a resource or view path under the generated tree: the engine share folder, or nothing. */
function shareFindings(root: string, label: string, path: string): string[] {
	if (path !== ENGINE_SHARE && !path.startsWith(`${ENGINE_SHARE}/`))
		return [
			`${label}: ${path} reads the generated tree outside the engine artifact`,
		];
	const decl = readDeclaration(root, ENGINE_SHARE_FILE);
	const rel = path.slice(ENGINE_SHARE.length + 1);
	return rel === "" ||
		decl.files.some((f) => f.path === rel || f.path.startsWith(`${rel}/`))
		? []
		: [`${label}: ${path} is not in ${ENGINE_SHARE_FILE}`];
}

/** A resource path relative to yen-app/ as a repository path. */
function resourceRepoPath(path: string): string {
	return path.startsWith("../") ? path.slice(3) : `yen-app/${path}`;
}

function resourceFindings(root: string, model: ProjectModel): string[] {
	const out: string[] = [];
	const composed = new Set(
		COMPOSED.map((c) => `${INHERITED_DIR}/${c.slice(0, -1)}`),
	);
	for (const r of model.bundle.resources) {
		const p = resourceRepoPath(r.path);
		const label = `${MODEL_FILE}: resource ${r.name}`;
		if (underTree(p)) out.push(...shareFindings(root, label, p));
		else if (p.startsWith(`${INHERITED_DIR}/`) && !composed.has(p))
			out.push(`${label}: ${p} is not a composed folder`);
		else if (!existsSync(join(root, p))) out.push(`${label}: ${p} is missing`);
	}
	return out;
}

function viewEntryFindings(
	root: string,
	label: string,
	v: { at: string; from: string },
	sources: Map<string, string>,
): string[] {
	const out: string[] = [];
	const leaves = (x: string) =>
		x.startsWith("/") || x.split("/").includes("..");
	if (leaves(v.at) || leaves(v.from))
		out.push(`${label}: leaves the repository`);
	if (underTree(v.from)) out.push(...shareFindings(root, label, v.from));
	else if (!existsSync(join(root, v.from)))
		out.push(`${label}: ${v.from} is missing`);
	if (underTree(v.at) && v.at !== v.from && sources.get(v.at) !== v.from)
		out.push(
			`${label}: names ${v.from}, not the file the reference step copies there`,
		);
	return out;
}

function viewFindings(root: string, model: ProjectModel): string[] {
	const out: string[] = [];
	const sources = new Map(
		Object.entries(VIEW_SOURCES).map(([gen, source]) => [
			`${REF_TREE}/${gen}`,
			source,
		]),
	);
	for (const s of model.bundle.scripts) {
		const ats = new Set<string>();
		for (const v of s.view) {
			const label = `${MODEL_FILE}: ${s.name} view ${v.at}`;
			if (ats.has(v.at)) out.push(`${label}: listed twice`);
			ats.add(v.at);
			out.push(...viewEntryFindings(root, label, v, sources));
		}
		for (const e of s.edits)
			if (!e.startsWith("$(TARGET_BUILD_DIR)/"))
				out.push(
					`${MODEL_FILE}: ${s.name} edits ${e}, which is not a product of the target`,
				);
	}
	return out;
}

/** The model's Resources entries and bundle view against the plan's authorities. */
export function bundleModelFindings(root: string, loaded: Loaded): string[] {
	return [
		...resourceFindings(root, loaded.model),
		...viewFindings(root, loaded.model),
	];
}

/** Derivation files with no patched copy in the plan. */
export function staleDerivations(root: string, plan: HostFile[]): string[] {
	const dir = join(root, DERIVATIONS_DIR);
	if (!existsSync(dir)) return [];
	const want = new Set(
		plan
			.filter((f) => f.cls === "inherited-patched")
			.map((f) => derivationPath(f.path)),
	);
	const out: string[] = [];
	const walk = (d: string) => {
		for (const n of readdirSync(d)) {
			const p = join(d, n);
			if (lstatSync(p).isDirectory()) walk(p);
			else if (!want.has(relative(root, p)))
				out.push(`${relative(root, p)}: derivation with no patched copy`);
		}
	};
	walk(dir);
	return out;
}

export function checkFindings(
	root: string,
	tree: string | null,
): { findings: string[]; loaded: Loaded } {
	const loaded = loadPlan(root);
	const findings = agreementFindings({
		root,
		plan: loaded.plan,
		tree,
	});
	findings.push(...staleDerivations(root, loaded.plan));
	const engine = tree ? engineExceptLibrary(root) : null;
	for (const [path, text] of renderedOutputs(root, loaded, engine)) {
		const p = join(root, path);
		if (!existsSync(p) || readFileSync(p, "utf8") !== text)
			findings.push(`${path}: stale`);
	}
	findings.push(...bundleModelFindings(root, loaded));
	if (tree)
		findings.push(
			...admitEngine(root).findings,
			...engineFindings(root, readDeclaration(root, ENGINE_SHARE_FILE)),
		);
	return { findings, loaded };
}

function check(root: string): void {
	const tree = existsSync(join(root, REF_TREE)) ? join(root, REF_TREE) : null;
	const { findings, loaded } = checkFindings(root, tree);
	for (const f of findings) console.log(`FAIL|tracked-host|${f}`);
	const counts = new Map<string, number>();
	for (const f of loaded.plan) counts.set(f.cls, (counts.get(f.cls) ?? 0) + 1);
	const byClass = [...counts]
		.sort()
		.map(([k, v]) => `${k}=${v}`)
		.join(" ");
	console.log(
		`${findings.length === 0 ? "RAN" : "FAIL"}|tracked-host|check files=${loaded.plan.length} ${byClass} engine=${tree ? "compared" : "absent"} findings=${findings.length}`,
	);
	if (findings.length > 0) process.exit(1);
}

function mergeRevision(root: string, repo: string, revision: string): void {
	const manifest = parseManifestTsv(
		readFileSync(join(root, MANIFEST_TSV), "utf8"),
	);
	const from = resolveCommit(repo, manifest.revision);
	const to = resolveCommit(repo, revision);
	const written = mergeCopies(
		root,
		manifest.entries,
		listTree(repo, from),
		listTree(repo, to),
		(ids) => readBlobs(repo, ids),
		(host) => gitBytes(root, ["cat-file", "blob", `HEAD:${host}`]),
	);
	console.log(
		`RAN|tracked-host|merge from=${from} to=${to} written=${written}`,
	);
}

function main(): void {
	if (process.argv.some((a) => a === "--to" || a.startsWith("--to="))) {
		const args = process.argv.slice(2);
		const repo = argValue("--ghostty-repo");
		const to = argValue("--to");
		if (
			args.length !== 5 ||
			!args.includes("--write") ||
			!repo ||
			repo.startsWith("-") ||
			!to ||
			to.startsWith("-")
		)
			throw new Error("usage: --write --to <revision> --ghostty-repo <clone>");
		mergeRevision(REPO_ROOT, repo, to);
		return;
	}
	if (process.argv.includes("--write")) {
		writeHost(REPO_ROOT, argValue("--ghostty-repo") ?? null);
		return;
	}
	if (process.argv.includes("--check")) {
		check(REPO_ROOT);
		return;
	}
	throw new Error(
		"usage: 53-tracked-host.ts --write [--ghostty-repo <clone>] | --check",
	);
}

if (import.meta.main) main();
