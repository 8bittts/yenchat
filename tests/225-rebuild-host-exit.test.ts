// The Phase 3 exit check (`_docs/16-rebuild.md` → Phase 3 exit check): the
// committed HEX rows are what 58-host-exit.ts gives, and each check of the
// exit fails on the mistake it exists to catch. Offline: no build, no
// network, and no bundle is read; the controls replay the committed records
// with one test file or one Info.plist key taken out.

import { afterAll, describe, expect, test } from "bun:test";
import {
	mkdirSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { canonicalJson, canonicalJsonl } from "../scripts/lib/rebuild-data";
import { loadPlan } from "../scripts/rebuild/53-tracked-host";
import {
	DROP_FILE,
	type DropBuild,
	dropTestProblem,
	type FullBuild,
	HOST_BUILD_FILE,
	scratchOf,
} from "../scripts/rebuild/54-tracked-build";
import {
	type Recorded,
	type Snapshot,
	toolchainWrittenOut,
} from "../scripts/rebuild/57-host-bundle";
import {
	bundlePart,
	dropFindings,
	evaluate,
	filesUnder,
	hex,
	libraryFindings,
	type MenuEdit,
	menuFindings,
	PLIST_AUTHORITY,
	plistControlFindings,
	RECORD_FILE,
	ROWS_FILE,
	RUNS_FILE,
	type Runs,
	removePlistKey,
	signatureFindings,
	signaturePart,
	testControlFindings,
	unsettledFindings,
	verdict,
	verifyCopyFindings,
	withoutFile,
	withScratchEdit,
} from "../scripts/rebuild/58-host-exit";
import {
	admissionCount,
	coverage,
	type MatrixRow,
	plistFindings,
	testListFindings,
	unplannedFiles,
	vtReason,
	vtRuleFindings,
} from "../scripts/rebuild/lib/host-exit";
import {
	type CodeItem,
	causeMatches,
	codeItems,
	parseDisplay,
	requirementForm,
	type SignCause,
	signDifferences,
	signFindings,
} from "../scripts/rebuild/lib/host-exit-sign";
import {
	hostInputs,
	inputsDigest,
	inputsProblem,
	stampProblem,
} from "../scripts/rebuild/lib/host-inputs";
import { expectedSwift } from "../scripts/rebuild/lib/tracked-host";

const root = join(import.meta.dir, "..");
const read = (p: string) => readFileSync(join(root, p), "utf8");
const json = <T>(p: string) => JSON.parse(read(p)) as T;
const runs = json<Runs>(RUNS_FILE);

const temps: string[] = [];
afterAll(() => {
	for (const t of temps) rmSync(t, { recursive: true, force: true });
});

describe("committed exit rows", () => {
	const { rows, record } = evaluate(root);

	test("the committed rows and record are what 58 gives", () => {
		expect(read(ROWS_FILE)).toBe(canonicalJsonl(rows));
		expect(read(RECORD_FILE)).toBe(canonicalJson(record));
	});

	test("no row has a finding, and every open row names its run and who", () => {
		for (const r of rows) {
			expect(r.findings).toEqual([]);
			if (r.status === "open") {
				expect(r.open_run?.length ?? 0).toBeGreaterThan(0);
				expect(r.who?.length ?? 0).toBeGreaterThan(0);
			}
		}
	});

	test("the rows that need no bundle record of this tree are proven", () => {
		// The bundle and signature rows are proven only for the tree their
		// record was built from; their own test below decides them.
		const proven = rows.filter((r) => r.status === "proven").map((r) => r.id);
		expect(proven).toEqual(
			expect.arrayContaining([
				"HEX-admission-count",
				"HEX-control-plist-key",
				"HEX-control-test-file",
				"HEX-menu-edit-build",
				"HEX-running-verify-copy",
				"HEX-source-removal-build",
			]),
		);
		expect(rows.find((r) => r.id === "HEX-matrix-non-vt-rows")?.status).toBe(
			"open",
		);
		const copy = rows.find((r) => r.id === "HEX-running-verify-copy");
		expect(copy?.evidence).toBe("executed");
		expect(copy?.facts).toEqual({
			menu_title: runs.menu_edit?.to,
			menu_settings: "enabled",
			drop_title: runs.menu_edit?.from,
			drop_settings: "disabled",
		});
	});
});

describe("removing one test file fails the exit", () => {
	const loaded = loadPlan(root);
	const last = Math.max(...loaded.admission.map((a) => a.order));
	const expected = expectedSwift(loaded.plan, last);
	const build = json<{ builds: FullBuild[] }>(HOST_BUILD_FILE).builds.find(
		(b) => b.configuration === "Debug" && b.action === "build-for-testing",
	) as FullBuild;
	const committed = new Map(Object.entries(build.compiled));
	const file = runs.test_file?.file as string;

	test("the committed build-for-testing compiles every admitted test file", () => {
		expect(testListFindings(expected, committed)).toEqual([]);
	});

	test("the recorded control removed an admitted test file and the run failed naming it", () => {
		expect(expected.get("YENTests")).toContain(file);
		expect(runs.test_file?.exit_lines.some((l) => l.includes(file))).toBe(true);
		expect(runs.test_file?.marker).toBe("** TEST BUILD SUCCEEDED **");
	});

	test("the committed build without that file fails, naming it", () => {
		const out = testListFindings(expected, withoutFile(committed, file));
		expect(out).toEqual([`YENTests: ${file} is admitted but was not compiled`]);
	});

	test("a UI-test removal and an unadmitted extra fail too", () => {
		const ui = expected.get("YENUITests")?.[0] as string;
		expect(testListFindings(expected, withoutFile(committed, ui))).toEqual([
			`YENUITests: ${ui} is admitted but was not compiled`,
		]);
		const extra = new Map(committed);
		extra.set("YENTests", [...(committed.get("YENTests") ?? []), "x.swift"]);
		expect(testListFindings(expected, extra)).toEqual([
			"YENTests: x.swift was compiled but is not admitted",
		]);
		expect(testListFindings(new Map(), committed)).toContain(
			"YENTests: no admitted test file",
		);
	});

	test("54 --drop-test accepts only a test file with build-for-testing and no record", () => {
		expect(dropTestProblem(loaded, file, "build-for-testing", [])).toBeNull();
		expect(
			dropTestProblem(
				loaded,
				"macos/Sources/App/main.swift",
				"build-for-testing",
				[],
			),
		).toContain("not a Swift file of a test target");
		expect(dropTestProblem(loaded, file, "build", [])).toContain(
			"needs --action build-for-testing",
		);
		expect(
			dropTestProblem(loaded, file, "build-for-testing", ["--record"]),
		).toContain("cannot be recorded");
	});
});

describe("removing one Info.plist key fails the exit", () => {
	const snap = json<Snapshot>("rebuild/tracked/bundle-snapshot.json");
	const keys = (l: Snapshot["host"]) =>
		l.find((e) => e.path === "Contents/Info.plist")?.plist_keys ?? {};
	const host = keys(snap.host);
	const reference = keys(snap.reference);
	// The toolchain cause stands for each key it lists, as 58 reads it.
	const recorded = toolchainWrittenOut(
		json<{ differences: Recorded[] }>("rebuild/tracked/bundle-differences.json")
			.differences,
	);
	const key = runs.plist_key?.key as string;

	test("the committed snapshot passes", () => {
		expect(plistFindings(host, reference, recorded)).toEqual([]);
	});

	test("the recorded control removed a reference key and failed naming it", () => {
		expect(Object.keys(reference)).toContain(key);
		expect(runs.plist_key?.restored).toBe(true);
		expect(runs.plist_key?.exit_lines.some((l) => l.includes(`#${key}`))).toBe(
			true,
		);
	});

	test("the snapshot without that key fails, naming it", () => {
		const { [key]: _gone, ...rest } = host;
		expect(plistFindings(rest, reference, recorded)).toEqual([
			`unrecorded difference plist:Contents/Info.plist#${key}`,
		]);
	});

	test("an added or changed key fails, and a recorded cause still covers its key", () => {
		expect(
			plistFindings({ ...host, Extra: "sha256:0" }, reference, recorded),
		).toEqual(["unrecorded difference plist:Contents/Info.plist#Extra"]);
		const changed = { ...host, [key]: "sha256:0" };
		expect(plistFindings(changed, reference, recorded)).toEqual([
			`unrecorded difference plist:Contents/Info.plist#${key}`,
		]);
	});

	test("the scratch removal takes out one key and nothing else", () => {
		const text = read(PLIST_AUTHORITY);
		const out = removePlistKey(text, key);
		expect(out).not.toContain(`<key>${key}</key>`);
		expect(text.split("<key>").length - out.split("<key>").length).toBe(1);
		expect(() => removePlistKey(text, "NoSuchKey")).toThrow("no simple key");
	});

	test("a scratch edit is restored when the build fails", () => {
		const dir = mkdtempSync(join(tmpdir(), "host-exit-"));
		temps.push(dir);
		mkdirSync(join(dir, "a"));
		writeFileSync(join(dir, "a/f.txt"), "one\n");
		expect(() =>
			withScratchEdit(
				"a/f.txt",
				(t) => t.replace("one", "two"),
				() => {
					expect(readFileSync(join(dir, "a/f.txt"), "utf8")).toBe("two\n");
					throw new Error("build failed");
				},
				dir,
			),
		).toThrow("build failed");
		expect(readFileSync(join(dir, "a/f.txt"), "utf8")).toBe("one\n");
		expect(() =>
			withScratchEdit(
				"a/f.txt",
				(t) => t,
				() => 0,
				dir,
			),
		).toThrow("changes nothing");
	});

	test("a scratch edit is restored when a signal ends the run", async () => {
		// A tool timeout sends SIGTERM and a closed terminal sends SIGHUP; either
		// one must leave the tracked file as it was, as SIGINT does.
		const dir = mkdtempSync(join(tmpdir(), "host-exit-signal-"));
		temps.push(dir);
		const file = join(dir, "f.txt");
		const script = join(dir, "run.ts");
		writeFileSync(
			script,
			[
				'import { spawnSync } from "node:child_process";',
				`import { withScratchEdit } from ${JSON.stringify(join(root, "scripts/rebuild/58-host-exit.ts"))};`,
				`withScratchEdit("f.txt", (t) => t.replace("one", "two"), () => spawnSync("/bin/sleep", ["1"]).status, ${JSON.stringify(dir)});`,
			].join("\n"),
		);
		for (const signal of ["SIGTERM", "SIGHUP", "SIGINT"] as const) {
			writeFileSync(file, "one\n");
			const child = Bun.spawn([process.execPath, script], {
				stdout: "ignore",
				stderr: "ignore",
			});
			const until = Date.now() + 10_000;
			while (readFileSync(file, "utf8") !== "two\n") {
				if (Date.now() > until) throw new Error("the scratch edit never began");
				await Bun.sleep(20);
			}
			child.kill(signal);
			expect(await child.exited).not.toBe(0);
			expect(readFileSync(file, "utf8")).toBe("one\n");
		}
		// A run that waits without blocking has no `finally` to rely on: the
		// handler itself restores the file.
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
		const child = Bun.spawn([process.execPath, waiting], {
			stdout: "ignore",
			stderr: "ignore",
		});
		const until = Date.now() + 10_000;
		while (readFileSync(file, "utf8") !== "two\n") {
			if (Date.now() > until) throw new Error("the waiting run never began");
			await Bun.sleep(20);
		}
		child.kill("SIGTERM");
		expect(await child.exited).toBe(143);
		expect(readFileSync(file, "utf8")).toBe("one\n");
	}, 30_000);
});

describe("admission count against the matrix", () => {
	const m = (path: string, label: string) => ({
		path,
		label,
		group: `INV-${label}`,
	});
	const h = (path: string, host: string | null = `x/${path}`) => ({
		path,
		class: "overlay",
		host,
	});

	test("a matching host passes and counts by label", () => {
		const c = admissionCount(
			[h("a"), h("b"), h("c", null)],
			[m("a", "keep"), m("b", "replace"), m("c", "replace"), m("r", "retire")],
		);
		expect(c.findings).toEqual([]);
		expect(c.host_files).toBe(2);
		expect(c.by_label).toEqual({ keep: 1, replace: 1 });
	});

	test("a host file with no row or an unlabeled row fails", () => {
		expect(admissionCount([h("a"), h("z")], [m("a", "keep")]).findings).toEqual(
			["z: in the host with no matrix row"],
		);
		expect(admissionCount([h("u")], [m("u", "none")]).findings).toEqual([
			"u: in the host with no matrix row",
		]);
	});

	test("a retire row with a file in the host fails", () => {
		expect(admissionCount([h("r")], [m("r", "retire")]).findings).toEqual([
			"r: in the host, but its row INV-retire says retire",
		]);
	});

	test("a keep row with no file in the host fails, and an alias without a host path is no file", () => {
		expect(admissionCount([h("k", null)], [m("k", "keep")]).findings).toEqual([
			"k: its row INV-keep says keep, but the host has no file",
		]);
	});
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

	test("the recorded signatures list the app, the plug-in and Sparkle's nested items", () => {
		const paths = runs.signatures?.host.map((i) => i.path) ?? [];
		expect(paths).toEqual(
			expect.arrayContaining([
				"",
				"Contents/PlugIns/DockTilePlugin.plugin",
				"Contents/Frameworks/Sparkle.framework",
				"Contents/Frameworks/Sparkle.framework/Versions/B/Updater.app",
				"Contents/Frameworks/Sparkle.framework/Versions/B/XPCServices/Installer.xpc",
			]),
		);
		expect(runs.signatures?.reference.map((i) => i.path)).toEqual(paths);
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

describe("a bundle record proves only the tree it was built from", () => {
	const BUNDLE_ROWS = [
		"HEX-diff-app-intents",
		"HEX-diff-info-plist",
		"HEX-diff-linked-libraries",
		"HEX-diff-resource-paths",
	];
	const SIGNATURE_ROWS = [
		"HEX-diff-designated-requirement",
		"HEX-diff-entitlements",
		"HEX-diff-signing-identity",
	];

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
		expect(
			stampProblem(
				{ ...now, scratch: "--drop macos/Sources/App/X.swift" },
				now,
			),
		).toContain("scratch build (--drop macos/Sources/App/X.swift)");
		expect(
			stampProblem({ files: 2, sha256: "sha256:b", scratch: null }, now),
		).toContain("other host inputs");
	});

	test("a build that leaves a file out, or stops before the last order, is a scratch build", () => {
		const whole = {
			drop: undefined,
			dropTest: undefined,
			through: 67,
			last: 67,
		};
		expect(scratchOf(whole)).toBeNull();
		expect(scratchOf({ ...whole, drop: "macos/Sources/App/X.swift" })).toBe(
			"--drop macos/Sources/App/X.swift",
		);
		expect(scratchOf({ ...whole, dropTest: "macos/Tests/XTests.swift" })).toBe(
			"--drop-test macos/Tests/XTests.swift",
		);
		expect(scratchOf({ ...whole, through: 3 })).toBe("--through 3");
	});

	test("with other host inputs in the tree, the bundle and signature rows are open and name the build to record", () => {
		const { rows } = evaluate(root, {
			current: { files: 1, sha256: "sha256:other" },
		});
		for (const id of [...BUNDLE_ROWS, ...SIGNATURE_ROWS]) {
			const row = rows.find((r) => r.id === id);
			expect(row?.status).toBe("open");
			expect(row?.findings).toEqual([]);
			expect(row?.open_run).toContain("record again");
			expect(row?.who?.length ?? 0).toBeGreaterThan(0);
		}
		// A stale record is open, not a failure, and the rows that show a
		// mechanism keep their status.
		expect(verdict(rows, 0).ok).toBe(true);
		for (const id of [
			"HEX-admission-count",
			"HEX-control-plist-key",
			"HEX-control-test-file",
			"HEX-menu-edit-build",
			"HEX-running-verify-copy",
			"HEX-source-removal-build",
		])
			expect(rows.find((r) => r.id === id)?.status).toBe("proven");
	});

	test("each bound row is proven exactly when its record names this tree's host inputs", () => {
		const current = hostInputs(root);
		const snap = json<Snapshot>("rebuild/tracked/bundle-snapshot.json");
		const { rows } = evaluate(root);
		const want = (recorded: Parameters<typeof inputsProblem>[0]) =>
			inputsProblem(recorded, current) === null ? "proven" : "open";
		for (const id of BUNDLE_ROWS)
			expect(rows.find((r) => r.id === id)?.status).toBe(
				want(snap.host_inputs),
			);
		for (const id of SIGNATURE_ROWS)
			expect(rows.find((r) => r.id === id)?.status).toBe(
				want(runs.signatures?.host_inputs),
			);
		expect(inputsProblem(undefined, current)).toContain("names no host inputs");
		expect(inputsProblem({ files: 1, sha256: "sha256:0" }, current)).toContain(
			"other host inputs",
		);
		expect(inputsProblem(current, current)).toBeNull();
	});
});

describe("each row rule fails on the record it exists to refuse", () => {
	test("a menu edit needs a passing receipt, the new title, an unchanged generated menu and engine, and a restored source", () => {
		const menu = runs.menu_edit as MenuEdit;
		expect(menuFindings(menu)).toEqual([]);
		expect(menuFindings(undefined)).toEqual([`${RUNS_FILE}: no menu edit run`]);
		const bad = (over: Partial<MenuEdit>) => menuFindings({ ...menu, ...over });
		expect(
			bad({ receipt: ["FAIL|tracked-build|ReleaseLocal build errors=1"] }),
		).toEqual(["menu edit: no passing 54 receipt"]);
		expect(bad({ nib_has_new_title: false })).toEqual([
			"menu edit: the built nib lacks the new title",
		]);
		expect(bad({ generated_menu_unchanged: false })).toEqual([
			"menu edit: the generated tree's main menu changed, so an overlay step ran",
		]);
		const engine = "menu edit: the engine artifact was not verified unchanged";
		expect(bad({ engine_unchanged: false })).toEqual([engine]);
		expect(bad({ engine_files_verified: 0 })).toEqual([engine]);
		expect(bad({ restored: false })).toEqual([
			"menu edit: the source was not restored",
		]);
	});

	test("a verify copy needs the recorded menu titles, Settings enabled only on the menu-edit copy, and a scratch guest", () => {
		const copy = runs.verify_copy;
		expect(copy).toBeDefined();
		expect(verifyCopyFindings(runs)).toEqual([]);
		const { verify_copy: _removed, ...runsWithoutCopy } = runs;
		expect(verifyCopyFindings(runsWithoutCopy)).toEqual([
			`${RUNS_FILE}: no verify copy observation`,
		]);
		if (!copy) return;
		const dropOn = {
			...runs,
			verify_copy: {
				...copy,
				drop: { ...copy.drop, settings: "enabled" },
			},
		};
		expect(verifyCopyFindings(dropOn)).toEqual([
			"verify copy: drop Settings is not disabled",
		]);
		const wrongTitle = {
			...runs,
			verify_copy: {
				...copy,
				menu_edit: { ...copy.menu_edit, title: copy.drop.title },
			},
		};
		expect(verifyCopyFindings(wrongTitle)).toEqual([
			"verify copy: menu edit title is not the recorded menu title",
		]);
		const homePath = {
			...runs,
			verify_copy: {
				...copy,
				drop: {
					...copy.drop,
					text_suffix: `Users/dev/${copy.drop.text_suffix}`,
				},
			},
		};
		expect(verifyCopyFindings(homePath)).toEqual([
			"verify copy: drop text suffix is not the verify copy",
		]);
	});

	test("a source removal needs a fresh and an incremental build that pass without the file", () => {
		const builds = json<{ builds: DropBuild[] }>(DROP_FILE).builds;
		expect(dropFindings(builds)).toEqual([]);
		expect(
			dropFindings(builds.filter((b) => b.mode !== "incremental")),
		).toEqual([`${DROP_FILE}: no incremental drop build`]);
		const fresh = (over: Partial<DropBuild>) =>
			dropFindings(
				builds.map((b) => (b.mode === "fresh" ? { ...b, ...over } : b)),
			);
		const failed = `${DROP_FILE}: the fresh build still compiled ${builds[0]?.path} or failed`;
		expect(fresh({ compiled_in: ["YEN"] })).toEqual([failed]);
		expect(fresh({ marker: "** BUILD FAILED **" })).toEqual([failed]);
		expect(fresh({ marker: null })).toEqual([failed]);
	});

	test("a path that is neither equal nor equal under a rule fails, and so does a kind with no path", () => {
		const results = new Map([
			["a", "equal"],
			["b", "rule"],
			["c", "difference"],
		]);
		expect(unsettledFindings(results, ["a", "b"], "Mach-O path")).toEqual([]);
		expect(unsettledFindings(results, ["a", "c", "d"], "Mach-O path")).toEqual([
			"c: neither equal nor equal under a rule",
			"d: neither equal nor equal under a rule",
		]);
		expect(unsettledFindings(results, [], "Mach-O path")).toEqual([
			"no Mach-O path recorded",
		]);
	});

	test("a Mach-O path with a structure difference has equal libraries only when the difference names none", () => {
		const results = new Map([
			["a", "equal"],
			["b", "rule"],
			["c", "difference"],
		]);
		const strings = { only_host: ["sha256:1"], only_reference: [] };
		expect(libraryFindings(results, ["a", "b"], {})).toEqual([]);
		expect(libraryFindings(results, [], {})).toEqual([
			"no Mach-O path recorded",
		]);
		expect(libraryFindings(results, ["a", "c", "d"], {})).toEqual([
			"c: neither equal nor equal under a rule",
			"d: neither equal nor equal under a rule",
		]);
		expect(
			libraryFindings(results, ["a", "c"], {
				c: { "literals.__cstring": strings },
			}),
		).toEqual([]);
		expect(
			libraryFindings(results, ["c"], {
				c: { "literals.__cstring": strings, libraries: strings },
			}),
		).toEqual([
			"c: the linked libraries differ (1 only in the host, 0 only in the reference)",
		]);
	});

	test("the linked-libraries row fails when the snapshot holds no structure difference for a differing executable", () => {
		const id = "HEX-diff-linked-libraries";
		const committed = evaluate(root).rows.find((r) => r.id === id);
		expect(committed?.findings).toEqual([]);
		const row = evaluate(root, { deltas: {} }).rows.find((r) => r.id === id);
		const differing = Object.keys(
			json<Snapshot>("rebuild/tracked/bundle-snapshot.json").structure_deltas ??
				{},
		);
		expect(differing.length).toBeGreaterThan(0);
		expect(row?.findings).toEqual(
			differing.map((p) => `${p}: neither equal nor equal under a rule`),
		);
		expect(row?.status).toBe("open");
	});

	test("a missing or empty signature record fails every signature row", () => {
		const sig = runs.signatures as NonNullable<Runs["signatures"]>;
		const causes = json<{ causes: SignCause[] }>(
			"rebuild/tracked/signature-causes.json",
		).causes;
		expect(signatureFindings(sig, causes)).toEqual([]);
		const none = signatureFindings(undefined, causes);
		expect(none).toEqual([`${RUNS_FILE}: no signature record`]);
		const empty = signatureFindings({ ...sig, host: [] }, causes);
		expect(empty).toContain("signature record lists no code item");
		for (const re of [/ent:/, /#requirement/, /#(identifier|team)|item:/]) {
			expect(signaturePart(none, re)).toEqual(none);
			expect(signaturePart(empty, re)).toContain(
				"signature record lists no code item",
			);
		}
		// A finding that names a key goes only to the row whose pattern names it.
		const keyed = [
			"unexplained signature difference ent:#k (host a, reference b)",
		];
		expect(signaturePart(keyed, /ent:/)).toEqual(keyed);
		expect(signaturePart(keyed, /#requirement/)).toEqual([]);
	});

	test("the test-file control needs a recorded failure naming an admitted file that the replay still misses", () => {
		const loaded = loadPlan(root);
		const last = Math.max(...loaded.admission.map((a) => a.order));
		const expected = expectedSwift(loaded.plan, last);
		const build = json<{ builds: FullBuild[] }>(HOST_BUILD_FILE).builds.find(
			(b) => b.configuration === "Debug" && b.action === "build-for-testing",
		) as FullBuild;
		const committed = new Map(Object.entries(build.compiled));
		const c = runs.test_file as NonNullable<Runs["test_file"]>;
		expect(testControlFindings(c, expected, committed)).toEqual([]);
		expect(testControlFindings(undefined, expected, committed)).toEqual([
			`${RUNS_FILE}: no test-file control run`,
		]);
		expect(
			testControlFindings({ ...c, exit_lines: [] }, expected, committed),
		).toEqual([
			"test-file control: the recorded run did not fail naming the file",
		]);
		// A file no test target admits: the replay cannot miss it, and it is not a test file.
		const other = "macos/Sources/App/main.swift";
		expect(
			testControlFindings(
				{ ...c, file: other, exit_lines: [`x ${other}`] },
				expected,
				committed,
			),
		).toEqual([
			"test-file control: the check passes the committed build without the file",
			`test-file control: ${other} is not an admitted test file`,
		]);
		// A committed build that lacks an admitted test file fails on its own.
		expect(
			testControlFindings(c, expected, withoutFile(committed, c.file)),
		).toContain(
			`committed build: YENTests: ${c.file} is admitted but was not compiled`,
		);
	});

	test("the plist-key control needs a recorded failure naming a key that the replay still misses, and a restored authority", () => {
		const snap = json<Snapshot>("rebuild/tracked/bundle-snapshot.json");
		const of = (l: Snapshot["host"]) =>
			l.find((e) => e.path === "Contents/Info.plist")?.plist_keys ?? {};
		const keys = { host: of(snap.host), reference: of(snap.reference) };
		const recorded = toolchainWrittenOut(
			json<{ differences: Recorded[] }>(
				"rebuild/tracked/bundle-differences.json",
			).differences,
		);
		const c = runs.plist_key as NonNullable<Runs["plist_key"]>;
		expect(plistControlFindings(c, keys, recorded)).toEqual([]);
		expect(plistControlFindings(undefined, keys, recorded)).toEqual([
			`${RUNS_FILE}: no plist-key control run`,
		]);
		expect(
			plistControlFindings({ ...c, exit_lines: [] }, keys, recorded),
		).toEqual([
			"plist-key control: the recorded run did not fail naming the key",
		]);
		expect(
			plistControlFindings({ ...c, restored: false }, keys, recorded),
		).toEqual(["plist-key control: the authority was not restored"]);
		// A key neither bundle holds: removing it changes nothing, so the replay passes.
		expect(
			plistControlFindings(
				{ ...c, key: "NoSuchKey", exit_lines: ["x #NoSuchKey"] },
				keys,
				recorded,
			),
		).toEqual([
			"plist-key control: the check passes the committed snapshot without the key",
		]);
	});

	test("a row with a finding is not proven, and it fails the run; an open row does not", () => {
		const ok = hex("a", "r", { findings: [] });
		const open = hex("b", "r", { findings: [], open_run: "run", who: "who" });
		const bad = hex("c", "r", { findings: ["f"] });
		expect([ok.status, open.status, bad.status]).toEqual([
			"proven",
			"open",
			"open",
		]);
		expect(verdict([ok, open], 0)).toEqual({ ok: true, failing: [] });
		expect(verdict([ok, bad], 0)).toEqual({ ok: false, failing: [bad] });
		expect(verdict([ok], 1).ok).toBe(false);
		expect(verdict([], 0).ok).toBe(false);
	});
});

test("every 57 finding lands in one bundle row", () => {
	expect(bundlePart("unrecorded difference plist:Contents/Info.plist#A")).toBe(
		"diff-info-plist",
	);
	expect(bundlePart("unrecorded difference content:Contents/MacOS/yen")).toBe(
		"diff-linked-libraries",
	);
	expect(
		bundlePart("unrecorded difference only-host:Contents/Resources/x"),
	).toBe("diff-resource-paths");
	expect(bundlePart("required resources: the host bundle did not pass")).toBe(
		"diff-resource-paths",
	);
});

describe("files under a synchronized group with no plan entry", () => {
	test("the committed host walks its group folders and finds none", () => {
		const row = evaluate(root).rows.find((r) => r.id === "HEX-admission-count");
		expect(Number(row?.facts.synchronized_files_walked)).toBeGreaterThan(500);
		expect(row?.findings).toEqual([]);
	});

	test("one unplanned Swift file fails, naming it; an empty group fails", () => {
		const dir = mkdtempSync(join(tmpdir(), "host-exit-groups-"));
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
