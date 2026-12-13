// The zmx inputs the zmx trace, options and experiment read
// (`_docs/16-rebuild.md` → zmx and linked engines): the pins in
// `yen-terminal/.zmx-baseline` and `.ghostty-baseline`, the pinned zmx archive
// fetched into scratch and checked against its digest, and the source edits of
// `scripts/48-vendor-zmx.sh` read from the recipe text, never from memory.
//
// The archive is untrusted data: it is only extracted into a fresh folder and
// read; nothing from it runs except under `zig build` in the experiment.

import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { download, freshDir, mustRun, REPO_ROOT, run } from "./host";

export const RECIPE = "scripts/48-vendor-zmx.sh";
export const ZMX_BASELINE = "yen-terminal/.zmx-baseline";
export const ENGINE_BASELINE = "yen-terminal/.ghostty-baseline";
export const VENDORED_ZMX = "yen-terminal/customizations/vendor/zmx/zmx";
export const OWNER_DOC = "_docs/16-rebuild.md";

/** A `key=value` baseline file; comments and blank lines are skipped. */
export function parseBaseline(text: string): Record<string, string> {
	const out: Record<string, string> = {};
	for (const line of text.split("\n")) {
		if (line.startsWith("#") || !line.includes("=")) continue;
		const at = line.indexOf("=");
		out[line.slice(0, at)] = line.slice(at + 1);
	}
	return out;
}

export interface ZmxPin {
	upstream_repo: string;
	upstream_version: string;
	source_archive_url: string;
	source_commit: string;
	source_tarball_sha256: string;
	build_input_id: string;
	output_sha256: string;
	architecture: string;
}

const PIN_FIELDS = [
	"upstream_repo",
	"upstream_version",
	"source_archive_url",
	"source_commit",
	"source_tarball_sha256",
	"build_input_id",
	"output_sha256",
	"architecture",
] as const;

/** The zmx pin; a missing field fails. */
export function zmxPin(root: string = REPO_ROOT): ZmxPin {
	const fields = parseBaseline(readFileSync(join(root, ZMX_BASELINE), "utf8"));
	for (const f of PIN_FIELDS) {
		if (!fields[f]) throw new Error(`${ZMX_BASELINE} has no ${f}`);
	}
	return fields as unknown as ZmxPin;
}

/** The engine commit and archive digest the input id starts from. */
export function enginePin(root: string = REPO_ROOT): {
	commit: string;
	archive: string;
} {
	const fields = parseBaseline(
		readFileSync(join(root, ENGINE_BASELINE), "utf8"),
	);
	const commit = fields.upstream_commit ?? "";
	const archive = fields.source_archive_sha256 ?? "";
	if (!/^[0-9a-f]{40}$/.test(commit) || !/^[0-9a-f]{64}$/.test(archive)) {
		throw new Error(
			`${ENGINE_BASELINE} lacks upstream_commit or source_archive_sha256`,
		);
	}
	return { commit, archive };
}

/**
 * Download the pinned zmx archive into a fresh folder under `work`, require
 * its digest and extract it into another fresh folder. Returns the archive
 * path and the source tree.
 */
export function fetchZmxSource(
	work: string,
	pin: ZmxPin,
): { archive: string; tree: string } {
	const got = download(
		pin.source_archive_url,
		work,
		"zmx-archive",
		pin.source_tarball_sha256,
	);
	return { archive: got.path, tree: extractZmx(got.path, work, pin) };
}

/** Extract a verified zmx archive into a fresh folder; return the source tree. */
export function extractZmx(archive: string, work: string, pin: ZmxPin): string {
	const dir = freshDir(work, "zmx-src");
	mustRun("tar", ["-xzf", archive, "-C", dir]);
	return join(dir, `zmx-${pin.source_commit}`);
}

// ---------------------------------------------------------------- recipe text

/** A shell function's whole text, `name() {` to the closing brace at column 0. */
export function shellFunction(text: string, name: string): string {
	const m = new RegExp(`^${name}\\(\\) \\{[\\s\\S]*?^\\}`, "m").exec(text);
	if (!m) throw new Error(`${RECIPE} no longer defines ${name}`);
	return m[0];
}

