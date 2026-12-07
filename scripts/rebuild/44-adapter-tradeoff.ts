// Record the owned-code tradeoff between the extracted host and direct VT
// (`_docs/16-rebuild.md` → Terminal adapter and capability assignment):
// the lines YEN owns for the extracted host today, the upstream lines direct
// VT replaces per capability (the size of the code replaced, split by the
// recommended option's source, not the code YEN would write), the
// capabilities with no maintained component and no reusable upstream code,
// and the facts a real pane must still establish. It reads committed files only, so tests/210
// derives the same bytes.
//
// Usage: bun scripts/rebuild/44-adapter-tradeoff.ts [--check]

import { canonicalJson, type Row, sha256 } from "../lib/rebuild-data";
import type { Upstream } from "./lib/adapter-cap-derive";
import {
	CAPABILITIES_SET_FILE,
	readJsonAt,
	readRowsAt,
	SOURCES_FILE,
	TRADEOFF_FILE,
	UPSTREAM_FILE,
} from "./lib/adapter-model";
import { writeOrCheck } from "./lib/exit-data";
import { REPO_ROOT } from "./lib/host";

/** Facts only a real pane can establish, with the rows and runs that settle each. */
export const PANE_FACTS = [
	{
		fact: "A Metal renderer on render state meets the frame comparison and the scroll, memory and idle budgets with several panes.",
		capability: "CAP-renderer",
		settled_by:
			"PAN-draw-cells and PAN-threading at works, BUD-scroll-throughput, BUD-memory-after-workload and BUD-idle-cpu met, and the frame and synchronized-output comparisons of the fourth Phase 4 checkbox passing",
	},
	{
		fact: "CoreText shaping with YEN's atlas reproduces ligatures, fallback, emoji and wide and combining characters at a fixed font and scale.",
		capability: "CAP-font",
		settled_by:
			"PAN-font at works and the frame comparison failing when ligatures are disabled",
	},
	{
		fact: "VoiceOver reads the screen text, the cursor and the selection through NSAccessibility built on the released formatter.",
		capability: "CAP-accessibility",
		settled_by:
			"A pane row for accessibility, which the throwaway pane does not have, and the VoiceOver step of the fourth Phase 4 checkbox",
	},
	{
		fact: "An IO thread and a render thread share one terminal with the render-state lock without a data race or a dropped frame.",
		capability: "CAP-pty-process",
		settled_by:
			"PAN-threading and PAN-pty-io at works under Thread Sanitizer with two panes",
	},
	{
		fact: "Marked text, dead keys and keyboard layouts produce the reference PTY bytes.",
		capability: "CAP-input",
		settled_by: "PAN-key-events at works and the key matrix comparison",
	},
];

interface CapRow extends Row {
	comparator_lines: Record<string, number>;
	options: { name: string; source: string; mode: string; available: boolean }[];
	recommended: string;
}

/**
 * The upstream lines each capability replaces. A group counted for two
 * capabilities would be counted twice in the total, so it throws.
 */
export function perCapability(caps: CapRow[], upstream: Upstream) {
	const counted = new Map<string, string>();
	for (const c of caps)
		for (const g of Object.keys(c.comparator_lines)) {
			const first = counted.get(g);
			if (first)
				throw new Error(
					`upstream group ${g} is counted for ${first} and ${String(c.id)}`,
				);
			if (!upstream.groups[g])
				throw new Error(`${String(c.id)} names no measured group ${g}`);
			counted.set(g, String(c.id));
		}
	return caps
		.filter((c) => Object.keys(c.comparator_lines).length > 0)
		.map((c) => {
			const groups = Object.keys(c.comparator_lines);
			const upper = groups.reduce(
				(a, g) => a + (upstream.groups[g]?.host_lines ?? 0),
				0,
			);
			const other = groups.reduce(
				(a, g) => a + (upstream.groups[g]?.other_platform_lines ?? 0),
				0,
			);
			const rec = c.options.find((o) => o.name === c.recommended);
			return {
				capability: c.id,
				groups,
				macos_estimate: upper - other,
				recommended: c.recommended,
				recommended_source: rec?.source ?? "unknown",
				all_platforms: upper,
			};
		});
}

function noReuse(caps: CapRow[]): string[] {
	return caps
		.filter((c) => c.kind !== "config-facet")
		.filter(
			(c) =>
				!c.options.some(
					(o) =>
						o.available &&
						(o.source === "maintained-component" ||
							(o.source === "upstream-code" && o.mode === "direct-vt")),
				),
		)
		.map((c) => String(c.id))
		.sort();
}

