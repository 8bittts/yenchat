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
	existsSync,
	lstatSync,
	mkdirSync,
	readdirSync,
	readFileSync,
	rmSync,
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
	DERIVATIONS_DIR,
	derivationPath,
	ENGINE_FILE,
	type EngineDecl,
	engineFindings,
	engineOnDisk,
	type HostFile,
	hostPlan,
	INHERITED_DIR,
	type InheritedRow,
	MODEL_FILE,
	PBXPROJ,
	REF_TREE,
	SCHEME,
	type SourceRow,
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
	for (const [path, text] of renderedOutputs(root, loaded, tree))
		writeChecked(path, text);
	console.log(
		`RAN|tracked-host|write files=${loaded.plan.length} copies=${copies.length} derivations=${patched.length}`,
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
	const decl = JSON.parse(
		readFileSync(join(root, ENGINE_FILE), "utf8"),
	) as EngineDecl;
	if (tree) {
		findings.push(
			...engineFindings(root, decl),
			...settingsFindings(loaded.model, tree),
		);
		for (const a of ALIASES)
			if (!lstatSync(join(tree, a)).isSymbolicLink())
				findings.push(`${a}: no longer a symbolic link`);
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
