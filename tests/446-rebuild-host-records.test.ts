// The rules the host's records rest on (`_docs/16-rebuild.md`): the signature
// comparison, the matrix rows of the terminal engine, the stamp of a host
// build, and the files of a synchronized group.
// Offline: no build, no network, and no bundle is read.

import { afterAll, describe, expect, test } from "bun:test";
import { readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import {
	type CodeItem,
	codeItems,
	parseDisplay,
	requirementForm,
	signDifferences,
	signFindings,
} from "../scripts/rebuild/lib/code-signatures";
import {
	hostInputs,
	inputDigest,
	inputsDigest,
	packagedFindings,
	VERSION_FILE,
} from "../scripts/rebuild/lib/host-inputs";
import {
	coverage,
	type MatrixRow,
	vtReason,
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
	test("equal signatures give no finding, and each other field gives one", () => {
		expect(signFindings(signDifferences([dev("")], [dev("")]))).toEqual([]);
		const finding = (key: string, host: string, reference: string) =>
			`unexplained signature difference ${key} (host ${host}, reference ${reference})`;
		expect(signFindings(signDifferences([item("")], [dev("")]))).toEqual([
			finding("sig:#signature", "adhoc", "developer-id"),
			finding("sig:#team", "none", "sha256:t"),
			finding("sig:#flags", "adhoc,runtime", "runtime"),
			finding(
				"sig:#requirement",
				'cdhash H"<cdhash>"',
				'identifier "com.example.a" and anchor apple generic',
			),
		]);
	});

	test("an entitlement or a code item that only one side has is a finding", () => {
		const more = dev("", {
			entitlements: {
				"com.apple.security.device.audio-input": "sha256:1",
				"com.apple.security.cs.allow-jit": "sha256:2",
			},
		});
		expect(signFindings(signDifferences([more], [dev("")]))).toEqual([
			"unexplained signature difference ent:#com.apple.security.cs.allow-jit (host present, reference absent)",
		]);
		expect(
			signFindings(signDifferences([dev("", { entitlements: {} })], [dev("")])),
		).toEqual([
			"unexplained signature difference ent:#com.apple.security.device.audio-input (host absent, reference present)",
		]);
		expect(
			signFindings(signDifferences([dev("")], [dev(""), dev("x.app")])),
		).toEqual([
			"unexplained signature difference item:x.app (host null, reference present)",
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

	test("the archive digest and the release day that packaging writes into version.json are no host input", () => {
		const built = {
			version: "2.000",
			url: "https://x.invalid/yen-2000.dmg",
			sha256: "",
			releaseDate: "",
		};
		const text = (edit: object) =>
			JSON.stringify({ ...built, ...edit }, null, 2);
		const digest = (edit: object) => inputDigest(VERSION_FILE, text(edit));
		expect(digest({ sha256: "a".repeat(64) })).toBe(digest({}));
		expect(digest({ releaseDate: "2026-12-22" })).toBe(digest({}));
		expect(digest({ version: "2.001" })).not.toBe(digest({}));
		expect(digest({ url: "https://x.invalid/other.dmg" })).not.toBe(digest({}));
		// No other file loses a field, and a file that is no JSON has no digest.
		expect(inputDigest("yen-app/x.json", text({ sha256: "a" }))).not.toBe(
			inputDigest("yen-app/x.json", text({})),
		);
		expect(() => inputDigest(VERSION_FILE, "{")).toThrow();
	});

	test("a version file that names a packaged archive builds no candidate", () => {
		expect(packagedFindings('{"sha256":"","releaseDate":""}')).toEqual([]);
		for (const text of [
			'{"sha256":"abc","releaseDate":""}',
			'{"sha256":"","releaseDate":"2026-12-22"}',
			'{"sha256":""}',
			"{}",
		])
			expect(packagedFindings(text)).toEqual([
				`${VERSION_FILE} must hold an empty sha256 and releaseDate, because the app ships this file: empty both after a version bump, else restore public/stable from the candidate's commit`,
			]);
		const build = readFileSync(
			join(root, "scripts/rebuild/86-candidate-root.ts"),
			"utf8",
		);
		const check = build.indexOf("packagedFindings(\n");
		expect(check).toBeGreaterThan(0);
		expect(check).toBeLessThan(build.indexOf("= prepare();"));
	});
});