export function buildTradeoff(root: string = REPO_ROOT): string {
	const sources = readJsonAt<{ swift_lines: Record<string, number> }>(
		root,
		SOURCES_FILE,
	);
	const upstream = readJsonAt<Upstream>(root, UPSTREAM_FILE);
	const caps = readRowsAt(root, CAPABILITIES_SET_FILE) as CapRow[];
	const budgets = readRowsAt(root, "rows/budgets.jsonl");
	const pane = readJsonAt<{ owned_code: { by_role: { pane: number } } }>(
		root,
		"rebuild/pane.json",
	);
	const nonProduct = Number(
		budgets.find((b) => b.id === "BUD-lines-total")?.median,
	);
	if (!Number.isFinite(nonProduct))
		throw new Error("BUD-lines-total has no median");
	const swift = sources.swift_lines;
	const swiftTotal =
		(swift.yen ?? 0) + (swift.patched ?? 0) + (swift.inherited ?? 0);
	const extractedTotal = swiftTotal + nonProduct;
	const adds = perCapability(caps, upstream);
	const upper = adds.reduce((a, r) => a + r.all_platforms, 0);
	const bySource: Record<string, number> = {};
	for (const r of adds)
		bySource[r.recommended_source] =
			(bySource[r.recommended_source] ?? 0) + r.macos_estimate;
	const macos = adds.reduce((a, r) => a + r.macos_estimate, 0);
	const pct = (n: number) => Math.round((n / extractedTotal) * 1000) / 10;
	return canonicalJson({
		capabilities_without_reuse: noReuse(caps),
		direct_vt_replaces: {
			by_capability: adds,
			all_platforms_total: upper,
			macos_estimate_by_recommended_source: bySource,
			macos_estimate_total: macos,
		},
		direction: `Direct VT replaces ${macos} upstream lines for macOS (${upper} with other platforms' files) that the extracted host keeps as upstream code: ${bySource["yen-owned"] ?? 0} in capabilities whose recommended option is YEN-owned code and ${bySource["maintained-component"] ?? 0} in capabilities that build on a maintained component. YEN owns ${extractedTotal} lines for the extracted host, so the replaced code is ${pct(macos)}% of that. The count is the size of the code replaced, not of the code YEN would write; on owned code the numbers point to the extracted host, only the real-pane facts below can change the estimate, and the Phase 4 exit decides.`,
		evidence: "source-inspected",
		extracted_host: {
			app_swift_lines: { ...swift, total: swiftTotal },
			engine_lines_owned: 0,
			non_product_lines: nonProduct,
			note: "The extracted host keeps the pinned upstream engine, so YEN owns its app Swift (every file under macos/Sources once the tracked host admits it) and its pipeline scripts, and no engine code; its cost is the engine bump work in BUD-bump-* instead.",
			total: extractedTotal,
		},
		inputs_sha256: {
			capabilities: sha256(JSON.stringify(caps)),
			sources: sha256(JSON.stringify(sources.swift_lines)),
			upstream: sha256(JSON.stringify(upstream.groups)),
		},
		limits: [
			"Upstream lines measure the code a capability replaces, not the code YEN would write: Swift on system frameworks, for one platform, may need fewer lines, and matching every Ghostty behavior may need more.",
			"The macOS estimate drops only files a path marks as another platform's; files that mix platforms stay counted, so it still overcounts the upstream code macOS uses.",
			"Inline Zig tests are counted with the code they test.",
			"Windowing, clipboard and macOS integration add no lines here because the Swift app already owns them in both backends; the engine-side dispatch they lose is counted under app-lifecycle and input.",
			`The throwaway pane is the only YEN-side measurement: it needed ${pane.owned_code.by_role.pane} lines for one pane that draws with CoreGraphics and leaves configuration, keybindings, the input method, threads and images out.`,
		],
		method:
			"Extracted host: non-blank Swift lines under macos/Sources by owner (rebuild/adapter/sources.json) plus BUD-lines-total. Direct VT: for each CAP row with comparator groups, the non-blank lines at the engine pin of those groups that the released library does not compile (all platforms) and the same minus other-platform files (macOS estimate), from rebuild/adapter/upstream.json; a group counts for one capability only.",
		pane_facts: PANE_FACTS,
		pane_owned_lines: pane.owned_code.by_role.pane,
	});
}

function main(): void {
	const check = process.argv.includes("--check");
	const text = buildTradeoff();
	const stale = writeOrCheck(REPO_ROOT, [[TRADEOFF_FILE, text]], check);
	const t = JSON.parse(text) as {
		extracted_host: { total: number };
		direct_vt_replaces: {
			macos_estimate_total: number;
			all_platforms_total: number;
		};
	};
	const line = `extracted_host=${t.extracted_host.total} direct_vt_replaces=${t.direct_vt_replaces.macos_estimate_total} all_platforms=${t.direct_vt_replaces.all_platforms_total}`;
	if (check && stale > 0) {
		console.error(`FAIL|adapter-tradeoff|${line} stale=${stale}`);
		process.exit(1);
	}
	console.log(
		`RAN|adapter-tradeoff|${line} ${check ? "stale=0" : `written=${stale}`}`,
	);
}

if (import.meta.main) main();
