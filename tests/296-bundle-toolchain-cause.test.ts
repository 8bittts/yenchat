// The build-toolchain cause of the host bundle comparison (`_docs/16-rebuild.md`
// → Tracked host → Bundle → Build toolchain): one cause names the reference's
// and the host's Xcode and SDK and lists each place Xcode writes its version;
// a rendition, a key, a field or an import outside that list stays a finding.
// Fixtures only; no bundle is read.

import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
	catalogNormalized,
	DIFFERENCES_FILE,
	type Recorded,
	type SnapEntry,
	structureFindings,
	toolchainWrittenOut,
	writtenOut,
} from "../scripts/rebuild/57-host-bundle";
import {
	appIntentsFindings,
	settlementOf,
} from "../scripts/rebuild/58-host-exit";
import {
	catalogFacts,
	importFacts,
	jsonFacts,
	nameDigest,
	type ToolchainCause,
	type ToolchainFacts,
	type ToolchainInput,
	toolchainFindings,
	toolchainKeys,
	valueDigest,
} from "../scripts/rebuild/lib/toolchain-cause";

const ROOT = join(import.meta.dir, "..");
const REF = { xcode_build: "27B52", sdk_build: "26B118" };
const HOST = { xcode_build: "27C47", sdk_build: "26C57" };
const PL = "Contents/Info.plist";
const CAR = "Contents/Resources/Assets.car";
const VJ = "Contents/Resources/Metadata.appintents/version.json";
const AD = "Contents/Resources/Metadata.appintents/extract.actionsdata";
const EXE = "Contents/MacOS/yen";
const EXPORT_A =
	"YEN16x16_NSAppearanceNameSystem_E47E49B0-7878-417A-9E38-F1A5C1A61344-60978-000008647E313C16.png";
const EXPORT_B =
	"YEN16x16_NSAppearanceNameSystem_30DEC0B8-52CB-459A-993A-D0D886A689E4-84375-00000772103D12A3.png";

const cause = (): ToolchainCause => ({
	reference: { ...REF },
	host: { ...HOST },
	plist: {
		[PL]: {
			DTSDKBuild: { host: "26C57", reference: "26B118" },
			DTXcodeBuild: { host: "27C47", reference: "27B52" },
		},
	},
	catalog_header: { [CAR]: ["AssetStorageVersion", "MainVersion"] },
	json: {
		[VJ]: {
			"/platformFamily": { host: "macOS", reference: null },
			"/toolsVersion": { host: "27C47", reference: "27B52" },
		},
		[AD]: { "/generator/version": { host: "27C47", reference: "27B52" } },
	},
	imports: {
		[EXE]: {
			only_host: [{ name: "_new", library: "AppIntents", weak: true }],
			minos: "27.0",
			ls_minimum_system_version: "27.0",
		},
	},
});

interface Catalog {
	storage: string;
	main: string;
	platform: string;
	exportName: string;
	exportDigest: string;
	exportWidth: number;
	exportSize: number;
	accent: string;
}
const catalog = (over: Partial<Catalog> = {}) => {
	const c: Catalog = {
		storage: "Xcode 27.3 (27C47)",
		main: "CoreUI-1011.5",
		platform: "macosx",
		exportName: EXPORT_A,
		exportDigest: "a",
		exportWidth: 16,
		exportSize: 330,
		accent: "k",
		...over,
	};
	const info = [
		{
			AssetStorageVersion: c.storage,
			MainVersion: c.main,
			Platform: c.platform,
			Timestamp: 1,
		},
		{
			AssetType: "Icon Image",
			PixelWidth: c.exportWidth,
			RenditionName: c.exportName,
			SHA1Digest: c.exportDigest,
			SizeOnDisk: c.exportSize,
		},
		{ AssetType: "Color", RenditionName: "Accent.png", SHA1Digest: c.accent },
	];
	return catalogFacts(info, catalogNormalized(info));
};
const refCatalog = () =>
	catalog({
		storage: "Xcode 27.2 (27B52)",
		main: "CoreUI-1011.4",
		exportName: EXPORT_B,
		exportDigest: "b",
	});

