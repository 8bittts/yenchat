// The tracked host (`_docs/16-rebuild.md` → Tracked host): which host path
// each admitted file has, and the checks that keep each copy, derivation and
// link true to its pin. The tracked files are the source; only the engine
// headers, which the engine build writes, are compared with the generated
// tree. Every function takes the repository root, so the tests run the same
// checks on a small synthetic repository.

import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
	existsSync,
	lstatSync,
	readdirSync,
	readFileSync,
	readlinkSync,
	statSync,
} from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { applyDiff, gitBlobId } from "./tracked-diff";

export const HOST_DIR = "yen-app";
export const PROJECT_DIR = `${HOST_DIR}/YEN.xcodeproj`;
export const PBXPROJ = `${PROJECT_DIR}/project.pbxproj`;
export const SCHEME = `${PROJECT_DIR}/xcshareddata/xcschemes/YEN.xcscheme`;
export const INHERITED_DIR = `${HOST_DIR}/inherited`;
export const ENGINE_FILE = `${HOST_DIR}/engine.json`;
export const MODEL_FILE = "rebuild/tracked/project-model.json";
export const DERIVATIONS_DIR = `${HOST_DIR}/derivations`;
export const REF_TREE = "yen-terminal/ghostty";
export const OVERLAYS = "yen-terminal/overlays";
export const ENGINE_ARTIFACT = `${REF_TREE}/macos/YENKit.xcframework`;
export const ENGINE_HEADERS = `${ENGINE_ARTIFACT}/macos-arm64/Headers`;
/** The engine build's install folder, which the bundle copies resources from. */
export const ENGINE_SHARE = `${REF_TREE}/zig-out/share`;
export const ENGINE_SHARE_FILE = `${HOST_DIR}/engine-share.json`;

export type FileClass =
	| "overlay"
	| "inherited"
	| "inherited-patched"
	| "project-copy"
	| "host-project"
	| "engine-header"
	| "step-copy";

/** One admitted file of `host-admission` and where the host keeps it. */
export interface HostFile {
	/** Path in the generated tree, as the admission rows name it. */
	path: string;
	cls: FileClass;
	/** Repository-relative host path, or null when the host carries no file. */
	host: string | null;
	targets: string[];
	order: number;
	step: string;
	/** `host-inherited` fields for an inherited copy. */
	upstreamBlob: string | null;
	upstreamPath: string | null;
	/** Recorded text of the 1.313 pipeline steps; no check resolves it against a file. */
	via: string[];
	/**
	 * A relative symbolic link inside a composed folder that names `host`,
	 * or null. Set only for an overlay or step-copy file of a folder `actool`
	 * compiles as one unit.
	 */
	link: string | null;
	/**
	 * True when the composed entry at `link` must be a regular file equal to
	 * `host` instead of a link: Icon Composer's export, which actool runs for
	 * the app icon, refuses an `.icon` entry that is not a regular file.
	 */
	regular: boolean;
}

/** Project files inside the project bundle that the host copies byte for byte. */
const PROJECT_COPIES: Record<string, string> = {
	"macos/YEN.xcodeproj/project.xcworkspace/contents.xcworkspacedata": `${PROJECT_DIR}/project.xcworkspace/contents.xcworkspacedata`,
	"macos/YEN.xcodeproj/project.xcworkspace/xcshareddata/swiftpm/Package.resolved": `${PROJECT_DIR}/project.xcworkspace/xcshareddata/swiftpm/Package.resolved`,
	"macos/YEN.xcodeproj/project.xcworkspace/xcshareddata/IDEWorkspaceChecks.plist": `${PROJECT_DIR}/project.xcworkspace/xcshareddata/IDEWorkspaceChecks.plist`,
};

/** Project files the host writes itself from its model. */
const HOST_PROJECT: Record<string, string> = {
	"macos/YEN.xcodeproj/project.pbxproj": PBXPROJ,
	"macos/YEN.xcodeproj/xcshareddata/xcschemes/YEN.xcscheme": SCHEME,
};

