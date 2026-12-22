// The tracked host (`_docs/16-rebuild.md` → Tracked host): what the host
// holds for each listed upstream file, and the checks that keep each copy,
// derivation and link true to its pin. The tracked files are the source; only the engine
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
import { IN_ENGINE, MANIFEST_TSV, type ManifestEntry } from "./host-inherited";
import { applyDiff, gitBlobId } from "./tracked-diff";

export const HOST_DIR = "yen-app";
export const PROJECT_DIR = `${HOST_DIR}/YEN.xcodeproj`;
export const PBXPROJ = `${PROJECT_DIR}/project.pbxproj`;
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
	| "inherited"
	| "inherited-patched"
	| "tracked"
	| "engine-header";

/** One file of the host that its check compares with a pin, a source or the engine. */
export interface HostFile {
	/** Path in the app's own folder layout, which names its derivation. */
	path: string;
	cls: FileClass;
	/** Repository-relative host path. */
	host: string;
	/** The pinned upstream file of an inherited copy. */
	upstreamBlob: string | null;
	upstreamPath: string | null;
	/**
	 * A relative symbolic link inside a composed folder that names `host`,
	 * or null. Set only for a file whose authority is an overlay or a
	 * customization, in a folder `actool` compiles as one unit.
	 */
	link: string | null;
	/**
	 * True when the composed entry at `link` must be a regular file equal to
	 * `host` instead of a link: Icon Composer's export, which actool runs for
	 * the app icon, refuses an `.icon` entry that is not a regular file.
	 */
	regular: boolean;
}

/** The app icon and its image set, whose authorities are YEN's icon files. */
const ICONS = "yen-terminal/customizations/icons";
const ICON_IMAGE = "macos/Assets.xcassets/AppIconImage.imageset/macOS-AppIcon-";
const COMPOSED_ICONS: Record<string, string> = {
	"images/YEN.icon/Assets/YEN.png": `${ICONS}/YEN.png`,
	"images/YEN.icon/icon.json": `${ICONS}/icon.json`,
	[`${ICON_IMAGE}1024px.png`]: `${ICONS}/icon_1024.png`,
	[`${ICON_IMAGE}256px-128pt@2x.png`]: `${ICONS}/icon_256.png`,
	[`${ICON_IMAGE}512px.png`]: `${ICONS}/icon_512.png`,
};

/** Files the bundle script reads at a generated-tree path, by that path. */
export const VIEW_SOURCES: Record<string, string> = {
	"macos/Yen.icns": `${ICONS}/Yen.icns`,
};

/**
 * Folders `actool` compiles as one unit. The host keeps each under
 * yen-app/inherited/ with the inherited copies, and a link in place of each
 * file whose authority is an overlay or a customization.
 */
export const COMPOSED = ["images/YEN.icon/", "macos/Assets.xcassets/"];

/** Composed folders whose entries must be regular files (`HostFile.regular`). */
export const REGULAR_ONLY = ["images/YEN.icon/"];

/** The class and layout path of a listed host file, or null for one the engine build uses. */
function classify(
	root: string,
	e: ManifestEntry,
): { cls: FileClass; path: string } | null {
	if (e.host === IN_ENGINE) return null;
	if (e.host.startsWith(`${ENGINE_HEADERS}/`))
		return {
			cls: "engine-header",
			path: `include/${e.host.slice(ENGINE_HEADERS.length + 1)}`,
		};
	if (!e.host.startsWith(`${INHERITED_DIR}/`))
		return { cls: "tracked", path: e.host };
	const full = join(root, e.host);
	const pinned = !existsSync(full) || gitBlobId(readFileSync(full)) === e.blob;
	return {
		cls: pinned ? "inherited" : "inherited-patched",
		path: e.host.slice(INHERITED_DIR.length + 1),
	};
}

/** The composed entries whose authority is outside yen-app/: YEN's icons and the overlay catalog files. */
function composedFiles(root: string): HostFile[] {
	const sources = new Map(Object.entries(COMPOSED_ICONS));
	for (const folder of COMPOSED) {
		const dir = join(root, OVERLAYS, folder);
		if (!existsSync(dir)) continue;
		for (const p of listFiles(dir)) {
			const host = relative(root, p);
			sources.set(host.slice(OVERLAYS.length + 1), host);
		}
	}
	return [...sources].map(([path, host]) => ({
		path,
		cls: "tracked",
		host,
		upstreamBlob: null,
		upstreamPath: null,
		link: `${INHERITED_DIR}/${path}`,
		regular: REGULAR_ONLY.some((c) => path.startsWith(c)),
	}));
}

/**
 * Every host file with a pin or a source to agree with: the listed upstream
 * files and the composed entries. An inherited copy is patched exactly when
 * its bytes differ from the pinned upstream blob.
 */
