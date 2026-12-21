import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
	buildGapRows,
	GAPS_SET,
	readSides,
} from "../scripts/rebuild/22-baseline-compare";
import {
	COLOR_KEYS,
	nameKey,
	SPECIAL_FACTS,
	type ThemeRecord,
} from "../scripts/rebuild/lib/guest-themes";
import {
	adoptedThemeOutcome,
	expectedFor,
	liveThemes,
	offlineFact,
	readThemeInputs,
	setFindings,
	shippedName,
	type ThemeInputs,
	themeEvidence,
	themeEvidenceOf,
} from "../scripts/rebuild/lib/theme-set";

// The judge of the adopted theme rows (`_docs/16-rebuild.md` → Session
// contracts and faults in the guest, the `117-theme-set.ts` paragraph): the
// offline half from committed records only, failing closed; the row rule (a
// row passes only when its offline fact and its live fact hold and both guest
// records stand); and the committed rows as 22 writes them. The REC theme rows
// are 122-baseline-judges.ts's (tests/336).

const ROOT = join(import.meta.dir, "..");
const inputs = readThemeInputs(ROOT);
const clone = (): ThemeInputs => structuredClone(inputs);
type Row = Record<string, unknown>;
const RENAMED_ROW = "GFB-theme.app-Default-Style-Dark.b2535980";

const committed: Row[] = readFileSync(join(ROOT, GAPS_SET), "utf8")
	.split("\n")
	.filter((l) => l.length > 0)
	.map((l) => JSON.parse(l) as Row);
const adopted = committed.filter(
	(r) => r.surface === "theme" && r.decision === "adopt",
);
const ghosttyName = (r: Row) => String(r.ghostty);
const names = adopted.map(ghosttyName);

