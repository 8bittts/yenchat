// The tracked host's bundle (`_docs/16-rebuild.md` → Tracked host → Bundle):
// the committed comparison of the host and reference bundles is what
// 57-host-bundle.ts gives, every BND path has one host mechanism or a recorded
// difference, and each comparison rule and the bundle phase script fail on
// the mistake they exist to catch. Offline: no build, no network, and no
// bundle is read; the script control runs a stand-in driver.

import { afterAll, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
	copyFileSync,
	existsSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
	canonicalJson,
	canonicalJsonl,
	sha256,
} from "../scripts/lib/rebuild-data";
import { loadPlan } from "../scripts/rebuild/53-tracked-host";
import {
	DROP_FILE,
	dropStartProblem,
	withDropped,
} from "../scripts/rebuild/54-tracked-build";
import {
	type BndRow,
	bndFindings,
	catalogNormalized,
	compareBundles,
	DIFFERENCES_FILE,
	differenceFindings,
	evaluate,
	gateFindings,
	hostMechanism,
	LITERAL_SECTIONS,
	linkeditMasked,
	machoLiterals,
	machoStructure,
	type Outcome,
	RECORD_FILE,
	type Recorded,
	ROWS_FILE,
	SNAPSHOT_FILE,
	type SnapEntry,
	type Snapshot,
	type StructureDelta,
	structureDelta,
	structureFindings,
	structurePaths,
	themeFindings,
	toolchainWrittenOut,
	writtenOut,
} from "../scripts/rebuild/57-host-bundle";
import {
	addedThemes,
	engineThemes,
	RENAMED_THEME,
	THEMES_DIR,
} from "../scripts/rebuild/lib/bundled-themes";
import {
	DUTIES,
	HOST_TRANSFER,
	type HostTransfer,
	REQUIRED_KEYS,
} from "../scripts/rebuild/lib/duty-ledger";
import { buildLedger } from "../scripts/rebuild/lib/duty-model";
import { repoSource } from "../scripts/rebuild/lib/duty-source";

const root = join(import.meta.dir, "..");
const read = (p: string) => readFileSync(join(root, p), "utf8");
const scratch = mkdtempSync(join(tmpdir(), "yen-219-"));
afterAll(() => rmSync(scratch, { recursive: true, force: true }));

const recorded = (
	JSON.parse(read(DIFFERENCES_FILE)) as { differences: Recorded[] }
).differences;
const snap = JSON.parse(read(SNAPSHOT_FILE)) as Snapshot;
const themes = addedThemes(
	root,
	snap.reference.map((e) => e.path),
);
const bnd = read("rebuild/rows/bundle-paths.jsonl")
	.split("\n")
	.filter(Boolean)
	.map((l) => JSON.parse(l) as BndRow);

describe("committed host bundle comparison", () => {
	test("the rows and record are what 57 gives, with no finding", () => {
		const { rows, record, findings } = evaluate(root);
		expect(findings).toEqual([]);
		expect(canonicalJsonl(rows)).toBe(read(ROWS_FILE));
		expect(canonicalJson(record)).toBe(read(RECORD_FILE));
		expect(snap.host.length).toBe(484 + themes.length);
		expect(snap.reference.length).toBe(484);
		// One entry names every engine theme, and one each key the build
		// toolchain writes; every other entry names one difference.
		expect(record.differences).toBe(writtenOut(recorded, themes).length);
	});

	test("the snapshot names the commit each bundle was built at", () => {
		// A bundled source that changes later is not in the snapshot until
		// the host is built and recorded again; the commits say how old it is.
		expect(snap.built_at.host).toMatch(/^[0-9a-f]{7,40}$/);
		expect(snap.built_at.reference).toMatch(/^[0-9a-f]{7,40}$/);
		expect(JSON.parse(read(RECORD_FILE)).built_at).toEqual(snap.built_at);
	});

	test("a recorded difference for a Mach-O file names each string that differs", () => {
		// A recorded `content:` key alone accepts any later change of the
		// file, so a cause for an executable must name its difference, and the
		// snapshot must hold exactly that difference.
		const machos = new Set(
			snap.host.filter((e) => e.type === "macho").map((e) => e.path),
		);
		const forMacho = recorded.filter((r) =>
			machos.has(r.key.replace(/^content:/, "")),
		);
		for (const r of forMacho)
			expect(Object.keys(r.structure ?? {}).length).toBeGreaterThan(0);
		expect(forMacho.map((r) => r.key.replace(/^content:/, ""))).toEqual(
			structurePaths(snap.host, snap.reference),
		);
		expect(structureFindings(snap, recorded, recorded)).toEqual([]);
		// The record gives the size of each difference, and no library differs.
		const sizes = JSON.parse(read(RECORD_FILE)).structure_differences as Record<
			string,
			Record<string, { only_host: number; only_reference: number }>
		>;
		expect(Object.keys(sizes)).toEqual(
			Object.keys(snap.structure_deltas ?? {}),
		);
		for (const [path, delta] of Object.entries(snap.structure_deltas ?? {})) {
			expect(Object.keys(delta)).not.toContain("libraries");
			for (const [part, d] of Object.entries(delta))
				expect(sizes[path]?.[part]).toEqual({
					only_host: d.only_host.length,
					only_reference: d.only_reference.length,
				});
		}
	});

	test("the snapshot names the host inputs its host bundle was built from", () => {
		expect(snap.host_inputs?.sha256).toMatch(/^sha256:[0-9a-f]{64}$/);
		expect(snap.host_inputs?.files).toBeGreaterThan(1000);
		expect(JSON.parse(read(RECORD_FILE)).host_inputs).toBe(
			snap.host_inputs?.sha256,
		);
	});

	test("every BND path has exactly one host mechanism or a recorded difference", () => {
		const outcomes = new Map(
			compareBundles(snap.host, snap.reference).map((o) => [o.path, o]),
		);
		const keys = new Set(toolchainWrittenOut(recorded).map((r) => r.key));
		expect(bnd.length).toBe(484);
		for (const r of bnd) {
			expect(`${r.path} ${hostMechanism(r.producer) !== null}`).toBe(
				`${r.path} true`,
			);
			const o = outcomes.get(r.path) as Outcome;
			for (const k of o.keys) expect(keys.has(k)).toBe(true);
		}
		expect(outcomes.size).toBe(bnd.length + themes.length);
	});

	test("the release list of required resources passes on the host bundle and fails on a copy without one class", () => {
		const s = snap.required_resources;
		expect(s.host.status).toBe(0);
		expect(s.host.lines).toEqual([
			"Verified required resources: 37 paths in 8 classes.",
		]);
		expect(s.copy.status).toBe(1);
		expect(
			s.copy.lines.every(
				(l) => !l.includes("[") || l.includes(`[${s.removed_class}]`),
			),
		).toBe(true);
		expect(gateFindings(s)).toEqual([]);
	});

	test("fresh and incremental host builds both dropped the removed source", () => {
		const builds = (
			JSON.parse(read(DROP_FILE)) as {
				builds: {
					mode: string;
					compiled_in: string[];
					marker: string;
					compiled: Record<string, number>;
				}[];
			}
		).builds;
		expect(builds.map((b) => b.mode)).toEqual(["fresh", "incremental"]);
		for (const b of builds) {
			expect(b.compiled_in).toEqual([]);
			expect(b.marker).toBe("** BUILD SUCCEEDED **");
			expect(b.compiled.YEN).toBe(400);
		}
		const loaded = loadPlan(root);
		const path = "macos/Sources/App/AppDelegate+Settings.swift";
		expect(
			withDropped(loaded, path).plan.find((f) => f.path === path)?.order,
		).toBe(Number.MAX_SAFE_INTEGER);
		const inherited = loaded.plan.find((f) => f.cls === "inherited")
			?.path as string;
		expect(() => withDropped(loaded, inherited)).toThrow(
			"is not an overlay Swift source",
		);
	});
});