/**
 * Generated-tree files that a reference overlay step copies from one tracked
 * file. The host reads that file, so nothing is copied into yen-app/.
 */
export const STEP_COPIES: Record<string, { source: string; step: string }> = {
	"images/YEN.icon/Assets/YEN.png": {
		source: "yen-terminal/customizations/icons/YEN.png",
		step: "scripts/lib/overlay-phases/04-icons.sh:23",
	},
	"images/YEN.icon/icon.json": {
		source: "yen-terminal/customizations/icons/icon.json",
		step: "scripts/lib/overlay-phases/04-icons.sh:17",
	},
	"macos/Assets.xcassets/AppIconImage.imageset/macOS-AppIcon-1024px.png": {
		source: "yen-terminal/customizations/icons/icon_1024.png",
		step: "scripts/lib/overlay-phases/04-icons.sh:41",
	},
	"macos/Assets.xcassets/AppIconImage.imageset/macOS-AppIcon-256px-128pt@2x.png":
		{
			source: "yen-terminal/customizations/icons/icon_256.png",
			step: "scripts/lib/overlay-phases/04-icons.sh:39",
		},
	"macos/Assets.xcassets/AppIconImage.imageset/macOS-AppIcon-512px.png": {
		source: "yen-terminal/customizations/icons/icon_512.png",
		step: "scripts/lib/overlay-phases/04-icons.sh:40",
	},
	"macos/Yen.icns": {
		source: "yen-terminal/customizations/icons/Yen.icns",
		step: "scripts/lib/overlay-phases/04-icons.sh:33",
	},
	// The overlay copy writes it; the source inventory records the branding
	// steps because the overlay equals the branded upstream dictionary.
	"macos/YEN.sdef": {
		source: "yen-terminal/overlays/macos/YEN.sdef",
		step: "scripts/lib/overlay-phases/06-copy.sh:18",
	},
};

/**
 * Folders `actool` compiles as one unit. The host keeps each under
 * yen-app/inherited/ with the inherited copies, and a link in place of each
 * file whose authority is an overlay or a customization.
 */
export const COMPOSED = ["images/YEN.icon/", "macos/Assets.xcassets/"];

/** Composed folders whose entries must be regular files (`HostFile.regular`). */
export const REGULAR_ONLY = ["images/YEN.icon/"];

export interface AdmissionRow {
	id: string;
	order: number;
	files: string[];
	tests: string[];
	resources: string[];
}

export interface SourceRow {
	path: string;
	origin: string;
	mechanisms: string[];
	targets: string[];
	/** A symbolic link of the generated tree, which the host never holds. */
	link: boolean;
}

export interface InheritedRow {
	path: string;
	use: string;
	upstream_blob: string;
	upstream_path: string;
	via: string[];
}

export interface PlanInputs {
	admission: AdmissionRow[];
	sources: Map<string, SourceRow>;
	inherited: Map<string, InheritedRow>;
	retired: string[];
	/** The git blob id of a repository file, or null when the file is absent. */
	blobAt: (path: string) => string | null;
}

/**
 * The class and host path of one admitted file, or null when the host does
 * not hold it: a link of the generated tree, or an overlay or inherited copy
 * that a removal deleted. An inherited copy is patched exactly when its bytes
 * differ from the pinned upstream blob.
 */
