import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { canonicalJsonl } from "../scripts/lib/rebuild-data";
import {
	buildGapRows,
	readSides,
} from "../scripts/rebuild/22-baseline-compare";
import {
	REC_ROWS,
	readReconData,
	reconcile,
} from "../scripts/rebuild/71-reconciliation";
import {
	COLOR_KEYS,
	nameKey,
	SPECIAL_FACTS,
	type ThemeRecord,
} from "../scripts/rebuild/lib/guest-themes";
import {
	expectedFor,
	GFB_FILE,
	judgedThemeRows,
	liveThemes,
	offlineThemes,
	REC_SHARED,
	REC_YEN_ONLY,
	readThemeInputs,
	shippedName,
	type ThemeInputs,
	themeRowsText,
	withThemeJudgments,
} from "../scripts/rebuild/lib/theme-set";

// The bundled theme set's rows (`_docs/16-rebuild.md` → Session contracts and faults in the guest, the `117-theme-set.ts` paragraph):
// the offline half from committed records only, failing closed; the row rule
// (a row passes only when its offline fact and its live fact hold and both
// guest records stand); and the committed rows as 117, 22 and 71 write them.

const ROOT = join(import.meta.dir, "..");
const inputs = readThemeInputs(ROOT);
const clone = (): ThemeInputs => structuredClone(inputs);
type Row = Record<string, unknown>;
const RENAMED_ROW = "GFB-theme.app-Default-Style-Dark.b2535980";

describe("the offline half", () => {
	const off = offlineThemes(inputs);

	test("every GFB theme row's file is in the bundle with the upstream digest, and the inputs stand", () => {
		expect(off.findings).toEqual([]);
		expect(off.gfb.size).toBe(1226);
		expect([...off.gfb.values()].filter((f) => !f.holds)).toEqual([]);
	});

	test("the one unmatched name is the renamed theme, shipped under YEN's name with Ghostty's bytes", () => {
		const f = off.gfb.get(RENAMED_ROW);
		expect(f?.holds).toBe(true);
		expect(f?.shipped).toBe("YEN Default Style Dark");
		expect(shippedName("Ghostty Default Style Dark")).toBe(
			"YEN Default Style Dark",
		);
	});

	test("a decomposed bundle name matches its composed row name", () => {
		const row = inputs.gfb.find((r) => r.ghostty === "Monet — Nymphéas");
		expect(row).toBeDefined();
		const file = inputs.bundle.find(
			(b) => b.name.normalize("NFC") === "Monet — Nymphéas",
		);
		expect(file?.name).toBe("Monet — Nymphéas".normalize("NFD"));
		expect(off.gfb.get(String(row?.id))?.holds).toBe(true);
	});

	test("the shared and YEN-only themes are 1.313's bytes, as many as each row counts", () => {
		expect(off.rec.get(REC_SHARED)).toMatchObject({ holds: true });
		expect(off.rec.get(REC_SHARED)?.names).toHaveLength(17);
		expect(off.rec.get(REC_YEN_ONLY)?.names).toEqual([
			"CutePretzel",
			"Retro Terminal",
			"YEN",
		]);
		expect(off.rec.get(REC_YEN_ONLY)?.holds).toBe(true);
	});

	test("an upstream record at another engine commit is a finding", () => {
		const inp = clone();
		inp.upstream.engine_commit = "0".repeat(40);
		expect(offlineThemes(inp).findings).toHaveLength(1);
	});

	test("a theme package the candidate's engine did not fetch is a finding", () => {
		const inp = clone();
		inp.engine.packages = inp.engine.packages.filter(
			(p) => p !== inp.upstream.package.hash,
		);
		expect(offlineThemes(inp).findings[0]).toContain(
			"do not include the theme package",
		);
	});

	test("empty inputs are findings, not passes", () => {
		const inp = clone();
		inp.upstream.files = [];
		inp.bundle = [];
		const out = offlineThemes(inp);
		expect(out.findings.some((f) => f.includes("lists no theme"))).toBe(true);
		expect(out.findings.some((f) => f.includes("holds no theme"))).toBe(true);
		expect([...out.gfb.values()].some((f) => f.holds)).toBe(false);
	});

	test("one changed digest fails that row only", () => {
		const inp = clone();
		const victim = inp.bundle.find((b) => b.name === "0x96f");
		if (!victim) throw new Error("no 0x96f");
		victim.sha256 = "0".repeat(64);
		const out = offlineThemes(inp);
		const failing = [...out.gfb].filter(([, f]) => !f.holds).map(([id]) => id);
		expect(failing).toEqual(["GFB-theme.0x96f"]);
	});

	test("a bundle without the renamed file fails its row, and the upstream name alone does not pass it", () => {
		const inp = clone();
		const f = inp.bundle.find((b) => b.name === "YEN Default Style Dark");
		if (!f) throw new Error("no renamed file");
		f.name = "Ghostty Default Style Dark";
		const out = offlineThemes(inp);
		expect(out.gfb.get(RENAMED_ROW)?.holds).toBe(false);
	});

	test("a theme that is neither upstream nor 1.313's own, or a composed name, is a finding", () => {
		const inp = clone();
		inp.bundle.push({ name: "Stray", sha256: "0".repeat(64) });
		inp.bundle.push({
			name: "Monet — Nymphéas".normalize("NFC"),
			sha256: "0".repeat(64),
		});
		const out = offlineThemes(inp).findings;
		expect(out.some((f) => f.includes("neither upstream nor 1.313"))).toBe(
			true,
		);
		expect(out.some((f) => f.includes("composed"))).toBe(true);
	});

	test("a shared theme whose bytes differ from 1.313's fails REC-shared.theme", () => {
		const inp = clone();
		const name = offlineThemes(inputs).rec.get(REC_SHARED)?.names[0];
		const ref = inp.reference.find((r) => r.name === name);
		if (!ref) throw new Error("no shared file");
		ref.sha256 = "0".repeat(64);
		expect(offlineThemes(inp).rec.get(REC_SHARED)?.holds).toBe(false);
	});
});