describe("incremental drop builds", () => {
	const path = "macos/Sources/App/AppDelegate+Settings.swift";

	test("a run without --clean needs an earlier build that compiled the file", () => {
		// Otherwise a first build in an empty folder would carry the
		// incremental label and prove nothing about a removed source.
		expect(
			dropStartProblem(new Map([["YEN", ["a.swift", path]]]), path),
		).toBeNull();
		expect(dropStartProblem(new Map([["YEN", ["a.swift"]]]), path)).toContain(
			`needs an earlier build in --work that compiled ${path}`,
		);
		expect(dropStartProblem(new Map(), path)).toContain("--clean");
	});

	test("54's main checks the start before the first build", () => {
		const source = read("scripts/rebuild/54-tracked-build.ts");
		const main = /\nfunction main\(\): void \{\n([\s\S]*?)\n\}\n/.exec(
			source,
		)?.[1] as string;
		const check = main.indexOf("requireDropStart(work, config, drop)");
		expect(check).toBeGreaterThan(-1);
		expect(check).toBeLessThan(main.indexOf("buildOne("));
		expect(source).toContain(
			'if (!drop || process.argv.includes("--clean")) return;',
		);
	});
});

describe("recorded differences", () => {
	test("a difference with no record, an empty cause, or a stale record fails", () => {
		const [first, ...rest] = recorded as [Recorded, ...Recorded[]];
		expect(evaluate(root, rest).findings).toEqual([
			`unrecorded difference ${first.key}`,
		]);
		expect(
			evaluate(root, [{ ...first, cause: " " }, ...rest]).findings,
		).toEqual([`recorded difference ${first.key} has no cause`]);
		expect(
			evaluate(root, [
				...recorded,
				{ key: "content:none", cause: "matches nothing" },
			]).findings,
		).toEqual(["stale recorded difference content:none"]);
	});

	test("the check fails when the cause for the executable stops naming its strings", () => {
		const named = recorded.filter((r) => r.structure).map((r) => r.key);
		expect(named).toContain("content:Contents/MacOS/yen");
		// Strip one Mach-O cause's strings at a time, so each finding names that file only.
		for (const key of named) {
			const bare = recorded.map(
				(r): Recorded => (r.key === key ? { key: r.key, cause: r.cause } : r),
			);
			const findings = evaluate(root, bare).findings;
			expect(findings.length).toBeGreaterThan(0);
			const escaped = key.replace(/[.*+?^${}()|[\]\\/]/g, "\\$&");
			for (const f of findings)
				expect(f).toMatch(
					new RegExp(
						`^recorded difference ${escaped}: the (imported|literals\\.\\S+) strings it names are not the snapshot's`,
					),
				);
		}
	});
});

