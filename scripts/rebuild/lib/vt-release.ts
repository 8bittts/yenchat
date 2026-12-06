// The released libghostty-vt surface (`_docs/16-rebuild.md` → Engine surface):
// fetch and verify the pinned release artifacts, then parse the public headers
// and the optional-feature table into rows.

import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { type Row, sha256 } from "../../lib/rebuild-data";
import { download, mustRun, REPO_ROOT } from "./host";

export const RELEASE_SET_FILE = "rows/vt-release.jsonl";
export const RELEASE_RECORD_FILE = "rebuild/engine-surface/release.json";
export const BUILD_INFO_FILE = "rebuild/engine-surface/build-info.json";
const OWNER_DOC = "_docs/16-rebuild.md";

interface ReleaseReference {
	version: string;
	release_dir: string;
	sha256sums_sha256: string;
	artifacts: { name: string; sha256: string }[];
}

export function releaseReference(): ReleaseReference {
	const record = JSON.parse(
		readFileSync(join(REPO_ROOT, "rebuild/reference.json"), "utf8"),
	) as { libghostty_vt: ReleaseReference };
	return record.libghostty_vt;
}

function pinned(ref: ReleaseReference, name: string): string {
	const artifact = ref.artifacts.find((a) => a.name === name);
	if (!artifact)
		throw new Error(`${name} is not pinned in rebuild/reference.json`);
	return artifact.sha256;
}

export interface FetchedRelease {
	version: string;
	xcframeworkZip: { name: string; sha256: string };
	headers: string;
	library: string;
	docs: string;
}

/**
 * Download SHA256SUMS, the XCFramework and the docs archive into fresh
 * folders, require each pinned digest and the SHA256SUMS line, and unzip.
 */
export function fetchRelease(work: string): FetchedRelease {
	const ref = releaseReference();
	const sums = download(
		`${ref.release_dir}SHA256SUMS`,
		work,
		"vt-sums",
		ref.sha256sums_sha256,
	);
	const sumsText = readFileSync(sums.path, "utf8");
	const get = (name: string): string => {
		const digest = pinned(ref, name);
		if (!sumsText.includes(`${digest}  ${name}`)) {
			throw new Error(
				`SHA256SUMS does not list ${name} with its pinned digest`,
			);
		}
		return download(`${ref.release_dir}${name}`, work, "vt-artifact", digest)
			.path;
	};
	const xcName = `ghostty-vt-${ref.version}.xcframework.zip`;
	const docsName = `libghostty-vt-${ref.version}-docs.zip`;
	const xcZip = get(xcName);
	const docsZip = get(docsName);
	const xcDir = join(work, `vt-xcframework-${sha256(xcZip).slice(0, 8)}`);
	const docsDir = join(work, `vt-docs-${sha256(docsZip).slice(0, 8)}`);
	mustRun("unzip", ["-q", "-o", xcZip, "-d", xcDir]);
	mustRun("unzip", ["-q", "-o", docsZip, "-d", docsDir]);
	const slice = join(xcDir, "ghostty-vt.xcframework/macos-arm64_x86_64");
	return {
		version: ref.version,
		xcframeworkZip: { name: xcName, sha256: pinned(ref, xcName) },
		headers: join(slice, "Headers"),
		library: join(slice, "libghostty-vt.a"),
		docs: join(docsDir, `libghostty-vt-${ref.version}-docs`),
	};
}

/** Every `.h` file under `root`, relative to it, sorted. */
export function listHeaders(root: string, dir = ""): string[] {
	const out: string[] = [];
	for (const name of readdirSync(join(root, dir))) {
		const rel = dir ? `${dir}/${name}` : name;
		if (statSync(join(root, rel)).isDirectory())
			out.push(...listHeaders(root, rel));
		else if (name.endsWith(".h")) out.push(rel);
	}
	return out.sort();
}

/** Replace comments with spaces, keeping every offset. */
export function maskComments(text: string): string {
	return text.replace(/\/\*[\s\S]*?\*\/|\/\/[^\n]*/g, (m) =>
		m.replace(/[^\n]/g, " "),
	);
}

