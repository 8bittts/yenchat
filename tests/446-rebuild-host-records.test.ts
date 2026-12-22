// The rules the host's records rest on (`_docs/16-rebuild.md`): the signature
// comparison, the matrix rows of the terminal engine, the stamp of a host
// build, the restored project file, and the files of a synchronized group.
// Offline: no build, no network, and no bundle is read.

import { afterAll, describe, expect, test } from "bun:test";
import {
	existsSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { scratchOf } from "../scripts/rebuild/54-tracked-build";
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
	inputsDigest,
	stampProblem,
} from "../scripts/rebuild/lib/host-inputs";
import {
	coverage,
	type MatrixRow,
	vtReason,
	vtRuleFindings,
} from "../scripts/rebuild/lib/matrix-rows";
import { unplannedFiles } from "../scripts/rebuild/lib/tracked-host";

const root = join(import.meta.dir, "..");

/** Every file under a folder of `base`, as a path from `base`. */
const filesUnder = (base: string, folder: string): string[] =>
	existsSync(join(base, folder))
		? readdirSync(join(base, folder), { recursive: true, withFileTypes: true })
				.filter((e) => e.isFile())
				.map((e) => relative(base, join(e.parentPath, e.name)))
		: [];

const temps: string[] = [];
afterAll(() => {
	for (const t of temps) rmSync(t, { recursive: true, force: true });
});

describe("a tracked file a build changes for its run", () => {
	test("is restored when a signal ends the run", async () => {
		// A tool timeout sends SIGTERM and a closed terminal sends SIGHUP; either
		// one must leave the tracked file as it was, as SIGINT does.
		const dir = mkdtempSync(join(tmpdir(), "host-records-signal-"));
		temps.push(dir);
		const file = join(dir, "f.txt");
		const waiting = join(dir, "wait.ts");
		writeFileSync(
			waiting,
			[
				'import { writeFileSync } from "node:fs";',
				`import { restoreOnSignal } from ${JSON.stringify(join(root, "scripts/rebuild/lib/scratch-restore.ts"))};`,
				`const file = ${JSON.stringify(file)};`,
				'restoreOnSignal(() => writeFileSync(file, "one\\n"));',
				'writeFileSync(file, "two\\n");',
				"await Bun.sleep(20_000);",
			].join("\n"),
		);
		for (const [signal, code] of [
			["SIGTERM", 143],
			["SIGHUP", 129],
			["SIGINT", 130],
		] as const) {
			writeFileSync(file, "one\n");
			const child = Bun.spawn([process.execPath, waiting], {
				stdout: "ignore",
				stderr: "ignore",
			});
			const until = Date.now() + 10_000;
			while (readFileSync(file, "utf8") !== "two\n") {
				if (Date.now() > until) throw new Error("the waiting run never began");
				await Bun.sleep(20);
			}
			child.kill(signal);
			expect(await child.exited).toBe(code);
			expect(readFileSync(file, "utf8")).toBe("one\n");
		}
	}, 30_000);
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
		expect(vtReason("upstream-vt", row("UPS-x"))).not.toBeNull();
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
			["upstream-vt", [row("UPS-a")]],
			["ghostty-baseline", [row("GFB-a", { surface: "theme" })]],
			["entry-identity", [row("EID-da1")]],
			["inventory-acceptance", [row("IAC-renderer-text")]],
		]);
		expect(vtRuleFindings(sets)).toContain(
			"VT rule for entry-identity: EID-xtversion names no row",
		);
		sets.delete("upstream-vt");
		expect(vtRuleFindings(sets)).toContain(
			"VT rule for upstream-vt: no such matrix set",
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
		expect(now.files).toBeGreaterThan(1000);
		expect(hostInputs(root)).toEqual(now);
	});

	test("a work folder's stamp is refused when it is missing, a scratch build or from other inputs", () => {
		const now = { files: 2, sha256: "sha256:a" };
		expect(stampProblem({ ...now, scratch: null }, now)).toBeNull();
		expect(stampProblem(null, now)).toContain("no host-input stamp");
		expect(stampProblem({ ...now, scratch: "--through 3" }, now)).toContain(
			"scratch build (--through 3)",
		);
		expect(
			stampProblem({ files: 2, sha256: "sha256:b", scratch: null }, now),
		).toContain("other host inputs");
	});

	test("a build that stops before the last order, or traces its tools, is a scratch build", () => {
		const whole = {
			through: 67,
			last: 67,
		};
		expect(scratchOf(whole)).toBeNull();
		expect(scratchOf({ ...whole, through: 3 })).toBe("--through 3");
		expect(scratchOf({ ...whole, trace: "/tmp/trace" })).toBe("--trace-tools");
	});
});

describe("files under a synchronized group with no plan entry", () => {
	test("one unplanned Swift file fails, naming it; an empty group fails", () => {
		const dir = mkdtempSync(join(tmpdir(), "host-records-groups-"));
		temps.push(dir);
		mkdirSync(join(dir, "g/App"), { recursive: true });
		writeFileSync(join(dir, "g/App/Planned.swift"), "");
		writeFileSync(join(dir, "g/App/Added.swift"), "");
		writeFileSync(join(dir, "g/.DS_Store"), "");
		const groups = [{ key: "overlay-sources", folder: "g" }];
		const planned = new Set(["g/App/Planned.swift"]);
		const out = unplannedFiles(groups, planned, (f) => filesUnder(dir, f));
		expect(out.walked).toBe(2);
		expect(out.findings).toEqual([
			"g/App/Added.swift: under the synchronized group overlay-sources with no host-admission row; a shipping fix that adds a YEN-owned file must be admitted before the host builds",
		]);
		expect(
			unplannedFiles([{ key: "x", folder: "missing" }], planned, (f) =>
				filesUnder(dir, f),
			),
		).toEqual({
			walked: 0,
			findings: ["missing: the synchronized group x holds no file"],
		});
	});
});
