// The upstream surface list (`_docs/16-rebuild.md` → Upstream tracking for
// the tracked host): config keys, keybind actions, action tags, CLI actions
// and the exported C functions of the app library and of `libghostty-vt`,
// extracted from upstream source text at one revision.
//
// Each extractor fails closed when its anchor is gone, so a renamed file or a
// changed declaration form stops the run instead of producing an empty or
// short list. Source text cannot evaluate Zig: a default computed by a
// `switch` or an `if` on the build target is recorded as the expression.

import { existsSync, readFileSync } from "node:fs";
import { underPrefix } from "./host-git";

export const USF_SET_FILE = "rows/host-surface.jsonl";
export const SURFACE_RECORD = "rebuild/host/surface.json";
export const SURFACE_DISPOSITIONS = "rebuild/host/surface-dispositions.tsv";
export const SURFACE_DECISIONS = [
	"adopt",
	"opt-out",
	"not-applicable",
	"pending",
] as const;

export const SOURCES = {
	config: "src/config/Config.zig",
	binding: "src/input/Binding.zig",
	header: "include/ghostty.h",
	cli: "src/cli/ghostty.zig",
	vt: "include/ghostty/vt",
} as const;

export const SURFACE_KINDS = [
	"config-key",
	"keybind-action",
	"action-tag",
	"cli-action",
	"app-function",
	"vt-function",
	"vt-constant",
] as const;
export type SurfaceKind = (typeof SURFACE_KINDS)[number];

export interface SurfaceItem {
	kind: SurfaceKind;
	name: string;
	/** Type and default for a config key, payload type for a keybind action, else null. */
	value: string | null;
	source: string;
}

function between(
	text: string,
	start: string,
	end: string,
	what: string,
): string {
	const a = text.indexOf(start);
	const b = a < 0 ? -1 : text.indexOf(end, a + start.length);
	if (a < 0 || b < 0) {
		throw new Error(`${what}: anchor not found (${a < 0 ? start : end})`);
	}
	return text.slice(a + start.length, b);
}

function stripComment(line: string): string {
	const at = line.indexOf("//");
	return at < 0 ? line : line.slice(0, at);
}

function depthDelta(line: string): number {
	let depth = 0;
	for (const ch of line.replace(/"(?:[^"\\]|\\.)*"/g, '""')) {
		if ("{([".includes(ch)) depth++;
		else if ("})]".includes(ch)) depth--;
	}
	return depth;
}

/** The default expression from `=` to the field's closing comma, whitespace collapsed. */
function fieldDefault(lines: string[], start: number, first: string): string {
	const parts = [first];
	let depth = depthDelta(first);
	let i = start;
	while (!(depth <= 0 && parts.join(" ").trim().endsWith(","))) {
		i++;
		const next = lines[i];
		if (next === undefined) throw new Error("config field default never ends");
		const code = stripComment(next);
		depth += depthDelta(code);
		parts.push(code);
	}
	return parts.join(" ").replace(/\s+/g, " ").trim().replace(/,$/, "").trim();
}

const CONFIG_FIELD = /^(?:@"([^"]+)"|([a-z][a-z0-9_]*)): ([^=]+?) =(.*)$/;

/** Top-level fields of `Config.zig`, the config keys; names starting with `_` are internal. */
export function extractConfigKeys(text: string): SurfaceItem[] {
	if (!text.includes("\nconst Config = @This();\n")) {
		throw new Error(
			`${SOURCES.config}: anchor 'const Config = @This();' not found`,
		);
	}
	const lines = text.split("\n");
	const items: SurfaceItem[] = [];
	lines.forEach((line, index) => {
		const m = line.match(CONFIG_FIELD);
		if (!m) return;
		const name = (m[1] ?? m[2]) as string;
		if (name.startsWith("_")) return;
		const value = fieldDefault(lines, index, stripComment(m[4] as string));
		items.push({
			kind: "config-key",
			name,
			value: `${(m[3] as string).trim()} = ${value}`,
			source: SOURCES.config,
		});
	});
	if (items.length < 50) {
		throw new Error(
			`${SOURCES.config}: only ${items.length} config fields; the declaration form changed`,
		);
	}
	return items;
}

/** The fields of `Binding.Action`, the keybind actions, with their payload type. */
export function extractKeybindActions(text: string): SurfaceItem[] {
	const body = between(
		text,
		"pub const Action = union(enum) {",
		"pub const Key = @typeInfo(Action)",
		SOURCES.binding,
	);
	const items = [
		...body.matchAll(/^ {4}([a-z_][a-z0-9_]*)\s*(?::\s*([^,=\n]+?))?\s*,/gm),
	].map((m) => ({
		kind: "keybind-action" as const,
		name: m[1] as string,
		value: m[2]?.trim() ?? "void",
		source: SOURCES.binding,
	}));
	if (items.length < 20)
		throw new Error(
			`${SOURCES.binding}: only ${items.length} Action fields; the declaration form changed`,
		);
	return items;
}