describe("causes that name their source", () => {
	// Each cause below is a claim about the sources: the test reads the file
	// at HEAD and at the commit the reference bundle was built at, so a cause
	// that no longer holds fails here, not only in the 57 comparison.
	const atReference = (path: string) =>
		spawnSync("git", ["show", `${snap.built_at.reference}:${path}`], {
			cwd: root,
		}).stdout as Buffer;
	const digest = (bytes: Buffer | string) =>
		createHash("sha256").update(bytes).digest("hex");
	const CLI =
		/^The CLI source (yen-cli\/(\S+)) changed after the commit the reference bundle was built at; the host copies the current file /;

	const hostDigest = new Map(snap.host.map((e) => [e.path, e.sha256]));
	const referenceDigest = new Map(
		snap.reference.map((e) => [e.path, e.sha256]),
	);

	function cliCauseFinding(r: Recorded, source: string, rel: string): string[] {
		const path = `Contents/Resources/${rel}`;
		const now = digest(readFileSync(join(root, source)));
		const then = digest(atReference(source));
		return [
			r.key !== `content:${path}` && `names ${source}`,
			hostDigest.get(path) !== now &&
				"the host does not carry the current file",
			referenceDigest.get(path) !== then &&
				"the reference does not carry the file of its commit",
			now === then && "the source did not change",
		]
			.filter((f): f is string => typeof f === "string")
			.map((f) => `${r.key}: ${f}`);
	}

	function cliCauseFindings(list: Recorded[]): string[] {
		return list.flatMap((r) => {
			const m = CLI.exec(r.cause);
			return m ? cliCauseFinding(r, m[1] as string, m[2] as string) : [];
		});
	}

	test("a CLI-source cause holds: the host carries the current file, the reference its commit's, and they differ", () => {
		// Every recorded CLI file carries this cause, and only CLI files do.
		const cliKeys = recorded
			.filter((r) =>
				/^content:Contents\/Resources\/(commands|lib)\//.test(r.key),
			)
			.map((r) => r.key);
		expect(cliKeys.length).toBeGreaterThan(0);
		expect(recorded.filter((r) => CLI.test(r.cause)).map((r) => r.key)).toEqual(
			cliKeys,
		);
		expect(cliCauseFindings(recorded)).toEqual([]);
		// The removed entry would not hold: that file equals the reference's again.
		const back: Recorded = {
			key: "content:Contents/Resources/lib/ide/debug-targets.sh",
			cause:
				"The CLI source yen-cli/lib/ide/debug-targets.sh changed after the commit the reference bundle was built at; the host copies the current file (scripts/lib/bundle-resource-phases/02-cli-resources.sh).",
		};
		expect(cliCauseFindings([back])).toEqual([
			"content:Contents/Resources/lib/ide/debug-targets.sh: the source did not change",
		]);
	});

	test("each CLI file the snapshot shows with other bytes in the host than in the reference carries a CLI-source cause", () => {
		// The snapshot is 57's reading of both bundles; a CLI file whose bytes
		// differ there needs the cause above, and no other CLI file has one.
		const differing = snap.host
			.filter(
				(e) =>
					/^Contents\/Resources\/(commands|lib)\//.test(e.path) &&
					e.sha256 !== undefined &&
					referenceDigest.has(e.path) &&
					referenceDigest.get(e.path) !== e.sha256,
			)
			.map((e) => `content:${e.path}`)
			.sort();
		expect(differing).toContain(
			"content:Contents/Resources/commands/core/reload",
		);
		expect(
			recorded
				.filter((r) => CLI.test(r.cause))
				.map((r) => r.key)
				.sort(),
		).toEqual(differing);
	});

	test("the executable's preview strings come from WebPreviewCommands.swift, which lacked them at the reference commit", () => {
		const file =
			"yen-terminal/overlays/macos/Sources/Features/WebPreview/WebPreviewCommands.swift";
		const app = recorded.find((r) => r.key === "content:Contents/MacOS/yen");
		const names = ["sourceSurfaceID", "sourceWindowResolver"];
		expect(app?.cause).toContain(
			"Features/WebPreview/WebPreviewCommands.swift",
		);
		expect(app?.structure?.["literals.__swift5_reflstr"]?.only_host).toEqual(
			expect.arrayContaining(names),
		);
		expect(app?.structure?.["literals.__objc_methname"]?.only_host).toContain(
			"sourceWindowResolver",
		);
		const now = read(file);
		const then = atReference(file).toString("utf8");
		for (const name of names) {
			expect(app?.cause).toContain(name);
			expect(now).toContain(name);
			expect(then).not.toContain(name);
		}
	});

	test("the executable's runtime names come from the app-support-main-bundle patch as quoted strings", () => {
		const app = recorded.find((r) => r.key === "content:Contents/MacOS/yen");
		const names = ["NSBundle", "mainBundle", "bundleIdentifier"];
		const patch = read("scripts/lib/patches/app-support-main-bundle.new");
		const before = read("scripts/lib/patches/app-support-main-bundle.old");
		expect(app?.cause).toContain(
			"scripts/lib/patches/app-support-main-bundle.new",
		);
		expect(app?.structure?.["literals.__cstring"]?.only_host).toEqual(
			expect.arrayContaining(names),
		);
		for (const name of names) {
			expect(app?.cause).toContain(name);
			// The patch passes each name to the runtime as a string literal.
			expect(patch).toContain(`"${name}"`);
			expect(before).not.toContain(`"${name}"`);
		}
		// The overlay pipeline applies the patch to the engine tree.
		expect(read("scripts/lib/overlay-phases/07-patches.sh")).toContain(
			"apply_overlay_patch app-support-main-bundle",
		);
	});

	test("the zmx cause names the baseline's build input id and only strings the recipe writes", () => {
		const zmx = recorded.find(
			(r) => r.key === "content:Contents/Resources/bin/zmx",
		);
		const pin = /^build_input_id=(.+)$/m.exec(
			read("yen-terminal/.zmx-baseline"),
		)?.[1];
		const cstring = zmx?.structure?.["literals.__cstring"];
		expect(cstring?.only_host).toContain(pin as string);
		// Every other host string is a literal the recipe's Zig edits write,
		// in Zig's escaped form.
		const recipe = read("scripts/48-vendor-zmx.sh");
		const zig = (s: string) =>
			[...s]
				.map((c) => {
					const code = c.charCodeAt(0);
					if (c === "\\") return "\\\\";
					return code < 0x20 ? `\\x${code.toString(16).padStart(2, "0")}` : c;
				})
				.join("");
		for (const s of (cstring?.only_host ?? []).filter((s) => s !== pin))
			expect(`${zig(s)} ${recipe.includes(`writeAll("${zig(s)}")`)}`).toBe(
				`${zig(s)} true`,
			);
		expect(cstring?.only_reference).toHaveLength(1);
		expect(cstring?.only_reference?.[0]).toMatch(
			/^engine-[0-9a-f]{12}-[0-9a-f]{16}$/,
		);
		expect(cstring?.only_reference?.[0]).not.toBe(pin);
		expect(Object.keys(zmx?.structure ?? {})).toEqual(["literals.__cstring"]);
	});
});