function classify(
	path: string,
	src: SourceRow,
	inputs: PlanInputs,
): { cls: FileClass; host: string | null } | null {
	const step = STEP_COPIES[path];
	if (step) return { cls: "step-copy", host: step.source };
	const overlay = src.mechanisms.find((m) => m.startsWith("overlay:"));
	if (overlay) {
		const host = `${OVERLAYS}/${overlay.slice(8)}`;
		return inputs.blobAt(host) === null ? null : { cls: "overlay", host };
	}
	if (path.startsWith("include/"))
		return { cls: "engine-header", host: `${ENGINE_HEADERS}/${path.slice(8)}` };
	if (src.link) return null;
	const copy = PROJECT_COPIES[path];
	if (copy) return { cls: "project-copy", host: copy };
	const own = HOST_PROJECT[path];
	if (own) return { cls: "host-project", host: own };
	const row = inputs.inherited.get(path);
	if (!row) throw new Error(`${path}: no host-inherited row and no overlay`);
	const host = `${INHERITED_DIR}/${path}`;
	const blob = inputs.blobAt(host);
	if (blob === null) return null;
	return {
		cls: blob === row.upstream_blob ? "inherited" : "inherited-patched",
		host,
	};
}

function hostFile(
	inputs: PlanInputs,
	path: string,
	step: AdmissionRow,
): HostFile | null {
	const src = inputs.sources.get(path);
	if (!src) throw new Error(`${path}: no source-files row`);
	const held = classify(path, src, inputs);
	if (!held) return null;
	const { cls, host } = held;
	const inh =
		cls === "inherited" || cls === "inherited-patched"
			? inputs.inherited.get(path)
			: undefined;
	return {
		path,
		cls,
		host,
		targets: src.targets,
		order: step.order,
		step: step.id,
		upstreamBlob: inh?.upstream_blob ?? null,
		upstreamPath: inh?.upstream_path ?? null,
		via: inh?.via ?? [],
		link:
			(cls === "overlay" || cls === "step-copy") &&
			COMPOSED.some((c) => path.startsWith(c))
				? `${INHERITED_DIR}/${path}`
				: null,
		regular: REGULAR_ONLY.some((c) => path.startsWith(c)),
	};
}

/** Every admitted file the host holds, with its class, host path, targets and admission step. */
export function hostPlan(inputs: PlanInputs): HostFile[] {
	const out: HostFile[] = [];
	for (const step of inputs.admission) {
		for (const path of [...step.files, ...step.tests, ...step.resources]) {
			const f = hostFile(inputs, path, step);
			if (f) out.push(f);
		}
	}
	return out.sort((a, b) => a.path.localeCompare(b.path));
}

// ---------------------------------------------------------------------------
// Synchronized groups

export interface SyncGroup {
	key: string;
	/** Folder relative to the repository root. */
	folder: string;
	/** Generated-tree prefix the folder stands for. */
	prefix: string;
	owner: string;
	name: string;
}

export const GROUPS: SyncGroup[] = [
	{
		key: "overlay-sources",
		folder: `${OVERLAYS}/macos/Sources`,
		prefix: "macos/Sources/",
		owner: "YEN",
		name: "Sources",
	},
	{
		key: "inherited-sources",
		folder: `${INHERITED_DIR}/macos/Sources`,
		prefix: "macos/Sources/",
		owner: "YEN",
		name: "Inherited Sources",
	},
	{
		key: "overlay-tests",
		folder: `${OVERLAYS}/macos/Tests`,
		prefix: "macos/Tests/",
		owner: "YENTests",
		name: "Tests",
	},
	{
		key: "inherited-tests",
		folder: `${INHERITED_DIR}/macos/Tests`,
		prefix: "macos/Tests/",
		owner: "YENTests",
		name: "Inherited Tests",
	},
	{
		key: "inherited-uitests",
		folder: `${INHERITED_DIR}/macos/YENUITests`,
		prefix: "macos/YENUITests/",
		owner: "YENUITests",
		name: "YENUITests",
	},
];

export interface Member {
	group: SyncGroup;
	rel: string;
	file: HostFile;
}

/** The plan's files that a synchronized group holds, with their group-relative path. */
export function members(plan: HostFile[]): Member[] {
	const out: Member[] = [];
	for (const file of plan) {
		if (!file.host) continue;
		const group = groupOf(file.host);
		if (group)
			out.push({ group, rel: file.host.slice(group.folder.length + 1), file });
	}
	return out;
}

