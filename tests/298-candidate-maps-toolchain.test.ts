// The candidate maps under the candidate toolchain (`_docs/16-rebuild.md` →
// Candidate root → Build toolchain): the engine library's embedded Metal
// shader library is the one code difference a toolchain cause may cover, and
// only with a second build on the same toolchain as proof; linked libraries
// are compared without versions only when the recorded toolchains differ;
// the thumbnail tools' UUIDs follow the 87 toolchain cause. Fixtures only.

import { describe, expect, test } from "bun:test";
import {
	clmRows,
	codeFindings,
	mapDifferences,
	toolchainUuidRows,
} from "../scripts/rebuild/lib/candidate-root-check";
import type { CodeDifference } from "../scripts/rebuild/lib/engine-code";
import {
	type EngineShaderCause,
	metallibExtent,
	SHADER_MEMBER,
	SHADER_SECTION,
	shaderCauseFindings,
	shaderCauseRecord,
} from "../scripts/rebuild/lib/engine-shader-cause";
import {
	type ToolchainUuids,
	toolchainUuidRecord,
} from "../scripts/rebuild/lib/toolchain-uuids";

const REF = { xcode_build: "27B52", sdk_build: "26B118" };
const HOST = { xcode_build: "27C47", sdk_build: "26C57" };
const TOOLCHAINS = { reference: REF, host: HOST };

/** A section with filler around one metallib container of `length` bytes at `offset`. */
function section(offset: number, length: number, fill: number, size = 4096) {
	const b = Buffer.alloc(size, 0x11);
	b.write("MTLB", offset, "latin1");
	b.writeBigUInt64LE(BigInt(length), offset + 0x10);
	b.fill(fill, offset + 0x58, Math.min(size, offset + length));
	return b;
}

const code = (differing: Record<string, string[]>): CodeDifference => ({
	bytes: 1000,
	differing,
	members: 277,
	members_only_one_side: 0,
});
const SHADER_ONLY = { [SHADER_SECTION]: [SHADER_MEMBER] };

const input = (over: Record<string, unknown> = {}) => ({
	declaredSection: section(1024, 512, 0xaa),
	rebuiltSection: section(1024, 512, 0xbb),
	secondSection: section(1024, 512, 0xbb),
	declaredToRebuilt: code(SHADER_ONLY),
	rebuiltToSecond: code({}),
	libraries: { declared: "sha256:d", first: "sha256:f", second: "sha256:s" },
	reference: REF,
	host: HOST,
	...over,
});

describe("the embedded Metal library's extent", () => {
	test("comes from the container's own header: its magic and its length field", () => {
		expect(metallibExtent(section(1024, 512, 0xaa))).toEqual({
			offset: 1024,
			length: 512,
		});
	});

	test("a section with no container, or a length past the section's end, has none", () => {
		expect(() => metallibExtent(Buffer.alloc(4096, 0x11))).toThrow(
			"no embedded Metal library",
		);
		expect(() => metallibExtent(section(3900, 512, 0xaa))).toThrow(
			"no embedded Metal library",
		);
	});
});

describe("the generator of the shader cause", () => {
	test("records the member, the section, the container and the differing bytes", () => {
		const r = shaderCauseRecord(input());
		expect(r.member).toBe(SHADER_MEMBER);
		expect(r.section).toBe(SHADER_SECTION);
		expect(r.container).toEqual({ magic: "MTLB", offset: 1024, length: 512 });
		expect(r.differing_bytes).toBe(512 - 0x58);
		expect([r.first_differing, r.last_differing]).toEqual([
			1024 + 0x58,
			1024 + 511,
		]);
		expect(r.second_build).toEqual({
			code_differing: {},
			section_equal: true,
		});
		expect(r.not_proven).toContain("same picture");
	});

	test("refuses a differing byte outside the container", () => {
		const rebuilt = section(1024, 512, 0xbb);
		rebuilt[100] = 0x22;
		expect(() =>
			shaderCauseRecord(
				input({ rebuiltSection: rebuilt, secondSection: rebuilt }),
			),
		).toThrow("a differing byte lies outside the embedded Metal library");
	});

	test("refuses when any other member or section differs", () => {
		for (const differing of [
			{ ...SHADER_ONLY, "__TEXT,__text": ["yen_zcu.o"] },
			{ [SHADER_SECTION]: [SHADER_MEMBER, "other.o"] },
			{ ...SHADER_ONLY, relocations: ["yen_zcu.o"] },
		])
			expect(() =>
				shaderCauseRecord(input({ declaredToRebuilt: code(differing) })),
			).toThrow("differs outside yen_zcu.o __TEXT,__const");
	});

	test("refuses sections of other sizes", () => {
		expect(() =>
			shaderCauseRecord(
				input({ rebuiltSection: section(1024, 512, 0xbb, 4097) }),
			),
		).toThrow("the sections have other sizes");
	});

	test("refuses when the second build's code or shader bytes differ from the first's", () => {
		expect(() =>
			shaderCauseRecord(
				input({ rebuiltToSecond: code({ "__TEXT,__text": ["a.o"] }) }),
			),
		).toThrow("the second build's code differs from the first build's");
		expect(() =>
			shaderCauseRecord(input({ secondSection: section(1024, 512, 0xcc) })),
		).toThrow("the second build's code differs from the first build's");
	});
});