// ---- simulated guest records ----

const colors = (c: string) => COLOR_KEYS.map(() => c).join(",");
const hold = (n: number, c: string, alt = "-", sentinel = "ok") =>
	`${n}|0|yes|${sentinel}|${colors(c)}|=|${alt}|yes`;
const planted = (n: number, expect: string, alt: string) =>
	`${n}|0|yes|ok|${colors(alt)}|${colors(expect)}|${colors(alt)}|no`;
const overridden = (n: number) => {
	const expect = COLOR_KEYS.map(() => "666666");
	const alt = ["666667", ...expect.slice(1)];
	return `${n}|0|yes|ok|${alt.join(",")}|${expect.join(",")}|${alt.join(",")}|no`;
};

function contract(): ThemeRecord {
	const want = expectedFor(inputs);
	return {
		id: "th-candidate",
		control: false,
		copy: { commit: want.commit, version: "2.000", exe_sha256: "0".repeat(64) },
		themes: { count: String(want.count), digest: want.digest },
		items: {
			"s.renamed.config": "shipped",
			"s.renamed": hold(0, "111111", "-", "launch"),
			"s.ref": hold(1, "222222"),
			"s.pair": hold(2, "333333", colors("444444")),
			"s.missing": hold(3, "555555"),
			"s.override": hold(4, "666666"),
			...Object.fromEntries(
				want.keys.map((k, i) => [k, hold(i + 5, "777777")]),
			),
		},
		steps: {
			"th-tools": { user_config_before: "absent" },
			"th-app": {
				list_count: String(want.count),
				list_resources: String(want.count),
				list_digest: want.listDigest,
			},
			"th-user": { user_themes: "0" },
			"th-validate": { "v.exit": "0", "v.quiet": "yes" },
			"th-sweep": { sweep: "done" },
			"th-end": { ended: "yes" },
		},
	};
}

function control(): ThemeRecord {
	const want = expectedFor(inputs);
	return {
		id: "th-control",
		control: true,
		copy: { commit: want.commit, version: "2.000", exe_sha256: "0".repeat(64) },
		themes: { count: String(want.count), digest: want.digest },
		items: {
			"s.renamed.config": "engine",
			"s.renamed": `0|0|yes|launch|${colors("aaaaaa")}|${colors("111111")}|${colors("aaaaaa")}|no`,
			"s.ref": hold(1, "222222"),
			"s.pair": planted(2, "333333", "444444"),
			"s.missing": planted(3, "555555", "222222"),
			"s.override": overridden(4),
		},
		steps: {
			"th-tools": { user_config_before: "absent" },
			"th-app": {
				list_count: String(want.count),
				list_resources: String(want.count),
				list_digest: want.listDigest,
			},
			"th-user": { user_themes: "2", user_changed_bytes: "1" },
			"th-validate": { "v.exit": "1", "v.notfound": "yes" },
			"th-sweep": { sweep: "done" },
			"th-end": { ended: "yes" },
		},
	};
}

const themeRows = (): Row[] => [...inputs.gfb, ...inputs.rec];
const judge = (records: ThemeRecord[], inp = inputs) =>
	judgedThemeRows(
		themeRows(),
		offlineThemes(inp),
		liveThemes(records, expectedFor(inp)),
	);
const statuses = (rows: Row[]) => {
	const out: Record<string, number> = {};
	for (const r of rows)
		out[String(r.status)] = (out[String(r.status)] ?? 0) + 1;
	return out;
};

