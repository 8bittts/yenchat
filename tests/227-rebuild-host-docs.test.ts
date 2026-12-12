// The docs half of the Phase 3 exit row `HEX-align-docs-gates`
// (`_docs/16-rebuild.md` → Phase 3 exit check). The architecture, build and
// quality docs must keep the sentences that cite the tracked host facts, every
// `16-rebuild.md` anchor they cite must exist, every rebuild path they name
// must exist, and none may state that the tracked host ships. Each rule is
// shown failing on a copy of the committed docs with one break. Offline: the
// check reads text and tests paths, nothing else.

import { describe, expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { alignRow, verdict } from "../scripts/rebuild/58-host-exit";
import {
	ALIGN_DOCS,
	ambiguousAnchor,
	CITES,
	docFindings,
	headingAnchors,
	headingCounts,
	namedPaths,
	OWNER_DOC,
	PUBLIC_SURFACES,
	shipClaims,
} from "../scripts/rebuild/lib/host-exit-docs";

const root = join(import.meta.dir, "..");
const exists = (p: string) => existsSync(join(root, p));
const ARCH = "_docs/01-architecture.md";
const INFRA = "_docs/05-infrastructure.md";
const QUALITY = "_docs/09-quality.md";

function committedTexts(): Record<string, string> {
	const out: Record<string, string> = {};
	for (const p of [...ALIGN_DOCS, ...PUBLIC_SURFACES, OWNER_DOC])
		out[p] = readFileSync(join(root, p), "utf8");
	return out;
}

/** The committed docs with one text replaced once; the replacement must change the text. */
function broken(doc: string, from: string, to: string): Record<string, string> {
	const texts = committedTexts();
	const text = texts[doc] ?? "";
	expect(text.includes(from), `${doc} holds ${from}`).toBe(true);
	texts[doc] = text.replace(from, to);
	return texts;
}

/** The committed docs with every line of one doc that holds a phrase taken out. */
function withoutLine(doc: string, phrase: string): Record<string, string> {
	const texts = committedTexts();
	const lines = (texts[doc] ?? "").split("\n");
	const kept = lines.filter((l) => !l.includes(phrase));
	expect(kept.length, `${doc} has a line with ${phrase}`).toBeLessThan(
		lines.length,
	);
	texts[doc] = kept.join("\n");
	return texts;
}

const findingsOf = (texts: Record<string, string | undefined>) =>
	docFindings(texts, exists).findings;

describe("the committed docs", () => {
	test("pass, with every cite, link and path counted", () => {
		const r = docFindings(committedTexts(), exists);
		expect(r.findings).toEqual([]);
		expect(r.cites).toBe(CITES.length);
		expect(r.links).toBeGreaterThanOrEqual(CITES.length);
		expect(r.paths).toBeGreaterThan(0);
	});

	test("each of the three docs carries at least one cite", () => {
		for (const doc of ALIGN_DOCS)
			expect(CITES.some((c) => c.doc === doc)).toBe(true);
	});

	test("the row is proven, names the gate run it stands on and claims no more", () => {
		const row = alignRow(committedTexts(), exists);
		expect(row.id).toBe("HEX-align-docs-gates");
		expect(row.status).toBe("proven");
		expect(row.findings).toEqual([]);
		expect(String(row.facts.gates)).toContain("branch tip");
	});
});

describe("a citing sentence that is gone fails", () => {
	test("the build doc without its 54 sentence fails, naming the doc and the anchor", () => {
		const f = findingsOf(withoutLine(INFRA, "refuses to start when a file of"));
		expect(f.some((x) => x.includes(INFRA) && x.includes("#engine"))).toBe(
			true,
		);
	});

	test("the architecture doc without its ships-nothing sentence fails", () => {
		const f = findingsOf(withoutLine(ARCH, "ships nothing"));
		expect(f.some((x) => x.includes(ARCH) && x.includes("#tracked-host"))).toBe(
			true,
		);
	});

	test("the quality doc without its native-run sentence fails", () => {
		const f = findingsOf(withoutLine(QUALITY, "build-for-testing"));
		expect(
			f.some(
				(x) =>
					x.includes(QUALITY) && x.includes("#matrix-rows-and-the-vt-backend"),
			),
		).toBe(true);
	});

	test("a missing doc fails instead of passing on nothing", () => {
		const texts: Record<string, string | undefined> = committedTexts();
		texts[QUALITY] = undefined;
		expect(findingsOf(texts).some((x) => x.includes(QUALITY))).toBe(true);
		expect(findingsOf(texts)).toContain(`${QUALITY}: missing`);
	});

	test("a citing sentence that keeps its words and loses its link fails", () => {
		const texts = broken(INFRA, " ([Engine](16-rebuild.md#engine))", "");
		expect(
			findingsOf(texts).some((x) => x.includes(INFRA) && x.includes("#engine")),
		).toBe(true);
	});

	test("docs with no link and no path fail instead of passing on nothing", () => {
		const texts = committedTexts();
		for (const doc of ALIGN_DOCS) texts[doc] = "No link and no path.\n";
		const findings = findingsOf(texts);
		expect(findings).toContain("no link into the owner doc was read");
		expect(findings).toContain("no named path was read");
	});
});

describe("heading anchors and named paths", () => {
	test("a heading in a code fence is no anchor, a repeat is numbered, punctuation drops", () => {
		expect([
			...headingAnchors("```\n# Not a heading\n```\n# Real one (v2)!\n"),
		]).toEqual(["real-one-v2"]);
		expect([...headingAnchors("# Layout\n## Layout\n### Layout\n")]).toEqual([
			"layout",
			"layout-1",
			"layout-2",
		]);
	});

	test("a placeholder or a glob in code is not a named path", () => {
		expect(
			namedPaths(
				"_docs/x.md",
				"`scripts/rebuild/<nn>-x.ts`, `rebuild/rows/*.jsonl` and `rebuild/sets.json`",
			),
		).toEqual(["rebuild/sets.json"]);
	});
});

describe("a cited anchor that names more than one heading fails", () => {
	test("a second heading of the same text makes its cites ambiguous", () => {
		const texts = committedTexts();
		texts[OWNER_DOC] = `${texts[OWNER_DOC]}\n## Engine\n`;
		const findings = findingsOf(texts);
		expect(findings.length).toBeGreaterThan(0);
		expect(
			findings.every((x) =>
				/cites 16-rebuild\.md#engine, a heading _docs\/16-rebuild\.md has more than once$/.test(
					x,
				),
			),
		).toBe(true);
	});

	test("a heading that ends in a number is ambiguous only beside a repeat it collides with", () => {
		const alone = headingCounts("# Step 2\n# Step\n");
		expect(ambiguousAnchor(alone, "step-2")).toBe(false);
		expect(ambiguousAnchor(alone, "step")).toBe(false);
		const collides = headingCounts("# Run\n# Run\n# Run\n# Run 1\n");
		expect(ambiguousAnchor(collides, "run-1")).toBe(true);
		expect(ambiguousAnchor(collides, "run")).toBe(true);
	});

	test("a numbered anchor of a repeated heading is ambiguous too", () => {
		const texts = committedTexts();
		texts[OWNER_DOC] = `${texts[OWNER_DOC]}\n## Engine\n`;
		texts[ARCH] = (texts[ARCH] ?? "").replace(
			"16-rebuild.md#tracked-host)",
			"16-rebuild.md#engine-1)",
		);
		expect(
			findingsOf(texts).some((x) =>
				x.includes(
					"#engine-1, a heading _docs/16-rebuild.md has more than once",
				),
			),
		).toBe(true);
	});
});

