/**
 * Reads yen-terminal/customizations/third-party-components.json and the engine's Zig
 * manifests. scripts/gen-third-party-notices.ts writes the notice from it, and
 * tests/171-third-party-notices.test.ts checks that the notice still matches the pins.
 */
import { createHash } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

export interface ComponentSource {
	zon?: string;
	local?: string;
	spm?: string;
	licenseUrl?: string;
	/** A third-party file in the engine's resource tree, by its path from the engine root. */
	resource?: string;
	/** The SHA-256 of that file, so a changed file needs its notice checked again. */
	sha256?: string;
	/** The upstream version or commit the file was taken from. */
	version?: string;
}

export interface BundledComponent {
	key: string;
	name: string;
	license: string;
	home: string;
	note?: string;
	source: ComponentSource;
	files: string[];
}

export interface ComponentManifest {
	bundled: BundledComponent[];
	coveredBy: Record<string, string>;
	excluded: Record<string, string>;
}

export const MANIFEST_PATH =
	"yen-terminal/customizations/third-party-components.json";
export const NOTICE_PATH =
	"yen-terminal/customizations/notices/ThirdPartyComponents.txt";
export const ENGINE_DIR = "yen-terminal/ghostty";

export function readManifest(repoRoot: string): ComponentManifest {
	return JSON.parse(
		readFileSync(join(repoRoot, MANIFEST_PATH), "utf8"),
	) as ComponentManifest;
}

/** A license text as the notices print it: Unix line ends, no trailing space. */
export function cleanLicenseText(text: string): string {
	return text
		.replace(/\r\n?/g, "\n")
		.replace(/[ \t]+$/gm, "")
		.trim();
}

/** The top-level entries of a build.zig.zon `.dependencies` block, as key to body text. */
function zonDependencies(text: string): Map<string, string> {
	const deps = new Map<string, string>();
	const start = text.search(/\.dependencies\s*=\s*\.\{/);
	if (start < 0) return deps;
	const lines = text.slice(start).split("\n").slice(1);
	let key: string | null = null;
	let body: string[] = [];
	for (const line of lines) {
		if (/^ {4}\},?\s*$/.test(line)) break;
		const open = /^ {8}\.(@"[^"]+"|\w+)\s*=\s*\.\{(.*)$/.exec(line);
		if (open) {
			if (key) deps.set(key, body.join("\n"));
			key = open[1] ?? null;
			body = [open[2] ?? ""];
		} else if (key) {
			body.push(line);
		}
	}
	if (key) deps.set(key, body.join("\n"));
	return deps;
}

/** Every dependency key in the engine's root manifest and its pkg/ manifests. */
export function engineDependencyKeys(repoRoot: string): Set<string> {
	const engine = join(repoRoot, ENGINE_DIR);
	const files = ["build.zig.zon"];
	const packages = readdirSync(join(engine, "pkg"), { withFileTypes: true });
	for (const entry of packages) {
		if (entry.isDirectory()) files.push(`pkg/${entry.name}/build.zig.zon`);
	}
	const keys = new Set<string>();
	for (const file of files) {
		let text: string;
		try {
			text = readFileSync(join(engine, file), "utf8");
		} catch (error) {
			// A package folder need not have a manifest of its own.
			if ((error as NodeJS.ErrnoException).code === "ENOENT") continue;
			throw error;
		}
		for (const key of zonDependencies(text).keys()) keys.add(key);
	}
	return keys;
}

/** The pinned archive URL of a dependency, read from the manifest that fetches it. */
export function zonArchiveUrl(
	repoRoot: string,
	zon: string,
	key: string,
): string {
	const text = readFileSync(join(repoRoot, ENGINE_DIR, zon), "utf8");
	const body = zonDependencies(text).get(key);
	const url = body ? /\.url\s*=\s*"([^"]+)"/.exec(body)?.[1] : undefined;
	if (!url) throw new Error(`${zon} has no archive URL for .${key}`);
	return url;
}

/** The revision and version a Swift package is pinned to in the Package.resolved at a repository path. */
export function spmPin(
	repoRoot: string,
	resolvedPath: string,
	identity: string,
): { revision: string; version: string } {
	const resolved = JSON.parse(
		readFileSync(join(repoRoot, resolvedPath), "utf8"),
	) as {
		pins: { identity: string; state: { revision: string; version: string } }[];
	};
	const pin = resolved.pins.find((entry) => entry.identity === identity);
	if (!pin) throw new Error(`${resolvedPath} pins no ${identity} package`);
	return pin.state;
}

