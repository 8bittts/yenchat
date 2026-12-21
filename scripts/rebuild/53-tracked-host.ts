// Write and check the tracked host (`_docs/16-rebuild.md` → Tracked host).
// The inherited copies under yen-app/inherited/ are the source; this script
// writes their derivation diffs, the composed-folder links, the rendered
// project and, when the engine artifact exists, the engine declarations.
//
// Usage: bun scripts/rebuild/53-tracked-host.ts --write [--ghostty-repo <blobless upstream clone>]
//        bun scripts/rebuild/53-tracked-host.ts --check
//
// --write needs no generated tree: each derivation is the diff from the
// pinned upstream blob to the copy, and the blob's bytes come from the
// committed copy and derivation, verified by the pinned blob id; the clone
// is needed only for a blob the repository does not hold, as after a pin
// change. --check renders the project again and checks every copy against
// its pin and every derivation; when the generated tree exists it also
// checks the engine artifact and its 2 headers.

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
import { canonicalJson, type Row } from "../lib/rebuild-data";
import { universeFiles } from "./37-admission-order";
import { writeChecked } from "./lib/checked-write";
import { argValue, REPO_ROOT } from "./lib/host";
import { readBlobs } from "./lib/host-git";
import { applyDiff, gitBlobId, makeDiff } from "./lib/tracked-diff";
import {
	type AdmissionRow,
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
	type InheritedRow,
	linkTarget,
	MODEL_FILE,
	PBXPROJ,
	REF_TREE,
	type SourceRow,
	STEP_COPIES,
} from "./lib/tracked-host";
import { type ProjectModel, renderProject } from "./lib/tracked-project";

function jsonl(root: string, file: string): Row[] {
	return readFileSync(join(root, "rebuild", file), "utf8")
		.split("\n")
		.filter(Boolean)
		.map((l) => JSON.parse(l) as Row);
}

/** A file admitted at another step than the recorded order, with the cause. */
export interface Deviation {
	path: string;
	recorded_order: number;
	admitted_order: number;
	cause: string;
	/** `resolver` (member-level dependency, 55) or `build` (a compiler error, by hand). */
	source: string;
}

export const DEVIATIONS_FILE = "rebuild/tracked/admission-deviations.json";

/** Apply the recorded deviations; each must name a planned file at its recorded order. */
export function applyDeviations(
	plan: HostFile[],
	deviations: Deviation[],
	admission: AdmissionRow[],
): void {
	for (const d of deviations) {
		const f = plan.find((x) => x.path === d.path);
		if (!f)
			throw new Error(
				`${DEVIATIONS_FILE}: ${d.path} is not in the host plan; run 55-tracked-order.ts, then 53-tracked-host.ts --write`,
			);
		if (f.order !== d.recorded_order)
			throw new Error(
				`${DEVIATIONS_FILE}: ${d.path} is recorded at order ${f.order}, not ${d.recorded_order}`,
			);
		const step = admission.find((a) => a.order === d.admitted_order);
		if (!step || !d.cause || d.admitted_order <= d.recorded_order)
			throw new Error(
				`${DEVIATIONS_FILE}: ${d.path} needs a later existing step and a cause`,
			);
		if (deviations.filter((x) => x.path === d.path).length > 1)
			throw new Error(`${DEVIATIONS_FILE}: ${d.path} is listed twice`);
		f.order = d.admitted_order;
		f.step = step.id;
	}
}

export interface Loaded {
	deviations: Deviation[];
	plan: HostFile[];
	retired: string[];
	admission: AdmissionRow[];
	model: ProjectModel;
}

export function loadPlan(
	root: string,
	opts: { deviations: boolean } = { deviations: true },
): Loaded {
	const admission = jsonl(root, "rows/host-admission.jsonl").map((r) => ({
		id: String(r.id),
		order: Number(r.order),
		files: (r.files as string[]) ?? [],
		tests: (r.tests as string[]) ?? [],
		resources: (r.resources as string[]) ?? [],
	}));
	const targets = new Map(
		universeFiles(root, false).map((f) => [f.path, f.targets]),
	);
	const sources = new Map<string, SourceRow>();
	for (const r of jsonl(root, "rows/source-files.jsonl")) {
		if (r.root !== "mirror") continue;
		const path = String(r.path);
		sources.set(path, {
			path,
			origin: String(r.origin),
			mechanisms: (r.mechanisms as string[]) ?? [],
			targets: targets.get(path) ?? [],
			link: String(r.sha256).startsWith("link:"),
		});
	}
	const inherited = new Map<string, InheritedRow>();
	for (const r of jsonl(root, "rows/host-inherited.jsonl")) {
		if (typeof r.path === "string")
			inherited.set(r.path, r as unknown as InheritedRow);
	}
	const record = JSON.parse(
		readFileSync(join(root, "rebuild/host/admission.json"), "utf8"),
	) as {
		retired: string[];
	};
	const plan = hostPlan({
		admission,
		sources,
		inherited,
		retired: record.retired,
		blobAt: (p) => {
			const full = join(root, p);
			return existsSync(full) && !lstatSync(full).isDirectory()
				? gitBlobId(readFileSync(full))
				: null;
		},
	});
	const model = JSON.parse(
		readFileSync(join(root, MODEL_FILE), "utf8"),
	) as ProjectModel;
	const devFile = join(root, DEVIATIONS_FILE);
	const deviations =
		opts.deviations && existsSync(devFile)
			? (
					JSON.parse(readFileSync(devFile, "utf8")) as {
						deviations: Deviation[];
					}
				).deviations
			: [];
	applyDeviations(plan, deviations, admission);
	return { plan, retired: record.retired, admission, model, deviations };
}

export function lastOrder(admission: AdmissionRow[]): number {
	return Math.max(...admission.map((a) => a.order));
}

/** Text outputs `--write` produces and `--check` compares; the engine declarations only when the generated tree exists. */
function renderedOutputs(
	root: string,
	loaded: Loaded,
	tree: string | null,
): [string, string][] {
	const out: [string, string][] = [
		[
			PBXPROJ,
			renderProject(loaded.model, loaded.plan, lastOrder(loaded.admission)),
		],
	];
	if (tree) {
		out.push([ENGINE_FILE, canonicalJson(engineOnDisk(root))]);
		out.push([
			ENGINE_SHARE_FILE,
			canonicalJson(engineOnDisk(root, ENGINE_SHARE)),
		]);
	}
	return out;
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
	const host = f.host as string;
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
				readFileSync(join(root, f.host as string)),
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
	const host = join(root, f.host as string);
	const want = linkTarget(f.link as string, f.host as string);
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
	for (const [path, text] of renderedOutputs(root, loaded, tree))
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
	const decl = JSON.parse(
		readFileSync(join(root, ENGINE_SHARE_FILE), "utf8"),
	) as EngineDecl;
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
		Object.entries(STEP_COPIES).map(([gen, s]) => [
			`${REF_TREE}/${gen}`,
			s.source,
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
		retired: loaded.retired,
		tree,
	});
	findings.push(...staleDerivations(root, loaded.plan));
	for (const [path, text] of renderedOutputs(root, loaded, tree)) {
		const p = join(root, path);
		if (!existsSync(p) || readFileSync(p, "utf8") !== text)
			findings.push(`${path}: stale`);
	}
	findings.push(...bundleModelFindings(root, loaded));
	if (tree) {
		for (const file of [ENGINE_FILE, ENGINE_SHARE_FILE])
			findings.push(
				...engineFindings(
					root,
					JSON.parse(readFileSync(join(root, file), "utf8")) as EngineDecl,
				),
			);
	}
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

function main(): void {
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