describe("the engine themes that only the host bundles", () => {
	const every = recorded.filter((r) => r.every);
	const written = writtenOut(recorded, themes);
	const added = new Set(themes.map((t) => t.path));
	/** Every finding about the bundle's paths with another host list. */
	const judge = (host: SnapEntry[]) => {
		const outcomes = compareBundles(host, snap.reference);
		return [
			...differenceFindings(outcomes, written),
			...themeFindings(themes, host),
			...bndFindings(bnd, host, outcomes, added),
		];
	};
	const zenburn = `${THEMES_DIR}/Zenburn`;

	test("are the engine's 1,243 themes without the 17 that the reference holds", () => {
		expect(every).toHaveLength(1);
		expect(engineThemes(root)).toHaveLength(1243);
		expect(themes).toHaveLength(1226);
		expect(judge(snap.host)).toEqual([]);
	});

	test("need their recorded cause", () => {
		const without = recorded.filter((r) => !r.every);
		const findings = evaluate(root, without).findings;
		expect(findings).toHaveLength(themes.length);
		expect(findings).toContain(`unrecorded difference only-host:${zenburn}`);
	});

	test("are each there", () => {
		expect(judge(snap.host.filter((e) => e.path !== zenburn))).toEqual([
			`stale recorded difference only-host:${zenburn}`,
		]);
	});

	test("hold the engine's bytes", () => {
		expect(
			judge(
				snap.host.map((e) =>
					e.path === zenburn ? { ...e, sha256: "0".repeat(64) } : e,
				),
			),
		).toEqual([`${zenburn}: not the theme file the engine declares`]);
	});

	test("do not cover another file in their folder", () => {
		const path = `${THEMES_DIR}/Undeclared`;
		expect(
			judge([...snap.host, { path, type: "file", sha256: "0".repeat(64) }]),
		).toEqual([
			`unrecorded difference only-host:${path}`,
			`${path}: in a bundle but in no BND row`,
		]);
	});

	test("ship under the name the theme gate expects", () => {
		expect(read("scripts/lib/verify-bundled-themes.py")).toContain(
			`SHIPPED_AS = {"${RENAMED_THEME.engine}": "${RENAMED_THEME.shipped}"}`,
		);
		expect(added.has(`${THEMES_DIR}/${RENAMED_THEME.shipped}`)).toBe(true);
		expect(added.has(`${THEMES_DIR}/${RENAMED_THEME.engine}`)).toBe(false);
	});
});

describe("a cause for a Mach-O structure difference", () => {
	const digest = (s: string) => `sha256:${sha256(s)}`;
	const macho = (path: string, masked: string, structure?: string) =>
		({
			path,
			type: "macho",
			unsigned_sha256: masked,
			unsigned_masked_sha256: masked,
			structure_sha256: structure,
		}) as SnapEntry;
	const path = "Contents/MacOS/x";
	const key = `content:${path}`;
	const delta: StructureDelta = {
		"literals.__cstring": {
			only_host: [digest("/new/path"), digest("new text")].sort(),
			only_reference: [digest("old text")],
		},
	};
	const snapOf = (deltas: Snapshot["structure_deltas"]) => ({
		host: [macho(path, "1", "s"), macho("Contents/MacOS/same", "3", "u")],
		reference: [macho(path, "2", "t"), macho("Contents/MacOS/same", "4", "u")],
		structure_deltas: deltas,
	});
	const cause = (structure: Recorded["structure"]): Recorded[] => [
		{ key, cause: "a later source change", structure },
	];
	const named = {
		"literals.__cstring": {
			only_host: ["new text", "/new/path"],
			only_reference: ["old text"],
		},
	};

	test("structureDelta gives each part's strings that one side lacks, as digests", () => {
		const host = {
			exported: ["_a", "_b"],
			imported: ["_x"],
			libraries: ["/usr/lib/libSystem.B.dylib"],
			sections: ["__TEXT,__cstring"],
			literals: { __cstring: ["one", "two", "three"], __objc_methname: ["m:"] },
		};
		const reference = {
			...host,
			exported: ["_a"],
			literals: { __cstring: ["one", "four"], __objc_methname: ["m:"] },
		};
		const d = structureDelta(host, reference);
		expect(Object.keys(d).sort()).toEqual(["exported", "literals.__cstring"]);
		expect(d.exported).toEqual({
			only_host: [digest("_b")],
			only_reference: [],
		});
		expect(d["literals.__cstring"]).toEqual({
			only_host: [digest("three"), digest("two")].sort(),
			only_reference: [digest("four")],
		});
		// No string of the binary is written in clear text.
		expect(JSON.stringify(d)).not.toContain("three");
		expect(structureDelta(host, host)).toEqual({});
		expect(
			structureDelta(host, { ...host, libraries: ["/usr/lib/libz.1.dylib"] })
				.libraries,
		).toEqual({
			only_host: [digest("/usr/lib/libSystem.B.dylib")],
			only_reference: [digest("/usr/lib/libz.1.dylib")],
		});
	});

	test("only a file whose structures differ needs a named difference", () => {
		const s = snapOf({});
		expect(structurePaths(s.host, s.reference)).toEqual([path]);
	});

	test("a cause that names exactly the snapshot's strings passes, in any order", () => {
		expect(structureFindings(snapOf({ [path]: delta }), cause(named))).toEqual(
			[],
		);
		// A difference with no cause at all is differenceFindings' finding.
		expect(structureFindings(snapOf({ [path]: delta }), [])).toEqual([]);
	});

	test("a cause with no string, another string, a missing string or another part fails", () => {
		const fails = (structure: Recorded["structure"]) =>
			structureFindings(snapOf({ [path]: delta }), cause(structure));
		const finding = `recorded difference ${key}: the literals.__cstring strings it names are not the snapshot's (2 only in the host, 1 only in the reference)`;
		expect(fails(undefined)).toEqual([finding]);
		expect(
			fails({
				"literals.__cstring": {
					only_host: ["new text", "/other/path"],
					only_reference: ["old text"],
				},
			}),
		).toEqual([finding]);
		expect(
			fails({ "literals.__cstring": { only_host: ["new text", "/new/path"] } }),
		).toEqual([finding]);
		expect(
			fails({
				"literals.__cstring": {
					only_host: ["new text", "/new/path"],
					only_reference: ["old text", "more"],
				},
			}),
		).toEqual([finding]);
		expect(
			fails({ ...named, libraries: { only_host: ["/usr/lib/x"] } }),
		).toEqual([
			`recorded difference ${key}: the libraries strings it names are not the snapshot's (0 only in the host, 0 only in the reference)`,
		]);
	});

	test("a snapshot with no difference for the file, or with an empty one, fails", () => {
		expect(structureFindings(snapOf(undefined), cause(named))).toEqual([
			`${key}: the snapshot holds no structure difference; record it again with --snapshot`,
		]);
		expect(structureFindings(snapOf({ [path]: {} }), cause(named))).toEqual([
			`${key}: the structures differ only in order or count, which no cause can name`,
		]);
	});

	test("a named difference for a settled file, and a snapshot difference for one, fail", () => {
		const settled = "content:Contents/MacOS/same";
		expect(
			structureFindings(snapOf({ [path]: delta }), [
				...cause(named),
				{ key: settled, cause: "none", structure: named },
			]),
		).toEqual([
			`recorded difference ${settled} names a structure difference the snapshot does not hold`,
		]);
		expect(
			structureFindings(
				snapOf({ [path]: delta, "Contents/MacOS/same": delta }),
				cause(named),
			),
		).toEqual([
			`${settled}: the snapshot holds a structure difference for a file the comparison settles`,
		]);
	});

	test("a Mach-O file with no structure to compare cannot be recorded by its key alone", () => {
		const fat = "Contents/MacOS/fat";
		const s = {
			host: [macho(fat, "1")],
			reference: [macho(fat, "2")],
			structure_deltas: {},
		};
		expect(compareBundles(s.host, s.reference)[0]?.keys).toEqual([
			`content:${fat}`,
		]);
		expect(
			structureFindings(s, [{ key: `content:${fat}`, cause: "it differs" }]),
		).toEqual([
			`recorded difference content:${fat} stands for a Mach-O file with no structure to compare; a cause must name what differs`,
		]);
	});
});