export interface ExceptionSet {
	group: string;
	target: string;
	/** Owner target: files excluded. Other target: files included. */
	paths: string[];
}

/** The membership exceptions for the files admitted up to `through`. */
export function exceptionSets(
	plan: HostFile[],
	through: number,
): ExceptionSet[] {
	const sets = new Map<string, ExceptionSet>();
	const add = (group: string, target: string, rel: string) => {
		const key = `${group}|${target}`;
		const set = sets.get(key) ?? { group, target, paths: [] };
		set.paths.push(rel);
		sets.set(key, set);
	};
	for (const { group, rel, file } of members(plan)) {
		const admitted = file.order <= through;
		if (!admitted || !file.targets.includes(group.owner))
			add(group.key, group.owner, rel);
		for (const t of file.targets) {
			if (t !== group.owner && admitted) add(group.key, t, rel);
		}
	}
	return [...sets.values()]
		.map((s) => ({ ...s, paths: s.paths.sort() }))
		.sort((a, b) =>
			`${a.group}|${a.target}`.localeCompare(`${b.group}|${b.target}`),
		);
}

/**
 * Git's tracked files under the synchronized roots. Xcode compiles every
 * Swift file it finds there, with or without a plan row, so this list and
 * not the plan is the authority for what a target compiles.
 */
export function trackedSources(root: string): string[] {
	const listed = spawnSync(
		"git",
		["ls-files", "-z", "--", ...GROUPS.map((g) => g.folder)],
		{ cwd: root, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 },
	);
	if (listed.status !== 0)
		throw new Error(`git ls-files: ${listed.stderr?.trim()}`);
	const files = listed.stdout.split("\0").filter(Boolean);
	for (const g of GROUPS)
		if (!files.some((p) => p.startsWith(`${g.folder}/`)))
			throw new Error(
				`${g.folder}: the synchronized root holds no tracked file`,
			);
	return files;
}

/** The synchronized root that holds a repository path, if any. */
export function groupOf(path: string): SyncGroup | undefined {
	return GROUPS.find((g) => path.startsWith(`${g.folder}/`));
}

/**
 * The Swift files each target compiles, as repository paths: each tracked
 * file under a synchronized root goes to the root's target, less the
 * membership exceptions the project carries at the step `through`.
 */
export function expectedSwift(
	tracked: string[],
	plan: HostFile[],
	through: number,
): Map<string, string[]> {
	const excepted = new Set(
		exceptionSets(plan, through).flatMap((s) =>
			s.paths.map((p) => `${s.group}|${s.target}|${p}`),
		),
	);
	const targets = [...new Set(GROUPS.map((g) => g.owner))];
	const out = new Map<string, string[]>(targets.map((t) => [t, []]));
	for (const path of tracked) {
		const group = groupOf(path);
		if (!group || !path.endsWith(".swift")) continue;
		const rel = path.slice(group.folder.length + 1);
		for (const t of targets)
			if ((t === group.owner) !== excepted.has(`${group.key}|${t}|${rel}`))
				out.get(t)?.push(path);
	}
	for (const t of catalogTargets(plan, through))
		out.set(t, [...(out.get(t) ?? []), ASSET_SYMBOLS]);
	for (const list of out.values()) list.sort();
	return out;
}

/** The Swift source Xcode generates from an admitted asset catalog, as `derivedName` names it. */
export const ASSET_SYMBOLS = "derived:GeneratedAssetSymbols.swift";

/** Targets with an admitted asset-catalog file, for which Xcode generates the asset symbols. */
function catalogTargets(plan: HostFile[], through: number): Set<string> {
	const out = new Set<string>();
	for (const f of plan)
		if (f.order <= through && f.path.startsWith("macos/Assets.xcassets/"))
			for (const t of f.targets) out.add(t);
	return out;
}

// ---------------------------------------------------------------------------
// Engine artifact

export interface EngineFile {
	path: string;
	size: number;
	sha256: string;
}

export interface EngineDecl {
	artifact: string;
	files: EngineFile[];
}