describe("a cited anchor that does not exist fails", () => {
	test("a link to a heading the owner doc lacks fails, naming the anchor", () => {
		const f = findingsOf(
			broken(
				INFRA,
				"16-rebuild.md#state-isolation",
				"16-rebuild.md#state-isolations",
			),
		);
		expect(f.some((x) => x.includes("#state-isolations"))).toBe(true);
	});

	test("renaming the owner doc's heading fails the links that cite it", () => {
		const f = findingsOf(
			broken(OWNER_DOC, "\n### Engine\n", "\n### Engine artifact\n"),
		);
		expect(f.some((x) => x.includes(INFRA) && x.includes("#engine"))).toBe(
			true,
		);
	});

	test("an owner doc that is missing fails", () => {
		const texts: Record<string, string | undefined> = committedTexts();
		texts[OWNER_DOC] = undefined;
		expect(findingsOf(texts).some((x) => x.includes(OWNER_DOC))).toBe(true);
	});
});

describe("a named script or path that does not exist fails", () => {
	test("a rebuild path in code that is not in the tree fails, naming it", () => {
		const f = findingsOf(
			broken(ARCH, "`yen-app/engine.json`", "`yen-app/engines.json`"),
		);
		expect(f.some((x) => x.includes("yen-app/engines.json"))).toBe(true);
	});

	test("a bare rebuild script name that is not in the tree fails", () => {
		const f = findingsOf(
			broken(
				INFRA,
				"`53-tracked-host.ts --check`",
				"`53-tracked-hosts.ts --check`",
			),
		);
		expect(f.some((x) => x.includes("53-tracked-hosts.ts"))).toBe(true);
	});

	test("a bare script name with three digits is read as one with two", () => {
		expect(
			namedPaths(INFRA, "Run `100-offline-matrix.ts --check` and `99-x.ts`."),
		).toEqual(["100-offline-matrix.ts", "99-x.ts"]);
	});

	test("a relative link to a file that is not in the tree fails", () => {
		const f = findingsOf(
			broken(
				INFRA,
				"../scripts/manual/18-make-verify-copy.sh",
				"../scripts/manual/18-make-verify-copies.sh",
			),
		);
		expect(f.some((x) => x.includes("18-make-verify-copies.sh"))).toBe(true);
	});
});