const file = (path: string, extra: Partial<SnapEntry>): SnapEntry => ({
	path,
	type: "file",
	sha256: "a",
	...extra,
});
const outcome = (h: SnapEntry, r: SnapEntry) =>
	compareBundles([h], [r])[0] as Outcome;

describe("comparison rules", () => {
	test("presence: a path in one bundle only is a difference", () => {
		const a = file("Contents/a", {});
		expect(compareBundles([a], []).flatMap((o) => o.keys)).toEqual([
			"only-host:Contents/a",
		]);
		expect(compareBundles([], [a]).flatMap((o) => o.keys)).toEqual([
			"only-reference:Contents/a",
		]);
		expect(outcome(a, { ...a, type: "dir" }).keys).toEqual(["type:Contents/a"]);
	});

	test("signature: only the presence of CodeResources counts", () => {
		const s: SnapEntry = {
			path: "Contents/_CodeSignature/CodeResources",
			type: "signature",
		};
		expect(outcome(s, s)).toMatchObject({ result: "rule", rule: "signature" });
		expect(compareBundles([s], []).flatMap((o) => o.keys)).toEqual([
			"only-host:Contents/_CodeSignature/CodeResources",
		]);
	});

	test("macho-signature: equal once the signature is removed and __LINKEDIT vmsize is masked", () => {
		const m = (masked: string): SnapEntry => ({
			path: "Contents/MacOS/x",
			type: "macho",
			unsigned_sha256: masked,
			unsigned_masked_sha256: masked,
		});
		expect(outcome(m("1"), { ...m("1"), unsigned_sha256: "2" })).toMatchObject({
			result: "rule",
			rule: "macho-signature",
		});
		expect(outcome(m("1"), m("2")).keys).toEqual(["content:Contents/MacOS/x"]);
	});

	test("macho-structure: a relinked file is equal by structure, and a changed structure is a difference", () => {
		const m = (masked: string, structure: string | undefined) =>
			({
				path: "Contents/MacOS/x",
				type: "macho",
				unsigned_sha256: masked,
				unsigned_masked_sha256: masked,
				structure_sha256: structure,
			}) as SnapEntry;
		expect(outcome(m("1", "s"), m("2", "s"))).toMatchObject({
			result: "rule",
			rule: "macho-structure",
		});
		expect(outcome(m("1", "s"), m("2", "t")).keys).toEqual([
			"content:Contents/MacOS/x",
		]);
		expect(outcome(m("1", undefined), m("2", undefined)).keys).toEqual([
			"content:Contents/MacOS/x",
		]);
	});

	/** A thin Mach-O file with one __TEXT segment that holds the given sections in order. */
	const thin = (sections: [string, string][]): Buffer => {
		const head = Buffer.alloc(32 + 72 + 80 * sections.length);
		head.writeUInt32LE(0xfeedfacf, 0);
		head.writeUInt32LE(1, 16);
		head.writeUInt32LE(0x19, 32);
		head.writeUInt32LE(72 + 80 * sections.length, 36);
		head.write("__TEXT\0", 40, "latin1");
		head.writeUInt32LE(sections.length, 96);
		const bodies: Buffer[] = [];
		let at = head.length;
		sections.forEach(([name, text], i) => {
			const body = Buffer.from(text, "latin1");
			const entry = 104 + 80 * i;
			head.write(`${name}\0`, entry, "latin1");
			head.write("__TEXT\0", entry + 16, "latin1");
			head.writeBigUInt64LE(BigInt(body.length), entry + 40);
			head.writeUInt32LE(at, entry + 48);
			bodies.push(body);
			at += body.length;
		});
		return Buffer.concat([head, ...bodies]);
	};

	test("machoLiterals reads each literal section as a sorted set of strings", () => {
		const a = thin([
			["__text", "\x01\x02"],
			["__cstring", "beta\0alpha\0\0\0"],
			["__swift5_reflstr", "width\0height\0"],
		]);
		expect(machoLiterals(a)).toEqual({
			sections: [
				"__TEXT,__cstring",
				"__TEXT,__swift5_reflstr",
				"__TEXT,__text",
			],
			literals: {
				__cstring: ["alpha", "beta"],
				__swift5_reflstr: ["height", "width"],
			},
		});
		// Another link order and other padding and code bytes: the same structure.
		const relinked = thin([
			["__swift5_reflstr", "height\0width\0\0"],
			["__text", "\x03\x04\x05"],
			["__cstring", "alpha\0beta\0"],
		]);
		expect(machoLiterals(relinked)).toEqual(machoLiterals(a));
		// One changed string in any literal section is another structure.
		for (const name of LITERAL_SECTIONS) {
			const one = machoLiterals(thin([[name, "same\0"]]));
			const other = machoLiterals(thin([[name, "changed\0"]]));
			expect(one?.literals[name]).toEqual(["same"]);
			expect(other).not.toEqual(one);
		}
		// A section that is not a literal section counts by name only.
		expect(machoLiterals(thin([["__text", "a\0"]]))).toEqual(
			machoLiterals(thin([["__text", "b\0"]])),
		);
		expect(machoLiterals(thin([["__text", "a\0"]]))).not.toEqual(
			machoLiterals(thin([["__stubs", "a\0"]])),
		);
		// A universal file and a file that is not Mach-O have no structure.
		const fat = Buffer.alloc(64);
		fat.writeUInt32BE(0xcafebabe, 0);
		expect(machoLiterals(fat)).toBeNull();
		expect(machoLiterals(Buffer.from("#!/bin/sh\n"))).toBeNull();
	});

	test("machoStructure joins the literals with the symbol names and libraries", () => {
		const path = join(scratch, "thin");
		writeFileSync(path, thin([["__cstring", "alpha\0"]]));
		const tool =
			(over: Record<string, string[]> = {}) =>
			(name: string, args: string[]): string[] => {
				const key = `${name} ${args[0]}`;
				expect(args[1]).toBe(path);
				return (
					over[key] ??
					{
						"nm -gjU": ["_b", "_a"],
						"nm -ju": ["_z", "_y"],
						"otool -L": [
							`${path}:`,
							"\t/usr/lib/libz.dylib (compatibility version 1.0.0, current version 1.2.12)",
							"\t/usr/lib/libSystem.B.dylib (compatibility version 1.0.0, current version 1356.0.0)",
						],
					}[key] ??
					[]
				);
			};
		const base = machoStructure(path, tool());
		expect(base).toEqual({
			sections: ["__TEXT,__cstring"],
			literals: { __cstring: ["alpha"] },
			exported: ["_a", "_b"],
			imported: ["_y", "_z"],
			libraries: ["/usr/lib/libSystem.B.dylib", "/usr/lib/libz.dylib"],
		});
		// A library's version is not compared; a changed name of any kind is.
		expect(
			machoStructure(
				path,
				tool({
					"otool -L": [
						`${path}:`,
						"\t/usr/lib/libz.dylib (compatibility version 1.0.0, current version 9.9.9)",
						"\t/usr/lib/libSystem.B.dylib (compatibility version 1.0.0, current version 1.0.0)",
					],
				}),
			),
		).toEqual(base);
		for (const [key, lines] of [
			["nm -gjU", ["_a", "_c"]],
			["nm -ju", ["_y"]],
			[
				"otool -L",
				[
					`${path}:`,
					"\t/usr/lib/libz.dylib (compatibility version 1.0.0, current version 1.2.12)",
				],
			],
		] as [string, string[]][])
			expect(machoStructure(path, tool({ [key]: lines }))).not.toEqual(base);
		const fat = join(scratch, "fat");
		const head = Buffer.alloc(64);
		head.writeUInt32BE(0xcafebabe, 0);
		writeFileSync(fat, head);
		expect(machoStructure(fat, tool())).toBeNull();
	});

	test("linkeditMasked zeroes only the __LINKEDIT vmsize of each slice", () => {
		const slice = (linkedit: number, text: number): Buffer => {
			const b = Buffer.alloc(32 + 72 * 2);
			b.writeUInt32LE(0xfeedfacf, 0);
			b.writeUInt32LE(2, 16);
			const seg = (at: number, name: string, vmsize: number) => {
				b.writeUInt32LE(0x19, at);
				b.writeUInt32LE(72, at + 4);
				b.write(`${name}\0`, at + 8, "latin1");
				b.writeBigUInt64LE(BigInt(vmsize), at + 32);
			};
			seg(32, "__TEXT", text);
			seg(104, "__LINKEDIT", linkedit);
			return b;
		};
		const fat = (s: Buffer): Buffer => {
			const head = Buffer.alloc(64);
			head.writeUInt32BE(0xcafebabe, 0);
			head.writeUInt32BE(1, 4);
			head.writeUInt32BE(64, 16);
			return Buffer.concat([head, s]);
		};
		expect(linkeditMasked(slice(0x40000, 1))).toEqual(
			linkeditMasked(slice(0x44000, 1)),
		);
		expect(linkeditMasked(slice(0x40000, 1))).not.toEqual(
			linkeditMasked(slice(0x40000, 2)),
		);
		expect(linkeditMasked(fat(slice(0x40000, 1)))).toEqual(
			linkeditMasked(fat(slice(0x44000, 1))),
		);
		expect(slice(0x40000, 1)).not.toEqual(slice(0x44000, 1));
	});

	test("asset-catalog-time: the build time and icon-export renditions do not count, other content does", () => {
		const info = (
			time: number,
			name: string,
			digest: string,
			other: string,
		) => [
			{ Timestamp: time, AssetStorageVersion: "x" },
			{ RenditionName: name, SHA1Digest: digest, PixelWidth: 16 },
			{ RenditionName: "Accent.png", SHA1Digest: other },
		];
		const exportA =
			"YEN16x16_NSAppearanceNameSystem_E47E49B0-7878-417A-9E38-F1A5C1A61344-60978-000008647E313C16.png";
		const exportB =
			"YEN16x16_NSAppearanceNameSystem_30DEC0B8-52CB-459A-993A-D0D886A689E4-84375-00000772103D12A3.png";
		const norm = (x: unknown[]) => canonicalJson(catalogNormalized(x));
		expect(norm(info(1, exportA, "a", "k"))).toBe(
			norm(info(2, exportB, "b", "k")),
		);
		expect(norm(info(1, exportA, "a", "k"))).not.toBe(
			norm(info(1, exportA, "a", "j")),
		);
		expect(norm(info(1, "Plain.png", "a", "k"))).not.toBe(
			norm(info(1, "Plain.png", "b", "k")),
		);
		const car = (c: string) =>
			file("Contents/Resources/Assets.car", { sha256: c, catalog_sha256: "n" });
		expect(outcome(car("1"), car("2"))).toMatchObject({
			rule: "asset-catalog-time",
		});
		expect(outcome(car("1"), { ...car("2"), catalog_sha256: "m" }).result).toBe(
			"difference",
		);
	});

	test("app-intents-order: equal JSON up to order only for App Intents metadata", () => {
		const p = "Contents/Resources/Metadata.appintents/extract.actionsdata";
		expect(
			outcome(
				file(p, { order_free_sha256: "o" }),
				file(p, { sha256: "b", order_free_sha256: "o" }),
			),
		).toMatchObject({ rule: "app-intents-order" });
		expect(
			outcome(
				file(p, { order_free_sha256: "o" }),
				file(p, { sha256: "b", order_free_sha256: "p" }),
			).result,
		).toBe("difference");
		expect(
			outcome(
				file("Contents/x.json", {}),
				file("Contents/x.json", { sha256: "b" }),
			).keys,
		).toEqual(["content:Contents/x.json"]);
		// The rule reads the path, not only the recorded digest: another JSON
		// file with the same elements in another order is a difference.
		expect(
			outcome(
				file("Contents/x.json", { order_free_sha256: "o" }),
				file("Contents/x.json", { sha256: "b", order_free_sha256: "o" }),
			).keys,
		).toEqual(["content:Contents/x.json"]);
	});

	test("a property list differs per top-level key", () => {
		const pl = (v: string): SnapEntry => ({
			path: "Contents/Info.plist",
			type: "plist",
			plist_keys: { A: "1", B: v },
		});
		expect(outcome(pl("2"), pl("2")).result).toBe("equal");
		expect(outcome(pl("2"), pl("3")).keys).toEqual([
			"plist:Contents/Info.plist#B",
		]);
	});

	test("differenceFindings reports each kind of mistake", () => {
		const o: Outcome[] = [
			{ path: "p", result: "difference", rule: null, keys: ["content:p"] },
		];
		expect(differenceFindings(o, [{ key: "content:p", cause: "why" }])).toEqual(
			[],
		);
		expect(differenceFindings(o, [])).toEqual([
			"unrecorded difference content:p",
		]);
	});
});