describe("the offline half", () => {
	const ev = themeEvidenceOf(inputs, []);

	test("every adopted theme row's file is in the signed bundle with the upstream digest, and the inputs stand", () => {
		expect(adopted).toHaveLength(1226);
		expect(ev.findings).toEqual([]);
		expect(setFindings(names, ev)).toEqual([]);
		expect(names.filter((n) => !offlineFact(n, ev).holds)).toEqual([]);
	});

	test("the one unmatched name is the renamed theme, shipped under YEN's name with Ghostty's bytes", () => {
		const row = adopted.find((r) => r.id === RENAMED_ROW) as Row;
		const f = offlineFact(ghosttyName(row), ev);
		expect(f.holds).toBe(true);
		expect(f.shipped).toBe("YEN Default Style Dark");
		expect(shippedName("Ghostty Default Style Dark")).toBe(
			"YEN Default Style Dark",
		);
	});

	test("a decomposed bundle name matches its composed row name", () => {
		expect(names).toContain("Monet — Nymphéas");
		const file = inputs.bundle.find(
			(b) => b.name.normalize("NFC") === "Monet — Nymphéas",
		);
		expect(file?.name).toBe("Monet — Nymphéas".normalize("NFD"));
		expect(offlineFact("Monet — Nymphéas", ev).holds).toBe(true);
	});

	test("an upstream record at another engine commit is a finding", () => {
		const inp = clone();
		inp.upstream.engine_commit = "0".repeat(40);
		expect(themeEvidenceOf(inp, []).findings).toHaveLength(1);
	});

	test("a theme package the candidate's engine did not fetch is a finding", () => {
		const inp = clone();
		inp.engine.packages = inp.engine.packages.filter(
			(p) => p !== inp.upstream.package.hash,
		);
		expect(themeEvidenceOf(inp, []).findings[0]).toContain(
			"do not include the theme package",
		);
	});

	test("an engine share that declares other theme bytes than the package is a finding", () => {
		const inp = clone();
		(inp.share[0] as { sha256: string }).sha256 = "0".repeat(64);
		expect(themeEvidenceOf(inp, []).findings).toEqual([
			"yen-app/engine-share.json declares other theme files than the upstream package at the pin (1 differ)",
		]);
	});

	test("a signed manifest the receipt does not bind is a finding", () => {
		const inp = clone();
		inp.bound = false;
		expect(themeEvidenceOf(inp, []).findings[0]).toContain(
			"the signed manifest is not the one",
		);
	});

	test("empty inputs are findings, not passes", () => {
		const inp = clone();
		inp.upstream.files = [];
		inp.bundle = [];
		const out = themeEvidenceOf(inp, []);
		expect(out.findings.some((f) => f.includes("lists no theme"))).toBe(true);
		expect(out.findings.some((f) => f.includes("holds no theme"))).toBe(true);
		expect(names.some((n) => offlineFact(n, out).holds)).toBe(false);
		expect(setFindings([], ev)).toContain("no adopted theme row");
	});

	test("one changed digest fails that theme only", () => {
		const inp = clone();
		const victim = inp.bundle.find((b) => b.name === "0x96f");
		if (!victim) throw new Error("no 0x96f");
		victim.sha256 = "0".repeat(64);
		const out = themeEvidenceOf(inp, []);
		expect(names.filter((n) => !offlineFact(n, out).holds)).toEqual(["0x96f"]);
	});

	test("a bundle with the renamed theme under the engine's name fails its row", () => {
		const inp = clone();
		const f = inp.bundle.find((b) => b.name === "YEN Default Style Dark");
		if (!f) throw new Error("no renamed file");
		f.name = "Ghostty Default Style Dark";
		const out = themeEvidenceOf(inp, []);
		expect(offlineFact("Ghostty Default Style Dark", out).holds).toBe(false);
	});

	test("an upstream theme with no row, a stray theme and a composed name are findings", () => {
		const inp = clone();
		inp.bundle.push({ name: "Stray", sha256: "0".repeat(64) });
		inp.bundle.push({
			name: "Monet — Nymphéas".normalize("NFC"),
			sha256: "0".repeat(64),
		});
		const out = themeEvidenceOf(inp, []);
		expect(out.findings.some((f) => f.includes("composed"))).toBe(true);
		expect(setFindings(names.slice(1), out)).toEqual([
			"1 upstream themes have no row",
			"the bundle holds 1 themes that are neither upstream nor 1.313's own",
		]);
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
const want = expectedFor(inputs);
const list = {
	list_count: String(want.count),
	list_resources: String(want.count),
	list_digest: want.listDigest,
};

function contract(): ThemeRecord {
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
			"th-app": list,
			"th-user": { user_themes: "0" },
			"th-validate": { "v.exit": "0", "v.quiet": "yes" },
			"th-sweep": { sweep: "done" },
			"th-end": { ended: "yes" },
		},
	};
}

function control(): ThemeRecord {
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
			"th-app": list,
			"th-user": { user_themes: "2", user_changed_bytes: "1" },
			"th-validate": { "v.exit": "1", "v.notfound": "yes" },
			"th-sweep": { sweep: "done" },
			"th-end": { ended: "yes" },
		},
	};
}

const judge = (records: ThemeRecord[], inp = inputs) => {
	const ev = themeEvidenceOf(inp, records);
	return adopted.map((r) => ({
		id: r.id,
		name: ghosttyName(r),
		...adoptedThemeOutcome({ name: ghosttyName(r) }, ev),
	}));
};
const statuses = (rows: Row[]) => {
	const out: Record<string, number> = {};
	for (const r of rows)
		out[String(r.status)] = (out[String(r.status)] ?? 0) + 1;
	return out;
};