/** The `GHOSTTY_ACTION_*` constants of `ghostty_action_tag_e`. */
export function extractActionTags(text: string): SurfaceItem[] {
	const end = text.indexOf("} ghostty_action_tag_e;");
	const start = end < 0 ? -1 : text.lastIndexOf("typedef enum {", end);
	if (end < 0 || start < 0)
		throw new Error(
			`${SOURCES.header}: anchor 'ghostty_action_tag_e' not found`,
		);
	const items = [
		...text
			.slice(start, end)
			.matchAll(/^\s+(GHOSTTY_ACTION_[A-Z0-9_]+)\s*[,=\n]/gm),
	].map((m) => ({
		kind: "action-tag" as const,
		name: m[1] as string,
		value: null,
		source: SOURCES.header,
	}));
	if (items.length < 10)
		throw new Error(
			`${SOURCES.header}: only ${items.length} action tags; the declaration form changed`,
		);
	return items;
}

/** The `+action` names of the CLI's `Action` enum. */
export function extractCliActions(text: string): SurfaceItem[] {
	const body = between(
		text,
		"pub const Action = enum {",
		"pub fn ",
		SOURCES.cli,
	);
	const items = [
		...body.matchAll(/^ {4}(?:@"([a-z][a-z0-9-]*)"|([a-z][a-z0-9_]*)),/gm),
	].map((m) => ({
		kind: "cli-action" as const,
		name: (m[1] ?? m[2]) as string,
		value: null,
		source: SOURCES.cli,
	}));
	if (items.length < 5)
		throw new Error(
			`${SOURCES.cli}: only ${items.length} CLI actions; the declaration form changed`,
		);
	return items;
}