describe("BND join", () => {
	const row = (over: Partial<BndRow>): BndRow => ({
		id: "BND-1",
		path: "Contents/a",
		producer: "xcode:YEN:CpResource",
		type: "file",
		sha256: "a",
		...over,
	});
	const a = file("Contents/a", {});
	const eq: Outcome[] = [
		{ path: "Contents/a", result: "equal", rule: null, keys: [] },
	];

	test("a matching row passes and each mismatch fails", () => {
		expect(bndFindings([row({})], [a], eq)).toEqual([]);
		expect(bndFindings([row({ producer: "make:other" })], [a], eq)).toEqual([
			"BND-1: producer make:other has no host mechanism",
		]);
		expect(bndFindings([row({ type: "dir" })], [a], eq)).toEqual([
			"BND-1: Contents/a is file, BND says dir",
		]);
		expect(bndFindings([row({ sha256: "b" })], [a], eq)).toEqual([
			"BND-1: Contents/a differs from its BND digest",
		]);
		expect(bndFindings([row({})], [], eq)).toEqual([
			"BND-1: Contents/a missing from the host bundle",
		]);
		expect(bndFindings([], [a], eq)).toEqual([
			"Contents/a: in a bundle but in no BND row",
		]);
	});

	test("every committed producer maps to one mechanism and an unknown one to none", () => {
		for (const p of new Set(bnd.map((r) => r.producer)))
			expect(hostMechanism(p)).not.toBeNull();
		expect(hostMechanism("bundle-phase:elsewhere/x.sh")).toBeNull();
	});
});