describe("the row rule", () => {
	test("simulated records where the contract holds every fact and the control fails every fact for its own reason stand", () => {
		const live = liveThemes([contract(), control()], want);
		expect(live.findings).toEqual([]);
		expect([...live.facts.values()].every((f) => f.holds)).toBe(true);
		expect(SPECIAL_FACTS.every((k) => live.facts.has(k))).toBe(true);
	});

	test("with both records standing, every adopted theme row passes with its evidence", () => {
		const rows = judge([contract(), control()]);
		expect(statuses(rows)).toEqual({ pass: 1226 });
		const r = rows.find((x) => x.id === RENAMED_ROW) as Row;
		expect(r.candidate_evidence).toContain(
			"rebuild/guest/themes/th-candidate.json",
		);
		expect(String(r.notes)).toContain("shipped as `YEN Default Style Dark`");
		expect(String(r.notes)).toContain("`theme = YEN Default Style Dark`");
	});

	test("a name with a colon passes through the pair form, the only form the engine reads it in", () => {
		const rows = judge([contract(), control()]);
		const r = rows.find((x) => x.name === "Paper Crane: Midnight Ink") as Row;
		expect(r.status).toBe("pass");
		expect(String(r.notes)).toContain(
			"`theme = light:Paper Crane: Midnight Ink,dark:Paper Crane: Midnight Ink`",
		);
	});

	test("without records every row stays pending and says the run awaits", () => {
		const rows = judge([]);
		expect(statuses(rows)).toEqual({ pending: 1226 });
		expect(String(rows[0]?.notes)).toContain(
			"th-candidate awaits its first record",
		);
		expect(String(rows[0]?.notes)).toContain("the offline half holds");
		expect(rows[0]?.candidate_evidence).toBeNull();
	});

	test("a control fact that holds keeps every row pending", () => {
		const c = control();
		c.items["s.missing"] = hold(3, "555555");
		c.steps["th-validate"] = { "v.exit": "0", "v.quiet": "yes" };
		const rows = judge([contract(), c]);
		expect(statuses(rows)).toEqual({ pending: 1226 });
		expect(String(rows[0]?.notes)).toContain("th-control has 1 findings");
	});

	test("one theme that does not load keeps only its own row pending", () => {
		const k = contract();
		k.items[nameKey("0x96f")] =
			`9|0|yes|ok|${colors("777777")}|${colors("777778")}|-|no`;
		const rows = judge([k, control()]);
		expect(rows.filter((r) => r.status === "pending").map((r) => r.id)).toEqual(
			["GFB-theme.0x96f"],
		);
	});

	test("an offline fact that fails keeps the row pending even when it loads live", () => {
		const inp = clone();
		const victim = inp.bundle.find((b) => b.name === "0x96f");
		if (!victim) throw new Error("no 0x96f");
		victim.sha256 = "0".repeat(64);
		const rows = judge([contract(), control()], inp);
		// The live records no longer stand either: the copy's theme folder is
		// not the changed manifest's, so every row waits.
		expect(statuses(rows)).toEqual({ pending: 1226 });
		expect(
			String(rows.find((r) => r.id === "GFB-theme.0x96f")?.notes),
		).toContain("the offline half fails");
	});

	test("unusable offline inputs keep every row pending", () => {
		const inp = clone();
		inp.upstream.engine_commit = "0".repeat(40);
		expect(statuses(judge([contract(), control()], inp))).toEqual({
			pending: 1226,
		});
	});
});

describe("the committed rows", () => {
	test("22 gives each adopted theme row the judge's outcome, and the committed rows are its output", () => {
		const { ghostty, yen } = readSides();
		const rows = buildGapRows(ghostty, yen).rows.filter(
			(r) => r.surface === "theme" && r.decision === "adopt",
		);
		expect(rows).toHaveLength(1226);
		const ev = themeEvidence(ROOT);
		for (const r of rows) {
			const o = adoptedThemeOutcome({ name: r.ghostty }, ev);
			expect({
				status: r.status,
				candidate_evidence: r.candidate_evidence,
				notes: r.notes,
			}).toEqual(o);
		}
		expect(adopted).toEqual(rows);
	});
});
