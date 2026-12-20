// Every judge that meets a file the build-toolchain cause covers reads that
// one cause (`rebuild/tracked/bundle-differences.json`, `toolchain:` entry)
// through `scripts/rebuild/lib/bundle-toolchain.ts`; no judge keeps a list
// of its own (`_docs/16-rebuild.md` → Tracked host → Build toolchain).
// The requirement changed: the candidate builds on another toolchain than
// the reference.

import { describe, expect, test } from "bun:test";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import {
	type BundleToolchain,
	fileToolchainFindings,
	plistToolchainKeys,
	readBundleToolchain,
} from "../scripts/rebuild/lib/bundle-toolchain";
import {
	staticFindings,
	staticTable,
} from "../scripts/rebuild/lib/guest-cli-check";
import {
	readMatrixRecords,
	recordFindingsOf,
} from "../scripts/rebuild/lib/matrix-records";
import {
	catalogReader,
	sealFacts,
	type ToolchainCause,
	valueDigest,
} from "../scripts/rebuild/lib/toolchain-cause";

const ROOT = join(import.meta.dir, "..");
const INFO = "Contents/Info.plist";
const TILE = "Contents/PlugIns/DockTilePlugin.plugin/Contents/";
const TILE_INFO = `${TILE}Info.plist`;
const TILE_CAR = `${TILE}Resources/Assets.car`;
const TILE_SEAL = `${TILE}_CodeSignature/CodeResources`;
const VERSION = "Contents/Resources/Metadata.appintents/version.json";

// ------------------------------------------------------------ fixtures

function seal(entries: Record<string, string>, rules = "<true/>"): string {
	const files = Object.entries(entries)
		.map(
			([p, h]) => `\t\t<key>${p}</key>\n\t\t<data>\n\t\t${h}=\n\t\t</data>\n`,
		)
		.join("");
	const files2 = Object.entries(entries)
		.map(
			([p, h]) =>
				`\t\t<key>${p}</key>\n\t\t<dict>\n\t\t\t<key>hash2</key>\n\t\t\t<data>\n\t\t\t${h}2=\n\t\t\t</data>\n\t\t</dict>\n`,
		)
		.join("");
	return `<?xml version="1.0" encoding="UTF-8"?>\n<plist version="1.0">\n<dict>\n\t<key>files</key>\n\t<dict>\n${files}\t</dict>\n\t<key>files2</key>\n\t<dict>\n${files2}\t</dict>\n\t<key>rules</key>\n\t<dict>\n\t\t<key>^Resources/</key>\n\t\t${rules}\n\t</dict>\n</dict>\n</plist>\n`;
}

const pair = {
	reference: { xcode_build: "27B52", sdk_build: "26B118" },
	host: { xcode_build: "27C47", sdk_build: "26C57" },
};
const listedKeys = {
	DTXcodeBuild: { host: "27C47", reference: "27B52" },
	DTSDKBuild: { host: "26C57", reference: "26B118" },
};
const cause: ToolchainCause = {
	...pair,
	plist: { [INFO]: listedKeys, [TILE_INFO]: listedKeys },
	catalog_header: { [TILE_CAR]: ["AssetStorageVersion"] },
	json: { [VERSION]: { "/toolsVersion": { host: "27.3", reference: "27.2" } } },
	imports: {},
};
const keys = (
	side: "host" | "reference",
	extra: Record<string, string> = {},
) => ({
	CFBundleIdentifier: valueDigest("com.yenchat.dock"),
	DTXcodeBuild: valueDigest(listedKeys.DTXcodeBuild[side]),
	DTSDKBuild: valueDigest(listedKeys.DTSDKBuild[side]),
	...extra,
});

function toolchain(): BundleToolchain {
	return {
		key: "toolchain:27B52-27C47",
		cause: structuredClone(cause),
		findings: [],
		facts: {
			host: {
				[TILE_INFO]: { file_sha256: "h-info" },
				[TILE_CAR]: { file_sha256: "h-car" },
				[VERSION]: { file_sha256: "h-version" },
				[TILE_SEAL]: {
					file_sha256: "h-seal",
					seals: sealFacts(seal({ "Resources/Assets.car": "HOST" })),
				},
			},
			reference: {
				[TILE_INFO]: { file_sha256: "r-info" },
				[TILE_CAR]: { file_sha256: "r-car" },
				[VERSION]: { file_sha256: "r-version" },
				[TILE_SEAL]: {
					file_sha256: "r-seal",
					seals: sealFacts(seal({ "Resources/Assets.car": "REF" })),
				},
			},
		},
		plists: {
			host: { [TILE_INFO]: keys("host") },
			reference: { [TILE_INFO]: keys("reference") },
		},
	};
}