/**
 * Split shell text into commands of words, honoring single quotes, double
 * quotes with backslash escapes and backslash-newline continuations. Enough
 * for the recipe's `patch_anchor` calls; it does not expand anything.
 */
export function shellWords(text: string): string[][] {
	const state = new WordState();
	for (let i = 0; i < text.length; i++) i = state.step(text, i);
	state.endCommand();
	return state.commands;
}

class WordState {
	commands: string[][] = [];
	private words: string[] = [];
	private word: string | null = null;

	private add(value: string): void {
		this.word = (this.word ?? "") + value;
	}

	private endWord(): void {
		if (this.word !== null) this.words.push(this.word);
		this.word = null;
	}

	endCommand(): void {
		this.endWord();
		if (this.words.length > 0) this.commands.push(this.words);
		this.words = [];
	}

	/** Consume the character at `i`; return the index of the last one used. */
	step(text: string, i: number): number {
		const c = text[i] as string;
		if (c === "\\" && text[i + 1] === "\n") return i + 1;
		if (c === "'") {
			const end = text.indexOf("'", i + 1);
			this.add(text.slice(i + 1, end));
			return end;
		}
		if (c === '"') {
			const [value, end] = doubleQuoted(text, i + 1);
			this.add(value);
			return end;
		}
		if (c === "\n" || c === ";") this.endCommand();
		else if (c === " " || c === "\t") this.endWord();
		else this.add(c);
		return i;
	}
}

function doubleQuoted(text: string, start: number): [string, number] {
	let out = "";
	for (let i = start; i < text.length; i++) {
		const c = text[i] as string;
		if (c === '"') return [out, i];
		if (c === "\\" && '"\\$`'.includes(text[i + 1] ?? "")) {
			out += text[i + 1];
			i++;
		} else out += c;
	}
	throw new Error("unterminated double quote in recipe text");
}

export interface RecipeEdit {
	/** `zmx-patch:<file>#<n>`, the key `05-source-inventory.ts` uses. */
	key: string;
	file: string;
	/** The text the edit looks for; the zon edit is a regular expression. */
	anchor: string;
	replacement: string;
	/** The fewest occurrences the recipe requires before it fails closed. */
	min_count: number;
	kind: "regex" | "replace-all";
	why: string;
}

/**
 * The header comment's "Source edits" list: one entry per item, each with its
 * file and its reason, in the order the recipe states them.
 */
export function headerReasons(text: string): { file: string; why: string }[] {
	const block = /# Source edits[^\n]*\n([\s\S]*?)\n#\n/.exec(text)?.[1] ?? "";
	const items: { file: string; why: string }[] = [];
	for (const line of block.split("\n")) {
		const body = line.replace(/^#/, "");
		const start = /^ {3}(\S+)\s{2,}(.+)$/.exec(body);
		if (start)
			items.push({ file: start[1] as string, why: start[2] as string });
		else if (items.length > 0 && body.trim())
			(items.at(-1) as { why: string }).why += ` ${body.trim()}`;
	}
	if (items.length === 0) throw new Error(`${RECIPE} has no Source edits list`);
	return items;
}

function reasonFor(
	reasons: { file: string; why: string }[],
	file: string,
	index: number,
	total: number,
): string {
	const own = reasons.filter((r) => r.file === file);
	if (own.length === total) return (own[index] as { why: string }).why;
	if (own.length === 1) return (own[0] as { why: string }).why;
	throw new Error(
		`${RECIPE}: ${file} has ${total} edits but ${own.length} reasons in the header`,
	);
}

/** Every edit `patch_zmx_source` makes, in order, with its stated reason. */
export function recipeEdits(text: string): RecipeEdit[] {
	const body = shellFunction(text, "patch_zmx_source");
	const raw: Omit<RecipeEdit, "key" | "why">[] = [];
	const zon = /re\.subn\(r"([^"]+)", '([^']+)'/.exec(body);
	if (!zon || !body.includes('"$source_dir/build.zig.zon"'))
		throw new Error(`${RECIPE}: the build.zig.zon edit is not where expected`);
	raw.push({
		file: "build.zig.zon",
		anchor: zon[1] as string,
		replacement: zon[2] as string,
		min_count: 1,
		kind: "regex",
	});
	for (const words of shellWords(body)) {
		if (words[0] !== "patch_anchor") continue;
		const [, path, anchor, replacement, min] = words;
		if (
			!path?.startsWith("$source_dir/") ||
			anchor === undefined ||
			replacement === undefined
		)
			throw new Error(`${RECIPE}: unreadable patch_anchor call`);
		raw.push({
			file: path.slice("$source_dir/".length),
			anchor,
			replacement,
			min_count: Number(min),
			kind: "replace-all",
		});
	}
	const reasons = headerReasons(text);
	const totals = new Map<string, number>();
	for (const e of raw) totals.set(e.file, (totals.get(e.file) ?? 0) + 1);
	const seen = new Map<string, number>();
	return raw.map((e) => {
		const n = seen.get(e.file) ?? 0;
		seen.set(e.file, n + 1);
		return {
			...e,
			key: `zmx-patch:${e.file}#${n + 1}`,
			why: reasonFor(reasons, e.file, n, totals.get(e.file) ?? 0),
		};
	});
}