describe("the shader cause in 88", () => {
	const receipt: {
		first: string;
		second?: string | undefined;
		declared: string;
	} = {
		first: "sha256:f",
		second: "sha256:s",
		declared: "sha256:d",
	};
	const judged = (
		r: EngineShaderCause | null,
		over: Partial<typeof receipt> = {},
		toolchains = TOOLCHAINS,
	) => shaderCauseFindings(r, { ...receipt, ...over }, toolchains);

	test("when it holds, it covers exactly the shader section of yen_zcu.o", () => {
		const j = judged(shaderCauseRecord(input()));
		expect(j.findings).toEqual([]);
		expect(codeFindings(code(SHADER_ONLY), j.covered)).toEqual([]);
		expect(
			codeFindings(
				code({ [SHADER_SECTION]: [SHADER_MEMBER, "other.o"] }),
				j.covered,
			),
		).toEqual([
			`the rebuilt engine library holds other bytes in ${SHADER_SECTION}: ${SHADER_MEMBER}, other.o`,
		]);
	});

	test("without the cause the shader bytes stay a finding", () => {
		const j = judged(null);
		expect(j.covered).toBeNull();
		expect(codeFindings(code(SHADER_ONLY), j.covered)).toEqual([
			`the rebuilt engine library holds other bytes in ${SHADER_SECTION}: ${SHADER_MEMBER}`,
		]);
	});

	test("it holds only for its toolchain pair", () => {
		const j = judged(
			shaderCauseRecord(input()),
			{},
			{
				reference: { xcode_build: "27A1", sdk_build: "26A1" },
				host: HOST,
			},
		);
		expect(j.covered).toBeNull();
		expect(j.findings[0]).toContain("the engine shader cause does not hold");
	});

	test("it holds only for the libraries the receipts and the declaration name", () => {
		for (const over of [
			{ first: "sha256:x" },
			{ second: "sha256:x" },
			{ declared: "sha256:x" },
		]) {
			const j = judged(shaderCauseRecord(input()), over);
			expect(j.covered).toBeNull();
			expect(j.findings).toHaveLength(1);
		}
	});

	test("it does not hold without the second build's library in the record", () => {
		const r = shaderCauseRecord(
			input({
				libraries: { declared: "sha256:d", first: "sha256:f", second: "" },
			}),
		);
		const j = judged(r, { second: undefined });
		expect(j.covered).toBeNull();
		expect(j.findings).toEqual([
			"the engine shader cause does not hold: the record names no second build's library",
		]);
	});

	test("the committed tree keeps one build, so the record alone carries the second build", () => {
		// tests/243: the tree holds no file of a later build; a second receipt,
		// when one is committed, must name the recorded library.
		expect(
			judged(shaderCauseRecord(input()), { second: undefined }).covered,
		).not.toBeNull();
	});
});