describe("a doc that states the tracked host ships fails", () => {
	const claims = [
		"The tracked host ships the next release.",
		"`yen-app/` produces every public release.",
		"Public releases are built from the tracked host, which is authoritative.",
		"The release pipeline is retired; the tracked host is shipped to users.",
		"The tracked host is the release pipeline.",
		"Public releases come from the tracked host.",
		"`yen-app/` builds the public release.",
		"The tracked host builds every release.",
		"The tracked host is the shipping line.",
		"The tracked host replaces the release scripts.",
	];
	for (const claim of claims)
		test(claim, () => {
			const texts = committedTexts();
			texts[ARCH] = `${texts[ARCH]}${claim}\n`;
			expect(
				findingsOf(texts).some((x) => x.includes(ARCH) && x.includes("ships")),
			).toBe(true);
		});

	test("a negated claim, and a clause about the other pipeline, pass", () => {
		const texts = committedTexts();
		texts[ARCH] =
			`${texts[ARCH]}The tracked host does not ship; the release scripts produce every public release.\nThe tracked host never ships a release.\n`;
		expect(findingsOf(texts)).toEqual([]);
	});

	test("a sentence that denies a release in other words passes", () => {
		for (const line of [
			"The tracked host builds rebuild candidates only and ships nothing.",
			"The tracked host does not build a release.",
			"Until cutover the tracked host produces no release.",
			"The tracked host never replaces the release scripts.",
		])
			expect(shipClaims(line)).toEqual([]);
	});
});

describe("a public surface that names the rebuild fails", () => {
	test("the committed surfaces name none of it, and every one was read", () => {
		const r = docFindings(committedTexts(), exists);
		expect(r.findings).toEqual([]);
		expect(r.surfaces).toBe(PUBLIC_SURFACES.length);
		expect(PUBLIC_SURFACES).toContain("README.md");
		expect(PUBLIC_SURFACES).toContain("public/llms.txt");
	});

	for (const word of [
		"`yen-app/` holds the project",
		"YEN links libghostty-vt",
		"the tracked host",
		"the extracted host",
		"scripts/rebuild/54-tracked-build.ts",
	])
		test(`each surface fails on: ${word}`, () => {
			for (const doc of PUBLIC_SURFACES) {
				const texts = committedTexts();
				texts[doc] = `${texts[doc]}\n${word}\n`;
				expect(findingsOf(texts)).toEqual([
					`${doc}: names the rebuild before its release: "${word}"`,
				]);
			}
		});

	test("a surface that is missing fails instead of passing on nothing", () => {
		const texts: Record<string, string | undefined> = committedTexts();
		texts["README.md"] = undefined;
		expect(findingsOf(texts)).toEqual(["README.md: missing"]);
	});
});

describe("a row with a doc finding fails the exit", () => {
	test("the row is not proven and the run fails", () => {
		const row = alignRow(
			withoutLine(INFRA, "refuses to start when a file of"),
			exists,
		);
		expect(row.status).toBe("open");
		expect(row.findings.length).toBeGreaterThan(0);
		expect(verdict([row], 0).ok).toBe(false);
	});
});