/** The recipe's fixed build facts, read from its text. */
export function recipeBuild(text: string): {
	build_root: string;
	lock: string;
	zig_args: string[];
	engine_copy: string;
	upstream_name_check: string;
} {
	const root = /^ZMX_BUILD_ROOT="([^"]+)"/m.exec(text)?.[1];
	const lock = /^ZMX_BUILD_LOCK="([^"]+)"/m.exec(text)?.[1];
	const build =
		/zig build (-Doptimize=\S+) (-Dtarget=)"\$zig_target" (--prefix)/.exec(
			text,
		);
	const target = /build_arch_binary "\$ZMX_BUILD_ROOT" "([^"]+)"/.exec(
		text,
	)?.[1];
	const copy = /cp -cRp "\$ENGINE_DIR" "\$ZMX_BUILD_ROOT\/([^"]+)"/.exec(
		text,
	)?.[1];
	// The name gate counts every string (a quiet grep under pipefail reads a
	// match as a pass), and it counts only while build_zmx calls it.
	const body = (name: string) =>
		new RegExp(`^${name}\\(\\) \\{[\\s\\S]*?^\\}`, "m").exec(text)?.[0] ?? "";
	const called = body("build_zmx").includes('zmx_build_name_free "$arm64" ||');
	const counted = /(zmx_strings_count "\$1" "ghostty" i)/.exec(
		body("zmx_build_name_free"),
	)?.[1];
	const check = called ? counted : undefined;
	if (!root || !lock || !build || !target || !copy || !check)
		throw new Error(
			`${RECIPE}: build root, lock, zig flags, engine copy or name check moved`,
		);
	return {
		build_root: root,
		lock: lock.replace("$ZMX_BUILD_ROOT", root),
		zig_args: [
			"build",
			build[1] as string,
			`${build[2]}${target}`,
			build[3] as string,
			"<build root>/out-arm64",
		],
		engine_copy: `yen-terminal/ghostty -> <build root>/${copy}`,
		upstream_name_check: check,
	};
}

/** Count non-overlapping occurrences of `needle`. */
export function occurrences(haystack: string, needle: string): number {
	if (needle.length === 0) return 0;
	let n = 0;
	for (
		let at = haystack.indexOf(needle);
		at >= 0;
		at = haystack.indexOf(needle, at + needle.length)
	)
		n++;
	return n;
}

/** Run the recipe's own edits on a scratch copy, from an empty environment. */
export function applyRecipeEdits(work: string, tree: string, id: string): void {
	const text = readFileSync(join(REPO_ROOT, RECIPE), "utf8");
	const script = join(freshDir(work, "zmx-recipe-edits"), "patch.sh");
	writeFileSync(
		script,
		`set -euo pipefail\nENGINE_ID=${JSON.stringify(id)}\n${shellFunction(text, "patch_anchor")}\n${shellFunction(text, "patch_zmx_source")}\npatch_zmx_source "$1"\n`,
	);
	const result = run("/bin/bash", [script, tree], {
		env: {
			NODE_ENV: "production",
			PATH: "/usr/bin:/bin",
			HOME: join(work, "no-home"),
			LC_ALL: "C",
		},
	});
	if (result.status !== 0)
		throw new Error(`recipe edits failed: ${result.stderr.slice(0, 400)}`);
}