describe("the row rule", () => {
	test("simulated records where the contract holds every fact and the control fails every fact for its own reason stand", () => {
		const live = liveThemes([contract(), control()], expectedFor(inputs));
		expect(live.findings).toEqual([]);
		expect([...live.facts.values()].every((f) => f.holds)).toBe(true);
		expect(SPECIAL_FACTS.every((k) => live.facts.has(k))).toBe(true);
	});

	test("with both records standing, every theme row passes with its evidence", () => {
		const rows = judge([contract(), control()]);
		expect(statuses(rows)).toEqual({ pass: 1228 });
		const r = rows.find((x) => x.id === RENAMED_ROW) as Row;
		expect(r.candidate_evidence).toContain(
			"rebuild/guest/themes/th-candidate.json",
		);
		expect(String(r.notes)).toContain("shipped as `YEN Default Style Dark`");
		expect(String(r.notes)).toContain("`theme = YEN Default Style Dark`");
	});

	test("a name with a colon passes through the pair form, the only form the engine reads it in", () => {
		const rows = judge([contract(), control()]);
		const r = rows.find(
			(x) => x.ghostty === "Paper Crane: Midnight Ink",
		) as Row;
		expect(r.status).toBe("pass");
		expect(String(r.notes)).toContain(
			"`theme = light:Paper Crane: Midnight Ink,dark:Paper Crane: Midnight Ink`",
		);
	});

	test("without records every row stays pending and says the run awaits", () => {
		const rows = judge([]);
		expect(statuses(rows)).toEqual({ pending: 1228 });
		expect(String(rows[0]?.notes)).toContain(
			"th-candidate awaits its first record",
		);
		expect(String(rows[0]?.notes)).toContain("the offline half holds");
	});

	test("a control fact that holds keeps every row pending", () => {
		const c = control();
		c.items["s.missing"] = hold(3, "555555");
		c.steps["th-validate"] = { "v.exit": "0", "v.quiet": "yes" };
		const rows = judge([contract(), c]);
		expect(statuses(rows)).toEqual({ pending: 1228 });
		expect(String(rows[0]?.notes)).toContain("th-control has 1 findings");
	});

	test("one theme that does not load keeps its own row pending, and the shared row that holds it", () => {
		const k = contract();
		const shared = offlineThemes(inputs).rec.get(REC_SHARED)
			?.names[0] as string;
		for (const name of ["0x96f", shared])
			k.items[nameKey(shippedName(name))] =
				`9|0|yes|ok|${colors("777777")}|${colors("777778")}|-|no`;
		const rows = judge([k, control()]);
		const pendingIds = rows
			.filter((r) => r.status === "pending")
			.map((r) => r.id);
		expect(pendingIds).toEqual(["GFB-theme.0x96f", REC_SHARED]);
	});

	test("an offline fact that fails keeps the row pending even when it loads live", () => {
		const inp = clone();
		const victim = inp.bundle.find((b) => b.name === "0x96f");
		if (!victim) throw new Error("no 0x96f");
		victim.sha256 = "0".repeat(64);
		const rows = judge([contract(), control()], inp);
		const pendingIds = rows
			.filter((r) => r.status === "pending")
			.map((r) => r.id);
		// The live records no longer stand either: the copy's theme folder is
		// not the changed manifest's, so every row waits.
		expect(pendingIds).toHaveLength(1228);
		expect(
			String(rows.find((r) => r.id === "GFB-theme.0x96f")?.notes),
		).toContain("the offline half fails");
	});

	test("unusable offline inputs keep every row pending", () => {
		const inp = clone();
		inp.upstream.engine_commit = "0".repeat(40);
		expect(statuses(judge([contract(), control()], inp))).toEqual({
			pending: 1228,
		});
	});
});

describe("the committed rows", () => {
	test("the GFB rows are what 117 and 22 write from the committed records", () => {
		const text = readFileSync(join(ROOT, GFB_FILE), "utf8");
		expect(themeRowsText(text, ROOT)).toBe(text);
		const { ghostty, yen } = readSides();
		expect(
			canonicalJsonl(withThemeJudgments(buildGapRows(ghostty, yen).rows, ROOT)),
		).toBe(text);
	});

	test("the REC rows are what 71 writes with the same judgment", () => {
		const rec = reconcile(readReconData(ROOT));
		expect(rec.rowsText).toBe(readFileSync(join(ROOT, REC_ROWS), "utf8"));
		const rows = rec.rowsText
			.split("\n")
			.filter((l) => l.length > 0)
			.map((l) => JSON.parse(l) as Row);
		const theme = rows.filter((r) =>
			[REC_SHARED, REC_YEN_ONLY].includes(String(r.id)),
		);
		expect(theme).toHaveLength(2);
		expect(theme.every((r) => typeof r.notes === "string")).toBe(true);
		expect(withThemeJudgments(theme, ROOT)).toEqual(theme);
	});
});