const OTOOL =
	"Load command 9\n      cmd LC_BUILD_VERSION\n  cmdsize 32\n platform 1\n    minos 27.0\n      sdk 27.3\n";
const weakLine = (s: string, from = "AppIntents") =>
	`                 (undefined) weak external ${s} (from ${from})`;

const facts = (
	over: {
		car?: ReturnType<typeof catalog>;
		vj?: string;
		ad?: string;
		nm?: string[];
		otool?: string;
	} = {},
): ToolchainFacts => ({
	host: {
		[CAR]: over.car ?? catalog(),
		[VJ]: jsonFacts(
			over.vj ??
				'{"platformFamily":"macOS","toolsVersion":"27C47","version":"3.0"}',
		) as object,
		[AD]: jsonFacts(
			over.ad ?? '{"generator":{"version":"27C47"},"actions":[1,2]}',
		) as object,
		[EXE]: importFacts(
			over.nm ?? [weakLine("_new"), "(undefined) external _old (from X)"],
			over.otool ?? OTOOL,
			new Set([nameDigest("_new")]),
		),
	},
	reference: {
		[CAR]: refCatalog(),
		[VJ]: jsonFacts('{"toolsVersion":"27B52","version":"3.0"}') as object,
		[AD]: jsonFacts(
			'{"actions":[2,1],"generator":{"version":"27B52"}}',
		) as object,
	},
});

const plistEntry = (keys: Record<string, string>) => [
	{
		path: PL,
		plist_keys: Object.fromEntries(
			Object.entries(keys).map(([k, v]) => [k, valueDigest(v)]),
		),
	},
];
const input = (over: Partial<ToolchainInput> = {}): ToolchainInput => ({
	key: "toolchain:27B52-27C47",
	cause: cause(),
	host: plistEntry({
		DTSDKBuild: "26C57",
		DTXcodeBuild: "27C47",
		LSMinimumSystemVersion: "27.0",
	}),
	reference: plistEntry({
		DTSDKBuild: "26B118",
		DTXcodeBuild: "27B52",
		LSMinimumSystemVersion: "27.0",
	}),
	facts: facts(),
	referenceToolchain: { ...REF },
	hostToolchain: { ...HOST },
	...over,
});

describe("the toolchain cause holds", () => {
	test("for exactly the listed keys, header fields, JSON fields and weak imports", () => {
		expect(toolchainFindings(input())).toEqual([]);
	});

	test("without the snapshot's toolchain facts it does not hold", () => {
		expect(toolchainFindings(input({ facts: undefined }))).toEqual([
			"toolchain:27B52-27C47: the snapshot holds no toolchain facts",
		]);
	});

	test("only while the two toolchains are the reference record's and the candidate pin's", () => {
		expect(
			toolchainFindings(
				input({
					referenceToolchain: { xcode_build: "27A1", sdk_build: "26A1" },
				}),
			)[0],
		).toContain("the reference record holds 27A1/26A1");
		expect(
			toolchainFindings(
				input({ hostToolchain: { xcode_build: "27D1", sdk_build: "26D1" } }),
			)[0],
		).toContain("the candidate pins 27D1/26D1");
		const c = cause();
		c.plist[PL] = {
			...c.plist[PL],
			DTXcodeBuild: { host: "27C48", reference: "27B52" },
		};
		expect(toolchainFindings(input({ cause: c }))).toContain(
			`toolchain:27B52-27C47: ${PL}#DTXcodeBuild is not the named toolchains' value`,
		);
	});
});

