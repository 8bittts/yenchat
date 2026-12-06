// Shared facts about the throwaway pane (`_docs/16-rebuild.md` → Throwaway
// pane): where its source and evidence live, how owned code is counted, and
// how a capability row's proof is resolved against the committed report.

import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";

export const PANE_DIR = "rebuild/pane";
export const EVIDENCE_DIR = "rebuild/pane/evidence";
export const REPORT_FILE = `${EVIDENCE_DIR}/report.json`;
export const RUN_FILE = `${EVIDENCE_DIR}/run.json`;
export const CAPABILITY_SET = "rows/pane-capabilities.jsonl";
export const PANE_RECORD = "rebuild/pane.json";
export const FRAMES = [
	"frame-1-prompt.png",
	"frame-2-scrollback.png",
	"frame-3-select-search.png",
];

const CODE_EXTENSIONS = [".swift", ".c", ".h"];

/** Files that only drive the headless script; the rest is the pane itself. */
export const HARNESS_FILES = [
	"Package.swift",
	"Sources/Pane/Headless.swift",
	"Sources/Pane/Script.swift",
	"Sources/Pane/main.swift",
];

/** Owned lines split into the pane itself and the headless harness. */
export function codeByRole(files: Record<string, number>): {
	harness: number;
	pane: number;
} {
	let harness = 0;
	let pane = 0;
	for (const [file, lines] of Object.entries(files)) {
		if (HARNESS_FILES.includes(file)) harness += lines;
		else pane += lines;
	}
	return { harness, pane };
}

function listFiles(root: string, dir = ""): string[] {
	const out: string[] = [];
	for (const name of readdirSync(join(root, dir))) {
		const rel = dir ? `${dir}/${name}` : name;
		if (statSync(join(root, rel)).isDirectory())
			out.push(...listFiles(root, rel));
		else out.push(rel);
	}
	return out.sort();
}

/** Lines that are neither blank nor only a `//` comment. */
export function codeLines(text: string): number {
	return text.split("\n").filter((line) => {
		const t = line.trim();
		return t.length > 0 && !t.startsWith("//");
	}).length;
}

/** Owned code lines of every Swift, C and header file in the pane package. */
export function ownedCode(paneRoot: string): Record<string, number> {
	const out: Record<string, number> = {};
	for (const rel of listFiles(paneRoot)) {
		if (!CODE_EXTENSIONS.some((ext) => rel.endsWith(ext))) continue;
		out[rel] = codeLines(readFileSync(join(paneRoot, rel), "utf8"));
	}
	return out;
}

export interface PaneReport {
	checks: { name: string; ok: boolean; detail: string }[];
	frames: { name: string }[];
	[key: string]: unknown;
}

function fieldExists(report: PaneReport, path: string): boolean {
	let node: unknown = report;
	for (const part of path.split(".")) {
		if (node === null || typeof node !== "object" || !(part in node))
			return false;
		node = (node as Record<string, unknown>)[part];
	}
	return node !== undefined;
}

/**
 * Whether a proof reference holds in the committed report: `check:<name>` is
 * a passing check, `field:<a.b>` is a present field, and `frame:<file>` is a
 * frame the report lists and the evidence folder holds.
 */
export function proofHolds(
	report: PaneReport,
	ref: string,
	evidenceRoot: string,
): boolean {
	const [kind, value] = [
		ref.slice(0, ref.indexOf(":")),
		ref.slice(ref.indexOf(":") + 1),
	];
	if (kind === "check")
		return report.checks.some((c) => c.name === value && c.ok === true);
	if (kind === "field") return fieldExists(report, value);
	if (kind === "frame")
		return (
			report.frames.some((f) => f.name === value) &&
			existsSync(join(evidenceRoot, value))
		);
	return false;
}