describe("linked libraries in 88", () => {
	const row = (linked: string[], side: string) => ({
		id: `DLM-macho.${side}`,
		kind: "macho",
		subject: "Contents/MacOS/yen",
		archs: ["arm64"],
		linked,
		rpaths: [],
		uuids: [],
	});
	const METAL = "/usr/lib/swift/libswiftMetal.dylib";
	const APPKIT =
		"/System/Library/Frameworks/AppKit.framework/Versions/C/AppKit";
	const cand = [row([`${APPKIT} 2775.30.113`, `${METAL} 384.7.0, weak`], "c")];
	const ref = [row([`${APPKIT} 2775.20.133`, `${METAL} 383.1.0, weak`], "r")];

	test("on one toolchain pair, a moved version is still a difference", () => {
		expect(mapDifferences(cand, ref, { versionFree: false })).toEqual([
			{ group: "macho", subject: "Contents/MacOS/yen", field: "linked" },
		]);
	});

	test("across toolchains, only install names and weak flags count", () => {
		expect(mapDifferences(cand, ref, { versionFree: true })).toEqual([]);
		const strong = [row([`${APPKIT} 2775.30.113`, `${METAL} 384.7.0`], "c")];
		expect(mapDifferences(strong, ref, { versionFree: true })).toEqual([
			{ group: "macho", subject: "Contents/MacOS/yen", field: "linked" },
		]);
		const added = [
			row(
				[
					`${APPKIT} 2775.30.113`,
					`${METAL} 384.7.0, weak`,
					"/usr/lib/libz.1.dylib 1.2.12",
				],
				"c",
			),
		];
		expect(mapDifferences(added, ref, { versionFree: true })).toEqual([
			{ group: "macho", subject: "Contents/MacOS/yen", field: "linked" },
		]);
	});

	test("the moved versions stay in the map as facts", () => {
		const rows = clmRows(cand, ref, [], { versionFree: true });
		expect(rows[0]?.differs).toEqual([]);
		expect(rows[0]?.linked_versions_moved).toEqual([
			{ library: APPKIT, candidate: "2775.30.113", reference: "2775.20.133" },
			{ library: `${METAL}, weak`, candidate: "384.7.0", reference: "383.1.0" },
		]);
	});
});

describe("the thumbnail tools' UUIDs in 88", () => {
	const PDF = "Contents/Resources/bin/yen-pdfthumb";
	const ZMX = "Contents/Resources/bin/zmx";
	const mrow = (subject: string, uuid: string) => ({
		id: `DLM-macho.${subject}`,
		kind: "macho",
		subject,
		archs: ["arm64"],
		linked: [],
		rpaths: [],
		uuids: [{ arch: "arm64", uuid }],
	});
	const record = (): ToolchainUuids =>
		toolchainUuidRecord({
			declared: [
				{
					path: PDF,
					linked: [],
					uuids: [{ arch: "arm64", uuid: "P-REF" }],
					uuid_must_match: true,
				},
				{
					path: ZMX,
					linked: [],
					uuids: [{ arch: "arm64", uuid: "Z" }],
					uuid_must_match: true,
				},
			],
			candidate: [
				{
					path: PDF,
					archs: ["arm64"],
					linked: [],
					rpaths: [],
					uuids: [{ arch: "arm64", uuid: "P-NEW" }],
				},
				{
					path: ZMX,
					archs: ["arm64"],
					linked: [],
					rpaths: [],
					uuids: [{ arch: "arm64", uuid: "Z" }],
				},
			],
			trackedHost: [
				{
					path: PDF,
					archs: ["arm64"],
					linked: [],
					rpaths: [],
					uuids: [{ arch: "arm64", uuid: "P-NEW" }],
				},
			],
			reference: REF,
			host: HOST,
		});
	const reference = () => [mrow(PDF, "P-REF"), mrow(ZMX, "Z")];

	test("the 87 cause's candidate UUIDs stand for its paths, so the maps agree", () => {
		const r = toolchainUuidRows(reference(), record(), TOOLCHAINS);
		expect(r.findings).toEqual([]);
		const cand = [mrow(PDF, "P-NEW"), mrow(ZMX, "Z")];
		expect(mapDifferences(cand, r.rows, { versionFree: true })).toEqual([]);
	});

	test("any other path whose UUID differs is a difference, and a cause that does not hold is a finding", () => {
		const r = toolchainUuidRows(reference(), record(), TOOLCHAINS);
		const cand = [mrow(PDF, "P-NEW"), mrow(ZMX, "Z-OTHER")];
		expect(mapDifferences(cand, r.rows, { versionFree: true })).toEqual([
			{ group: "macho", subject: ZMX, field: "uuids" },
		]);
		const other = toolchainUuidRows(reference(), record(), {
			reference: REF,
			host: { xcode_build: "27D1", sdk_build: "26D1" },
		});
		expect(other.findings).toHaveLength(1);
		expect(other.rows.find((x) => x.subject === PDF)?.uuids).toEqual([
			{ arch: "arm64", uuid: "P-REF" },
		]);
	});
});