describe("property-list keys", () => {
	test("a listed key with another value in either bundle fails", () => {
		const host = plistEntry({
			DTSDKBuild: "26C57",
			DTXcodeBuild: "27C48",
			LSMinimumSystemVersion: "27.0",
		});
		expect(toolchainFindings(input({ host }))).toContain(
			`toolchain:27B52-27C47: ${PL}#DTXcodeBuild in the host is not 27C47`,
		);
	});

	test("the cause covers one difference key per listed key and per content path", () => {
		expect(toolchainKeys(cause())).toEqual([
			`content:${CAR}`,
			`content:${AD}`,
			`content:${VJ}`,
			`plist:${PL}#DTSDKBuild`,
			`plist:${PL}#DTXcodeBuild`,
		]);
	});
});

describe("asset catalogs", () => {
	test("export rendition names and digests are not compared: each build names and encodes them anew", () => {
		// The name holds a new identifier, the exporting process id and a
		// counter at every build, and the encoded image's digest changes with
		// it, also between two builds on one toolchain (the asset-catalog rule).
		expect(catalog({ exportName: EXPORT_B, exportDigest: "z" })).toEqual(
			catalog(),
		);
	});

	test("a rendition that differs in any compared field fails", () => {
		for (const changed of [
			catalog({ accent: "j" }),
			catalog({ exportWidth: 32 }),
			catalog({ exportSize: 331 }),
		])
			expect(
				toolchainFindings(input({ facts: facts({ car: changed }) })),
			).toEqual([`toolchain:27B52-27C47: ${CAR}: a rendition differs`]);
	});

	test("a header field outside the list fails, and so does a listed one that no longer differs", () => {
		expect(
			toolchainFindings(
				input({ facts: facts({ car: catalog({ platform: "x" }) }) }),
			),
		).toEqual([
			`toolchain:27B52-27C47: ${CAR}: the header keys that differ are ["AssetStorageVersion","MainVersion","Platform"], not the listed ["AssetStorageVersion","MainVersion"]`,
		]);
		expect(
			toolchainFindings(
				input({ facts: facts({ car: catalog({ main: "CoreUI-1011.4" }) }) }),
			),
		).toEqual([
			`toolchain:27B52-27C47: ${CAR}: the header keys that differ are ["AssetStorageVersion"], not the listed ["AssetStorageVersion","MainVersion"]`,
		]);
	});

	test("the facts need exactly one header entry", () => {
		expect(() => catalogFacts([{ A: 1 }], [{ A: 1 }])).toThrow(
			"exactly one header entry",
		);
	});
});

describe("App Intents JSON", () => {
	test("another value of a listed field fails", () => {
		const vj =
			'{"platformFamily":"iOS","toolsVersion":"27C47","version":"3.0"}';
		expect(toolchainFindings(input({ facts: facts({ vj }) }))).toEqual([
			`toolchain:27B52-27C47: ${VJ}/platformFamily in the host is not macOS`,
		]);
	});

	test("any other field that differs fails", () => {
		const vj =
			'{"platformFamily":"macOS","toolsVersion":"27C47","version":"4.0"}';
		expect(toolchainFindings(input({ facts: facts({ vj }) }))).toEqual([
			`toolchain:27B52-27C47: ${VJ}: a field other than the toolchain's differs`,
		]);
		const ad = '{"generator":{"version":"27C47"},"actions":[1,3]}';
		expect(toolchainFindings(input({ facts: facts({ ad }) }))).toEqual([
			`toolchain:27B52-27C47: ${AD}: a field other than the toolchain's differs`,
		]);
	});

	test("a toolchain field that differs without being listed fails", () => {
		const c = cause();
		c.json[VJ] = { "/toolsVersion": { host: "27C47", reference: "27B52" } };
		expect(toolchainFindings(input({ cause: c }))).toEqual([
			`toolchain:27B52-27C47: ${VJ}: the toolchain fields that differ are ["/platformFamily","/toolsVersion"], not the listed ["/toolsVersion"]`,
		]);
	});

	test("a file that is not JSON has no facts", () => {
		expect(jsonFacts("not json")).toBeUndefined();
	});
});