/** The provenance lines a component's notice section starts with. */
export function provenanceLines(
	repoRoot: string,
	component: BundledComponent,
): string[] {
	const { source } = component;
	const lines = [
		component.name,
		`License: ${component.license}`,
		`Project: ${component.home}`,
	];
	if (source.zon) {
		lines.push(
			`Archive: ${zonArchiveUrl(repoRoot, source.zon, component.key)}`,
		);
	}
	if (source.spm) {
		const pin = spmPin(repoRoot, source.spm, component.key);
		lines.push(`Version: ${pin.version} (${pin.revision})`);
	}
	if (source.resource) {
		if (source.version) lines.push(`Version: ${source.version}`);
		lines.push(
			`File: ${bundlePathOf(repoRoot, source.resource)}`,
			`SHA-256: ${source.sha256 ?? "not pinned"}`,
		);
	}
	return lines;
}

/**
 * Third-party files in the engine's resource tree.
 *
 * The engine build copies some source folders into share/ unchanged, and the bundle ships
 * share/<x> as Contents/Resources/<x>. A file there whose header names another project or
 * author than the engine's is third-party code, and when the header states no license the
 * notice must come from ThirdPartyComponents.txt, pinned to the file's digest.
 */
export const ENGINE_RESOURCE_BUILD = "src/build/YENResources.zig";
const HEADER_LINES = 30;
const ENGINE_PROJECTS = new Set([
	"ghostty-org/ghostty",
	"mitchellh/ghostty",
	"8bittts/yenchat",
]);
/** The engine's own name directly after an author phrase, past "(c)" and the years. */
const ENGINE_PARTY =
	/^[\s:]*(?:\(c\)|©)?[\s\d,–-]*(?:the\s+)?(?:mitchell hashimoto|ghostty|yen)\b/i;
const COMMENT_LINE = /^\s*(#|\/\/|--|;|"|\/\*|\*)/;
const PROJECT_URL =
	/https?:\/\/(?:www\.)?(?:github\.com|gitlab\.com|codeberg\.org|bitbucket\.org|git\.sr\.ht)\/([\w.-]+\/[\w.-]+)/gi;
const AUTHOR_PHRASE = /\b(?:authors?|copyright|forked from|based on)\b/gi;
const LICENSE_STATEMENT =
	/SPDX-License-Identifier|Permission is hereby granted|General Public License|Licensed under|Apache License|MIT License|BSD License/i;

export interface ResourceRoot {
	/** The folder the build copies, from the engine root. */
	source: string;
	/** Where the bundle ships it. */
	bundle: string;
	excludeExtensions: string[];
}

export interface ResourceFile {
	/** The file, from the engine root. */
	path: string;
	bundlePath: string;
	sha256: string;
	/** The header lines that name another project or author. */
	attribution: string[];
	/** True when the header carries its own license statement. */
	statesLicense: boolean;
}

function quotedStrings(text: string): string[] {
	return [...text.matchAll(/"([^"]*)"/g)].map((match) => match[1] ?? "");
}

/** The folders the engine build installs unchanged into share/, read from its build file. */
export function engineResourceRoots(repoRoot: string): ResourceRoot[] {
	const text = readFileSync(
		join(repoRoot, ENGINE_DIR, ENGINE_RESOURCE_BUILD),
		"utf8",
	);
	const roots: ResourceRoot[] = [];
	for (const block of text.matchAll(
		/addInstallDirectory\(\.\{([\s\S]*?)\}\);/g,
	)) {
		const body = block[1] ?? "";
		const source = /\.source_dir\s*=\s*b\.path\("([^"]+)"\)/.exec(body)?.[1];
		const share = /\.install_dir\s*=\s*\.\{\s*\.custom\s*=\s*"share"\s*\}/.test(
			body,
		);
		const subdir = /\.install_subdir\s*=\s*([^\n]+)/.exec(body)?.[1];
		if (!(source && share && subdir)) continue;
		const exclude = /\.exclude_extensions\s*=\s*([^\n]+)/.exec(body)?.[1];
		roots.push({
			source,
			bundle: ["Contents/Resources", ...quotedStrings(subdir)].join("/"),
			excludeExtensions: exclude ? quotedStrings(exclude) : [],
		});
	}
	return roots;
}

/** The bundle path of a file in one of the engine's resource folders. */
export function bundlePathOf(repoRoot: string, resource: string): string {
	const root = engineResourceRoots(repoRoot).find((entry) =>
		resource.startsWith(`${entry.source}/`),
	);
	if (!root) {
		throw new Error(`${resource} is in no folder the engine build installs`);
	}
	return `${root.bundle}${resource.slice(root.source.length)}`;
}