describe("required-resource gate receipts", () => {
	const ok = snap.required_resources;
	test("a host failure, a passing copy, or a copy failing on another class fails", () => {
		expect(
			gateFindings({ ...ok, host: { status: 1, lines: ["ERROR: x"] } })[0],
		).toContain("the host bundle did not pass");
		expect(gateFindings({ ...ok, copy: ok.host })).toEqual([
			`required resources: the copy without ${ok.removed_class} did not fail on it`,
		]);
		expect(
			gateFindings({
				...ok,
				copy: { status: 1, lines: ["ERROR: [icons] missing file: x"] },
			}),
		).toEqual([
			`required resources: the copy without ${ok.removed_class} did not fail on it`,
		]);
	});
});

describe("bundle phase script", () => {
	const script = join(root, "scripts/rebuild/lib/tracked-bundle.sh");

	/** A stand-in repository whose driver records what it saw. */
	function repo(name: string): string {
		const dir = join(scratch, name);
		for (const d of [
			"yen-app",
			"scripts/rebuild/lib",
			"yen-terminal/customizations",
			"data",
			"products/YEN.app",
		])
			mkdirSync(join(dir, d), { recursive: true });
		copyFileSync(script, join(dir, "scripts/rebuild/lib/tracked-bundle.sh"));
		writeFileSync(join(dir, "data/a.txt"), "a\n");
		writeFileSync(
			join(dir, "yen-terminal/customizations/bundle-yen-resources.sh"),
			'set -e\nprintf "%s|%s|%s\\n" "${SRCROOT:-cleared}" "$(cat "$(dirname "$0")/../../data/a.txt")" "$PATH" > "$1/driver-ran"\n',
		);
		return dir;
	}

	function run(
		dir: string,
		args: string[],
		inputs: string[],
		path = "/usr/bin:/bin",
	) {
		const env: NodeJS.ProcessEnv = {
			NODE_ENV: "test",
			PATH: path,
			SRCROOT: join(dir, "yen-app"),
			DERIVED_FILE_DIR: join(dir, "derived"),
			TARGET_BUILD_DIR: join(dir, "products"),
			WRAPPER_NAME: "YEN.app",
			DEVELOPER_DIR: "/Applications/Xcode.app/Contents/Developer",
			SCRIPT_INPUT_FILE_COUNT: String(inputs.length),
		};
		inputs.forEach((p, i) => {
			env[`SCRIPT_INPUT_FILE_${i}`] = p.startsWith("$T/")
				? join(dir, "products", p.slice(3))
				: join(dir, p);
		});
		return spawnSync(
			"/bin/bash",
			[join(dir, "scripts/rebuild/lib/tracked-bundle.sh"), ...args],
			{
				encoding: "utf8",
				env,
			},
		);
	}
	const declared = [
		"scripts/rebuild/lib/tracked-bundle.sh",
		"yen-terminal/customizations",
		"data/a.txt",
		"$T/YEN.app/Contents/Info.plist",
	];
	const view = [
		"yen-terminal/customizations=yen-terminal/customizations",
		"data/a.txt=data/a.txt",
	];

	test("the driver runs through the view with a cleared environment and leaves a receipt", () => {
		const dir = repo("ok");
		const xcode = "/Applications/Xcode.app/Contents/Developer/usr/bin";
		const r = run(dir, view, declared, `${xcode}:/usr/bin:/bin`);
		expect(r.stderr).toBe("");
		expect(r.status).toBe(0);
		expect(r.stdout).toContain(
			"RAN|tracked-bundle|view=3 inputs=3 app=YEN.app",
		);
		expect(readFileSync(join(dir, "products/YEN.app/driver-ran"), "utf8")).toBe(
			"cleared|a|/usr/bin:/bin\n",
		);
		expect(existsSync(join(dir, "derived/tracked-bundle.receipt"))).toBe(true);
	});

	test("an undeclared entry, an unviewed input, a nested entry or a PATH without /usr/bin fails", () => {
		let n = 0;
		const fails = (
			args: string[],
			inputs: string[],
			text: string,
			path?: string,
		) => {
			n += 1;
			const r = run(repo(`fail-${n}`), args, inputs, path);
			expect(r.status).toBe(1);
			expect(r.stderr).toContain(text);
		};
		fails(
			view,
			declared.filter((p) => p !== "data/a.txt"),
			"view entry data/a.txt is not a declared input",
		);
		fails(
			view.slice(0, 1),
			declared,
			"declared input data/a.txt is not in the view",
		);
		fails(
			[...view, "yen-terminal/customizations/x=data/a.txt"],
			declared,
			"view entry yen-terminal/customizations/x lies under another entry's link",
		);
		fails(view, declared, "the phase PATH holds no /usr/bin", "/bin");
		fails(["../x=data/a.txt"], declared, "view entry leaves the repository");
	});
});

