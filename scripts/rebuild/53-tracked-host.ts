// Write and check the tracked host (`_docs/16-rebuild.md` → Tracked host):
// the inherited copies under yen-app/inherited/, their derivation diffs, the
// project copies, the rendered project and scheme, and the engine
// declaration.
//
// Usage: bun scripts/rebuild/53-tracked-host.ts --write --ghostty-repo <blobless upstream clone>
//        bun scripts/rebuild/53-tracked-host.ts --check
//
// --write reads the generated tree and the upstream clone at the engine pin.
// --check needs neither: it renders the project again, checks every copy
// against its pin and every derivation, and, when the generated tree exists,
// requires each host file to equal the file the reference pipeline generated
// and the model's reference settings to equal the generated project's.

import {
	copyFileSync,
	existsSync,
	lstatSync,
	mkdirSync,
	readdirSync,
	readFileSync,
	rmSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { dirname, join, relative } from "node:path";
import { canonicalJson, type Row } from "../lib/rebuild-data";
import { universeFiles } from "./37-admission-order";
import { writeChecked } from "./lib/checked-write";
import { requireGeneratedPath } from "./lib/generated-tree";
import { argValue, REPO_ROOT } from "./lib/host";
import { readBlobs } from "./lib/host-git";
import { makeDiff } from "./lib/tracked-diff";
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
	SCHEME,
	type SourceRow,
	STEP_COPIES,
} from "./lib/tracked-host";
import {
	list,
	objectsOf,
	type PDict,
	parsePbxproj,
	str,
} from "./lib/tracked-pbxproj";
import {
	type ProjectModel,
	renderProject,
	renderScheme,
} from "./lib/tracked-project";

/** The two `06-copy.sh` symbolic links; no target compiles them. */
export const ALIASES = new Set([
	"macos/Sources/YEN/YEN.ConfigTypes.swift",
	"macos/Sources/YEN/YENPackageMeta.swift",
]);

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

/** Each alias of the generated tree must be there, as a symbolic link. */
export function aliasFindings(tree: string): string[] {
	const out: string[] = [];
	for (const a of ALIASES) {
		const stat = lstatSync(join(tree, a), { throwIfNoEntry: false });
		if (!stat) out.push(`${a}: missing from the generated tree`);
		else if (!stat.isSymbolicLink())
			out.push(`${a}: no longer a symbolic link`);
	}
	return out;
}

/** Apply the recorded deviations; each must name a planned file at its recorded order. */
export function applyDeviations(
	plan: HostFile[],
	deviations: Deviation[],
	admission: AdmissionRow[],
): void {
	for (const d of deviations) {
		const f = plan.find((x) => x.path === d.path);
		if (!f) throw new Error(`${DEVIATIONS_FILE}: ${d.path} is not admitted`);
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
		isLink: (p) => ALIASES.has(p),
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

/** The reference settings per scope and configuration, read from a project file. */
export function referenceSettings(
	pbxproj: string,
): Record<string, Record<string, PDict>> {
	const p = parsePbxproj(pbxproj);
	const o = objectsOf(p);
	const out: Record<string, Record<string, PDict>> = {};
	const scope = (name: string, listId: string) => {
		out[name] = {};
		for (const id of list(o[listId]?.buildConfigurations)) {
			const c = o[id] as PDict;
			(out[name] as Record<string, PDict>)[str(c.name)] =
				c.buildSettings as PDict;
		}
	};
	const proj = o[str(p.rootObject)] as PDict;
	scope("project", str(proj.buildConfigurationList));
	for (const t of list(proj.targets))
		scope(str(o[t]?.name), str(o[t]?.buildConfigurationList));
	return out;
}

function copiedClass(f: HostFile): boolean {
	return (
		f.cls === "inherited" ||
		f.cls === "inherited-patched" ||
		f.cls === "project-copy"
	);
}

/** Text outputs `--write` produces and `--check` compares. */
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
		out.push([
			SCHEME,
			renderScheme(
				readFileSync(
					join(tree, "macos/YEN.xcodeproj/xcshareddata/xcschemes/YEN.xcscheme"),
					"utf8",
				),
			),
		]);
		out.push([ENGINE_FILE, canonicalJson(engineOnDisk(root))]);
		out.push([
			ENGINE_SHARE_FILE,
			canonicalJson(engineOnDisk(root, ENGINE_SHARE)),
		]);
	}
	return out;
}

