// The path-dependent gate model (`_docs/16-rebuild.md` → Build
// responsibilities): one `PDG` row per gate predicate whose input is in the
// generated tree or in a folder the tracked host takes over, with what the
// gate does when the path is absent, the negative test that guards it today
// and what must change when the input moves.

import type { Row } from "../../lib/rebuild-data";
import { sha256 } from "../../lib/rebuild-data";
import type { Behavior, ExtraSite, GateRule } from "./duty-gate-rules";
import type { OverlaySite } from "./duty-scan";
import { normalize } from "./gate-predicates";

export type Effect =
	| "absence-required"
	| "fails"
	| "not-a-gate"
	| "passes"
	| "passes-guarded"
	| "records"
	| "skips";

export type Target =
	| "engine"
	| "overlay-source"
	| "product"
	| "project"
	| "vendor";

const EFFECT: Record<Behavior, Effect> = {
	"absence-required": "absence-required",
	fails: "fails",
	"fails-unless-opt-out": "fails",
	guarded: "passes-guarded",
	"not-a-gate": "not-a-gate",
	passes: "passes",
	records: "records",
	reports: "passes",
	"skips-recorded": "skips",
};

export function effectOf(behavior: Behavior): Effect {
	return EFFECT[behavior];
}

/** The folder class of a path, or of a predicate whose path is a variable. */
export function targetOf(path: string, ref: string): Target {
	const p = path.startsWith("yen-terminal/") ? path : ref;
	if (
		p.startsWith("yen-terminal/overlays/macos") ||
		p.startsWith("overlays/macos")
	)
		return "overlay-source";
	if (/customizations\/vendor|vendor|zmx/i.test(p)) return "vendor";
	if (/^yen-terminal\/ghostty\/(zig-out|macos\/build)(\/|$)/.test(p))
		return "product";
	if (/^yen-terminal\/ghostty\/macos(\/|$)/.test(p)) return "project";
	return "engine";
}

const OVERLAY_PIPELINE =
	/^(scripts\/lib\/overlay-|yen-terminal\/apply-overlays\.sh|scripts\/04-verify-branding\.sh|scripts\/lib\/ghostty-paths\.sh|scripts\/10-update-ghostty\.sh)/;

/** What must change when the input moves to the tracked host. */
export function onMove(target: Target, file: string): string {
	if (target === "vendor")
		return "Nothing: both pipelines read the same vendored path.";
	if (target === "engine")
		return "Nothing in Phase 3: the engine still builds from the mirror; repoint or retire it when a direct backend links the pinned library.";
	if (target === "product")
		return "Repoint the path to the tracked host's product and keep the predicate and its failure.";
	if (target === "overlay-source")
		return "Repoint the path to the tracked project's copy of the file, or prove both pipelines compile the one tracked path.";
	return OVERLAY_PIPELINE.test(file)
		? "Nothing until cutover: the reference pipeline keeps it; Phase 6 retires it with the overlay step."
		: "Repoint the path to the tracked project's file, or retire the gate when the reference pipeline retires.";
}

export interface TestBlock {
	file: string;
	name: string;
	body: string;
}