describe("imports", () => {
	const listedAs = (entry: {
		name: string;
		library: string;
		weak: boolean;
	}) => {
		const c = cause();
		c.imports[EXE] = {
			only_host: [entry],
			minos: "27.0",
			ls_minimum_system_version: "27.0",
		};
		return c;
	};

	test("a listed import the executable imports strongly fails", () => {
		expect(
			toolchainFindings(
				input({
					facts: facts({ nm: ["(undefined) external _new (from AppIntents)"] }),
				}),
			),
		).toEqual([`toolchain:27B52-27C47: ${EXE}: _new is not a weak import`]);
	});

	test("a cause that lists a strong import fails", () => {
		expect(
			toolchainFindings(
				input({
					cause: listedAs({ name: "_new", library: "AppIntents", weak: false }),
				}),
			),
		).toEqual([
			`toolchain:27B52-27C47: ${EXE}: _new is listed as strong; a strong new import is not a toolchain difference`,
		]);
	});

	test("a listed import from another library fails", () => {
		expect(
			toolchainFindings(
				input({ facts: facts({ nm: [weakLine("_new", "PhotosUI")] }) }),
			),
		).toEqual([
			`toolchain:27B52-27C47: ${EXE}: _new is imported from PhotosUI, not AppIntents`,
		]);
	});

	test("a listed import the snapshot does not hold as new fails", () => {
		expect(
			toolchainFindings(
				input({
					cause: listedAs({ name: "_gone", library: "AppIntents", weak: true }),
				}),
			),
		).toEqual([
			`toolchain:27B52-27C47: ${EXE}: _gone is not a new import of the host`,
		]);
	});

	test("another deployment target, in the load command or the property list, fails", () => {
		expect(
			toolchainFindings(
				input({
					facts: facts({ otool: OTOOL.replace("minos 27.0", "minos 26.0") }),
				}),
			),
		).toEqual([
			`toolchain:27B52-27C47: ${EXE}: the deployment target is 26.0, not 27.0`,
		]);
		const host = plistEntry({
			DTSDKBuild: "26C57",
			DTXcodeBuild: "27C47",
			LSMinimumSystemVersion: "26.0",
		});
		expect(toolchainFindings(input({ host }))).toEqual([
			"toolchain:27B52-27C47: LSMinimumSystemVersion is not 27.0",
		]);
	});

	test("the import facts read each new import's library and weakness from nm -m, and minos from LC_BUILD_VERSION", () => {
		const nm = [
			weakLine("_b", "PhotosUI"),
			weakLine("_a"),
			"                 (undefined) external _c (from Foundation)",
			"                 (undefined) weak external _d (from AppKit)",
			"x",
		];
		expect(
			importFacts(nm, OTOOL, new Set(["_a", "_b", "_c"].map(nameDigest))),
		).toEqual({
			new_imports: {
				[nameDigest("_a")]: { library: "AppIntents", weak: true },
				[nameDigest("_b")]: { library: "PhotosUI", weak: true },
				[nameDigest("_c")]: { library: "Foundation", weak: false },
			},
			minos: "27.0",
		});
		expect(() => importFacts([], "nothing", new Set())).toThrow(
			"LC_BUILD_VERSION",
		);
	});
});