// ------------------------------------------------------------ the shared reader

describe("the one cause", () => {
	test("is read from the committed records and holds for the candidate's pair", () => {
		const t = readBundleToolchain(ROOT);
		expect(t?.key).toBe("toolchain:27B52-27C47");
		expect(t?.findings).toEqual([]);
		expect(Object.keys(t?.cause.plist[INFO] ?? {}).sort()).toEqual([
			"BuildMachineOSBuild",
			"DTPlatformBuild",
			"DTPlatformVersion",
			"DTSDKBuild",
			"DTSDKName",
			"DTXcode",
			"DTXcodeBuild",
		]);
	});

	test("does not hold for a candidate root built on another toolchain", () => {
		const dir = mkdtempSync(join(tmpdir(), "yen-bundle-toolchain-"));
		for (const p of [
			"rebuild/tracked/bundle-differences.json",
			"rebuild/tracked/bundle-snapshot.json",
			"rebuild/reference.json",
		]) {
			mkdirSync(dirname(join(dir, p)), { recursive: true });
			copyFileSync(join(ROOT, p), join(dir, p));
		}
		const root = JSON.parse(
			readFileSync(join(ROOT, "rebuild/build/candidate/root.json"), "utf8"),
		) as { toolchain: Record<string, string> };
		root.toolchain.xcode_build = "27D12";
		mkdirSync(join(dir, "rebuild/build/candidate"), { recursive: true });
		Bun.write(
			join(dir, "rebuild/build/candidate/root.json"),
			JSON.stringify(root),
		);
		const t = readBundleToolchain(dir);
		expect(t?.findings.join("\n")).toContain(
			"the candidate root was built with 27D12/26C57",
		);
	});
});

// ------------------------------------------------------------ property-list keys

describe("a property list's keys", () => {
	test("exactly the listed keys at the cause's values are covered", () => {
		expect(
			plistToolchainKeys(toolchain(), INFO, keys("host"), keys("reference")),
		).toEqual({ covered: ["DTSDKBuild", "DTXcodeBuild"], uncovered: [] });
	});

	test("any other key, or another value, is not", () => {
		const host = keys("host", { CFBundleVersion: valueDigest("2") });
		host.DTSDKBuild = valueDigest("26C99");
		expect(
			plistToolchainKeys(
				toolchain(),
				INFO,
				host,
				keys("reference", { CFBundleVersion: valueDigest("1") }),
			),
		).toEqual({
			covered: ["DTXcodeBuild"],
			uncovered: ["CFBundleVersion", "DTSDKBuild"],
		});
	});

	test("nothing is covered when the cause does not hold, or for no cause", () => {
		const t = toolchain();
		t.findings = ["names the host toolchain 27C99/26C57"];
		for (const which of [t, null])
			expect(
				plistToolchainKeys(which, INFO, keys("host"), keys("reference"))
					.covered,
			).toEqual([]);
	});

	test("the matrix plist row reads the cause: the committed records stand", () => {
		expect(recordFindingsOf(readMatrixRecords(ROOT))).toEqual([]);
	});

	test("the matrix plist row: another value of a listed key is a finding", () => {
		const r = readMatrixRecords(ROOT);
		const info = r.bundle.find((e) => e.path === INFO)?.plist_keys ?? {};
		info.DTXcodeBuild = valueDigest("27C99");
		expect(recordFindingsOf(r)).toEqual([
			"IAC-bundle-plist: DTXcodeBuild is missing or has another value",
		]);
	});

	test("the matrix plist row: with no cause the 7 keys are findings again", () => {
		const r = readMatrixRecords(ROOT);
		r.toolchain = null;
		expect(
			recordFindingsOf(r).filter((f) => f.startsWith("IAC-bundle-plist:")),
		).toHaveLength(7);
	});
});

// ------------------------------------------------------------ static files

