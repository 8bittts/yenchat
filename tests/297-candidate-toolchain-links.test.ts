// The candidate audit's link map under the candidate toolchain (`_docs/16-rebuild.md`
// → Candidate root): the comparison of linked libraries drops each library's
// version, weak entries included, and the build-toolchain cause of the three
// thumbnail tools' UUIDs holds only for its toolchain pair and only while the
// candidate root and the tracked host build give the same UUIDs.
// Fixtures only, except the check of the committed record.

import { describe, expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import {
	type DeclaredMacho,
	installName,
	linkMapFindings,
	type MachoFacts,
} from "../scripts/rebuild/lib/build-audit";
import {
	TOOLCHAIN_UUIDS,
	type ToolchainUuids,
	toolchainUuidMap,
	toolchainUuidRecord,
} from "../scripts/rebuild/lib/toolchain-uuids";

const ROOT = join(import.meta.dir, "..");
const EXE = "Contents/MacOS/yen";
const PDF = "Contents/Resources/bin/yen-pdfthumb";
const SVG = "Contents/Resources/bin/yen-svgthumb";
const ZMX = "Contents/Resources/bin/zmx";
const REF = { xcode_build: "27B52", sdk_build: "26B118" };
const HOST = { xcode_build: "27C47", sdk_build: "26C57" };
const uuid = (u: string) => [{ arch: "arm64", uuid: u }];

const macho = (path: string, linked: string[], u = "C"): MachoFacts => ({
	path,
	archs: ["arm64"],
	linked,
	rpaths: [],
	uuids: uuid(u),
});
const declared = (
	path: string,
	linked: string[],
	u = "R",
	must = false,
): DeclaredMacho => ({ path, linked, uuids: uuid(u), uuid_must_match: must });

describe("linked libraries without their versions", () => {
	const METAL = "/usr/lib/swift/libswiftMetal.dylib";
	const FOUNDATION =
		"/System/Library/Frameworks/Foundation.framework/Versions/C/Foundation";
	const links = (have: string[], want: string[]) =>
		linkMapFindings([macho(EXE, have)], [declared(EXE, want)]);

	test("a weak link whose only change is the current version passes", () => {
		expect(installName(`${METAL} 384.7.0, weak`)).toBe(`${METAL}, weak`);
		expect(
			links([`${METAL} 384.7.0, weak`], [`${METAL} 383.1.0, weak`]),
		).toEqual([]);
	});

	test("a link that changes from weak to strong or back fails", () => {
		expect(links([`${METAL} 384.7.0`], [`${METAL} 383.1.0, weak`])).toEqual([
			{
				reason: "undeclared-link",
				where: EXE,
				detail: `links ${METAL}, which the declared link map does not list`,
			},
		]);
		expect(links([`${METAL} 384.7.0, weak`], [`${METAL} 383.1.0`])).toEqual([
			{
				reason: "undeclared-link",
				where: EXE,
				detail: `links ${METAL}, weak, which the declared link map does not list`,
			},
		]);
	});

	test("a different or an added library fails", () => {
		expect(
			links(
				[`${FOUNDATION} 5027.1.8`, "/usr/lib/libz.1.dylib 1.2.12, weak"],
				[`${FOUNDATION} 5027.1.8`],
			).map((f) => f.detail),
		).toEqual([
			"links /usr/lib/libz.1.dylib, weak, which the declared link map does not list",
		]);
	});

	test("a strong link behaves as before", () => {
		expect(installName(`${FOUNDATION} 5027.1.8`)).toBe(FOUNDATION);
		expect(
			links([`${FOUNDATION} 5100.0.0`], [`${FOUNDATION} 5027.1.8`]),
		).toEqual([]);
	});
});

describe("the build-toolchain cause of the thumbnail tools' UUIDs", () => {
	const release = () => [
		declared(PDF, [], "P-REF", true),
		declared(SVG, [], "S-REF", true),
		declared(ZMX, [], "Z-PIN", true),
		declared(EXE, [], "E-REF", false),
	];
	const candidate = () => [
		macho(PDF, [], "P-NEW"),
		macho(SVG, [], "S-NEW"),
		macho(ZMX, [], "Z-PIN"),
		macho(EXE, [], "E-NEW"),
	];
	const record = (): ToolchainUuids =>
		toolchainUuidRecord({
			declared: release(),
			candidate: candidate(),
			trackedHost: candidate(),
			reference: REF,
			host: HOST,
		});
	const judged = (
		r: ToolchainUuids | null,
		machos = candidate(),
		toolchains = { reference: REF, host: HOST },
	) => {
		const map = toolchainUuidMap(release(), r, toolchains);
		return [...map.findings, ...linkMapFindings(machos, map.declared)];
	};

	test("the generator lists each path whose UUID must match and does not, with both UUID sets", () => {
		expect(record()).toEqual({
			cause: expect.any(String),
			reference: REF,
			host: HOST,
			paths: {
				[PDF]: {
					reference: uuid("P-REF"),
					candidate: uuid("P-NEW"),
					tracked_host: uuid("P-NEW"),
				},
				[SVG]: {
					reference: uuid("S-REF"),
					candidate: uuid("S-NEW"),
					tracked_host: uuid("S-NEW"),
				},
			},
		});
	});

	test("the generator refuses when the candidate root and the tracked host build differ", () => {
		const host = candidate().map((m) =>
			m.path === SVG ? macho(SVG, [], "S-OTHER") : m,
		);
		expect(() =>
			toolchainUuidRecord({
				declared: release(),
				candidate: candidate(),
				trackedHost: host,
				reference: REF,
				host: HOST,
			}),
		).toThrow(
			`${SVG}: the candidate root and the tracked host build give other UUIDs`,
		);
	});

	test("the cause holds for exactly its paths, so the audit passes", () => {
		expect(judged(record())).toEqual([]);
	});

	test("without the cause, each path is a link-map-uuid finding", () => {
		expect(judged(null).map((f) => `${f.reason} ${f.where}`)).toEqual([
			`link-map-uuid ${PDF}`,
			`link-map-uuid ${SVG}`,
		]);
	});

	test("any other path whose UUID must match and does not is a finding", () => {
		const machos = candidate().map((m) =>
			m.path === ZMX ? macho(ZMX, [], "Z-OTHER") : m,
		);
		expect(
			judged(record(), machos).map((f) => `${f.reason} ${f.where}`),
		).toEqual([`link-map-uuid ${ZMX}`]);
	});

	test("a root whose UUID is not the recorded candidate's fails", () => {
		const machos = candidate().map((m) =>
			m.path === PDF ? macho(PDF, [], "P-THIRD") : m,
		);
		expect(
			judged(record(), machos).map((f) => `${f.reason} ${f.where}`),
		).toEqual([`link-map-uuid ${PDF}`]);
	});

	test("the cause does not hold when the recorded tracked host build differs", () => {
		const r = record();
		(r.paths[SVG] as ToolchainUuids["paths"][string]).tracked_host =
			uuid("S-OTHER");
		const f = judged(r);
		expect(f.map((x) => `${x.reason} ${x.where}`)).toEqual([
			`link-map-uuid ${SVG}`,
			`link-map-uuid ${SVG}`,
		]);
		expect(f[0]?.detail).toBe(
			"the toolchain cause does not hold: the candidate root and the tracked host build give other UUIDs",
		);
	});

	test("the cause does not hold when the release's UUIDs are not the recorded reference's", () => {
		const r = record();
		(r.paths[PDF] as ToolchainUuids["paths"][string]).reference =
			uuid("P-ELSE");
		expect(judged(r).map((x) => x.detail)).toContain(
			"the toolchain cause does not hold: the release's UUIDs are not the recorded reference's",
		);
	});

	test("the cause holds only for its toolchain pair", () => {
		for (const toolchains of [
			{ reference: { xcode_build: "27A1", sdk_build: "26A1" }, host: HOST },
			{ reference: REF, host: { xcode_build: "27D1", sdk_build: "26D1" } },
		]) {
			const f = judged(record(), candidate(), toolchains);
			expect(f.map((x) => `${x.reason} ${x.where}`).sort()).toEqual([
				`link-map-uuid ${PDF}`,
				`link-map-uuid ${PDF}`,
				`link-map-uuid ${SVG}`,
				`link-map-uuid ${SVG}`,
			]);
			expect(f[0]?.detail).toContain("the toolchain cause does not hold");
		}
	});
});

describe("the committed toolchain UUID cause", () => {
	test("names exactly the three thumbnail tools between 27B52 / SDK 26B118 and 27C47 / SDK 26C57", () => {
		const file = join(ROOT, TOOLCHAIN_UUIDS);
		expect(existsSync(file)).toBe(true);
		const r = JSON.parse(readFileSync(file, "utf8")) as ToolchainUuids;
		expect(r.reference).toEqual(REF);
		expect(r.host).toEqual(HOST);
		expect(Object.keys(r.paths)).toEqual([
			"Contents/Resources/bin/yen-pdfthumb",
			"Contents/Resources/bin/yen-svgthumb",
			"Contents/Resources/bin/yen-vidthumb",
		]);
		for (const p of Object.values(r.paths)) {
			expect(p.candidate).toEqual(p.tracked_host);
			expect(p.candidate).not.toEqual(p.reference);
		}
	});
});
