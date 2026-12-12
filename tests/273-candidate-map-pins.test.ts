// 88 judges a candidate's vendored binaries against the pins of the commit
// it built, never the reference release's: the reference map's value for a
// vendored path is replaced by the commit's pin (its digest) and the UUIDs of
// the pinned copy the audit recorded, only once the copy's digest is the pin.
// Every other row keeps the reference value (`_docs/16-rebuild.md` →
// Candidate root).

import { describe, expect, test } from "bun:test";
import type { Row } from "../scripts/lib/rebuild-data";
import {
	causeFindings,
	MAP_CAUSES,
	mapDifferences,
	pinnedReferenceMap,
} from "../scripts/rebuild/lib/candidate-root-check";

const ZMX = "Contents/Resources/bin/zmx";
const SPARKLE = "Contents/Frameworks/Sparkle.framework/Versions/B/Sparkle";
const REF_SHA = "5".repeat(64);
const PIN = "2".repeat(64);
const REF_UUID = [
	{ arch: "arm64", uuid: "94D7B6F7-EBE6-3278-8C40-4808B21FB20C" },
];
const PIN_UUID = [
	{ arch: "arm64", uuid: "4A589DBC-8B62-36EF-A8FD-7229F7F5B744" },
];
const SPARKLE_UUID = [
	{ arch: "arm64", uuid: "11111111-2222-3333-4444-555555555555" },
];

const macho = (subject: string, uuids: unknown): Row => ({
	archs: ["arm64"],
	id: `DLM-macho.${subject}`,
	kind: "macho",
	linked: [],
	rpaths: [],
	subject,
	uuids,
});
const vendored = (sha256: string): Row => ({
	id: "DLM-vendor.zmx",
	kind: "vendored",
	sha256,
	subject: "vendor/zmx/zmx",
});

const reference: Row[] = [
	vendored(REF_SHA),
	macho(ZMX, REF_UUID),
	macho(SPARKLE, SPARKLE_UUID),
];
const pins: [string, string][] = [["zmx/zmx", PIN]];
const copies = [{ path: ZMX, sha256: PIN, uuids: PIN_UUID }];

const differences = (candidate: Row[], judged: Row[]) =>
	mapDifferences(candidate, judged).map((d) => `${d.subject}/${d.field}`);

describe("88 judges vendored binaries against the built commit's pins", () => {
	test("the commit's pinned zmx is no difference; Sparkle keeps the reference value", () => {
		const judged = pinnedReferenceMap(reference, pins, copies);
		expect(judged.findings).toEqual([]);
		const candidate = [
			vendored(PIN),
			macho(ZMX, PIN_UUID),
			macho(SPARKLE, SPARKLE_UUID),
		];
		expect(differences(candidate, judged.rows)).toEqual([]);
		expect(judged.rows.find((r) => r.subject === SPARKLE)).toEqual(
			reference[2] as Row,
		);
		const otherSparkle = [
			vendored(PIN),
			macho(ZMX, PIN_UUID),
			macho(SPARKLE, PIN_UUID),
		];
		expect(differences(otherSparkle, judged.rows)).toEqual([
			`${SPARKLE}/uuids`,
		]);
	});

	test("a root built with the reference zmx for this commit fails", () => {
		const judged = pinnedReferenceMap(reference, pins, copies);
		const candidate = [
			vendored(REF_SHA),
			macho(ZMX, REF_UUID),
			macho(SPARKLE, SPARKLE_UUID),
		];
		const found = mapDifferences(candidate, judged.rows);
		expect(found.map((d) => `${d.subject}/${d.field}`)).toEqual([
			`${ZMX}/uuids`,
			"vendor/zmx/zmx/sha256",
		]);
		expect(
			causeFindings(found, MAP_CAUSES).filter((f) => f.includes("has no cause"))
				.length,
		).toBe(2);
	});

	test("a recorded copy with another digest, or none, is a finding and the reference value stays", () => {
		const other = pinnedReferenceMap(reference, pins, [
			{ ...copies[0], sha256: REF_SHA } as (typeof copies)[0],
		]);
		expect(other.findings.some((f) => f.includes("the commit pins"))).toBe(
			true,
		);
		expect(other.rows.find((r) => r.subject === ZMX)?.uuids).toEqual(REF_UUID);
		const none = pinnedReferenceMap(reference, pins, []);
		expect(
			none.findings.some((f) => f.includes("records no pinned copy")),
		).toBe(true);
		const missing = pinnedReferenceMap(reference, [["fd/fd", PIN]], copies);
		expect(missing.findings.some((f) => f.includes("vendor/fd/fd"))).toBe(true);
	});
});