describe("a static file", () => {
	test("each covered file is accepted when its bytes are the ones the snapshot judged", () => {
		const t = toolchain();
		expect(fileToolchainFindings(t, TILE_CAR, "r-car", "h-car")).toEqual([]);
		expect(fileToolchainFindings(t, VERSION, "r-version", "h-version")).toEqual(
			[],
		);
		expect(fileToolchainFindings(t, TILE_INFO, "r-info", "h-info")).toEqual([]);
	});

	test("other bytes on either side are a finding", () => {
		const t = toolchain();
		expect(fileToolchainFindings(t, TILE_CAR, "r-car", "other")).toEqual([
			`${TILE_CAR}: the candidate's bytes are not the ones the snapshot judged`,
		]);
		expect(fileToolchainFindings(t, TILE_CAR, "other", "h-car")).toEqual([
			`${TILE_CAR}: the release's bytes are not the ones the snapshot judged`,
		]);
	});

	test("a property list with one more differing key is a finding", () => {
		const t = toolchain();
		t.plists.host[TILE_INFO] = keys("host", { CFBundleVersion: "sha256:2" });
		expect(fileToolchainFindings(t, TILE_INFO, "r-info", "h-info")).toEqual([
			`${TILE_INFO}: CFBundleVersion differs and the cause does not cover it`,
		]);
	});

	test("a file outside the cause is not its to judge, and a cause that does not hold accepts nothing", () => {
		const t = toolchain();
		expect(
			fileToolchainFindings(t, "Contents/Resources/bin/yen", "a", "b"),
		).toBeNull();
		t.findings = ["names the reference toolchain 27A00/26A00"];
		expect(fileToolchainFindings(t, TILE_CAR, "r-car", "h-car")).toEqual([
			"names the reference toolchain 27A00/26A00",
		]);
	});
});

describe("a bundle's CodeResources", () => {
	test("stands when the entries that differ are exactly the covered files it seals", () => {
		expect(
			fileToolchainFindings(toolchain(), TILE_SEAL, "r-seal", "h-seal"),
		).toEqual([]);
	});

	test("one more changed entry is a finding", () => {
		const t = toolchain();
		const facts = t.facts.host[TILE_SEAL];
		if (facts)
			facts.seals = sealFacts(
				seal({ "Resources/Assets.car": "HOST", "Resources/extra.png": "NEW" }),
			);
		const reference = t.facts.reference[TILE_SEAL];
		if (reference)
			reference.seals = sealFacts(
				seal({ "Resources/Assets.car": "REF", "Resources/extra.png": "OLD" }),
			);
		expect(fileToolchainFindings(t, TILE_SEAL, "r-seal", "h-seal")).toEqual([
			`${TILE_SEAL}: the sealed entries that differ are ["Resources/Assets.car","Resources/extra.png"], not the covered ["Resources/Assets.car"]`,
		]);
	});

	test("another rule is a finding", () => {
		const t = toolchain();
		const facts = t.facts.host[TILE_SEAL];
		if (facts)
			facts.seals = sealFacts(
				seal({ "Resources/Assets.car": "HOST" }, "<false/>"),
			);
		expect(fileToolchainFindings(t, TILE_SEAL, "r-seal", "h-seal")).toEqual([
			`${TILE_SEAL}: a rule or another part than the sealed entries differs`,
		]);
	});

	test("a record that cannot be read fails closed", () => {
		expect(() =>
			sealFacts(
				"<plist>\n<dict>\n\t<key>files</key>\n\t<dict>\n\t\t<string>x</string>\n\t</dict>\n</dict>\n</plist>\n",
			),
		).toThrow("CodeResources");
	});

	test("the guest CLI static judge reads the cause: the committed table has no finding", () => {
		expect(staticFindings(staticTable(ROOT))).toEqual([]);
		const tile = staticTable(ROOT).filter((e) => e.path.startsWith(TILE));
		expect(
			tile
				.filter((e) => e.result !== "equal" && !e.judged_by)
				.map((e) => [e.path, e.cause]),
		).toEqual(
			[TILE_INFO, TILE_CAR, TILE_SEAL]
				.sort()
				.map((p) => [p, "toolchain:27B52-27C47"]),
		);
	});
});

// ------------------------------------------------------------ the catalog reader

describe("the catalog reader", () => {
	test("is the dump's own DumpToolVersion", () => {
		expect(
			catalogReader([
				{ AssetStorageVersion: "Xcode 27.3", DumpToolVersion: 1011.5 },
				{ RenditionName: "x" },
			]),
		).toBe("1011.5");
	});

	test("a dump without exactly one header with a DumpToolVersion fails closed", () => {
		expect(() => catalogReader([{ AssetStorageVersion: "x" }])).toThrow(
			"DumpToolVersion",
		);
		expect(() => catalogReader([{ RenditionName: "x" }])).toThrow(
			"DumpToolVersion",
		);
	});

	test("the snapshot records the reader beside each catalog digest", () => {
		const snap = JSON.parse(
			readFileSync(join(ROOT, "rebuild/tracked/bundle-snapshot.json"), "utf8"),
		) as Record<
			"host" | "reference",
			{ catalog_sha256?: string; catalog_reader?: string }[]
		>;
		const catalogs = [...snap.host, ...snap.reference].filter(
			(e) => e.catalog_sha256 !== undefined,
		);
		expect(catalogs.length).toBe(4);
		for (const e of catalogs) expect(e.catalog_reader).toMatch(/^\d+(\.\d+)*$/);
	});
});