function write(root: string, upstream: string): void {
	const tree = join(root, REF_TREE);
	if (
		!requireGeneratedPath(
			tree,
			"53-tracked-host --write",
			"rebuild the generated tree with /update-yen",
		)
	)
		throw new Error("--write copies from the generated tree, which is absent");
	const loaded = loadPlan(root);
	const copies = loaded.plan.filter(copiedClass);
	const inheritedDir = join(root, INHERITED_DIR);
	if (existsSync(inheritedDir) && !lstatSync(inheritedDir).isSymbolicLink())
		rmSync(inheritedDir, { recursive: true });
	const derivDir = join(root, DERIVATIONS_DIR);
	if (existsSync(derivDir) && !lstatSync(derivDir).isSymbolicLink())
		rmSync(derivDir, { recursive: true });
	const patched = copies.filter((f) => f.cls === "inherited-patched");
	const blobs = readBlobs(
		upstream,
		patched.map((f) => f.upstreamBlob as string),
	);
	for (const f of copies) {
		const data = readFileSync(join(tree, f.path));
		mkdirSync(dirname(join(root, f.host as string)), { recursive: true });
		writeFileSync(join(root, f.host as string), data);
		if (f.cls !== "inherited-patched") continue;
		const diff = makeDiff(
			blobs.get(f.upstreamBlob as string) as Buffer,
			data,
			f.upstreamPath as string,
			f.path,
		);
		if (!diff)
			throw new Error(
				`${f.path}: labeled patched but equal to its upstream blob`,
			);
		// Upstream text, not generated data: the privacy check would flag an
		// English word such as a key name, and the blob check proves the bytes.
		mkdirSync(dirname(join(root, derivationPath(f.path))), { recursive: true });
		writeFileSync(join(root, derivationPath(f.path)), diff);
	}
	const links = loaded.plan.filter((f) => f.link);
	for (const f of links) {
		const at = join(root, f.link as string);
		mkdirSync(dirname(at), { recursive: true });
		if (f.regular) copyFileSync(join(root, f.host as string), at);
		else symlinkSync(linkTarget(f.link as string, f.host as string), at);
	}
	for (const [path, text] of renderedOutputs(root, loaded, tree))
		writeChecked(path, text);
	console.log(
		`RAN|tracked-host|write files=${loaded.plan.length} copies=${copies.length} derivations=${patched.length} links=${links.length}`,
	);
}

function settingsFindings(model: ProjectModel, tree: string): string[] {
	const ref = referenceSettings(
		readFileSync(join(tree, "macos/YEN.xcodeproj/project.pbxproj"), "utf8"),
	);
	return canonicalJson(ref) === canonicalJson(model.settings)
		? []
		: [
				`${MODEL_FILE}: reference settings differ from the generated project; record the change`,
			];
}

/** The Resources phases of a project, per target name: build file, file reference, name and type. */
export function resourcePhases(pbxproj: string): Map<string, string[]> {
	const p = parsePbxproj(pbxproj);
	const o = objectsOf(p);
	const out = new Map<string, string[]>();
	const proj = o[str(p.rootObject)] as PDict;
	for (const t of list(proj.targets)) {
		const target = o[t] as PDict;
		const entries: string[] = [];
		for (const ph of list(target.buildPhases)) {
			if (str(o[ph]?.isa) !== "PBXResourcesBuildPhase") continue;
			for (const bf of list(o[ph]?.files)) {
				const ref = str(o[bf]?.fileRef);
				const f = o[ref] as PDict;
				const name = str(f?.name) || str(f?.path).split("/").pop() || "";
				entries.push(`${bf} ${ref} ${name} ${str(f?.lastKnownFileType)}`);
			}
		}
		out.set(str(target.name), entries);
	}
	return out;
}

/** Host Resources phases that differ from the reference's in entries, objects, names or types. */
export function resourcePhaseFindings(
	model: ProjectModel,
	referencePbxproj: string,
): string[] {
	const ref = resourcePhases(referencePbxproj);
	const out: string[] = [];
	for (const [target, entries] of ref) {
		const host = model.bundle.resources
			.filter((r) => r.target === target)
			.map((r) => `${r.build_file} ${r.file_ref} ${r.name} ${r.type}`);
		if (canonicalJson(host) !== canonicalJson(entries))
			out.push(
				`${MODEL_FILE}: the ${target} Resources phase differs from the reference (${host.length} host, ${entries.length} reference entries)`,
			);
	}
	for (const r of model.bundle.resources)
		if (!ref.has(r.target))
			out.push(
				`${MODEL_FILE}: resource ${r.name} names target ${r.target}, which the reference lacks`,
			);
	return out;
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

function staleDerivations(root: string, plan: HostFile[]): string[] {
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
		findings.push(
			...settingsFindings(loaded.model, tree),
			...resourcePhaseFindings(
				loaded.model,
				readFileSync(join(tree, "macos/YEN.xcodeproj/project.pbxproj"), "utf8"),
			),
		);
		findings.push(...aliasFindings(tree));
	}
	return { findings, loaded };
}

function check(root: string): void {
	const treePath = join(root, REF_TREE);
	const tree = requireGeneratedPath(
		treePath,
		"53-tracked-host --check against the generated tree",
		"rebuild the generated tree with /update-yen",
	)
		? treePath
		: null;
	const { findings, loaded } = checkFindings(root, tree);
	for (const f of findings) console.log(`FAIL|tracked-host|${f}`);
	const counts = new Map<string, number>();
	for (const f of loaded.plan) counts.set(f.cls, (counts.get(f.cls) ?? 0) + 1);
	const byClass = [...counts]
		.sort()
		.map(([k, v]) => `${k}=${v}`)
		.join(" ");
	console.log(
		`${findings.length === 0 ? "RAN" : "FAIL"}|tracked-host|check files=${loaded.plan.length} ${byClass} tree=${tree ? "compared" : "absent"} findings=${findings.length}`,
	);
	if (findings.length > 0) process.exit(1);
}

function main(): void {
	if (process.argv.includes("--write")) {
		const upstream = argValue("--ghostty-repo");
		if (!upstream)
			throw new Error("--write needs --ghostty-repo <blobless upstream clone>");
		write(REPO_ROOT, upstream);
		return;
	}
	if (process.argv.includes("--check")) {
		check(REPO_ROOT);
		return;
	}
	throw new Error(
		"usage: 53-tracked-host.ts --write --ghostty-repo <clone> | --check",
	);
}

if (import.meta.main) main();
