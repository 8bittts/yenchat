// The tracked host (`_docs/16-rebuild.md` → Tracked host): the committed
// project, copies, deviations, build receipts and ledger agree with each
// other, and each check fails on the mistake it exists to catch. Offline: the
// only generated-tree predicate is guarded by requireGeneratedPath.

import { afterAll, describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import {
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	rmSync,
	symlinkSync,
	unlinkSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { canonicalJson, canonicalJsonl } from "../scripts/lib/rebuild-data";
import {
	applyDeviations,
	bundleModelFindings,
	checkFindings,
	DEVIATIONS_FILE,
	loadPlan,
	resourcePhaseFindings,
} from "../scripts/rebuild/53-tracked-host";
import {
	type FullBuild,
	HOST_BUILD_FILE,
	RECEIPTS_FILE,
	type Receipt,
	targetFindings,
} from "../scripts/rebuild/54-tracked-build";
import { deviations } from "../scripts/rebuild/55-tracked-order";
import {
	comparisonKeys,
	exceptionFindings,
	LEDGER_FILE,
	ledger,
	REFERENCE_FILE,
	type Reference,
	ROWS_FILE,
} from "../scripts/rebuild/56-tracked-ledger";
import { registeredUnder } from "../scripts/rebuild/lib/app-registration";
import { requireGeneratedPath } from "../scripts/rebuild/lib/generated-tree";
import {
	ASSET_SYMBOLS,
	agreementFindings,
	derivationPath,
	engineFindings,
	expectedSwift,
	type HostFile,
	INHERITED_DIR,
	linkTarget,
	REF_TREE,
} from "../scripts/rebuild/lib/tracked-host";
import { memberOrder } from "../scripts/rebuild/lib/tracked-order";
import { treePath } from "../scripts/rebuild/lib/tracked-products";

const root = join(import.meta.dir, "..");
const loaded = loadPlan(root);
const read = (p: string) => readFileSync(join(root, p), "utf8");
const scratch = mkdtempSync(join(tmpdir(), "yen-212-"));
afterAll(() => rmSync(scratch, { recursive: true, force: true }));

/** A fixture root holding copies of the named host files. */
function fixture(name: string, files: HostFile[]): string {
	const dir = join(scratch, name);
	for (const f of files) {
		for (const p of [f.host as string, derivationPath(f.path)]) {
			let data: Buffer;
			try {
				data = readFileSync(join(root, p));
			} catch {
				continue;
			}
			mkdirSync(dirname(join(dir, p)), { recursive: true });
			writeFileSync(join(dir, p), data);
		}
	}
	return dir;
}

const inherited = loaded.plan.find((f) => f.cls === "inherited") as HostFile;
const patched = loaded.plan.find(
	(f) => f.cls === "inherited-patched",
) as HostFile;
const overlay = loaded.plan.find(
	(f) => f.cls === "overlay" && f.path.endsWith(".swift"),
) as HostFile;

describe("committed tracked host", () => {
	test("every admitted file has one class and at most one host path", () => {
		expect(loaded.plan.length).toBe(649);
		const hosts = loaded.plan.map((f) => f.host).filter(Boolean);
		expect(new Set(hosts).size).toBe(hosts.length);
		expect(new Set(loaded.plan.map((f) => f.path)).size).toBe(
			loaded.plan.length,
		);
	});

	test("the record folder holds only the files its generators write", () => {
		// Upstream text belongs beside the copies in yen-app/, never under rebuild/.
		expect(readdirSync(join(root, "rebuild/tracked")).sort()).toEqual([
			"admission-builds.json",
			"admission-deviations.json",
			"bundle-differences.json",
			"bundle-snapshot.json",
			"drop-builds.json",
			"host-build.json",
			"host-bundle.json",
			"host-exit-runs.json",
			"host-exit.json",
			"ledger.json",
			"offline-matrix.json",
			"project-model.json",
			"reference-build.json",
			"signature-causes.json",
		]);
	});

	test("the project is the model's render, and the copies and derivations agree with their pins", () => {
		expect(checkFindings(root, null).findings).toEqual([]);
	});

	test("the deviations file is what the resolver and the recorded build moves give", () => {
		expect(canonicalJson({ deviations: deviations(root) })).toBe(
			read(DEVIATIONS_FILE),
		);
		for (const d of loaded.deviations)
			expect(d.admitted_order).toBeGreaterThan(d.recorded_order);
	});

	test("every admission step has a passing Debug receipt and the full builds link", () => {
		const receipts = (JSON.parse(read(RECEIPTS_FILE)) as { builds: Receipt[] })
			.builds;
		for (const r of receipts)
			expect(
				`${r.configuration}|${r.action}|${r.through} ${r.findings.join("; ")}`,
			).toBe(`${r.configuration}|${r.action}|${r.through} `);
		const debug = receipts.filter(
			(r) => r.configuration === "Debug" && r.action === "build",
		);
		expect(debug.map((r) => r.through)).toEqual(
			Array.from({ length: 68 }, (_, i) => i),
		);
		const entry = loaded.plan.find(
			(f) => f.path === "macos/Sources/App/main.swift",
		) as HostFile;
		for (const r of debug) {
			const linked = r.marker === "** BUILD SUCCEEDED **";
			// Before the entry point is admitted the app can only compile; from its step on it must link.
			expect(`${r.through} ${linked}`).toBe(
				`${r.through} ${r.through >= entry.order || !r.link_waits_for}`,
			);
		}
		const tests = receipts.find(
			(r) => r.action === "build-for-testing" && r.through === 67,
		) as Receipt;
		expect(tests.marker).toBe("** TEST BUILD SUCCEEDED **");
		expect(tests.targets.YENTests?.compiled).toBeGreaterThan(100);
		const release = receipts.find(
			(r) => r.configuration === "ReleaseLocal" && r.through === 67,
		) as Receipt;
		expect(release.marker).toBe("** BUILD SUCCEEDED **");
	});

	test("the ledger and the comparison with the reference build are current and explained", () => {
		const { rows, record, findings } = ledger(root);
		expect(findings).toEqual([]);
		expect(canonicalJsonl(rows)).toBe(read(ROWS_FILE));
		expect(canonicalJson(record)).toBe(read(LEDGER_FILE));
		// The asset catalogs are admitted, so no exception remains; a host
		// build without the catalog's generated source must fail again.
		expect((record.comparison as { differences: number }).differences).toBe(0);
		expect(ledger(root, []).findings).toEqual([]);
		const ref = JSON.parse(read(REFERENCE_FILE)) as Reference;
		const host = structuredClone(
			(
				JSON.parse(read(HOST_BUILD_FILE)) as { builds: FullBuild[] }
			).builds.find((b) => b.configuration === "ReleaseLocal") as FullBuild,
		);
		host.compiled.DockTilePlugin = (host.compiled.DockTilePlugin ?? []).filter(
			(p) => p !== ASSET_SYMBOLS,
		);
		const keys = comparisonKeys(host, ref);
		expect(keys).toEqual([
			`swift-only-reference:DockTilePlugin:${ASSET_SYMBOLS}`,
		]);
		expect(exceptionFindings(keys, [])).toEqual([
			`unexplained difference swift-only-reference:DockTilePlugin:${ASSET_SYMBOLS}`,
		]);
		expect(
			ledger(root, [{ key: "name:none", cause: "matches nothing" }]).findings,
		).toContain("stale exception name:none");
	});

	test("the copies, scheme, settings and engine pin agree with the generated tree", () => {
		const tree = join(root, REF_TREE);
		if (
			!requireGeneratedPath(
				tree,
				"the tracked-host agreement check",
				"rebuild the generated tree with /update-yen",
			)
		)
			return;
		expect(checkFindings(root, tree).findings).toEqual([]);
	}, 60_000);
});

describe("negative controls", () => {
	test("an inherited copy with one byte changed fails", () => {
		const dir = fixture("byte", [inherited]);
		expect(
			agreementFindings({
				root: dir,
				plan: [inherited],
				retired: [],
				tree: null,
			}),
		).toEqual([]);
		const p = join(dir, inherited.host as string);
		const data = readFileSync(p);
		data[0] = (data[0] as number) ^ 1;
		writeFileSync(p, data);
		expect(
			agreementFindings({
				root: dir,
				plan: [inherited],
				retired: [],
				tree: null,
			}),
		).toEqual([
			`${inherited.path}: copy differs from its pinned upstream blob`,
		]);
	});

	test("a patched copy whose derivation no longer applies fails", () => {
		const dir = fixture("derivation", [patched]);
		expect(
			agreementFindings({
				root: dir,
				plan: [patched],
				retired: [],
				tree: null,
			}),
		).toEqual([]);
		const diff = join(dir, derivationPath(patched.path));
		const lines = readFileSync(diff, "utf8").split("\n");
		const i = lines.findIndex((l) => l.startsWith("+") && !l.startsWith("+++"));
		lines[i] = "+a line the copy does not hold";
		writeFileSync(diff, lines.join("\n"));
		const found = agreementFindings({
			root: dir,
			plan: [patched],
			retired: [],
			tree: null,
		});
		expect(found.length).toBe(1);
		expect(found[0]).toStartWith(`${patched.path}: derivation`);
	});

	test("a patched copy whose derivation reverses to another blob fails", () => {
		const dir = fixture("reverse", [patched]);
		const p = join(dir, patched.host as string);
		writeFileSync(p, `${readFileSync(p, "utf8")}\n// one more line\n`);
		expect(
			agreementFindings({
				root: dir,
				plan: [patched],
				retired: [],
				tree: null,
			}),
		).toEqual([
			`${patched.path}: derivation does not reverse to the pinned upstream blob`,
		]);
	});

	test("a file admitted twice and a file with no admission row fail", () => {
		const dir = fixture("rows", [inherited]);
		expect(
			agreementFindings({
				root: dir,
				plan: [inherited, inherited],
				retired: [],
				tree: null,
			}),
		).toEqual([`${inherited.path}: admitted 2 times`]);
		const stray = `${INHERITED_DIR}/macos/Sources/Stray.swift`;
		mkdirSync(dirname(join(dir, stray)), { recursive: true });
		writeFileSync(join(dir, stray), "// no row\n");
		expect(
			agreementFindings({
				root: dir,
				plan: [inherited],
				retired: [],
				tree: null,
			}),
		).toEqual([`${stray}: file in the inherited folder with no admission row`]);
	});

	test("a host file that differs from the generated tree, or is absent there, fails", () => {
		const dir = fixture("tree-host", [inherited]);
		const tree = join(scratch, "tree-generated");
		const gen = join(tree, inherited.path);
		const opts = { root: dir, plan: [inherited], retired: [], tree };
		expect(agreementFindings(opts)).toEqual([
			`${inherited.path}: absent from the generated tree`,
		]);
		mkdirSync(dirname(gen), { recursive: true });
		writeFileSync(gen, readFileSync(join(dir, inherited.host as string)));
		expect(agreementFindings(opts)).toEqual([]);
		writeFileSync(gen, "// the pipeline generated other text\n");
		expect(agreementFindings(opts)).toEqual([
			`${inherited.path}: ${inherited.host} differs from the file the reference pipeline generated`,
		]);
	});

	test("a YEN-owned file at two paths fails", () => {
		const dir = fixture("two-paths", []);
		const extra = join(dir, INHERITED_DIR, overlay.path);
		mkdirSync(dirname(extra), { recursive: true });
		writeFileSync(extra, readFileSync(join(root, overlay.host as string)));
		expect(
			agreementFindings({
				root: dir,
				plan: [overlay],
				retired: [],
				tree: null,
			}),
		).toEqual([
			`${overlay.path}: YEN-owned file present at two paths (${INHERITED_DIR}/${overlay.path} and its overlay)`,
		]);
	});

	test("a retired file admitted fails", () => {
		const retired = loaded.retired[0] as string;
		const plan = [{ ...inherited, path: retired }];
		expect(
			agreementFindings({
				root: scratch,
				plan,
				retired: loaded.retired,
				tree: null,
			}),
		).toContain(`${retired}: retired file admitted`);
	});

	test("a retired file present in the host fails", () => {
		const retired = loaded.retired[0] as string;
		const dir = fixture("retired-present", []);
		const p = join(dir, INHERITED_DIR, retired);
		mkdirSync(dirname(p), { recursive: true });
		writeFileSync(p, "// retired\n");
		expect(
			agreementFindings({
				root: dir,
				plan: [],
				retired: [retired],
				tree: null,
			}),
		).toContain(`${retired}: retired file present in the host`);
	});

	test("an engine file that is missing, undeclared or unlisted fails", () => {
		const dir = join(scratch, "engine-files");
		mkdirSync(join(dir, "artifact"), { recursive: true });
		const data = Buffer.from("engine");
		writeFileSync(join(dir, "artifact/lib.a"), data);
		const file = {
			path: "lib.a",
			size: data.length,
			sha256: createHash("sha256").update(data).digest("hex"),
		};
		expect(
			engineFindings(dir, {
				artifact: "artifact",
				files: [file, { ...file, path: "other.a" }],
			}),
		).toEqual(["engine: missing file other.a"]);
		expect(engineFindings(dir, { artifact: "artifact", files: [] })).toEqual([
			"engine: the declaration lists no file",
		]);
		writeFileSync(join(dir, "artifact/extra.a"), data);
		expect(
			engineFindings(dir, { artifact: "artifact", files: [file] }),
		).toEqual(["engine: undeclared file extra.a"]);
	});

	test("a missing engine artifact and a wrong engine digest fail", () => {
		const dir = join(scratch, "engine");
		mkdirSync(join(dir, "artifact"), { recursive: true });
		const data = Buffer.from("engine");
		writeFileSync(join(dir, "artifact/lib.a"), data);
		const sha = createHash("sha256").update(data).digest("hex");
		const decl = {
			artifact: "artifact",
			files: [{ path: "lib.a", size: data.length, sha256: sha }],
		};
		expect(engineFindings(dir, decl)).toEqual([]);
		expect(engineFindings(dir, { ...decl, artifact: "absent" })).toEqual([
			"engine: artifact missing: absent",
		]);
		expect(
			engineFindings(dir, {
				...decl,
				files: [{ ...decl.files[0], sha256: "0".repeat(64) }],
			} as typeof decl),
		).toEqual(["engine: digest differs for lib.a"]);
	});

	test("a target with zero sources fails", () => {
		const want = new Map([["YEN", ["macos/Sources/App/main.swift"]]]);
		expect(
			targetFindings(
				want,
				new Map([["YEN", ["macos/Sources/App/main.swift"]]]),
				["YEN"],
			).findings,
		).toEqual([]);
		expect(
			targetFindings(want, new Map([["YEN", []]]), ["YEN"]).findings,
		).toEqual(["YEN: compiled zero sources with 1 admitted"]);
	});

	test("a target whose compiled list differs fails", () => {
		expect(
			targetFindings(
				new Map([["YEN", ["macos/Sources/App/main.swift"]]]),
				new Map([["YEN", ["macos/Sources/App/other.swift"]]]),
				["YEN"],
			).findings,
		).toEqual(["YEN: compiled list differs (missing 1, extra 1)"]);
	});

	test("an unexplained difference, an exception with no cause and a stale exception fail", () => {
		const known = { key: "name:a", cause: "known" };
		expect(exceptionFindings(["name:a"], [known])).toEqual([]);
		expect(exceptionFindings(["name:a", "name:b"], [known])).toEqual([
			"unexplained difference name:b",
		]);
		expect(exceptionFindings(["name:a"], [{ ...known, cause: "" }])).toEqual([
			"unexplained difference name:a",
		]);
		expect(exceptionFindings([], [known])).toEqual(["stale exception name:a"]);
	});

	test("a changed module name is a difference from the reference build", () => {
		const ref = JSON.parse(read(REFERENCE_FILE)) as Reference;
		const host = (
			JSON.parse(read(HOST_BUILD_FILE)) as { builds: FullBuild[] }
		).builds.find((b) => b.configuration === ref.configuration) as FullBuild;
		const base = comparisonKeys(host, ref);
		const renamed: FullBuild = structuredClone(host);
		(renamed.bundles["YEN.app"] as { module: string }).module = "YENRenamed";
		expect(
			comparisonKeys(renamed, ref).filter((k) => !base.includes(k)),
		).toEqual(["name:YEN.app:module:YENRenamed!=YEN"]);
	});
});

describe("app products", () => {
	test("the registered bundles under a work folder are read from the database dump", () => {
		const dump = [
			"path:                       /Applications/YEN.app (0x9a64)",
			"path:                       /work/a/dd/Build/Products/Debug/YEN.app (0x1f0c)",
			"path:                       /work/a/dd/Build/Products/Debug/YEN.app/Contents/Frameworks/Sparkle.framework/Versions/B/Updater.app (0x1f10)",
			"path:                       /work/a/dd/Build/Products/Debug/YEN.app (0x2a00)",
			"path:                       /work/a-other/YEN.app (0x1f14)",
			"path:                       /work/a/name (0x1) in it/YEN.app (0x1f18)",
			"name:                       /work/a/not-a-path-line.app",
		].join("\n");
		expect(registeredUnder(dump, "/work/a")).toEqual([
			"/work/a/dd/Build/Products/Debug/YEN.app",
			"/work/a/dd/Build/Products/Debug/YEN.app/Contents/Frameworks/Sparkle.framework/Versions/B/Updater.app",
			"/work/a/name (0x1) in it/YEN.app",
		]);
		expect(registeredUnder(dump, "/work/absent")).toEqual([]);
	});
});

describe("member-level order", () => {
	const file = (path: string, order: number, text: string) => ({
		path,
		targets: ["YEN"],
		order,
		text,
	});

	test("a reader of a later extension member moves to that step and never earlier", () => {
		const moved = memberOrder([
			file("a.swift", 1, "func f(x: Foo) { x.bar() }"),
			file("b.swift", 5, "extension Foo { func bar() {} }"),
			file("c.swift", 9, "func g(x: Foo) { x.bar() }"),
		]);
		expect(
			moved.map((m) => `${m.path} ${m.recorded_order}->${m.admitted_order}`),
		).toEqual(["a.swift 1->5"]);
	});

	test("a local of the same name is not a dependency", () => {
		expect(
			memberOrder([
				file("a.swift", 1, "func f() { let total = 1; print(total) }"),
				file("b.swift", 5, "let total = 2"),
			]),
		).toEqual([]);
	});

	test("a deviation that moves a file earlier is refused", () => {
		const plan = loaded.plan.map((f) => ({ ...f }));
		const f = plan.find((x) => x.order > 1) as HostFile;
		expect(() =>
			applyDeviations(
				plan,
				[
					{
						path: f.path,
						recorded_order: f.order,
						admitted_order: 1,
						cause: "x",
						source: "build",
					},
				],
				loaded.admission,
			),
		).toThrow("later existing step");
	});

	test("a deviation with no cause, a wrong recorded order or a second entry is refused", () => {
		const f = loaded.plan.find((x) => x.order > 1) as HostFile;
		const later = loaded.admission.find((a) => a.order > f.order) as {
			order: number;
		};
		const move = {
			path: f.path,
			recorded_order: f.order,
			admitted_order: later.order,
			cause: "reads a later member",
			source: "build",
		};
		const apply = (list: (typeof move)[]) => () =>
			applyDeviations(
				loaded.plan.map((x) => ({ ...x })),
				list,
				loaded.admission,
			);
		expect(apply([move])).not.toThrow();
		expect(apply([{ ...move, cause: "" }])).toThrow("and a cause");
		expect(apply([{ ...move, recorded_order: f.order - 1 }])).toThrow(
			`is recorded at order ${f.order}`,
		);
		expect(apply([move, move])).toThrow("is listed twice");
	});
});

describe("bundle admission controls", () => {
	const linked = loaded.plan.find(
		(f) => f.cls === "overlay" && f.link && !f.regular,
	) as HostFile;
	const regular = loaded.plan.find(
		(f) => f.cls === "step-copy" && f.regular,
	) as HostFile;
	const stepNoLink = loaded.plan.find(
		(f) => f.cls === "step-copy" && !f.link,
	) as HostFile;

	/** A fixture root with the composed entry and its authority. */
	function composed(name: string, f: HostFile, form: "link" | "copy"): string {
		const dir = fixture(name, [f]);
		const at = join(dir, f.link as string);
		mkdirSync(dirname(at), { recursive: true });
		if (form === "link")
			symlinkSync(linkTarget(f.link as string, f.host as string), at);
		else writeFileSync(at, readFileSync(join(root, f.host as string)));
		return dir;
	}
	const agree = (dir: string, f: HostFile) =>
		agreementFindings({ root: dir, plan: [f], retired: [], tree: null });

	test("the plan admits the bundle files with one authority each", () => {
		expect(loaded.plan.filter((f) => f.cls === "step-copy").length).toBe(7);
		expect(linked && regular && stepNoLink).toBeTruthy();
		expect(loaded.plan.filter((f) => f.link).length).toBe(8);
	});

	test("a composed link that is a copy, names another file or is missing fails", () => {
		expect(agree(composed("link-ok", linked, "link"), linked)).toEqual([]);
		expect(agree(composed("link-copy", linked, "copy"), linked)).toEqual([
			`${linked.path}: ${linked.link} is a copy, not a link to ${linked.host}`,
		]);
		const dir = composed("link-other", linked, "link");
		const at = join(dir, linked.link as string);
		unlinkSync(at);
		symlinkSync("elsewhere.json", at);
		expect(agree(dir, linked)[0]).toContain(
			`${linked.link} names elsewhere.json`,
		);
		unlinkSync(at);
		expect(agree(dir, linked)).toEqual([
			`${linked.path}: composed entry missing at ${linked.link}`,
		]);
	});

	test("an icon entry that is a link or differs from its authority fails", () => {
		expect(agree(composed("icon-ok", regular, "copy"), regular)).toEqual([]);
		expect(agree(composed("icon-link", regular, "link"), regular)).toEqual([
			`${regular.path}: ${regular.link} is a link, not a copy of ${regular.host}`,
		]);
		const dir = composed("icon-byte", regular, "copy");
		writeFileSync(join(dir, regular.link as string), "{}\n");
		expect(agree(dir, regular)).toEqual([
			`${regular.path}: ${regular.link} differs from ${regular.host}`,
		]);
	});

	test("a step copy whose tracked source is missing fails", () => {
		expect(agree(fixture("step-ok", [stepNoLink]), stepNoLink)).toEqual([]);
		expect(agree(join(scratch, "step-none"), stepNoLink)).toEqual([
			`${stepNoLink.path}: tracked source missing at ${stepNoLink.host}`,
		]);
	});

	test("a Resources phase that differs from the reference's fails", () => {
		const host = read("yen-app/YEN.xcodeproj/project.pbxproj");
		expect(resourcePhaseFindings(loaded.model, host)).toEqual([]);
		const model = structuredClone(loaded.model);
		model.bundle.resources = model.bundle.resources.filter(
			(r) => r.name !== "terminfo",
		);
		expect(resourcePhaseFindings(model, host)).toEqual([
			"rebuild/tracked/project-model.json: the YEN Resources phase differs from the reference (12 host, 13 reference entries)",
		]);
	});

	test("a resource or view entry outside its authority fails", () => {
		expect(bundleModelFindings(root, loaded)).toEqual([]);
		const model = structuredClone(loaded.model);
		const script = model.bundle.scripts[0] as (typeof model.bundle.scripts)[0];
		script.view.push(
			{ at: "x", from: "../outside" },
			{
				at: "yen-terminal/ghostty/macos/YEN.sdef",
				from: "public/stable/version.json",
			},
			{ at: "y", from: "yen-terminal/ghostty/macos/Sources" },
			{ at: "x", from: "no/such/file" },
		);
		script.edits.push("$(SRCROOT)/Info.plist");
		(model.bundle.resources[0] as { path: string }).path =
			"../yen-terminal/ghostty/zig-out/share/none";
		const out = bundleModelFindings(root, { ...loaded, model });
		const M = "rebuild/tracked/project-model.json";
		expect(out).toEqual([
			`${M}: resource bash-completion: yen-terminal/ghostty/zig-out/share/none is not in yen-app/engine-share.json`,
			`${M}: Bundle YEN resources view x: leaves the repository`,
			`${M}: Bundle YEN resources view x: ../outside is missing`,
			`${M}: Bundle YEN resources view yen-terminal/ghostty/macos/YEN.sdef: names public/stable/version.json, not the file the reference step copies there`,
			`${M}: Bundle YEN resources view y: yen-terminal/ghostty/macos/Sources reads the generated tree outside the engine artifact`,
			`${M}: Bundle YEN resources view x: listed twice`,
			`${M}: Bundle YEN resources view x: no/such/file is missing`,
			`${M}: Bundle YEN resources edits $(SRCROOT)/Info.plist, which is not a product of the target`,
		]);
	});

	test("a target with an admitted asset catalog expects the generated asset symbols", () => {
		const all = expectedSwift(loaded.plan, 67);
		expect(all.get("YEN")).toContain(ASSET_SYMBOLS);
		expect(all.get("DockTilePlugin")).toContain(ASSET_SYMBOLS);
		const catalog = Math.min(
			...loaded.plan
				.filter((f) => f.path.startsWith("macos/Assets.xcassets/"))
				.map((f) => f.order),
		);
		expect(expectedSwift(loaded.plan, catalog - 1).get("YEN")).not.toContain(
			ASSET_SYMBOLS,
		);
		expect(
			treePath(
				"/w/dd/Build/Intermediates.noindex/x/DerivedSources/GeneratedAssetSymbols.swift",
			),
		).toBe(ASSET_SYMBOLS);
	});
});