const TEST_START = /^\s*(?:test|it)(?:\.\w+)?\(\s*(["'`])((?:\\.|(?!\1).)*)\1/;

/** Split a test file into named blocks: from one `test(`/`it(` line to the next. */
export function testBlocks(file: string, text: string): TestBlock[] {
	const lines = text.split("\n");
	const out: TestBlock[] = [];
	let current: TestBlock | null = null;
	for (const line of lines) {
		const m = TEST_START.exec(line);
		if (m) {
			if (current) out.push(current);
			current = { file, name: m[2] as string, body: "" };
		}
		if (current) current.body += `${line}\n`;
	}
	if (current) out.push(current);
	return out;
}

const ABSENCE =
	/\b(?:rmSync|unlinkSync|rm -[rf]+|rm -f|trash|remove[sd]?|delete[sd]?|absent|missing|without)\b/i;

/** Path segments too common to tie a test to one path. */
const GENERIC = new Set([
	"Contents",
	"Resources",
	"Sources",
	"YEN.app",
	"bin",
	"build.zig",
	"ghostty",
	"macos",
	"vendor",
	"zig-out",
]);

function basename(path: string): string {
	return path.replace(/\/$/, "").split("/").pop() ?? path;
}

/**
 * The first test whose own body names the gate file, names the path's last
 * segment (or the variable) and removes or omits something. A name match
 * only: whether it removes this exact path is not checked.
 */
export function negativeTest(
	file: string,
	path: string,
	ref: string,
	blocks: TestBlock[],
	fileText: Map<string, string>,
): string | null {
	const gate = basename(file);
	const token = path.startsWith("yen-terminal/") ? basename(path) : ref;
	if (GENERIC.has(token) || token.length < 4) return null;
	for (const block of blocks) {
		if (block.file === file) continue;
		if (!(fileText.get(block.file) ?? "").includes(gate)) continue;
		const body = block.body;
		if (body.includes(gate) && body.includes(token) && ABSENCE.test(body))
			return `${block.file} :: ${block.name}`;
	}
	return null;
}

export interface GtpSiteFacts {
	/** Resolved tree paths of the line, from `gate-predicates.ts`. */
	paths: string[];
	ref: string;
}

export interface PdgInput {
	key: string;
	source: string;
	file: string;
	line: number;
	predicate: string;
	path: string;
	ref: string;
	paths: string[];
	behavior: Behavior;
	guard: string | null;
	reason: string;
}

export function fromGtp(
	row: Row,
	facts: GtpSiteFacts | undefined,
): PdgInput | null {
	if (row.behavior === "not-tree") return null;
	const paths = facts?.paths ?? [];
	return {
		key: String(row.id).replace(/^GTP-/, ""),
		source: String(row.id),
		file: String(row.file),
		line: Number(row.line),
		predicate: String(row.predicate),
		path: String(row.path),
		ref: facts?.ref ?? String(row.path),
		paths,
		behavior: row.behavior as Behavior,
		guard: (row.guard as string | null) ?? null,
		reason: String(row.reason),
	};
}

function siteKey(file: string, text: string, n: number): string {
	const slug = file.replace(/\.[a-z]+$/, "").replace(/[^A-Za-z0-9]+/g, "-");
	const digest = sha256(normalize(text)).slice(0, 10);
	return n > 0 ? `${slug}.${digest}.${n + 1}` : `${slug}.${digest}`;
}

/** Match scanned overlay sites to their rules; an unmatched site or rule is a finding. */
export function fromOverlaySites(
	sites: OverlaySite[],
	rules: GateRule[],
	resolve: (site: OverlaySite) => string,
	findings: string[],
): PdgInput[] {
	const used = new Set<number>();
	const seen = new Map<string, number>();
	const out: PdgInput[] = [];
	for (const site of sites) {
		const hits = rules
			.map((r, i) => [r, i] as const)
			.filter(([r]) => r.file === site.file && site.text.includes(r.match));
		if (hits.length !== 1) {
			findings.push(
				`overlay-site|${site.file}:${site.line}|${hits.length} rules match: ${site.text}`,
			);
			continue;
		}
		const [rule, i] = hits[0] as readonly [GateRule, number];
		used.add(i);
		const n = seen.get(`${site.file}|${site.text}`) ?? 0;
		seen.set(`${site.file}|${site.text}`, n + 1);
		const path = resolve(site);
		out.push({
			key: siteKey(site.file, site.text, n),
			source: "overlay-scan",
			file: site.file,
			line: site.line,
			predicate: site.text,
			path,
			ref: site.ref,
			paths: path.startsWith("yen-terminal/") ? [path] : [],
			behavior: rule.behavior,
			guard: rule.guard ?? null,
			reason: rule.reason,
		});
	}
	for (const [i, r] of rules.entries())
		if (!used.has(i))
			findings.push(`overlay-rule|${r.file}|matches no site: ${r.match}`);
	return out;
}

/** Place each authored extra site on its one line; a missing or repeated line is a finding. */
export function fromExtraSites(
	extras: ExtraSite[],
	read: (file: string) => string | null,
	findings: string[],
): PdgInput[] {
	const out: PdgInput[] = [];
	for (const extra of extras) {
		const lines = (read(extra.file) ?? "").split("\n");
		const hits = lines.flatMap((l, i) =>
			normalize(l).includes(extra.match) ? [i] : [],
		);
		if (hits.length !== 1) {
			findings.push(
				`extra-site|${extra.file}|found ${hits.length} times: ${extra.match}`,
			);
			continue;
		}
		const at = hits[0] as number;
		const text = normalize(lines[at] as string);
		out.push({
			key: siteKey(extra.file, text, 0),
			source: "authored",
			file: extra.file,
			line: at + 1,
			predicate: text,
			path: extra.path,
			ref: extra.path,
			paths: [extra.path],
			behavior: extra.behavior,
			guard: extra.guard ?? null,
			reason: extra.reason,
		});
	}
	return out;
}

/** A `guarded` row must name a check that exists: `file: text`, with the text in that file. */
export function guardFinding(
	input: PdgInput,
	read: (file: string) => string | null,
): string | null {
	if (input.behavior !== "guarded" || input.source.startsWith("GTP-"))
		return null;
	const m = /^([^:]+): (.+)$/.exec(input.guard ?? "");
	if (!m) return `${input.key}|guard|a guarded row needs "file: text"`;
	return (read(m[1] as string) ?? "").includes(m[2] as string)
		? null
		: `${input.key}|guard|${m[1]} does not contain: ${m[2]}`;
}
