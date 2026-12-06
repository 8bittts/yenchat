// Extract the engine surface YEN's app uses today from the generated mirror
// (`_docs/16-rebuild.md` → Engine surface). Pure apart from reading files, so
// `scripts/rebuild/30-engine-used-surface.ts` writes the rows and
// `tests/193-rebuild-engine-surface.test.ts` re-derives them from the mirror.

import { lstatSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { type Row, sha256 } from "../../lib/rebuild-data";
import { lexSwift } from "./swift-lex";

export const MIRROR_DIR = "yen-terminal/ghostty";
export const SWIFT_ROOT = "macos/Sources";
export const EMBEDDER_HEADER = "include/yen.h";
export const BINDING_SOURCE = "src/input/Binding.zig";
export const CLI_SOURCE = "src/cli/yen.zig";
export const KEY_TABLE = `${SWIFT_ROOT}/Features/Settings/KeybindRegistry.swift`;
export const USED_SET_FILE = "rows/engine-used.jsonl";
export const UPSTREAM_SWIFT_FILE = "rebuild/engine-surface/upstream-swift.json";
export const USED_RECORD_FILE = "rebuild/engine-surface/used.json";
const OWNER_DOC = "_docs/16-rebuild.md";

export type SwiftOwner = "inherited" | "patched" | "yen";

export interface SwiftFile {
	path: string;
	owner: SwiftOwner;
	code: string;
	lines: string[];
	literals: { line: number; text: string }[];
}

export interface EmbedderHeader {
	functions: string[];
	tags: string[];
	callbacks: string[];
}

/**
 * The text substitutions `scripts/lib/overlay-phases/01-branding.sh`,
 * `user-urls.sed` and `05-emoji.sh` apply to every upstream Swift file, so an
 * upstream file the overlays never touched compares equal to its mirror copy.
 */
export function brandUpstream(text: string): string {
	return text
		.replace(/GHOSTTY/g, "YEN")
		.replace(/Ghostty/g, "YEN")
		.replace(/ghostty/g, "yen")
		.replace(/com\.mitchellh\.yen/g, "com.yenchat.yen")
		.replace(/com\.mitchellh\./g, "com.yenchat.")
		.replace(/https:\/\/yen\.org/g, "https://yen.chat")
		.replace(
			/https:\/\/(tip|release)\.files\.yen\.org\/appcast\.xml/g,
			"https://yen.chat/stable/appcast.xml",
		)
		.replace(/"👻 YEN"/g, '"YEN"')
		.replace(/"👻"/g, '"YEN"');
}

/** Every regular `.swift` file under `dir`, as paths relative to `root`; symlinks are skipped. */
export function listSwift(root: string, dir: string): string[] {
	const out: string[] = [];
	for (const name of readdirSync(join(root, dir))) {
		const rel = `${dir}/${name}`;
		const stat = lstatSync(join(root, rel));
		if (stat.isSymbolicLink()) continue;
		if (stat.isDirectory()) out.push(...listSwift(root, rel));
		else if (name.endsWith(".swift")) out.push(rel);
	}
	return out.sort();
}

/** Branded upstream Swift digests at the engine pin, keyed by upstream path. */
export function upstreamSwiftDigests(
	upstreamRoot: string,
): Record<string, string> {
	const out: Record<string, string> = {};
	for (const path of listSwift(upstreamRoot, SWIFT_ROOT)) {
		out[path] = sha256(
			brandUpstream(readFileSync(join(upstreamRoot, path), "utf8")),
		);
	}
	return out;
}

/**
 * The digests as `{ path, sha256 }` entries sorted by path, so no line pairs a
 * file name with its digest (a name such as `KeybindIntent.swift` would read
 * as a key assignment to a secret scanner).
 */
export function digestEntries(
	digests: Record<string, string>,
): { path: string; sha256: string }[] {
	return Object.keys(digests)
		.sort()
		.map((path) => ({ path, sha256: digests[path] as string }));
}

export function digestMap(
	entries: { path: string; sha256: string }[],
): Record<string, string> {
	return Object.fromEntries(entries.map((e) => [e.path, e.sha256]));
}

/** Upstream paths a mirror path may have come from, after `02-renames.sh`. */
export function upstreamCandidates(path: string): string[] {
	const dirs = [path, path.replace("/Sources/YEN/", "/Sources/Ghostty/")];
	const out: string[] = [];
	for (const candidate of dirs) {
		out.push(candidate);
		const slash = candidate.lastIndexOf("/");
		const base = candidate.slice(slash + 1);
		if (base.includes("YEN")) {
			out.push(
				`${candidate.slice(0, slash + 1)}${base.replace("YEN", "Ghostty")}`,
			);
		}
	}
	return [...new Set(out)];
}

export function swiftOwner(
	path: string,
	text: string,
	upstream: Record<string, string>,
): SwiftOwner {
	const match = upstreamCandidates(path).find((c) => c in upstream);
	if (!match) return "yen";
	return upstream[match] === sha256(text) ? "inherited" : "patched";
}

export function readSwiftFiles(
	mirror: string,
	upstream: Record<string, string>,
): SwiftFile[] {
	return listSwift(mirror, SWIFT_ROOT).map((path) => {
		const text = readFileSync(join(mirror, path), "utf8");
		const lexed = lexSwift(text);
		return {
			path,
			owner: swiftOwner(path, text, upstream),
			code: lexed.code,
			lines: text.split("\n"),
			literals: lexed.literals,
		};
	});
}

function enumBody(text: string, name: string): string {
	const end = text.indexOf(`} ${name};`);
	const start = text.lastIndexOf("typedef enum {", end);
	if (end < 0 || start < 0) throw new Error(`enum ${name} not found`);
	return text.slice(start, end);
}

/** Functions, action tags and runtime callbacks the embedder header declares. */
export function parseEmbedderHeader(text: string): EmbedderHeader {
	const functions = [
		...text.matchAll(/^YEN_API\b[^;(]*?\b(yen_[a-z0-9_]+)\s*\(/gm),
	].map((m) => m[1] as string);
	const tags = [
		...enumBody(text, "yen_action_tag_e").matchAll(/\b(YEN_ACTION_[A-Z_]+)/g),
	].map((m) => m[1] as string);
	const runtime = text.slice(
		text.lastIndexOf(
			"typedef struct {",
			text.indexOf("} yen_runtime_config_s;"),
		),
		text.indexOf("} yen_runtime_config_s;"),
	);
	const callbacks = [...runtime.matchAll(/\b([a-z_]+_cb)\s*;/g)].map(
		(m) => m[1] as string,
	);
	if (functions.length === 0 || tags.length === 0 || callbacks.length === 0) {
		throw new Error("embedder header parse found an empty list");
	}
	return {
		functions: [...new Set(functions)].sort(),
		tags: [...new Set(tags)],
		callbacks,
	};
}

/** The engine's binding action names: the fields of `Binding.Action`. */
export function parseBindingActions(zig: string): string[] {
	const start = zig.indexOf("pub const Action = union(enum) {");
	const end = zig.indexOf("pub const Key = @typeInfo(Action)", start);
	if (start < 0 || end < 0) throw new Error("Binding.Action not found");
	const names = [
		...zig.slice(start, end).matchAll(/^ {4}([a-z_][a-z0-9_]*)\s*[,:]/gm),
	].map((m) => m[1] as string);
	if (names.length === 0) throw new Error("Binding.Action has no fields");
	return names;
}

/** The engine CLI `+action` names and their tier from `src/cli/yen.zig`. */
export function parseCliActions(zig: string): { name: string; tier: string }[] {
	const start = zig.indexOf("pub const Action = enum {");
	const end = zig.indexOf("pub fn tier", start);
	if (start < 0 || end < 0) throw new Error("cli Action not found");
	const names = [
		...zig.slice(start, end).matchAll(/^ {4}(?:@"([a-z-]+)"|([a-z]+)),/gm),
	].map((m) => (m[1] ?? m[2]) as string);
	const tierBody = zig.slice(end, zig.indexOf("}", zig.indexOf("switch", end)));
	const tierOf = (name: string): string => {
		const line = tierBody
			.split("\n")
			.find((l) => l.includes(`.@"${name}"`) || l.includes(`.${name} `));
		const m = line?.match(/=>\s*\.([a-z]+)/);
		return m ? (m[1] as string) : "public";
	};
	return names.map((name) => ({ name, tier: tierOf(name) }));
}

/** YEN's own key table: the first argument of each `keybind("...")` entry. */
export function parseKeyTable(text: string): string[] {
	return [...text.matchAll(/\bkeybind\(\s*"([a-z_0-9]+)(?::[^"]*)?"/g)].map(
		(m) => m[1] as string,
	);
}

export function upstreamName(name: string): string {
	return name.replace(/^yen_/, "ghostty_").replace(/^YEN_/, "GHOSTTY_");
}

export function idKey(kind: string, name: string): string {
	return `${kind}.${name.replace(/^\+/, "").replace(/[_@"]/g, "-")}`;
}

interface Tally {
	inherited: number;
	patched: number;
	yen: number;
	files: Set<string>;
}

function emptyTally(): Tally {
	return { inherited: 0, patched: 0, yen: 0, files: new Set() };
}

function addSites(tally: Tally, file: SwiftFile, count: number): void {
	if (count === 0) return;
	tally[file.owner] += count;
	tally.files.add(file.path);
}

function countWord(code: string, word: string): number {
	return code.match(new RegExp(`\\b${word}\\b`, "g"))?.length ?? 0;
}

const KEY_DECL = /let key = "([^"]+)"/;
const KEY_LOOKBACK = 15;

/** The key each `yen_config_get` call reads: the nearest `let key = "..."` above it. */
function configKeySites(file: SwiftFile): string[] {
	const keys: string[] = [];
	const codeLines = file.code.split("\n");
	codeLines.forEach((line, index) => {
		if (!/\byen_config_get\s*\(/.test(line)) return;
		for (let k = index; k >= Math.max(0, index - KEY_LOOKBACK); k--) {
			const m = file.lines[k]?.match(KEY_DECL);
			if (m) {
				keys.push(m[1] as string);
				return;
			}
		}
		throw new Error(`${file.path}:${index + 1}: yen_config_get without a key`);
	});
	return keys;
}

// Code (strings and comments blanked) that hands a string to the engine or to
// YEN's key table as a binding action.
const ACTION_CONTEXT =
	/\blet action\b|\baction\s*(?:[:=]|!=)|\bkeybind\(|binding_action|keybindTrigger|performAction\(|syncMenuShortcut\(/;

/**
 * Binding action names in string literals whose line, or the line above it
 * for a call split across lines, passes the literal as a binding action.
 */
function bindingSites(file: SwiftFile, known: Set<string>): string[] {
	const codeLines = file.code.split("\n");
	const out: string[] = [];
	for (const literal of file.literals) {
		const head = literal.text.split(/[:\\]/)[0] as string;
		if (!known.has(head)) continue;
		const here = codeLines[literal.line - 1] ?? "";
		const above = codeLines[literal.line - 2] ?? "";
		if (ACTION_CONTEXT.test(here) || /\bkeybind\(\s*$/.test(above)) {
			out.push(head);
		}
	}
	return out;
}

/** The labels the app passes in its `yen_runtime_config_s(...)` initializer. */
function registeredCallbacks(file: SwiftFile, callbacks: string[]): string[] {
	const open = file.code.indexOf("yen_runtime_config_s(");
	if (open < 0) return [];
	let depth = 0;
	let end = open;
	for (let k = open; k < file.code.length; k++) {
		if (file.code[k] === "(") depth++;
		if (file.code[k] === ")") depth--;
		if (depth === 0 && file.code[k] === ")") {
			end = k;
			break;
		}
	}
	const body = file.code.slice(open, end);
	return callbacks.filter((cb) => new RegExp(`\\b${cb}:`).test(body));
}

interface UsedItem {
	kind: string;
	name: string;
	mirror_name: string | null;
	origin: string;
	tier: string | null;
	tally: Tally;
}

function item(
	kind: string,
	name: string,
	mirrorName: string | null,
	origin: string,
	tier: string | null = null,
): UsedItem {
	return {
		kind,
		name,
		mirror_name: mirrorName,
		origin,
		tier,
		tally: emptyTally(),
	};
}

function toRow(entry: UsedItem): Row {
	const { tally } = entry;
	const sites = tally.inherited + tally.patched + tally.yen;
	return {
		evidence: "source-inspected",
		files: [...tally.files].sort(),
		id: `ESU-${idKey(entry.kind, entry.name)}`,
		kind: entry.kind,
		mirror_name: entry.mirror_name,
		name: entry.name,
		origin: entry.origin,
		owner: OWNER_DOC,
		sites_inherited: tally.inherited,
		sites_patched: tally.patched,
		sites_yen: tally.yen,
		tier: entry.tier,
		used: entry.kind === "cli-action" ? entry.tier !== "internal" : sites > 0,
	};
}

export interface MirrorInputs {
	header: string;
	binding: string;
	cli: string;
	files: SwiftFile[];
}

export function readMirrorInputs(
	mirror: string,
	upstream: Record<string, string>,
): MirrorInputs {
	return {
		header: readFileSync(join(mirror, EMBEDDER_HEADER), "utf8"),
		binding: readFileSync(join(mirror, BINDING_SOURCE), "utf8"),
		cli: readFileSync(join(mirror, CLI_SOURCE), "utf8"),
		files: readSwiftFiles(mirror, upstream),
	};
}

function headerItems(header: EmbedderHeader, files: SwiftFile[]): UsedItem[] {
	const items: UsedItem[] = [];
	for (const fn of header.functions) {
		const entry = item("function", upstreamName(fn), fn, "embedder-header");
		for (const file of files)
			addSites(entry.tally, file, countWord(file.code, fn));
		items.push(entry);
	}
	for (const tag of header.tags) {
		const entry = item("action-tag", upstreamName(tag), tag, "embedder-header");
		for (const file of files)
			addSites(entry.tally, file, countWord(file.code, tag));
		items.push(entry);
	}
	for (const cb of header.callbacks) {
		const entry = item("callback", cb, cb, "embedder-header");
		for (const file of files) {
			addSites(entry.tally, file, registeredCallbacks(file, [cb]).length);
		}
		items.push(entry);
	}
	return items;
}

function bindingItems(inputs: MirrorInputs): UsedItem[] {
	const engine = parseBindingActions(inputs.binding);
	const table = inputs.files.find((f) => f.path === KEY_TABLE);
	if (!table) throw new Error(`${KEY_TABLE} not found`);
	const yenOnly = parseKeyTable(table.lines.join("\n")).filter(
		(name) => !engine.includes(name),
	);
	const entries = new Map<string, UsedItem>();
	for (const name of engine) {
		entries.set(name, item("binding-action", name, null, "engine-binding"));
	}
	for (const name of yenOnly) {
		entries.set(name, item("binding-action", name, null, "yen-key-table"));
	}
	const known = new Set(entries.keys());
	for (const file of inputs.files) {
		for (const name of bindingSites(file, known)) {
			addSites((entries.get(name) as UsedItem).tally, file, 1);
		}
	}
	return [...entries.values()];
}

function configItems(files: SwiftFile[]): UsedItem[] {
	const entries = new Map<string, UsedItem>();
	for (const file of files) {
		for (const key of configKeySites(file)) {
			const entry =
				entries.get(key) ?? item("config-key", key, null, "yen_config_get");
			addSites(entry.tally, file, 1);
			entries.set(key, entry);
		}
	}
	return [...entries.values()];
}

function cliItems(cli: string): UsedItem[] {
	return parseCliActions(cli).map((a) =>
		item("cli-action", `+${a.name}`, null, "engine-cli", a.tier),
	);
}

/** Every used-surface row, from the mirror's sources and the upstream digests. */
export function usedSurfaceRows(inputs: MirrorInputs): Row[] {
	const header = parseEmbedderHeader(inputs.header);
	return [
		...headerItems(header, inputs.files),
		...bindingItems(inputs),
		...configItems(inputs.files),
		...cliItems(inputs.cli),
	].map(toRow);
}

/** Swift file counts by owner, for the summary record. */
export function ownerCounts(files: SwiftFile[]): Record<SwiftOwner, number> {
	const out: Record<SwiftOwner, number> = { inherited: 0, patched: 0, yen: 0 };
	for (const file of files) out[file.owner]++;
	return out;
}

export interface KindSummary {
	listed: number;
	used: number;
	sites_inherited: number;
	sites_patched: number;
	sites_yen: number;
}

/** Per-kind totals of the used-surface rows. */
export function usedSummary(rows: Row[]): Record<string, KindSummary> {
	const out: Record<string, KindSummary> = {};
	for (const row of rows) {
		const kind = String(row.kind);
		out[kind] ??= {
			listed: 0,
			used: 0,
			sites_inherited: 0,
			sites_patched: 0,
			sites_yen: 0,
		};
		const s = out[kind];
		s.listed++;
		if (row.used === true) s.used++;
		s.sites_inherited += Number(row.sites_inherited);
		s.sites_patched += Number(row.sites_patched);
		s.sites_yen += Number(row.sites_yen);
	}
	return out;
}