describe("58's App Intents row with a toolchain cause", () => {
	// The candidate builds with another toolchain than the reference bundle,
	// so its App Intents files differ in the toolchain's fields; the row
	// accepts such a path only when the toolchain cause lists it and holds.
	const results = new Map([
		[VJ, "difference"],
		[AD, "difference"],
		["Contents/Resources/Metadata.appintents/Other.json", "equal"],
	]);
	const paths = [...results.keys()];
	const settled = (over: Partial<ToolchainInput> = {}) => [
		settlementOf(
			"toolchain:27B52-27C47",
			cause(),
			toolchainFindings(input(over)),
		),
	];

	test("the two files with only the listed toolchain fields different pass, and the row names what it rests on", () => {
		expect(appIntentsFindings(results, paths, settled())).toEqual({
			findings: [],
			rests_on: [{ cause: "toolchain:27B52-27C47", paths: [AD, VJ] }],
		});
	});

	test("a file with any other field or value different fails", () => {
		const other = settled({
			facts: facts({
				vj: '{"platformFamily":"macOS","toolsVersion":"27C47","version":"4.0"}',
			}),
		});
		const value = settled({
			facts: facts({
				vj: '{"platformFamily":"iOS","toolsVersion":"27C47","version":"3.0"}',
			}),
		});
		for (const s of [other, value])
			expect(appIntentsFindings(results, paths, s).findings).toEqual([
				`${VJ}: the toolchain cause toolchain:27B52-27C47 does not hold (1 finding)`,
				`${AD}: the toolchain cause toolchain:27B52-27C47 does not hold (1 finding)`,
			]);
	});

	test("a path the cause does not list fails", () => {
		const extra = new Map([
			...results,
			["Contents/Resources/Metadata.appintents/Other.json", "difference"],
		]);
		expect(appIntentsFindings(extra, paths, settled()).findings).toEqual([
			"Contents/Resources/Metadata.appintents/Other.json: neither equal nor equal under a rule",
		]);
		expect(appIntentsFindings(results, paths, []).findings).toEqual([
			`${VJ}: neither equal nor equal under a rule`,
			`${AD}: neither equal nor equal under a rule`,
		]);
	});

	test("the row fails when the cause's toolchain pair is not the recorded one", () => {
		const s = settled({
			referenceToolchain: { xcode_build: "27A1", sdk_build: "26A1" },
		});
		expect(appIntentsFindings(results, paths, s).findings).toHaveLength(2);
		expect(appIntentsFindings(results, paths, s).rests_on).toEqual([]);
	});

	test("no App Intents path is a finding", () => {
		expect(appIntentsFindings(results, [], settled()).findings).toEqual([
			"no App Intents path recorded",
		]);
	});
});

describe("57 with a toolchain cause", () => {
	const entry: Recorded = {
		key: "toolchain:27B52-27C47",
		cause: "Xcode writes its version.",
		toolchain: cause(),
	};

	test("the cause stands for each key it covers and not for itself", () => {
		const out = toolchainWrittenOut([entry]);
		expect(out.map((r) => r.key)).toEqual(toolchainKeys(cause()));
		expect(new Set(out.map((r) => r.cause))).toEqual(
			new Set(["Xcode writes its version."]),
		);
		expect(writtenOut([entry], []).map((r) => r.key)).toEqual(
			toolchainKeys(cause()),
		);
	});

	test("a Mach-O cause and the toolchain's imports together must name the snapshot's strings exactly", () => {
		const macho = (masked: string, structure: string): SnapEntry => ({
			path: EXE,
			type: "macho",
			unsigned_masked_sha256: masked,
			structure_sha256: structure,
		});
		const snap = (only: string[]) => ({
			host: [macho("h", "hs")],
			reference: [macho("r", "rs")],
			structure_deltas: {
				[EXE]: {
					imported: {
						only_host: only.map(nameDigest).sort(),
						only_reference: [],
					},
				},
			},
		});
		const source: Recorded = {
			key: `content:${EXE}`,
			cause: "A source changed.",
			structure: { imported: { only_host: ["_src"] } },
		};
		expect(
			structureFindings(snap(["_src", "_new"]), [source], [entry]),
		).toEqual([]);
		expect(
			structureFindings(snap(["_src", "_new", "_extra"]), [source], [entry]),
		).toEqual([
			`recorded difference content:${EXE}: the imported strings it names are not the snapshot's (3 only in the host, 0 only in the reference)`,
		]);
		expect(structureFindings(snap(["_src"]), [source], [entry])).toHaveLength(
			1,
		);
	});
});