function listFiles(dir: string): string[] {
	const out: string[] = [];
	for (const name of readdirSync(dir).sort()) {
		const p = join(dir, name);
		if (lstatSync(p).isDirectory()) out.push(...listFiles(p));
		else out.push(p);
	}
	return out;
}

export function sha256File(path: string): string {
	return createHash("sha256").update(readFileSync(path)).digest("hex");
}

/** The engine artifact as it is on disk. */
export function engineOnDisk(
	root: string,
	artifact = ENGINE_ARTIFACT,
): EngineDecl {
	const dir = join(root, artifact);
	if (!existsSync(dir)) throw new Error(`engine artifact missing: ${artifact}`);
	return {
		artifact,
		files: listFiles(dir).map((p) => ({
			path: relative(dir, p),
			size: statSync(p).size,
			sha256: sha256File(p),
		})),
	};
}

/** Findings when the artifact on disk differs from its declaration; fails closed. */
export function engineFindings(root: string, decl: EngineDecl): string[] {
	if (decl.files.length === 0) return ["engine: the declaration lists no file"];
	const dir = join(root, decl.artifact);
	if (!existsSync(dir)) return [`engine: artifact missing: ${decl.artifact}`];
	const disk = engineOnDisk(root, decl.artifact);
	const want = new Map(decl.files.map((f) => [f.path, f]));
	const have = new Map(disk.files.map((f) => [f.path, f]));
	const out: string[] = [];
	for (const [path, f] of want) {
		const h = have.get(path);
		if (!h) out.push(`engine: missing file ${path}`);
		else if (h.sha256 !== f.sha256 || h.size !== f.size)
			out.push(`engine: digest differs for ${path}`);
	}
	for (const path of have.keys())
		if (!want.has(path)) out.push(`engine: undeclared file ${path}`);
	return out;
}

// ---------------------------------------------------------------------------
// Copies, derivations and the engine headers

export interface AgreementOptions {
	root: string;
	plan: HostFile[];
	retired: string[];
	/** Generated tree for the engine-header comparison; null skips it only. */
	tree: string | null;
}

function same(a: string, b: string): boolean {
	return readFileSync(a).equals(readFileSync(b));
}

function derivationPath(path: string): string {
	return `${DERIVATIONS_DIR}/${path}.diff`;
}

export { derivationPath };

function copyFindings(root: string, f: HostFile): string[] {
	const host = join(root, f.host as string);
	if (!existsSync(host)) return [`${f.path}: host copy missing at ${f.host}`];
	const data = readFileSync(host);
	if (f.cls === "inherited") {
		return gitBlobId(data) === f.upstreamBlob
			? []
			: [`${f.path}: copy differs from its pinned upstream blob`];
	}
	const diffFile = join(root, derivationPath(f.path));
	if (!existsSync(diffFile))
		return [`${f.path}: derivation missing at ${derivationPath(f.path)}`];
	try {
		const upstream = applyDiff(
			data.toString("utf8"),
			readFileSync(diffFile, "utf8"),
			true,
		);
		if (gitBlobId(Buffer.from(upstream, "utf8")) !== f.upstreamBlob)
			return [
				`${f.path}: derivation does not reverse to the pinned upstream blob`,
			];
	} catch (e) {
		return [`${f.path}: derivation no longer applies: ${(e as Error).message}`];
	}
	return [];
}

/** The engine artifact's headers are built from the generated tree's `include/`, so the two must agree. */
function headerFindings(opts: AgreementOptions, f: HostFile): string[] {
	if (!opts.tree || !f.host || f.cls !== "engine-header") return [];
	const gen = join(opts.tree, f.path);
	const host = join(opts.root, f.host);
	if (!existsSync(gen)) return [`${f.path}: absent from the generated tree`];
	if (!existsSync(host))
		return [`${f.path}: absent at its host path ${f.host}`];
	return same(gen, host)
		? []
		: [
				`${f.path}: ${f.host} differs from the file the reference pipeline generated`,
			];
}

