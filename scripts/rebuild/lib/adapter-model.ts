// Shared paths, readers and source citations for the terminal adapter data
// (`_docs/16-rebuild.md` → Terminal adapter and capability assignment).
// Everything here is pure apart from reading files, so the generators
// (`scripts/rebuild/42-` to `45-*.ts`) and tests/210 derive the same bytes.

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { REBUILD_DIR, type Row } from "../../lib/rebuild-data";

export const OWNER_DOC = "_docs/16-rebuild.md";
export const ADAPTER_DIR = "rebuild/adapter";
export const OPERATIONS_SET_FILE = "rows/adapter-operations.jsonl";
export const CAPABILITIES_SET_FILE = "rows/capability-assignments.jsonl";
export const SOURCES_FILE = `${ADAPTER_DIR}/sources.json`;
export const OPERATIONS_RECORD_FILE = `${ADAPTER_DIR}/operations.json`;
export const UPSTREAM_FILE = `${ADAPTER_DIR}/upstream.json`;
export const CAPABILITIES_RECORD_FILE = `${ADAPTER_DIR}/capabilities.json`;
export const TRADEOFF_FILE = `${ADAPTER_DIR}/tradeoff.json`;
export const CONTRACT_FILE = `${ADAPTER_DIR}/contract.json`;

/** The areas of the Phase 3 adapter sentence, in its order. */
export const AREAS = [
	"surface-creation",
	"lifecycle",
	"events",
	"rendering",
	"input",
	"configuration",
	"callbacks",
	"process-state",
] as const;
export type Area = (typeof AREAS)[number];

/** The released guides the data cites, by page name under lib.ghostty.org/vt/. */
export const GUIDE_PAGES = [
	"conventions",
	"guide-effects",
	"guide-rendering",
	"guide-input",
	"guide-selection",
	"guide-snapshots",
	"guide-scrollback",
	"guide-images",
	"features",
	"installing",
] as const;

/**
 * A source line that shows a fact: a file of the generated mirror (the
 * engine and app source YEN built at the pin) and text that occurs on exactly
 * one line of it, so the line number is derived, never typed.
 */
export interface Cite {
	path: string;
	contains: string;
}

export interface ResolvedCite {
	path: string;
	line: number;
	text: string;
}

/** A guide section: `<page>#<heading>`, checked against the fetched page. */
export type GuideRef = string;

export function readRowsAt(root: string, file: string): Row[] {
	return readFileSync(join(root, REBUILD_DIR, file), "utf8")
		.split("\n")
		.filter((line) => line.length > 0)
		.map((line) => JSON.parse(line) as Row);
}

export function readJsonAt<T>(root: string, path: string): T {
	return JSON.parse(readFileSync(join(root, path), "utf8")) as T;
}

/** Resolve one citation against file text; throws unless exactly one line matches. */
export function resolveCite(cite: Cite, text: string): ResolvedCite {
	const lines = text.split("\n");
	const hits: number[] = [];
	lines.forEach((line, index) => {
		if (line.includes(cite.contains)) hits.push(index + 1);
	});
	if (hits.length !== 1) {
		throw new Error(
			`${cite.path}: "${cite.contains}" matches ${hits.length} lines, not exactly one`,
		);
	}
	const line = hits[0] as number;
	return { path: cite.path, line, text: (lines[line - 1] as string).trim() };
}

export function citeKey(cite: Cite): string {
	return `${cite.path}|${cite.contains}`;
}

/** `path:line` for a resolved citation, the form the rows carry. */
export function citeLabel(cite: ResolvedCite): string {
	return `${cite.path}:${cite.line}`;
}

/** Headings of a fetched guide page, in page order. */
export function guideHeadings(html: string): string[] {
	const out: string[] = [];
	for (const m of html.matchAll(/<h[1-3][^>]*>([\s\S]*?)<\/h[1-3]>/g)) {
		const text = (m[1] as string)
			.replace(/<[^>]+>/g, "")
			.replace(/&amp;/g, "&")
			.replace(/&#39;/g, "'")
			.replace(/\s+/g, " ")
			.trim();
		if (text.length > 0) out.push(text);
	}
	return out;
}

export function sortedUnique(values: Iterable<string>): string[] {
	return [...new Set(values)].sort();
}

export function countBy<T>(
	values: T[],
	key: (value: T) => string,
): Record<string, number> {
	const out: Record<string, number> = {};
	for (const value of values) {
		const k = key(value);
		out[k] = (out[k] ?? 0) + 1;
	}
	return out;
}