const API_FUNCTION = /^GHOSTTY_API\b[^;(]*?\b(ghostty_[a-z0-9_]+)\s*\(/gm;

/** Functions a header exports with `GHOSTTY_API`. */
export function extractFunctions(
	text: string,
	kind: "app-function" | "vt-function",
	source: string,
	definitions = false,
): SurfaceItem[] {
	const code = definitions
		? text.replace(/\/\*[\s\S]*?\*\//g, " ").replace(/\/\/.*$/gm, "")
		: text;
	return [...code.matchAll(API_FUNCTION)].map((m) => ({
		kind,
		name: m[1] as string,
		value: definitions ? definition(code, m.index) : null,
		source,
	}));
}

function definition(code: string, start: number) {
	const end = code.indexOf(";", start);
	if (end < 0 || code.slice(start + 1, end).includes("GHOSTTY_API"))
		throw new Error("Incomplete exported definition");
	return code
		.slice(start, end)
		.replace(/^GHOSTTY_API\s+/, "")
		.replace(/\s+/g, " ")
		.replace(/\s*([(),*])\s*/g, "$1")
		.trim();
}

const CONSTANT =
	/^(?:#define (GHOSTTY_[A-Z0-9_]+)[ \t]+(\S.*)|[ \t]+(GHOSTTY_[A-Z0-9_]+)[ \t]*(?:=[ \t]*([^,\n]+))?(?:,|$))/gm;

/** The enum values and the macros with a value in a header: its options, modes and states. */
export function extractConstants(text: string, source: string): SurfaceItem[] {
	const code = text
		.replace(/\/\*[\s\S]*?\*\//g, "")
		.replace(/[ \t]*\/\/.*$/gm, "");
	return [...code.matchAll(CONSTANT)].map((m) => ({
		kind: "vt-constant",
		name: (m[1] ?? m[3]) as string,
		value: (m[2] ?? m[4])?.trim() ?? null,
		source,
	}));
}

/** Every surface item of one revision, from the files `SOURCES` names. */
export function extractSurface(
	files: Map<string, string>,
	definitions = false,
): SurfaceItem[] {
	const need = (path: string): string => {
		const text = files.get(path);
		if (text === undefined)
			throw new Error(
				`${path}: missing at this revision (renamed or removed upstream)`,
			);
		return text;
	};
	const header = need(SOURCES.header);
	const app = extractFunctions(
		header,
		"app-function",
		SOURCES.header,
		definitions,
	);
	if (app.length < 10)
		throw new Error(
			`${SOURCES.header}: only ${app.length} GHOSTTY_API functions`,
		);
	need(`${SOURCES.vt}.h`);
	const vt = [...files]
		.filter(
			([path]) =>
				underPrefix(path, `${SOURCES.vt}/`) || path === `${SOURCES.vt}.h`,
		)
		.sort(([a], [b]) => a.localeCompare(b))
		.flatMap(([path, text]) =>
			extractFunctions(text, "vt-function", path, definitions),
		);
	if (vt.length < 10)
		throw new Error(`${SOURCES.vt}: only ${vt.length} GHOSTTY_API functions`);
	return [
		...extractConfigKeys(need(SOURCES.config)),
		...extractKeybindActions(need(SOURCES.binding)),
		...extractActionTags(header),
		...extractCliActions(need(SOURCES.cli)),
		...app,
		...vt,
	];
}

/** The paths `extractSurface` reads: four files and every header under the VT directory. */
export function surfacePaths(all: string[]): string[] {
	return all
		.filter(
			(p) =>
				p === SOURCES.config ||
				p === SOURCES.binding ||
				p === SOURCES.header ||
				p === SOURCES.cli ||
				p === `${SOURCES.vt}.h` ||
				(underPrefix(p, `${SOURCES.vt}/`) && p.endsWith(".h")),
		)
		.sort();
}

export function itemKey(item: { kind: string; name: string }): string {
	return `${item.kind}.${item.name.replace(/[_@"]/g, "-")}`;
}

export interface SurfaceDiff {
	added: SurfaceItem[];
	removed: SurfaceItem[];
	changed: { before: SurfaceItem; after: SurfaceItem }[];
}

export function diffSurface(
	before: SurfaceItem[],
	after: SurfaceItem[],
): SurfaceDiff {
	const index = (items: SurfaceItem[]) =>
		new Map(items.map((i) => [`${i.kind}\t${i.name}`, i]));
	const a = index(before);
	const b = index(after);
	const diff: SurfaceDiff = { added: [], removed: [], changed: [] };
	for (const [key, item] of b) {
		const old = a.get(key);
		if (!old) diff.added.push(item);
		else if (old.value !== item.value)
			diff.changed.push({ before: old, after: item });
	}
	for (const [key, item] of a) if (!b.has(key)) diff.removed.push(item);
	return diff;
}

export interface SurfaceDecision {
	kind: string;
	name: string;
	decision: string;
	reason: string;
	line: number;
}

export function parseSurfaceDispositions(text: string): SurfaceDecision[] {
	const out: SurfaceDecision[] = [];
	text.split("\n").forEach((line, index) => {
		if (!line.trim() || line.startsWith("#")) return;
		const [kind, name, decision, reason, extra] = line.split("\t");
		if (!kind || !name || !decision || extra !== undefined) {
			throw new Error(
				`surface dispositions line ${index + 1}: want kind, name, decision and reason`,
			);
		}
		out.push({ kind, name, decision, reason: reason ?? "", line: index + 1 });
	});
	return out;
}

/** Findings for every addition with no valid disposition, and for every malformed disposition. */
export function surfaceGateFindings(
	added: SurfaceItem[],
	decisions: SurfaceDecision[],
): string[] {
	const findings: string[] = [];
	for (const d of decisions) {
		if (!(SURFACE_KINDS as readonly string[]).includes(d.kind))
			findings.push(
				`surface dispositions line ${d.line}: unknown kind ${d.kind}`,
			);
		if (!(SURFACE_DECISIONS as readonly string[]).includes(d.decision)) {
			findings.push(
				`surface dispositions line ${d.line}: decision ${d.decision} is not one of ${SURFACE_DECISIONS.join(", ")}`,
			);
		}
		if (d.reason.trim().length < 8)
			findings.push(
				`surface dispositions line ${d.line}: ${d.kind} ${d.name} needs a reason`,
			);
	}
	const have = new Set(decisions.map((d) => `${d.kind}\t${d.name}`));
	for (const item of added) {
		if (!have.has(`${item.kind}\t${item.name}`))
			findings.push(`added ${item.kind} ${item.name}: no disposition`);
	}
	return findings;
}

/**
 * Prints what changed between two revisions, then `RAN|<name>|` with the
 * counts when each addition has a disposition, else its findings.
 */
export function surfaceBump(
	name: string,
	before: { label: string; items: SurfaceItem[] },
	after: { label: string; items: SurfaceItem[] },
	dispositions: string,
): number {
	const diff = diffSurface(before.items, after.items);
	for (const i of diff.added)
		console.log(`ADDED|${i.kind}|${i.name}|${i.value ?? ""}`);
	for (const i of diff.removed) console.log(`REMOVED|${i.kind}|${i.name}`);
	for (const c of diff.changed)
		console.log(
			`CHANGED|${c.after.kind}|${c.after.name}|${c.before.value} -> ${c.after.value}`,
		);
	if (!existsSync(dispositions)) {
		console.log(`FAIL|surface dispositions file not found: ${dispositions}`);
		return 1;
	}
	const findings = surfaceGateFindings(
		diff.added,
		parseSurfaceDispositions(readFileSync(dispositions, "utf8")),
	);
	const tail = `from=${before.label} to=${after.label} added=${diff.added.length} removed=${diff.removed.length} changed=${diff.changed.length}`;
	for (const f of findings) console.log(`FAIL|${f}`);
	console.log(
		findings.length > 0
			? `FAIL|${name}|${tail} findings=${findings.length}`
			: `RAN|${name}|${tail} disposed=${diff.added.length} findings=0`,
	);
	return findings.length > 0 ? 1 : 0;
}