describe("the committed toolchain cause", () => {
	const listed = (
		JSON.parse(readFileSync(join(ROOT, DIFFERENCES_FILE), "utf8")) as {
			differences: Recorded[];
		}
	).differences;
	const toolchain = listed.filter((r) => r.toolchain);
	const c = toolchain[0]?.toolchain as ToolchainCause;
	const DT_KEYS = [
		"BuildMachineOSBuild",
		"DTPlatformBuild",
		"DTPlatformVersion",
		"DTSDKBuild",
		"DTSDKName",
		"DTXcode",
		"DTXcodeBuild",
	];
	const PLUGIN = "Contents/PlugIns/DockTilePlugin.plugin/Contents";

	test("is one cause between 27B52 / SDK 26B118 and 27C47 / SDK 26C57", () => {
		expect(toolchain).toHaveLength(1);
		expect(c.reference).toEqual(REF);
		expect(c.host).toEqual(HOST);
		const ref = JSON.parse(
			readFileSync(join(ROOT, "rebuild/reference.json"), "utf8"),
		).toolchain;
		expect([ref.xcode.build, ref.sdk.build]).toEqual(["27B52", "26B118"]);
	});

	test("lists exactly the 7 build keys of the app's and the Dock tile plug-in's Info.plist", () => {
		expect(Object.keys(c.plist).sort()).toEqual(
			[PL, `${PLUGIN}/Info.plist`].sort(),
		);
		for (const keys of Object.values(c.plist))
			expect(Object.keys(keys).sort()).toEqual(DT_KEYS);
	});

	test("lets only the asset catalogs' storage version, authoring tool and main version differ", () => {
		expect(c.catalog_header).toEqual({
			[CAR]: ["AssetStorageVersion", "Authoring Tool", "MainVersion"],
			[`${PLUGIN}/Resources/Assets.car`]: [
				"AssetStorageVersion",
				"Authoring Tool",
				"MainVersion",
			],
		});
	});

	test("lets only toolsVersion, the new platformFamily and the generator version differ in App Intents", () => {
		expect(c.json).toEqual({
			[VJ]: {
				"/platformFamily": { host: "macOS", reference: null },
				"/toolsVersion": { host: "27C47", reference: "27B52" },
			},
			[AD]: { "/generator/version": { host: "27C47", reference: "27B52" } },
		});
	});

	test("names exactly the 6 weak imports the SDK adds to the app executable, with their libraries", () => {
		const appIntents = (name: string) => ({
			name,
			library: "AppIntents",
			weak: true,
		});
		const photosUI = (name: string) => ({
			name,
			library: "PhotosUI",
			weak: true,
		});
		expect(c.imports).toEqual({
			[EXE]: {
				only_host: [
					appIntents(
						"_$s10AppIntents0A6EntityP20authenticationPolicyAA020IntentAuthenticationE0OvgZTq",
					),
					appIntents(
						"_$s10AppIntents0A6EntityPAAE20authenticationPolicyAA020IntentAuthenticationE0OvgZ",
					),
					photosUI(
						"_$s8PhotosUI30PHPickerViewControllerDelegateP29pickerDidPerformPrimaryActionyySo0cdE0CFTq",
					),
					photosUI(
						"_$s8PhotosUI30PHPickerViewControllerDelegateP31pickerDidPerformSecondaryActionyySo0cdE0CFTq",
					),
					photosUI(
						"_$s8PhotosUI30PHPickerViewControllerDelegatePAAE29pickerDidPerformPrimaryActionyySo0cdE0CF",
					),
					photosUI(
						"_$s8PhotosUI30PHPickerViewControllerDelegatePAAE31pickerDidPerformSecondaryActionyySo0cdE0CF",
					),
				],
				minos: "27.0",
				ls_minimum_system_version: "27.0",
			},
		});
	});
});
