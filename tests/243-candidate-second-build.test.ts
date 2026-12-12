import { afterAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { spawnSync } from "node:child_process";
import {
	cpSync,
	existsSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { canonicalJson, sha256 } from "../scripts/lib/rebuild-data";
import type { SnapEntry, Snapshot } from "../scripts/rebuild/57-host-bundle";
import { packBundle, packRecord } from "../scripts/rebuild/86-candidate-root";
import { laterReceiptFindings } from "../scripts/rebuild/88-candidate-maps";
import {
	type AdmittedBuild,
	admittedBuilds,
	buildFiles,
	type CandidateBuild,
	type LaterBuild,
	packFile,
	readFirstBuild,
	readLaterBuilds,
	type SealRecord,
	sameBuildFindings,
	sealedFiles,
	sealOf,
	sealsOf,
} from "../scripts/rebuild/lib/candidate-builds";
import { SNAPSHOT_FILE } from "../scripts/rebuild/lib/candidate-parity";
import {
	evaluateParity,
	laterJudgment,
} from "../scripts/rebuild/lib/candidate-parity-check";
import {
	candidateFindings,
	type GuestRecord,
} from "../scripts/rebuild/lib/candidate-parity-guest";
import {
	type BundleEntry,
	bundleManifest,
} from "../scripts/rebuild/lib/candidate-root-build";
import { builtFromTar, FIX_LITERALS } from "../scripts/rebuild/lib/guest-built";
import { recordFindings as cliFindings } from "../scripts/rebuild/lib/guest-cli-check";
import {
	type CandidatePin,
	pinsOfBuild,
	recordFindings as survivalFindings,
} from "../scripts/rebuild/lib/guest-survival-check";
import { hostInputs } from "../scripts/rebuild/lib/host-inputs";
import {
	ENGINE_FILE,
	type EngineDecl,
} from "../scripts/rebuild/lib/tracked-host";
import { PAIR_ROOT, pairPins, pinOf } from "./fixtures/candidate-pair";

// A second build of the candidate commit (`_docs/16-rebuild.md` → Clean-root
// builds and maps → Candidate root → Second build): it is the candidate only
// when its receipt and every differing file are proven equal to the first
// build's, and a guest record or an archive counts only when all its digests
// belong to one admitted build. Each rule is broken one fact at a time on a
// copy of the pair of builds in `tests/fixtures/candidate-pair`.

// builtFromTar reads the whole LaunchServices database, which takes seconds.
setDefaultTimeout(30_000);

const ROOT = join(import.meta.dir, "..");
const temp = mkdtempSync(join(tmpdir(), "yen-243-"));
afterAll(() => rmSync(temp, { recursive: true, force: true }));

const FIRST_TAR =
	"740c8426f01897e496bcb89bd64513df965445315f4e2e634c46c10be4b07147";
const SECOND_TAR =
	"d54fe25808c571ef682e15bb571f64a3460272d3889ed59cdce8abfbca9eb63e";
const EXE = "Contents/MacOS/yen";
const CAR = "Contents/Resources/Assets.car";
const INTENTS = "Contents/Resources/Metadata.appintents/extract.actionsdata";
const SEAL = "Contents/_CodeSignature/CodeResources";
const PLIST = "Contents/Info.plist";
const D = (n: number) => n.toString(16).padStart(64, "0");

/** Remove a field, as a record that never held it. */
const drop = (value: object, key: string) => Reflect.deleteProperty(value, key);
const clone = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T;
const FIRST = readFirstBuild(PAIR_ROOT);
const SECOND = readLaterBuilds(PAIR_ROOT)[0] as LaterBuild;
/** The host inputs both builds of the pair were made from. */
const PAIR_INPUTS = FIRST.receipt.host_inputs;

interface Pair {
	first: CandidateBuild;
	again: LaterBuild;
}

/** The committed pair with one edit, judged by the equality rule. */
function judge(edit?: (p: Pair) => void): string[] {
	const pair: Pair = { first: clone(FIRST), again: clone(SECOND) };
	edit?.(pair);
	return sameBuildFindings(pair.first, pair.again);
}

function manifestEntry(b: CandidateBuild, path: string): BundleEntry {
	const found = b.receipt.bundle_manifest.find((e) => e.path === path);
	if (!found) throw new Error(`no ${path}`);
	return found;
}

function snapEntry(b: CandidateBuild, path: string): SnapEntry {
	const found = b.bundle.entries.find((e) => e.path === path);
	if (!found) throw new Error(`no ${path}`);
	return found;
}

function seal(b: LaterBuild): SealRecord {
	const found = b.seals[SEAL];
	if (!found) throw new Error("no seal");
	return found;
}

describe("the second build of the pair is the candidate", () => {
	test("the rule has no finding, over the four files that differ", () => {
		expect(judge()).toEqual([]);
		const differing = FIRST.receipt.bundle_manifest
			.filter((e) => e.sha256 !== manifestEntry(SECOND, e.path).sha256)
			.map((e) => e.path)
			.sort();
		expect(differing).toEqual([EXE, CAR, INTENTS, SEAL].sort());
	});

	test("both builds are admitted, each with its own digests", () => {
		const builds = admittedBuilds(PAIR_ROOT);
		expect(builds.map((b) => b.tar_sha256)).toEqual([FIRST_TAR, SECOND_TAR]);
		expect(new Set(builds.map((b) => b.manifest_sha256)).size).toBe(2);
		expect(new Set(builds.map((b) => b.executable_sha256)).size).toBe(2);
		expect(new Set(builds.map((b) => b.commit)).size).toBe(1);
	});
});

describe("the two receipts name one commit, one set of inputs and one toolchain", () => {
	const cases: [string, (p: Pair) => void, string][] = [
		[
			"another commit",
			(p) => (p.again.receipt.commit = "0".repeat(40)),
			"the receipts do not name one commit",
		],
		[
			"another host inputs digest",
			(p) => (p.again.receipt.host_inputs.sha256 = `sha256:${D(1)}`),
			"the receipts do not name one set of host inputs",
		],
		[
			"another host inputs count",
			(p) => (p.again.receipt.host_inputs.files += 1),
			"the receipts do not name one set of host inputs",
		],
		[
			"other declared inputs",
			(p) => (p.again.receipt.declared_inputs_sha256 = D(1)),
			"the receipts do not name one set of declared inputs",
		],
		[
			"another Xcode build",
			(p) => (p.again.receipt.toolchain.xcode_build = "27B53"),
			"the receipts do not name one toolchain",
		],
		[
			"a toolchain with one tool less",
			(p) => drop(p.again.receipt.toolchain, "zig"),
			"the receipts do not name one toolchain",
		],
	];
	for (const [name, edit, finding] of cases)
		test(name, () => expect(judge(edit)).toEqual([finding]));

	test("a field both receipts lack is not equal", () => {
		const without = (key: string) => (p: Pair) => {
			for (const b of [p.first, p.again]) drop(b.receipt, key);
		};
		expect(judge(without("commit"))).toEqual([
			"the receipts do not name one commit",
		]);
		expect(judge(without("host_inputs"))).toEqual([
			"the receipts do not name one set of host inputs",
		]);
		expect(judge(without("declared_inputs_sha256"))).toEqual([
			"the receipts do not name one set of declared inputs",
		]);
		expect(judge(without("toolchain"))).toEqual([
			"the receipts do not name one toolchain",
		]);
		expect(
			judge((p) => {
				p.first.receipt.toolchain = {};
				p.again.receipt.toolchain = {};
			}),
		).toEqual(["the receipts do not name one toolchain"]);
	});
});

describe("the two bundles hold one path set", () => {
	const LINK = FIRST.receipt.bundle_manifest.find((e) => e.type === "link")
		?.path as string;
	const DIR = "Contents/Resources";

	test("a path only one build holds", () => {
		const extra: BundleEntry = { path: "Contents/new", type: "dir" };
		expect(judge((p) => p.again.receipt.bundle_manifest.push(extra))).toEqual([
			"Contents/new: only in the later build",
		]);
		expect(judge((p) => p.first.receipt.bundle_manifest.push(extra))).toEqual([
			"Contents/new: only in the first build",
		]);
	});

	test("a path listed twice, in either build", () => {
		for (const side of ["first", "again"] as const)
			expect(
				judge((p) => {
					const list = p[side].receipt.bundle_manifest;
					list.push(clone(manifestEntry(p[side], PLIST)));
				}),
			).toEqual([`${PLIST}: listed twice in one manifest`]);
	});

	test("another type", () => {
		expect(
			judge((p) => {
				manifestEntry(p.again, DIR).type = "link";
			}),
		).toEqual([`${DIR}: another type`]);
	});

	test("another link target, and a link with no target in either build", () => {
		expect(
			judge((p) => {
				manifestEntry(p.again, LINK).target = "elsewhere";
			}),
		).toEqual([`${LINK}: another link target`]);
		expect(
			judge((p) => {
				for (const b of [p.first, p.again])
					drop(manifestEntry(b, LINK), "target");
			}),
		).toEqual([`${LINK}: another link target`]);
	});

	test("a file with no digest, in one build and in both", () => {
		for (const sides of [["first"], ["again"], ["first", "again"]] as const)
			expect(
				judge((p) => {
					for (const s of sides) drop(manifestEntry(p[s], PLIST), "sha256");
				}),
			).toContain(`${PLIST}: a file with no digest`);
	});

	test("an empty comparison, and one with folders alone", () => {
		expect(
			judge((p) => {
				p.first.receipt.bundle_manifest = [];
				p.again.receipt.bundle_manifest = [];
			}),
		).toEqual(["no file was compared"]);
		expect(
			judge((p) => {
				for (const b of [p.first, p.again])
					b.receipt.bundle_manifest = [{ path: "Contents", type: "dir" }];
			}),
		).toEqual(["no file was compared"]);
	});
});

describe("a differing file is of a named kind and proven equal", () => {
	test("a property list, a script or any other file that differs has no kind", () => {
		const script = "Contents/Resources/bin/yen";
		for (const path of [PLIST, script])
			expect(
				judge((p) => {
					manifestEntry(p.again, path).sha256 = D(1);
				}),
			).toContain(`${path}: a difference of no admitted kind`);
	});

	test("a Mach-O file with other bytes under its signature", () => {
		expect(
			judge((p) => {
				snapEntry(p.again, EXE).unsigned_sha256 = D(1);
			}),
		).toEqual([`${EXE}: the files differ without their signatures`]);
	});

	test("a Mach-O file whose other signature no signature record explains", () => {
		const tool = FIRST.bundle.entries.find(
			(e) => e.type === "macho" && e.path.startsWith("Contents/Resources/bin/"),
		)?.path as string;
		expect(
			judge((p) => {
				manifestEntry(p.again, tool).sha256 = D(1);
			}),
		).toContain(
			`${tool}: no signature record that differs explains its signature`,
		);
	});

	test("an asset catalog with other content", () => {
		expect(
			judge((p) => {
				snapEntry(p.again, CAR).catalog_sha256 = D(1);
			}),
		).toEqual([`${CAR}: the catalogs differ`]);
	});

	test("a JSON file with other content", () => {
		expect(
			judge((p) => {
				snapEntry(p.again, INTENTS).order_free_sha256 = D(1);
			}),
		).toEqual([`${INTENTS}: the files differ once keys and lists are sorted`]);
	});

	test("a digest that one build or both lack proves nothing", () => {
		const cases: [string, keyof SnapEntry, string][] = [
			[
				EXE,
				"unsigned_sha256",
				`${EXE}: the files differ without their signatures`,
			],
			[CAR, "catalog_sha256", `${CAR}: the catalogs differ`],
			[
				INTENTS,
				"order_free_sha256",
				`${INTENTS}: the files differ once keys and lists are sorted`,
			],
		];
		for (const [path, key, finding] of cases) {
			for (const side of ["first", "again"] as const)
				expect(
					judge((p) => {
						drop(snapEntry(p[side], path), key);
					}),
				).toEqual([finding]);
			expect(
				judge((p) => {
					for (const b of [p.first, p.again]) drop(snapEntry(b, path), key);
				}),
			).toEqual([
				path === EXE ? finding : `${path}: a difference of no admitted kind`,
			]);
		}
	});

	test("a differing file that a bundle record lacks, or holds as another type", () => {
		expect(
			judge((p) => {
				p.again.bundle.entries = p.again.bundle.entries.filter(
					(e) => e.path !== CAR,
				);
			}),
		).toEqual([`${CAR}: the bundle records do not hold it as one type`]);
		expect(
			judge((p) => {
				snapEntry(p.first, EXE).type = "file";
			}),
		).toEqual([`${EXE}: the bundle records do not hold it as one type`]);
	});
});

describe("a signature record is proven from its content and its executable", () => {
	const CHAIN = [
		`${EXE}: no signature record that differs explains its signature`,
		`${SEAL}: the first build's executable is not the later one with the first build's record sealed`,
	];
	/** Replace the recorded content and let the receipt name it, so only the content's own rules judge it. */
	const content =
		(change: (text: string) => string) =>
		(p: Pair): void => {
			const s = seal(p.again);
			const before = s.content.join("\n");
			const after = change(before);
			if (after === before) throw new Error("the edit changed nothing");
			s.content = after.split("\n");
			manifestEntry(p.again, SEAL).sha256 = sha256(after);
		};
	const b64 = (hex: string) => Buffer.from(hex, "hex").toString("base64");

	test("the content lists the files of the bundle by their digests", () => {
		const sealed = sealedFiles(seal(SECOND).content);
		expect(sealed?.get("Resources/Assets.car")?.sha256).toBe(
			manifestEntry(SECOND, CAR).sha256,
		);
		expect(
			sealed?.get("Resources/Metadata.appintents/extract.actionsdata")?.sha256,
		).toBe(manifestEntry(SECOND, INTENTS).sha256);
	});

	test("no content was recorded: the path alone proves nothing", () => {
		expect(
			judge((p) => {
				p.again.seals = {};
			}),
		).toEqual([CHAIN[0] as string, `${SEAL}: its content was not recorded`]);
	});

	test("content that is not the file the receipt names", () => {
		expect(
			judge((p) => {
				seal(p.again).content.push("");
			}),
		).toEqual([`${SEAL}: the recorded content is not the receipt's file`]);
	});

	test("content that is no signature record", () => {
		expect(judge(content(() => "not a property list"))).toEqual([
			`${SEAL}: the content lists no sealed file`,
		]);
		// An entry the reader cannot read fails the whole list, not that entry.
		expect(
			judge(
				content((t) =>
					t.replace(
						"\t\t<key>Resources/About.nib</key>\n\t\t<dict>",
						"\t\t<key>Resources/About.nib</key>\n\t\t<array>",
					),
				),
			),
		).toEqual([`${SEAL}: the content lists no sealed file`]);
	});

	test("a sealed digest that is not the receipt's", () => {
		const old = b64(manifestEntry(SECOND, CAR).sha256 as string);
		expect(judge(content((t) => t.replace(old, b64(D(1)))))).toEqual([
			`${SEAL}: it seals another Resources/Assets.car than the receipt names`,
		]);
	});

	test("a sealed file the bundle lacks", () => {
		expect(
			judge(
				content((t) =>
					t.replaceAll(
						"<key>Resources/About.nib</key>",
						"<key>Resources/Gone.nib</key>",
					),
				),
			),
		).toEqual([
			`${SEAL}: it seals another Resources/Gone.nib than the receipt names`,
		]);
	});

	test("a differing file of the bundle that it does not seal", () => {
		const entry =
			/\t\t<key>Resources\/Assets\.car<\/key>\n\t\t<dict>\n[\s\S]*?\n\t\t<\/dict>\n/;
		expect(judge(content((t) => t.replace(entry, "")))).toEqual([
			`${SEAL}: it does not seal ${CAR}, which differs`,
		]);
	});

	test("a differing file that it lists without a SHA-256", () => {
		const hash = b64(manifestEntry(SECOND, CAR).sha256 as string);
		expect(
			judge(
				content((t) =>
					t.replace(
						`<key>hash2</key>\n\t\t\t<data>\n\t\t\t${hash}`,
						`<key>cdhash</key>\n\t\t\t<data>\n\t\t\t${hash}`,
					),
				),
			),
		).toEqual([`${SEAL}: it does not seal ${CAR}, which differs`]);
	});

	test("a sealed link with another target", () => {
		const link = SECOND.receipt.bundle_manifest.find((e) => e.type === "link");
		if (!link?.target) throw new Error("no link");
		const rel = link.path.slice("Contents/".length);
		const sealing = (target: string) =>
			content((t) =>
				t.replace(
					"\t<key>files2</key>\n\t<dict>\n",
					`\t<key>files2</key>\n\t<dict>\n\t\t<key>${rel}</key>\n\t\t<dict>\n\t\t\t<key>symlink</key>\n\t\t\t<string>${target}</string>\n\t\t</dict>\n`,
				),
			);
		expect(judge(sealing(link.target))).toEqual([]);
		expect(judge(sealing("elsewhere"))).toEqual([
			`${SEAL}: it seals another ${rel} than the receipt names`,
		]);
	});

	test("a differing file outside its bundle is not its to seal", () => {
		expect(
			judge((p) => {
				for (const [b, digest] of [
					[p.first, D(1)],
					[p.again, D(2)],
				] as const) {
					const path = "Elsewhere/Assets.car";
					b.receipt.bundle_manifest.push({
						path,
						type: "file",
						sha256: digest,
					});
					b.bundle.entries.push({ path, type: "file", catalog_sha256: D(3) });
				}
			}),
		).toEqual([]);
	});

	test("a record that differs although no file it seals does", () => {
		expect(
			judge((p) => {
				for (const path of [CAR, INTENTS])
					manifestEntry(p.first, path).sha256 = String(
						manifestEntry(p.again, path).sha256,
					);
			}),
		).toEqual([`${SEAL}: no file it seals differs`]);
	});

	test("the first executable is not the later one with the first record sealed", () => {
		const edits: ((s: SealRecord) => void)[] = [
			(s) => (s.resealed_sha256 = D(1)),
			(s) => (s.placed_sha256 = D(1)),
			(s) => (s.slots = 0),
			(s) => (s.slots = 2),
		];
		for (const edit of edits)
			expect(judge((p) => edit(seal(p.again)))).toEqual(CHAIN);
		// With another executable named, the app's own one is a differing file that nothing seals.
		expect(
			judge((p) => {
				seal(p.again).executable = "Contents/Resources/bin/yen";
			}),
		).toEqual([
			CHAIN[0] as string,
			`${SEAL}: it does not seal ${EXE}, which differs`,
			CHAIN[1] as string,
		]);
	});

	test("an executable outside the record's own bundle", () => {
		// Every digest holds; only the folder says that the record is not this executable's.
		const other = "Contents/Elsewhere/yen";
		const move = (b: CandidateBuild) => {
			manifestEntry(b, EXE).path = other;
			snapEntry(b, EXE).path = other;
		};
		const found = judge((p) => {
			move(p.first);
			move(p.again);
			seal(p.again).executable = other;
		});
		expect(found).toContain(CHAIN[1] as string);
	});
});

describe("the seal facts come from the bundle's bytes", () => {
	function bundle(name: string, record: string, slots: number): string {
		const app = join(temp, name, "YEN.app");
		mkdirSync(join(app, "Contents/MacOS"), { recursive: true });
		mkdirSync(join(app, "Contents/_CodeSignature"), { recursive: true });
		writeFileSync(
			join(app, PLIST),
			'<?xml version="1.0" encoding="UTF-8"?>\n<plist version="1.0"><dict><key>CFBundleExecutable</key><string>yen</string></dict></plist>\n',
		);
		writeFileSync(join(app, SEAL), record);
		const slot = Buffer.from(sha256(record), "hex");
		writeFileSync(
			join(app, EXE),
			Buffer.concat([
				Buffer.from("code|"),
				...Array.from({ length: slots }, () => slot),
				Buffer.from("|end"),
			]),
		);
		return app;
	}

	test("the executable with the other record's digest in its slot is the other executable", () => {
		const a = bundle("seal-a", "record a\n", 1);
		const b = bundle("seal-b", "record b\n", 1);
		const placed = sha256("record a\n");
		expect(sealOf(b, SEAL, placed)).toEqual({
			content: ["record b", ""],
			executable: EXE,
			placed_sha256: placed,
			resealed_sha256: sha256(readFileSync(join(a, EXE))),
			slots: 1,
		});
	});

	test("an executable that does not hold the digest, or holds it twice, says so", () => {
		expect(sealOf(bundle("seal-0", "r", 0), SEAL, D(1)).slots).toBe(0);
		expect(sealOf(bundle("seal-2", "r", 2), SEAL, D(1)).slots).toBe(2);
	});

	test("only the records that differ from the first build's are kept", () => {
		const app = bundle("seal-some", "record b\n", 1);
		const nested = join(app, "Contents/PlugIns/X.plugin/Contents");
		mkdirSync(join(nested, "_CodeSignature"), { recursive: true });
		writeFileSync(join(nested, "_CodeSignature/CodeResources"), "same");
		const again = bundleManifest(app);
		const first = again.map((e) =>
			e.path === SEAL || e.path === EXE ? { ...e, sha256: D(1) } : e,
		);
		expect(Object.keys(sealsOf(app, first, again))).toEqual([SEAL]);
	});

	test("a bundle whose Info.plist names no executable is refused", () => {
		const app = bundle("seal-noname", "r", 1);
		rmSync(join(app, PLIST));
		expect(() => sealOf(app, SEAL, D(1))).toThrow(/names no executable/);
	});

	test("a path that is no signature record, and a digest of another length, are refused", () => {
		const app = bundle("seal-bad", "r", 1);
		expect(() => sealOf(app, PLIST, D(1))).toThrow(/no signature record/);
		expect(() => sealOf(app, SEAL, "abc")).toThrow(/no digest/);
	});
});

// ------------------------------------------------------------ admitted builds

const FILES = [
	"rebuild/build/candidate/root.json",
	"rebuild/build/candidate/parity-bundle.json",
	"rebuild/build/candidate/signed.json",
	...Object.values(buildFiles("2")),
].filter((f): f is string => f !== null);

let trees = 0;
/** A tree that holds the two builds' records, with an edit to one of them. */
function tree(path?: string, edit?: (value: never) => void): string {
	const root = join(temp, `tree-${trees++}`);
	for (const f of FILES) {
		mkdirSync(dirname(join(root, f)), { recursive: true });
		cpSync(join(PAIR_ROOT, f), join(root, f));
	}
	if (path && edit) {
		const value = JSON.parse(readFileSync(join(root, path), "utf8")) as never;
		edit(value);
		writeFileSync(join(root, path), canonicalJson(value));
	}
	return root;
}

describe("a build is admitted only from records that agree", () => {
	const later = buildFiles("2");

	test("a build that is not the candidate stops every reader of the builds", () => {
		const root = tree(later.receipt, (r: { toolchain: { zig: string } }) => {
			r.toolchain.zig = "0.16.0";
		});
		expect(() => admittedBuilds(root)).toThrow(
			"build 2 is not the candidate: the receipts do not name one toolchain",
		);
	});

	test("a bundle record of another manifest than its receipt names", () => {
		for (const [path, name] of [
			["rebuild/build/candidate/parity-bundle.json", "build 1"],
			[later.bundle, "build 2"],
		] as const) {
			const root = tree(path, (b: { manifest_sha256: string }) => {
				b.manifest_sha256 = D(1);
			});
			expect(() => admittedBuilds(root)).toThrow(
				`${name} is not the candidate: the parity record is of another manifest than root.json names`,
			);
		}
	});

	test("a later build with none of its files admits the first alone", () => {
		const root = tree();
		for (const f of Object.values(later)) if (f) rmSync(join(root, f));
		expect(admittedBuilds(root).map((b) => b.tar_sha256)).toEqual([FIRST_TAR]);
	});

	test("a later build that lacks one of its files is an error", () => {
		for (const f of Object.values(later)) {
			if (!f) throw new Error("a later build has three files");
			const root = tree();
			rmSync(join(root, f));
			expect(() => admittedBuilds(root)).toThrow(`${f} is missing`);
		}
	});

	test("a build whose manifest holds no app executable", () => {
		const root = tree();
		for (const f of Object.values(later)) if (f) rmSync(join(root, f));
		const path = join(root, "rebuild/build/candidate/root.json");
		const parity = join(root, "rebuild/build/candidate/parity-bundle.json");
		const r = JSON.parse(readFileSync(path, "utf8"));
		const b = JSON.parse(readFileSync(parity, "utf8"));
		r.bundle_manifest = r.bundle_manifest.filter(
			(e: BundleEntry) => e.path !== EXE,
		);
		b.entries = b.entries.filter((e: SnapEntry) => e.path !== EXE);
		r.bundle.manifest_sha256 = sha256(canonicalJson(r.bundle_manifest));
		b.manifest_sha256 = r.bundle.manifest_sha256;
		writeFileSync(path, canonicalJson(r));
		writeFileSync(parity, canonicalJson(b));
		expect(() => admittedBuilds(root)).toThrow(/executable digest is missing/);
	});

	test("the first build's files are not the later build's", () => {
		expect(buildFiles(undefined)).toEqual({
			receipt: "rebuild/build/candidate/root.json",
			bundle: "rebuild/build/candidate/parity-bundle.json",
			seals: null,
		});
		expect(packFile(undefined)).toBe("rebuild/build/candidate/pack.json");
		expect(packFile("2")).toBe("rebuild/build/candidate/pack-2.json");
		expect(() => packFile("3")).toThrow(/no build 3/);
		expect(later).toEqual({
			receipt: "rebuild/build/candidate/root-2.json",
			bundle: "rebuild/build/candidate/parity-bundle-2.json",
			seals: "rebuild/build/candidate/seals-2.json",
		});
		expect(() => buildFiles("3")).toThrow(/no build 3/);
		expect(() => buildFiles("1")).toThrow(/no build 1/);
	});
});

// ------------------------------------------------------------- guest records

/** The candidate digests a survival, CLI or app probe record names, by field. */
function candidateOf(r: {
	apps?: { candidate: CandidatePin };
	built?: { candidate: Partial<CandidatePin> };
}): [keyof CandidatePin, string][] {
	const named = r.apps?.candidate ?? r.built?.candidate;
	const fields = (
		["tar_sha256", "manifest_sha256", "commit", "executable_sha256"] as const
	).flatMap((k): [keyof CandidatePin, string][] =>
		named?.[k] ? [[k, named[k]]] : [],
	);
	if (fields.length < 3) throw new Error("the record names no candidate");
	return fields;
}

describe("a guest record counts only when its digests belong to one build", () => {
	const [one, two] = admittedBuilds(PAIR_ROOT) as [
		AdmittedBuild,
		AdmittedBuild,
	];
	const pins = {
		...pairPins(ROOT),
		candidate: pinOf(one),
		builds: [pinOf(one), pinOf(two)],
	};
	/** A committed record with the digests of the candidate it ran written as the pair's first build. */
	const ofFirst = (path: string): string => {
		const text = readFileSync(join(ROOT, path), "utf8");
		return candidateOf(JSON.parse(text)).reduce(
			(t, [k, held]) => t.replaceAll(held, one[k]),
			text,
		);
	};
	const swap = (text: string): string =>
		text
			.replaceAll(one.tar_sha256, two.tar_sha256)
			.replaceAll(one.manifest_sha256, two.manifest_sha256)
			.replaceAll(one.executable_sha256, two.executable_sha256);
	/** `text` with one of the second build's digests put back to the first's. */
	const mixed = (text: string, key: keyof AdmittedBuild): string => {
		const out = swap(text).replaceAll(String(two[key]), String(one[key]));
		if (out === swap(text)) throw new Error(`the record names no ${key}`);
		return out;
	};
	const DIGESTS = [
		"tar_sha256",
		"manifest_sha256",
		"executable_sha256",
	] as const;

	test("the pins hold the first build, and the build a tar digest names", () => {
		expect(pins.candidate).toEqual(pinOf(one));
		expect(pinsOfBuild(pins, one.tar_sha256).candidate).toEqual(pinOf(one));
		expect(pinsOfBuild(pins, two.tar_sha256).candidate).toEqual(pinOf(two));
		expect(pinsOfBuild(pins, two.tar_sha256).release).toEqual(pins.release);
		// A digest of no build keeps the first build's pins, which then refuse the record.
		expect(pinsOfBuild(pins, D(1)).candidate).toEqual(pinOf(one));
		expect(pinsOfBuild(pins, undefined).candidate).toEqual(pinOf(one));
	});

	describe("a session-survival record", () => {
		const path = "rebuild/guest/probes/sv-upgrade.json";
		const text = ofFirst(path);
		const find = (t: string) => survivalFindings(path, t, pins, []);
		test("of either build stands", () => {
			expect(find(text)).toEqual([]);
			expect(swap(text)).not.toBe(text);
			expect(find(swap(text))).toEqual([]);
		});
		for (const key of DIGESTS)
			test(`with the first build's ${key} and the second's others fails`, () => {
				expect(find(mixed(text, key))).toContain(
					`${path}: not the pinned candidate`,
				);
			});
		test("whose app ran the first build's executable fails although the record names the second", () => {
			const r = JSON.parse(swap(text));
			r.transitions[0].after.sample.app.exe_sha256 = one.executable_sha256;
			expect(find(JSON.stringify(r))).toContain(
				`${path}: upgrade: fails app-after`,
			);
		});
	});

	describe("a config and CLI record", () => {
		const path = "rebuild/guest/cli/cli-parity.json";
		const text = ofFirst(path);
		const find = (t: string) =>
			cliFindings(t, { path, first: "release" }, pins, []);
		test("of either build stands", () => {
			expect(find(text)).toEqual([]);
			expect(swap(text)).not.toBe(text);
			expect(find(swap(text))).toEqual([]);
		});
		for (const key of DIGESTS)
			test(`with the first build's ${key} and the second's others fails`, () => {
				expect(find(mixed(text, key))).toContain(
					`${path}: not the pinned candidate`,
				);
			});
		test("whose results came from the first build's bundle fails although the record names the second", () => {
			const r = JSON.parse(swap(text));
			for (const s of r.steps)
				if (s.name === "sv-replace-candidate")
					s.markers.installed_exe_sha256 = one.executable_sha256;
			expect(find(JSON.stringify(r))).toContain(
				`${path}: cli-commands-candidate ran without the pinned candidate in place`,
			);
		});
	});

	describe("an app probe record", () => {
		const path = "rebuild/guest/probes/cp-app-home.json";
		// A probe also names the host inputs and the commit that the bundle carries.
		const r = JSON.parse(ofFirst(path));
		r.built.host_inputs = one.host_inputs;
		for (const s of r.steps)
			if (s.name === "install") s.markers.commit = one.info_commit;
		const text = JSON.stringify(r);
		const find = (t: string, builds = [one, two]) => {
			const g: GuestRecord = {
				name: "cp-app-home",
				path,
				text: t,
				record: JSON.parse(t),
			};
			return candidateFindings(g, builds);
		};
		const refused = [`${path}: not a probe of the candidate (digest)`];
		test("of either build stands, and of a build that is not admitted fails", () => {
			expect(find(text)).toEqual([]);
			expect(swap(text)).not.toBe(text);
			expect(find(swap(text))).toEqual([]);
			expect(find(swap(text), [one])).toEqual(refused);
			expect(find(text, [])).toEqual(refused);
		});
		// The probe names the bundle by its tar and manifest; the manifest holds the executable's digest.
		for (const key of ["tar_sha256", "manifest_sha256"] as const)
			test(`with the first build's ${key} and the second's other fails`, () => {
				expect(find(mixed(text, key))).toEqual(refused);
			});
	});
});

// ------------------------------------------------------------------ archives

describe("an archive is installed only as one admitted build", () => {
	const NOW = hostInputs(ROOT);

	function fakeTar(name: string): { tar: string; app: string } {
		const dir = join(temp, `${name}-src`);
		const app = join(dir, "YEN.app");
		mkdirSync(join(app, "Contents/MacOS"), { recursive: true });
		writeFileSync(
			join(app, PLIST),
			`<?xml version="1.0" encoding="UTF-8"?>
<plist version="1.0"><dict>
<key>CFBundleExecutable</key><string>yen</string>
<key>CFBundleIdentifier</key><string>com.yenchat.yen</string>
<key>CFBundleShortVersionString</key><string>1.313</string>
<key>YENCommit</key><string>abc1234</string>
</dict></plist>
`,
		);
		writeFileSync(join(app, EXE), `${name}\0${FIX_LITERALS.join("\0")}\0`);
		const tar = join(temp, `${name}.tar`);
		const r = spawnSync("/usr/bin/tar", ["-cf", tar, "-C", dir, "YEN.app"], {
			env: { COPYFILE_DISABLE: "1", NODE_ENV: "test", PATH: "/usr/bin:/bin" },
		});
		if (r.status !== 0) throw new Error("fixture tar failed");
		return { tar, app };
	}
	const identity = ({ tar, app }: { tar: string; app: string }) => ({
		commit: "abc1234000000000000000000000000000000000",
		executable_sha256: sha256(readFileSync(join(app, EXE))),
		host_inputs: NOW,
		info_commit: "abc1234",
		manifest_sha256: sha256(canonicalJson(bundleManifest(app))),
		tar_sha256: sha256(readFileSync(tar)),
	});
	const a = fakeTar("build-a");
	const b = fakeTar("build-b");

	test("the second build's archive is packed and named by its own digests", () => {
		const builds = [identity(a), identity(b)];
		const built = builtFromTar(ROOT, b.tar, join(temp, "s-b"), builds, NOW);
		expect(built.record.candidate).toEqual({
			commit: identity(b).commit,
			manifest_sha256: identity(b).manifest_sha256,
			tar_sha256: identity(b).tar_sha256,
		});
	});

	test("an archive of no admitted build is refused before anything is unpacked", () => {
		const scratch = join(temp, "s-none");
		expect(() =>
			builtFromTar(ROOT, b.tar, scratch, [identity(a)], NOW),
		).toThrow(/the tar is not the signed copy of the candidate/);
		expect(existsSync(scratch)).toBe(false);
		// The committed receipt refuses it too: no argument stands in for it.
		expect(() =>
			builtFromTar(PAIR_ROOT, b.tar, scratch, undefined, NOW),
		).toThrow(/the tar is not the signed copy of the candidate/);
	});

	test("an archive of one build with the manifest of another is refused", () => {
		// Both digests of the archive are admitted, but not as one build.
		const crossed = [
			{ ...identity(a), manifest_sha256: identity(b).manifest_sha256 },
			{ ...identity(b), manifest_sha256: identity(a).manifest_sha256 },
		];
		const scratch = join(temp, "s-crossed");
		expect(() => builtFromTar(ROOT, b.tar, scratch, crossed, NOW)).toThrow(
			/not the bundle the candidate receipt names/,
		);
		expect(readdirSync(scratch)).toEqual([]);
	});
});

describe("the pack step says that the archive must be kept", () => {
	test("the tracked pack record holds the receipt's digests, the tar's digest and the file count, and no path", () => {
		const receipt = {
			commit: "c".repeat(40),
			host_inputs: { sha256: "sha256:h" },
			bundle: { manifest_sha256: "m".repeat(64), files: 2 },
		};
		expect(packRecord(receipt, "t".repeat(64))).toEqual({
			commit: "c".repeat(40),
			files: 2,
			host_inputs: "sha256:h",
			manifest_sha256: "m".repeat(64),
			tar_sha256: "t".repeat(64),
		});
	});

	test("the archive, its text file and the notice", () => {
		const app = join(temp, "pack/YEN.app");
		mkdirSync(join(app, "Contents"), { recursive: true });
		writeFileSync(join(app, PLIST), "x");
		const keep = join(temp, "keep");
		const receipt = {
			commit: "c".repeat(40),
			host_inputs: { files: 1, sha256: "sha256:h" },
			bundle: { manifest_sha256: sha256(canonicalJson(bundleManifest(app))) },
		};
		const lines = packBundle(app, keep, receipt);
		const digest = sha256(readFileSync(join(keep, "YEN-candidate.tar")));
		expect(lines).toEqual([
			"NOTE|candidate-root|keep a copy of YEN-candidate.tar and YEN-candidate.txt outside temporary storage: the guest runs install the signed copy made of this archive, and a rebuild does not give the same bytes",
			`RAN|candidate-root|packed sha256=${digest}`,
		]);
		expect(readFileSync(join(keep, "YEN-candidate.txt"), "utf8")).toBe(
			`sha256=${digest}\ncommit=${receipt.commit}\nhost_inputs=sha256:h\nbundle_manifest_sha256=${receipt.bundle.manifest_sha256}\n`,
		);
		receipt.bundle.manifest_sha256 = D(1);
		expect(() => packBundle(app, join(temp, "keep-2"), receipt)).toThrow(
			/not the recorded bundle/,
		);
		expect(existsSync(join(temp, "keep-2"))).toBe(false);
	});
});

describe("the later build's receipt must be evidence for the tree as the first's must", () => {
	const decl = JSON.parse(
		readFileSync(join(ROOT, ENGINE_FILE), "utf8"),
	) as EngineDecl;
	const current = PAIR_INPUTS;
	type Receipt = {
		vendored_pins_sha256?: string;
		host_inputs: { files: number };
		engine: { admission: { library: string } };
		isolation_failures: string[];
		steps: { step: string; marker: string }[];
		unregistered: string;
	};
	// The pair's receipts predate the vendored-pins field, so each copy gets
	// the pins its commit is given here; a case changes them on purpose.
	const PINS = "p".repeat(64);
	const find = (edit?: (r: Receipt) => void) =>
		laterReceiptFindings(
			tree(buildFiles("2").receipt, ((r: Receipt) => {
				r.vendored_pins_sha256 = PINS;
				edit?.(r);
			}) as never),
			current,
			decl,
			() => PINS,
		);

	test("the pair's second receipt is", () => {
		expect(find()).toEqual([]);
	});

	test("each fact that makes the first build's receipt no evidence fails here too", () => {
		const cases: [(r: Receipt) => void, string][] = [
			[
				(r) => (r.host_inputs.files += 1),
				"the root was built from other host inputs than this tree holds",
			],
			[
				(r) => (r.engine.admission.library = "refused"),
				"the engine was not admitted (refused)",
			],
			[(r) => r.isolation_failures.push("x"), "the root's isolation failed"],
			[
				(r) => (r.unregistered = "unregistered=1 remaining=1"),
				"the LaunchServices cleanup left a record",
			],
			[
				(r) => {
					r.steps = r.steps.filter((s) => s.step !== "source");
				},
				"the root's source step checked out another commit",
			],
			[
				(r) => (r.vendored_pins_sha256 = "o".repeat(64)),
				"the root's vendored files were checked against other pins than its commit's baselines",
			],
		];
		for (const [edit, finding] of cases)
			expect(find(edit)).toEqual([`build 2: ${finding}`]);
	});
});

describe("the offline check judges the second build", () => {
	const current = PAIR_INPUTS;
	const snapshot = JSON.parse(
		readFileSync(join(PAIR_ROOT, "snapshot.json"), "utf8"),
	) as Snapshot;
	const later = buildFiles("2");
	const judgeTree = (root: string) =>
		laterJudgment(root, FIRST, { current, snapshot });

	/** The result of a whole tree with the pair's records, its host list and no guest probe. */
	const whole = (root: string) => {
		mkdirSync(dirname(join(root, SNAPSHOT_FILE)), { recursive: true });
		cpSync(join(PAIR_ROOT, "snapshot.json"), join(root, SNAPSHOT_FILE));
		mkdirSync(join(root, "rebuild/guest/probes"), { recursive: true });
		const { findings, summary } = evaluateParity(
			root,
			["fixtureuser"],
			current,
		);
		return {
			builds: /builds=\d+/.exec(summary)?.[0],
			// The guest side has no probe here, so it names each one and each cause.
			findings: findings.filter(
				(f) =>
					!/no (?:candidate )?record/.test(f) &&
					!/^(?:gatekeeper-signed-copy|developer-tools-check|first-prompt-folders): /.test(
						f,
					),
			),
		};
	};

	test("a tree with the pair counts both builds", () => {
		expect(whole(tree())).toEqual({ builds: "builds=2", findings: [] });
	});

	test("the committed tree counts one build and holds no file of a later one", () => {
		expect(admittedBuilds(ROOT)).toHaveLength(1);
		expect(readLaterBuilds(ROOT)).toEqual([]);
	});

	test("a build that is not equal to the first has a finding and is not admitted", () => {
		const root = tree(later.receipt, (r: { toolchain: { zig: string } }) => {
			r.toolchain.zig = "0.16.0";
		});
		expect(judgeTree(root)).toEqual({
			admitted: [],
			findings: ["build 2: the receipts do not name one toolchain"],
		});
	});

	test("a build that breaks a rule of the first build's own has a finding and is not admitted", () => {
		const root = tree(
			later.bundle,
			(b: { facts: { signatures: Record<string, string> } }) => {
				b.facts.signatures["."] = "other";
			},
		);
		expect(judgeTree(root)).toEqual({
			admitted: [],
			findings: [
				"build 2: the bundle: the candidate's signature is other, not ad hoc",
			],
		});
	});

	test("the finding reaches the result of the whole tree", () => {
		const root = tree(later.receipt, (r: { toolchain: { zig: string } }) => {
			r.toolchain.zig = "0.16.0";
		});
		expect(whole(root)).toEqual({
			builds: "builds=1",
			findings: ["build 2: the receipts do not name one toolchain"],
		});
	});
});
