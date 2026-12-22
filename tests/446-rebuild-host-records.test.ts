// The rules the host's records rest on (`_docs/16-rebuild.md`): the signature
// comparison, the matrix rows of the terminal engine, the stamp of a host
// build, and the files of a synchronized group.
// Offline: no build, no network, and no bundle is read.

import { afterAll, describe, expect, test } from "bun:test";
import { readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import {
	type CodeItem,
	causeMatches,
	codeItems,
	parseDisplay,
	requirementForm,
	type SignCause,
	signDifferences,
	signFindings,
} from "../scripts/rebuild/lib/code-signatures";
import {
	hostInputs,
	inputDigest,
	inputsDigest,
	packagedFindings,
	stampProblem,
	VERSION_FILE,
} from "../scripts/rebuild/lib/host-inputs";
import {
	coverage,
	type MatrixRow,
	vtReason,
	vtRuleFindings,
} from "../scripts/rebuild/lib/matrix-rows";

const root = join(import.meta.dir, "..");

const temps: string[] = [];
afterAll(() => {
	for (const t of temps) rmSync(t, { recursive: true, force: true });
});

describe("signature comparison", () => {
	const item = (path: string, over: Partial<CodeItem> = {}): CodeItem => ({
		path,
		identifier: "com.example.a",
		signature: "adhoc",
		team: "none",
		flags: "adhoc,runtime",
		requirement: 'cdhash H"<cdhash>"',
		entitlements: { "com.apple.security.device.audio-input": "sha256:1" },
		...over,
	});
	const dev = (path: string, over: Partial<CodeItem> = {}) =>
		item(path, {
			signature: "developer-id",
			team: "sha256:t",
			flags: "runtime",
			requirement: 'identifier "com.example.a" and anchor apple generic',
			...over,
		});
	const causes: SignCause[] = [
		{
			key: "sig:*#signature",
			host: "adhoc",
			reference: "developer-id",
			cause: "c",
		},
		{ key: "sig:*#team", host: "none", cause: "c" },
		{ key: "sig:*#requirement", cause: "c" },
		{
			key: "sig:*#flags",
			host: "adhoc,runtime",
			reference: "runtime",
			cause: "c",
		},
	];

	test("ad-hoc against Developer ID passes with the recorded causes", () => {
		const d = signDifferences([item("")], [dev("")]);
		expect(d.map((x) => x.key)).toEqual([
			"sig:#signature",
			"sig:#team",
			"sig:#flags",
			"sig:#requirement",
		]);
		expect(signFindings(d, causes)).toEqual([]);
	});

	test("an entitlement that differs with no cause is a finding", () => {
		const host = item("", {
			entitlements: {
				"com.apple.security.device.audio-input": "sha256:1",
				"com.apple.security.cs.allow-jit": "sha256:2",
			},
		});
		expect(signFindings(signDifferences([host], [dev("")]), causes)).toEqual([
			"unexplained signature difference ent:#com.apple.security.cs.allow-jit (host present, reference absent)",
		]);
		const lost = item("", { entitlements: {} });
		expect(signFindings(signDifferences([lost], [dev("")]), causes)).toEqual([
			"unexplained signature difference ent:#com.apple.security.device.audio-input (host absent, reference present)",
		]);
	});

	test("a cause bound to values does not cover another change", () => {
		const d = signDifferences(
			[dev("", { flags: "runtime,restrict" })],
			[dev("")],
		);
		expect(signFindings(d, causes)).toContain(
			"unexplained signature difference sig:#flags (host runtime,restrict, reference runtime)",
		);
		// The reference value binds too: the same host flags against another
		// reference value are another change.
		const bound = causes.find((c) => c.key === "sig:*#flags") as SignCause;
		const diff = { key: "sig:#flags", host: "adhoc,runtime" };
		expect(causeMatches(bound, { ...diff, reference: "runtime" })).toBe(true);
		expect(causeMatches(bound, { ...diff, reference: "none" })).toBe(false);
	});

	test("a missing item, a stale cause, an empty cause and an entitlement glob fail", () => {
		const d = signDifferences([item("")], [dev(""), dev("x.app")]);
		expect(signFindings(d, causes)).toContain(
			"unexplained signature difference item:x.app (host null, reference present)",
		);
		expect(signFindings([], [{ key: "sig:*#team", cause: "c" }])).toEqual([
			"stale signature cause sig:*#team",
		]);
		const bad: SignCause[] = [{ key: "ent:*#com.apple.x", cause: " " }];
		const diff = [
			{ key: "ent:#com.apple.x", host: "present", reference: "absent" },
		];
		expect(signFindings(diff, bad)).toEqual([
			"cause for ent:*#com.apple.x is empty",
			"cause for ent:*#com.apple.x: an entitlement cause names one key",
		]);
	});

	test("the display parser and the requirement form keep no private value", () => {
		const text = [
			"Identifier=com.example.a",
			"CodeDirectory v=20500 size=1 flags=0x10000(runtime) hashes=1+1 location=embedded",
			"Authority=Developer ID Application: Example (ABCDE12345)",
			"TeamIdentifier=ABCDE12345",
			'designated => identifier "com.example.a" and anchor apple generic and certificate leaf[subject.OU] = ABCDE12345',
		].join("\n");
		const p = parseDisplay(text);
		expect(p.signature).toBe("developer-id");
		expect(p.flags).toBe("runtime");
		expect(p.team).toMatch(/^sha256:[0-9a-f]{64}$/);
		expect(p.requirement).not.toContain("ABCDE12345");
		expect(requirementForm('cdhash H"0123abcd" or cdhash H"ffff"')).toBe(
			'cdhash H"<cdhash>" or cdhash H"<cdhash>"',
		);
		const adhoc = parseDisplay(
			"Identifier=zmx\nflags=0x20002(adhoc,linker-signed)\nSignature=adhoc\nTeamIdentifier=not set\n",
		);
		expect(adhoc).toMatchObject({ signature: "adhoc", team: "none" });
	});

	test("code items are the bundle, each nested bundle and each loose Mach-O file", () => {
		expect(
			codeItems([
				"Contents/MacOS/yen",
				"Contents/Frameworks/S.framework/Versions/B/S",
				"Contents/Frameworks/S.framework/Versions/B/Autoupdate",
				"Contents/Frameworks/S.framework/Versions/B/X/D.xpc/Contents/MacOS/D",
				"Contents/Resources/bin/zmx",
			]),
		).toEqual([
			"",
			"Contents/Frameworks/S.framework",
			"Contents/Frameworks/S.framework/Versions/B/Autoupdate",
			"Contents/Frameworks/S.framework/Versions/B/X/D.xpc",
			"Contents/Resources/bin/zmx",
		]);
	});
});

describe("matrix rows and the VT backend", () => {
	const row = (id: string, over: Partial<MatrixRow> = {}): MatrixRow => ({
		id,
		check: "automated",
		reference_evidence: null,
		...over,
	});

	test("engine-produced rows depend on the VT backend and app rows do not", () => {
		expect(
			vtReason("ghostty-baseline", row("GFB-a", { surface: "theme" })),
		).not.toBeNull();
		expect(
			vtReason("ghostty-baseline", row("GFB-b", { surface: "menu" })),
		).toBeNull();
		expect(vtReason("entry-identity", row("EID-xtversion"))).not.toBeNull();
		expect(vtReason("entry-identity", row("EID-yen-bin-dir"))).toBeNull();
		expect(vtReason("entry-sessions", row("ESS-x"))).toBeNull();
	});

	test("a rule naming a row that does not exist fails", () => {
		const sets = new Map<string, MatrixRow[]>([
			["ghostty-baseline", [row("GFB-a", { surface: "theme" })]],
			["entry-identity", [row("EID-da1")]],
			["inventory-acceptance", [row("IAC-renderer-text")]],
		]);
		expect(vtRuleFindings(sets)).toContain(
			"VT rule for entry-identity: EID-xtversion names no row",
		);
		sets.delete("entry-identity");
		expect(vtRuleFindings(sets)).toContain(
			"VT rule for entry-identity: no such matrix set",
		);
	});

	test("coverage names the kind of test a row's evidence is", () => {
		expect(
			coverage(row("a", { reference_evidence: "tests/180-x.test.ts" })),
		).toBe("offline-test");
		expect(
			coverage(
				row("b", {
					reference_evidence: "yen-terminal/overlays/macos/Tests/A.swift",
				}),
			),
		).toBe("native-test");
		expect(
			coverage(row("c", { reference_evidence: "rebuild/rows/x.jsonl" })),
		).toBe("reference-record");
		expect(coverage(row("d"))).toBe("none");
	});
});

describe("a build's stamp proves only the tree it was built from", () => {
	test("the digest follows each file's path and bytes, not their order", () => {
		const a: [string, string][] = [
			["x/a.swift", "1"],
			["x/b.swift", "2"],
		];
		const base = inputsDigest(a);
		expect(base.files).toBe(2);
		expect(base.sha256).toMatch(/^sha256:[0-9a-f]{64}$/);
		expect(inputsDigest([...a].reverse())).toEqual(base);
		expect(
			inputsDigest([
				["x/a.swift", "1"],
				["x/b.swift", "3"],
			]).sha256,
		).not.toBe(base.sha256);
		expect(
			inputsDigest([
				["x/a.swift", "1"],
				["x/c.swift", "2"],
			]).sha256,
		).not.toBe(base.sha256);
		expect(inputsDigest([["x/a.swift", "1"]]).sha256).not.toBe(base.sha256);
	});

	test("this tree's host inputs are its tracked host files", () => {
		const now = hostInputs(root);
		expect(now.files).toBeGreaterThan(500);
		expect(hostInputs(root)).toEqual(now);
	});

	test("the archive digest that packaging writes into version.json is no host input", () => {
		const built = {
			version: "2.000",
			url: "https://x.invalid/yen-2000.dmg",
			sha256: "",
		};
		const text = (edit: object) =>
			JSON.stringify({ ...built, ...edit }, null, 2);
		const digest = (edit: object) => inputDigest(VERSION_FILE, text(edit));
		expect(digest({ sha256: "a".repeat(64) })).toBe(digest({}));
		expect(digest({ version: "2.001" })).not.toBe(digest({}));
		expect(digest({ url: "https://x.invalid/other.dmg" })).not.toBe(digest({}));
		// No other file loses a field, and a file that is no JSON has no digest.
		expect(inputDigest("yen-app/x.json", text({ sha256: "a" }))).not.toBe(
			inputDigest("yen-app/x.json", text({})),
		);
		expect(() => inputDigest(VERSION_FILE, "{")).toThrow();
	});

	test("a version file that names a packaged archive builds no candidate", () => {
		expect(packagedFindings('{"sha256":""}')).toEqual([]);
		for (const text of ['{"sha256":"abc"}', "{}"])
			expect(packagedFindings(text)).toEqual([
				`${VERSION_FILE} must hold an empty sha256, because the app ships this file: restore public/stable from the candidate's commit`,
			]);
		const build = readFileSync(
			join(root, "scripts/rebuild/86-candidate-root.ts"),
			"utf8",
		);
		const check = build.indexOf("packagedFindings(\n");
		expect(check).toBeGreaterThan(0);
		expect(check).toBeLessThan(build.indexOf("= prepare();"));
	});

	test("a work folder's stamp is refused when it is missing, a scratch build or from other inputs", () => {
		const now = { files: 2, sha256: "sha256:a" };
		expect(stampProblem({ ...now, scratch: null }, now)).toBeNull();
		expect(stampProblem(null, now)).toContain("no host-input stamp");
		expect(stampProblem({ ...now, scratch: "--trace-tools" }, now)).toContain(
			"scratch build (--trace-tools)",
		);
		expect(
			stampProblem({ files: 2, sha256: "sha256:b", scratch: null }, now),
		).toContain("other host inputs");
	});
});