export function hostPlan(
	root: string,
	entries: ManifestEntry[],
	composed: HostFile[] = composedFiles(root),
): HostFile[] {
	const linked = new Set(composed.map((f) => f.host));
	const out = [...composed];
	for (const e of entries) {
		const held = classify(root, e);
		if (!held || linked.has(e.host)) continue;
		const copy = held.cls.startsWith("inherited");
		out.push({
			...held,
			host: e.host,
			upstreamBlob: copy ? e.blob : null,
			upstreamPath: copy ? e.path : null,
			link: null,
			regular: false,
		});
	}
	return out.sort((a, b) => a.path.localeCompare(b.path));
}

// ---------------------------------------------------------------------------
// Synchronized groups

export interface SyncGroup {
	key: string;
	/** Folder relative to the repository root. */
	folder: string;
	owner: string;
	name: string;
}

export const GROUPS: SyncGroup[] = [
	{
		key: "overlay-sources",
		folder: `${OVERLAYS}/macos/Sources`,
		owner: "YEN",
		name: "Sources",
	},
	{
		key: "inherited-sources",
		folder: `${INHERITED_DIR}/macos/Sources`,
		owner: "YEN",
		name: "Inherited Sources",
	},
	{
		key: "overlay-tests",
		folder: `${OVERLAYS}/macos/Tests`,
		owner: "YENTests",
		name: "Tests",
	},
	{
		key: "inherited-tests",
		folder: `${INHERITED_DIR}/macos/Tests`,
		owner: "YENTests",
		name: "Inherited Tests",
	},
	{
		key: "inherited-uitests",
		folder: `${INHERITED_DIR}/macos/YENUITests`,
		owner: "YENUITests",
		name: "YENUITests",
	},
];

/**
 * Git's tracked files under the synchronized roots. Xcode compiles every
 * Swift file it finds there, so this list is the authority for what a target
 * compiles.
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

/** The Swift source Xcode generates from an asset catalog, as `derivedName` names it. */
export const ASSET_SYMBOLS = "derived:GeneratedAssetSymbols.swift";

/**
 * The Swift files each target compiles, as repository paths: each tracked
 * file under a synchronized root goes to the root's target. A target with an
 * asset catalog also compiles the symbols Xcode generates from it.
 */
export function expectedSwift(
	tracked: string[],
	catalogTargets: string[],
): Map<string, string[]> {
	const out = new Map<string, string[]>(GROUPS.map((g) => [g.owner, []]));
	for (const path of tracked)
		if (path.endsWith(".swift"))
			out.get(groupOf(path)?.owner ?? "")?.push(path);
	for (const t of catalogTargets) out.get(t)?.push(ASSET_SYMBOLS);
	for (const list of out.values()) list.sort();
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
	const host = join(root, f.host);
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
	if (!opts.tree || f.cls !== "engine-header") return [];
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
	const host = f.host;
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

/** A host file that two lines name. */
function duplicateFindings(plan: HostFile[]): string[] {
	const byHost = new Map<string, number>();
	for (const f of plan) byHost.set(f.host, (byHost.get(f.host) ?? 0) + 1);
	return [...byHost]
		.filter(([, n]) => n > 1)
		.map(([host, n]) => `${host}: listed ${n} times`);
}

/** A copy that is also an overlay, or that no line lists. */
function pathFindings(opts: AgreementOptions): string[] {
	const out = duplicateFindings(opts.plan);
	const dir = join(opts.root, INHERITED_DIR);
	if (!existsSync(dir)) return out;
	const hosts = new Set(opts.plan.map((f) => f.host));
	const links = new Set(opts.plan.map((f) => f.link).filter(Boolean));
	for (const p of listFiles(dir)) {
		const host = relative(opts.root, p);
		if (links.has(host)) continue;
		const path = host.slice(INHERITED_DIR.length + 1);
		const overlay = `${OVERLAYS}/${path}`;
		if (existsSync(join(opts.root, overlay)))
			out.push(`${path}: present at two paths (${host} and ${overlay})`);
		else if (!hosts.has(host))
			out.push(
				`${host}: file in the inherited folder that ${MANIFEST_TSV} does not list`,
			);
	}
	return out;
}

/** Every copy, derivation, link and engine header that is not true to its pin. */
export function agreementFindings(opts: AgreementOptions): string[] {
	const out = pathFindings(opts);
	for (const f of opts.plan) {
		if (f.cls === "inherited" || f.cls === "inherited-patched")
			out.push(...copyFindings(opts.root, f));
		if (f.cls === "tracked" && !existsSync(join(opts.root, f.host)))
			out.push(`${f.path}: tracked source missing at ${f.host}`);
		if (f.link) out.push(...linkFindings(opts.root, f));
		out.push(...headerFindings(opts, f));
	}
	return out;
}