/** The relative target a composed-folder link must hold. */
export function linkTarget(link: string, host: string): string {
	return relative(dirname(link), host);
}

/** A composed entry that is missing, of the wrong kind, or names or holds another file. */
function linkFindings(root: string, f: HostFile): string[] {
	const link = f.link as string;
	const full = join(root, link);
	const host = f.host as string;
	if (!existsSync(full) && !isLink(full))
		return [`${f.path}: composed entry missing at ${link}`];
	if (f.regular) {
		if (isLink(full))
			return [`${f.path}: ${link} is a link, not a copy of ${host}`];
		return existsSync(join(root, host)) &&
			sha256File(full) === sha256File(join(root, host))
			? []
			: [`${f.path}: ${link} differs from ${host}`];
	}
	if (!isLink(full))
		return [`${f.path}: ${link} is a copy, not a link to ${host}`];
	const want = linkTarget(link, host);
	const have = readlinkSync(full);
	if (have !== want || resolve(dirname(full), have) !== join(root, host))
		return [`${f.path}: ${link} names ${have}, not ${want}`];
	return [];
}

function isLink(full: string): boolean {
	try {
		return lstatSync(full).isSymbolicLink();
	} catch {
		return false;
	}
}

/** A generated path admitted more than once. */
function duplicateFindings(plan: HostFile[]): string[] {
	const byPath = new Map<string, number>();
	for (const f of plan) byPath.set(f.path, (byPath.get(f.path) ?? 0) + 1);
	return [...byPath]
		.filter(([, n]) => n > 1)
		.map(([path, n]) => `${path}: admitted ${n} times`);
}

/** A generated path with two host paths, or a host file with no plan entry. */
function pathFindings(opts: AgreementOptions): string[] {
	const out = duplicateFindings(opts.plan);
	const dir = join(opts.root, INHERITED_DIR);
	if (!existsSync(dir)) return out;
	const hosts = new Set(opts.plan.map((f) => f.host).filter(Boolean));
	const links = new Set(opts.plan.map((f) => f.link).filter(Boolean));
	const overlayPaths = new Set(
		opts.plan.filter((f) => f.cls === "overlay").map((f) => f.path),
	);
	for (const p of listFiles(dir)) {
		const host = relative(opts.root, p);
		const gen = host.slice(INHERITED_DIR.length + 1);
		if (links.has(host)) continue;
		if (overlayPaths.has(gen))
			out.push(
				`${gen}: YEN-owned file present at two paths (${host} and its overlay)`,
			);
		else if (!hosts.has(host))
			out.push(`${host}: file in the inherited folder with no admission row`);
	}
	return out;
}

function retiredFindings(opts: AgreementOptions): string[] {
	const out: string[] = [];
	const planned = new Set(opts.plan.map((f) => f.path));
	for (const path of opts.retired) {
		if (planned.has(path)) out.push(`${path}: retired file admitted`);
		if (existsSync(join(opts.root, INHERITED_DIR, path)))
			out.push(`${path}: retired file present in the host`);
	}
	return out;
}

const TRACKED_SOURCE = new Set<FileClass>([
	"step-copy",
	"project-copy",
	"host-project",
]);

/** Every copy, derivation, link and engine header that is not true to its pin. */
export function agreementFindings(opts: AgreementOptions): string[] {
	const out = [...pathFindings(opts), ...retiredFindings(opts)];
	for (const f of opts.plan) {
		if (f.cls === "inherited" || f.cls === "inherited-patched")
			out.push(...copyFindings(opts.root, f));
		if (
			TRACKED_SOURCE.has(f.cls) &&
			!existsSync(join(opts.root, f.host as string))
		)
			out.push(`${f.path}: tracked source missing at ${f.host}`);
		if (f.link) out.push(...linkFindings(opts.root, f));
		out.push(...headerFindings(opts, f));
	}
	return out;
}