/** Every file below a folder, by its path from there; a missing folder throws. */
function filesUnder(folder: string, prefix = ""): string[] {
	const files: string[] = [];
	const entries = readdirSync(folder, { withFileTypes: true }).sort((a, b) =>
		a.name.localeCompare(b.name),
	);
	for (const entry of entries) {
		const relative = prefix ? `${prefix}/${entry.name}` : entry.name;
		if (entry.isDirectory()) {
			files.push(...filesUnder(join(folder, entry.name), relative));
		} else {
			files.push(relative);
		}
	}
	return files;
}

/**
 * True when a line has an author phrase that names someone other than the engine.
 * Each phrase is judged alone, so a line that names the engine too is still third-party.
 */
function namesAnotherAuthor(line: string): boolean {
	const parties = [...line.matchAll(AUTHOR_PHRASE)].map((phrase) =>
		line.slice((phrase.index ?? 0) + phrase[0].length),
	);
	if (parties.length === 0) return false;
	// A phrase that ends the line names nobody there; the names may follow on later lines.
	const named = parties.filter((party) => /\w/.test(party));
	if (named.length === 0) return true;
	return named.some((party) => !ENGINE_PARTY.test(party));
}

/** The header lines of a file that name another project or author than the engine's. */
export function foreignAttribution(text: string): string[] {
	const header = text
		.split("\n")
		.slice(0, HEADER_LINES)
		.filter((line) => COMMENT_LINE.test(line));
	return header.filter((line) => {
		const projects = [...line.matchAll(PROJECT_URL)].map((match) =>
			(match[1] ?? "").replace(/\.git$/, "").toLowerCase(),
		);
		if (projects.some((project) => !ENGINE_PROJECTS.has(project))) return true;
		return projects.length === 0 && namesAnotherAuthor(line);
	});
}

export function sha256Of(path: string): string {
	return createHash("sha256").update(readFileSync(path)).digest("hex");
}

/** Every file in the engine's resource folders whose header names a third party. */
export function thirdPartyResourceFiles(repoRoot: string): ResourceFile[] {
	const found: ResourceFile[] = [];
	for (const root of engineResourceRoots(repoRoot)) {
		const dir = join(repoRoot, ENGINE_DIR, root.source);
		for (const file of filesUnder(dir)) {
			if (root.excludeExtensions.some((ext) => file.endsWith(ext))) continue;
			const text = readFileSync(join(dir, file), "utf8");
			const attribution = foreignAttribution(text);
			if (attribution.length === 0) continue;
			const header = text.split("\n").slice(0, HEADER_LINES).join("\n");
			found.push({
				path: `${root.source}/${file}`,
				bundlePath: `${root.bundle}/${file}`,
				sha256: sha256Of(join(dir, file)),
				attribution,
				statesLicense: LICENSE_STATEMENT.test(header),
			});
		}
	}
	return found;
}

function pinnedResourceIssues(
	repoRoot: string,
	component: BundledComponent,
): string[] {
	const { resource, sha256 } = component.source;
	if (!resource) return [];
	const path = join(repoRoot, ENGINE_DIR, resource);
	let actual: string;
	try {
		actual = sha256Of(path);
	} catch {
		return [`${component.key}: ${resource} is missing from the engine tree`];
	}
	if (!sha256) return [`${component.key}: ${resource} has no pinned SHA-256`];
	if (actual !== sha256) {
		return [
			`${component.key}: ${resource} changed (sha256 ${actual}, notice pinned ${sha256}); check its license and version, then update the pin`,
		];
	}
	return [];
}

/**
 * Issues with the notices of third-party resource files: a file that states no license
 * and has no notice entry, an entry whose file is gone or changed, and no resource
 * folder at all (the check fails closed rather than scan nothing).
 */
export function resourceNoticeIssues(
	repoRoot: string,
	manifest: ComponentManifest = readManifest(repoRoot),
): string[] {
	const roots = engineResourceRoots(repoRoot);
	if (roots.length === 0) {
		return [
			`${ENGINE_RESOURCE_BUILD} installs no source folder into share/; the resource notice check scanned nothing`,
		];
	}
	const pinned = new Map(
		manifest.bundled
			.filter((component) => component.source.resource)
			.map((component) => [component.source.resource, component]),
	);
	const issues: string[] = [];
	for (const file of thirdPartyResourceFiles(repoRoot)) {
		if (file.statesLicense || pinned.has(file.path)) continue;
		issues.push(
			`${file.bundlePath}: third-party file (${file.attribution[0]?.trim()}) states no license and has no notice entry`,
		);
	}
	for (const component of pinned.values()) {
		issues.push(...pinnedResourceIssues(repoRoot, component));
	}
	return issues;
}
