// Per-file call sites of every used engine item, read from the generated
// mirror (`_docs/16-rebuild.md` → Terminal adapter and capability
// assignment). The `ESU` rows carry only totals by file owner; the adapter
// operations need each file's count to name their largest callers. The counting
// rules repeat those of `engine-used.ts`, and `siteFindings` fails when any
// item's per-file sum differs from its `ESU` totals, so the two cannot drift.

import type { Row } from "../../lib/rebuild-data";
import { sha256 } from "../../lib/rebuild-data";
import {
	KEY_TABLE,
	type MirrorInputs,
	parseBindingActions,
	parseKeyTable,
	type SwiftFile,
	type SwiftOwner,
} from "./engine-used";

export interface FileSites {
	path: string;
	count: number;
}

export interface SiteFile {
	path: string;
	owner: SwiftOwner;
	sha256: string;
}

function countWord(code: string, word: string): number {
	return code.match(new RegExp(`\\b${word}\\b`, "g"))?.length ?? 0;
}

const KEY_DECL = /let key = "([^"]+)"/;
const KEY_LOOKBACK = 15;

function configKeys(file: SwiftFile): string[] {
	const keys: string[] = [];
	file.code.split("\n").forEach((line, index) => {
		if (!/\byen_config_get\s*\(/.test(line)) return;
		for (let k = index; k >= Math.max(0, index - KEY_LOOKBACK); k--) {
			const m = file.lines[k]?.match(KEY_DECL);
			if (m) {
				keys.push(m[1] as string);
				return;
			}
		}
	});
	return keys;
}

const ACTION_CONTEXT =
	/\blet action\b|\baction\s*(?:[:=]|!=)|\bkeybind\(|binding_action|keybindTrigger|performAction\(|syncMenuShortcut\(/;

function bindingNames(file: SwiftFile, known: Set<string>): string[] {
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

function registersCallback(file: SwiftFile, cb: string): boolean {
	const open = file.code.indexOf("yen_runtime_config_s(");
	if (open < 0) return false;
	let depth = 0;
	for (let k = open; k < file.code.length; k++) {
		if (file.code[k] === "(") depth++;
		if (file.code[k] === ")") depth--;
		if (depth === 0 && file.code[k] === ")") {
			return new RegExp(`\\b${cb}:`).test(file.code.slice(open, k));
		}
	}
	return false;
}

function add(map: Map<string, Map<string, number>>, id: string, path: string) {
	const files = map.get(id) ?? new Map<string, number>();
	files.set(path, (files.get(path) ?? 0) + 1);
	map.set(id, files);
}

function namedCounts(
	inputs: MirrorInputs,
	used: Row[],
): Map<string, Map<string, number>> {
	const out = new Map<string, Map<string, number>>();
	const byName = (kind: string) =>
		new Map(
			used.filter((r) => r.kind === kind).map((r) => [String(r.name), r.id]),
		);
	const bindings = byName("binding-action");
	const keys = byName("config-key");
	const known = new Set([
		...parseBindingActions(inputs.binding),
		...parseKeyTable(
			inputs.files.find((f) => f.path === KEY_TABLE)?.lines.join("\n") ?? "",
		),
	]);
	for (const file of inputs.files) {
		for (const name of bindingNames(file, known)) {
			const id = bindings.get(name);
			if (id) add(out, String(id), file.path);
		}
		for (const key of configKeys(file)) {
			const id = keys.get(key);
			if (id) add(out, String(id), file.path);
		}
	}
	return out;
}

function headerCounts(
	files: SwiftFile[],
	used: Row[],
): Map<string, Map<string, number>> {
	const out = new Map<string, Map<string, number>>();
	for (const row of used) {
		const files_ = new Map<string, number>();
		for (const file of files) {
			const n = headerSiteCount(row, file);
			if (n > 0) files_.set(file.path, n);
		}
		if (files_.size > 0) out.set(String(row.id), files_);
	}
	return out;
}

function headerSiteCount(row: Row, file: SwiftFile): number {
	if (row.kind === "function" || row.kind === "action-tag") {
		return countWord(file.code, String(row.mirror_name));
	}
	if (row.kind === "callback") {
		return registersCallback(file, String(row.name)) ? 1 : 0;
	}
	return 0;
}

/** Per-file site counts of each used `ESU` item, keyed by `ESU` id. */
export function itemSites(
	inputs: MirrorInputs,
	used: Row[],
): Record<string, FileSites[]> {
	const usedRows = used.filter((r) => r.used === true);
	const merged = new Map([
		...headerCounts(inputs.files, usedRows),
		...namedCounts(inputs, usedRows),
	]);
	const out: Record<string, FileSites[]> = {};
	for (const row of usedRows) {
		const files = merged.get(String(row.id)) ?? new Map<string, number>();
		out[String(row.id)] = [...files.entries()]
			.map(([path, count]) => ({ path, count }))
			.sort((a, b) => (a.path < b.path ? -1 : 1));
	}
	return out;
}

/** The owner and digest of each Swift file that holds a site. */
export function siteFiles(
	inputs: MirrorInputs,
	sites: Record<string, FileSites[]>,
): SiteFile[] {
	const paths = new Set(
		Object.values(sites).flatMap((list) => list.map((s) => s.path)),
	);
	return inputs.files
		.filter((f) => paths.has(f.path))
		.map((f) => ({
			path: f.path,
			owner: f.owner,
			sha256: sha256(f.lines.join("\n")),
		}));
}

/** Non-blank Swift lines under `macos/Sources` by file owner. */
export function swiftLines(files: SwiftFile[]): Record<SwiftOwner, number> {
	const out: Record<SwiftOwner, number> = { inherited: 0, patched: 0, yen: 0 };
	for (const file of files) {
		out[file.owner] += file.lines.filter((l) => l.trim().length > 0).length;
	}
	return out;
}

/** Each used item whose per-file sum by owner differs from its `ESU` totals. */
export function siteFindings(
	used: Row[],
	sites: Record<string, FileSites[]>,
	files: SiteFile[],
): string[] {
	const owner = new Map(files.map((f) => [f.path, f.owner]));
	const problems: string[] = [];
	for (const row of used.filter((r) => r.used === true)) {
		const sum: Record<SwiftOwner, number> = {
			inherited: 0,
			patched: 0,
			yen: 0,
		};
		for (const s of sites[String(row.id)] ?? []) {
			const o = owner.get(s.path);
			if (!o) problems.push(`${row.id}: ${s.path} has no owner`);
			else sum[o] += s.count;
		}
		const want = `${row.sites_inherited}/${row.sites_patched}/${row.sites_yen}`;
		const got = `${sum.inherited}/${sum.patched}/${sum.yen}`;
		if (want !== got) {
			problems.push(`${row.id}: sites ${got} differ from ESU ${want}`);
		}
	}
	return problems;
}