function matchingBrace(masked: string, open: number): number {
	let depth = 0;
	for (let k = open; k < masked.length; k++) {
		if (masked[k] === "{") depth++;
		if (masked[k] === "}") depth--;
		if (depth === 0) return k;
	}
	throw new Error("unbalanced braces");
}

export interface HeaderFact {
	kind: string;
	name: string;
	header: string;
	enum: string | null;
	value_type: string | null;
	deprecated: boolean;
}

function fact(
	kind: string,
	name: string,
	header: string,
	extra: Partial<HeaderFact> = {},
): HeaderFact {
	return {
		kind,
		name,
		header,
		enum: null,
		value_type: null,
		deprecated: false,
		...extra,
	};
}

function functionFacts(masked: string, header: string): HeaderFact[] {
	return [
		...masked.matchAll(
			/\bGHOSTTY_API\b([^;{}]*?)\b(ghostty_[a-z0-9_]+)\s*\(([^;]*);/g,
		),
	].map((m) =>
		fact("function", m[2] as string, header, {
			deprecated: /GHOSTTY_DEPRECATED/.test(`${m[1]}${m[3]}`),
		}),
	);
}

function constantKind(enumName: string): string {
	if (/Options?$/.test(enumName)) return "option";
	if (/Data$/.test(enumName)) return "data";
	return "constant";
}

function enumConstants(
	text: string,
	masked: string,
	open: number,
	close: number,
	enumName: string,
	header: string,
): HeaderFact[] {
	const out: HeaderFact[] = [];
	let previous = open + 1;
	for (const m of masked
		.slice(open + 1, close)
		.matchAll(/\b(GHOSTTY_[A-Z0-9_]+)\b\s*(?:=[^,]*)?(?:,|$)/g)) {
		const at = open + 1 + (m.index ?? 0);
		const doc = text.slice(previous, at);
		previous = at + m[0].length;
		const name = m[1] as string;
		if (/_MAX_VALUE$/.test(name)) continue;
		const type = doc.match(
			/(?:Input|Output|Value) type:\s*([A-Za-z0-9_ ]*[A-Za-z0-9_*]+)/,
		);
		out.push(
			fact(constantKind(enumName), name, header, {
				enum: enumName,
				value_type: type ? (type[1] as string).trim() : null,
			}),
		);
	}
	return out;
}

function enumFacts(text: string, masked: string, header: string): HeaderFact[] {
	const out: HeaderFact[] = [];
	for (const m of masked.matchAll(/\btypedef\s+enum\b[^{;]*\{/g)) {
		const open = (m.index ?? 0) + m[0].length - 1;
		const close = matchingBrace(masked, open);
		const name = masked.slice(close + 1).match(/^\s*(Ghostty\w+)\s*;/)?.[1];
		if (!name) continue;
		out.push(fact("type", name, header));
		out.push(...enumConstants(text, masked, open, close, name, header));
	}
	return out;
}

function typeFacts(masked: string, header: string): HeaderFact[] {
	const out: HeaderFact[] = [];
	for (const m of masked.matchAll(/\btypedef\s+(?:struct|union)\b[^{;]*\{/g)) {
		const close = matchingBrace(masked, (m.index ?? 0) + m[0].length - 1);
		const name = masked.slice(close + 1).match(/^\s*(Ghostty\w+)\s*;/)?.[1];
		if (name) out.push(fact("type", name, header));
	}
	for (const m of masked.matchAll(
		/\btypedef\s+[^;{}()]*?\b(Ghostty\w+)\s*;/g,
	)) {
		out.push(fact("type", m[1] as string, header));
	}
	for (const m of masked.matchAll(
		/\btypedef\b[^;{}]*?\(\s*\*\s*(Ghostty\w+)\s*\)\s*\(/g,
	)) {
		out.push(fact("callback", m[1] as string, header));
	}
	return out;
}

/** Every public function, type, callback and enum constant of one header. */
export function headerFacts(text: string, header: string): HeaderFact[] {
	const masked = maskComments(text);
	return [
		...functionFacts(masked, header),
		...enumFacts(text, masked, header),
		...typeFacts(masked, header),
	];
}

export interface FeatureFact {
	feature: string;
	patterns: string[];
}

function stripTags(html: string): string {
	return html
		.replace(/<[^>]+>/g, "")
		.replace(/&#160;/g, " ")
		.trim();
}

/** The optional-feature table of `features.html`: feature name and function patterns. */
export function parseFeatureTable(html: string): FeatureFact[] {
	const out: FeatureFact[] = [];
	for (const row of html.matchAll(
		/<tr class="markdownTableRow\w+">([\s\S]*?)<\/tr>/g,
	)) {
		const cells = [
			...(row[1] as string).matchAll(/<td[^>]*>([\s\S]*?)<\/td>/g),
		].map((c) => stripTags(c[1] as string));
		if (cells.length !== 2) continue;
		// "ghostty_kitty_graphics_*, and the Kitty options and data of
		// ghostty_terminal_set()": the trailing clause gates some options of a
		// shared function, not the function, so it is not a pattern.
		const listed = (cells[1] as string).split(/,\s*and the\b/)[0] as string;
		const patterns = [
			...listed.matchAll(/\b(ghostty_[a-z0-9_]+\*?)(?:\(\))?/g),
		].map((p) => p[1] as string);
		out.push({ feature: cells[0] as string, patterns });
	}
	if (out.length === 0) throw new Error("feature table not found");
	return out;
}

export function matchesPattern(symbol: string, pattern: string): boolean {
	return pattern.endsWith("*")
		? symbol.startsWith(pattern.slice(0, -1))
		: symbol === pattern;
}

function featureKey(feature: string): string {
	return feature === "kitty_graphics"
		? "GHOSTTY_BUILD_INFO_KITTY_GRAPHICS"
		: `GHOSTTY_BUILD_INFO_FEATURE_${feature.toUpperCase()}`;
}

function toRow(f: HeaderFact, features: FeatureFact[]): Row {
	const owning =
		f.kind === "function"
			? features
					.filter((ft) => ft.patterns.some((p) => matchesPattern(f.name, p)))
					.map((ft) => ft.feature)
			: [];
	return {
		deprecated: f.deprecated,
		enum: f.enum,
		evidence: "source-inspected",
		features: owning,
		header: f.header,
		id: `ESR-${f.kind}.${f.name.replace(/_/g, "-")}`,
		kind: f.kind,
		name: f.name,
		owner: OWNER_DOC,
		value_type: f.value_type,
	};
}

function featureRow(ft: FeatureFact, keys: Set<string>): Row {
	const key = featureKey(ft.feature);
	if (!keys.has(key)) throw new Error(`no build-info key ${key}`);
	return {
		deprecated: false,
		enum: "GhosttyBuildInfo",
		evidence: "source-inspected",
		features: [ft.feature],
		header: "ghostty/vt/build_info.h",
		id: `ESR-feature.${ft.feature.replace(/_/g, "-")}`,
		kind: "feature",
		name: ft.feature,
		owner: OWNER_DOC,
		value_type: key,
	};
}

/** Every release-surface row from the extracted headers and the features page. */
export function releaseSurfaceRows(
	headersRoot: string,
	featuresHtml: string,
): Row[] {
	const facts = listHeaders(headersRoot).flatMap((header) =>
		headerFacts(readFileSync(join(headersRoot, header), "utf8"), header),
	);
	const seen = new Set<string>();
	const unique = facts.filter((f) => {
		const key = `${f.kind}.${f.name}`;
		if (seen.has(key)) return false;
		seen.add(key);
		return true;
	});
	const features = parseFeatureTable(featuresHtml);
	const keys = new Set(unique.map((f) => f.name));
	return [
		...unique.map((f) => toRow(f, features)),
		...features.map((ft) => featureRow(ft, keys)),
	];
}

/** Digest of every header file: `<path> <sha256>` lines, sorted. */
export function headerTreeDigest(headersRoot: string): string {
	const lines = listHeaders(headersRoot).map(
		(h) => `${h} ${sha256(readFileSync(join(headersRoot, h)))}`,
	);
	return sha256(`${lines.join("\n")}\n`);
}