describe("build-responsibility transfer", () => {
	test("every BRS row records what the host does and its check", () => {
		const rows = read("rebuild/rows/build-duties.jsonl")
			.split("\n")
			.filter(Boolean)
			.map((l) => JSON.parse(l) as { id: string; host?: HostTransfer });
		expect(rows.length).toBe(31);
		for (const r of rows) {
			expect(
				`${r.id} ${["host", "release-only"].includes(r.host?.status ?? "")}`,
			).toBe(`${r.id} true`);
			expect((r.host?.does ?? "").length).toBeGreaterThan(0);
			expect((r.host?.check ?? "").length).toBeGreaterThan(0);
		}
		expect(
			rows
				.filter((r) => r.host?.status === "release-only")
				.map((r) => r.id)
				.sort(),
		).toEqual([
			"BRS-arch-gate",
			"BRS-dmg",
			"BRS-fingerprint-gate",
			"BRS-notarization",
			"BRS-sparkle-update-feed",
		]);
	});

	test("a responsibility with no transfer, or a transfer for no responsibility, fails", () => {
		const src = repoSource(root);
		expect(
			buildLedger(DUTIES, REQUIRED_KEYS, src, HOST_TRANSFER).fatal,
		).toEqual([]);
		const { notices: _dropped, ...rest } = HOST_TRANSFER;
		expect(buildLedger(DUTIES, REQUIRED_KEYS, src, rest).fatal).toContain(
			"notices|host|no tracked-host transfer recorded",
		);
		const extra = { ...HOST_TRANSFER, none: HOST_TRANSFER.dmg as HostTransfer };
		expect(buildLedger(DUTIES, REQUIRED_KEYS, src, extra).fatal).toContain(
			"none|host|transfer names no responsibility",
		);
	});
});
