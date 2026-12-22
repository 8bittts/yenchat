// A candidate root's vendored binaries are judged against the pins of the
// commit it builds: the UUIDs of a bundled tool must be those of the root's
// input copy, accepted only when that copy's digest is the commit's pin
// (`_docs/16-rebuild.md` → Candidate root).

import { describe, expect, test } from "bun:test";
import type { MachoFacts } from "../scripts/rebuild/lib/build-audit";
import {
	type VendoredCopy,
	vendoredCopies,
} from "../scripts/rebuild/lib/build-maps";
import { rootVendoredMap } from "../scripts/rebuild/lib/build-root";
import { vendoredFindings } from "../scripts/rebuild/lib/candidate-root-check";

const ZMX = "Contents/Resources/bin/zmx";
const OTHER_ZMX = "94D7B6F7-EBE6-3278-8C40-4808B21FB20C";
const PINNED_ZMX = "4A589DBC-8B62-36EF-A8FD-7229F7F5B744";
const PIN = "a".repeat(64);

const pins: [string, string][] = [["zmx/zmx", PIN]];
const arm = (uuid: string) => ({ arch: "arm64", uuid });

const pinnedCopy = (path: string): VendoredCopy | null =>
	path === "zmx/zmx" ? { sha256: PIN, uuids: [arm(PINNED_ZMX)] } : null;

const built = (uuids: MachoFacts["uuids"]): MachoFacts[] => [
	{ path: ZMX, archs: ["arm64"], linked: [], rpaths: [], uuids },
];

const audit = (uuids: MachoFacts["uuids"], copy = pinnedCopy) =>
	vendoredCopies(built(uuids), pins, copy).findings;

describe("a candidate's vendored binaries follow its commit's pins", () => {
	test("the bundle's pinned copy passes, and a zmx whose UUID is not the pinned input's fails", () => {
		expect(audit([arm(PINNED_ZMX)])).toEqual([]);
		expect(audit([arm(OTHER_ZMX)]).map((f) => [f.reason, f.where])).toEqual([
			["link-map-uuid", ZMX],
		]);
	});

	test("the bundled file must have exactly the copy's architectures and UUIDs", () => {
		const intel = { arch: "x86_64", uuid: OTHER_ZMX };
		expect(audit([])).toHaveLength(1);
		expect(audit([arm(PINNED_ZMX), intel])).toHaveLength(1);
		const both = () => ({ sha256: PIN, uuids: [intel, arm(PINNED_ZMX)] });
		expect(audit([arm(PINNED_ZMX), intel], both)).toEqual([]);
		expect(audit([arm(PINNED_ZMX)], both)).toHaveLength(1);
		expect(audit([], () => ({ sha256: PIN, uuids: [] }))).toHaveLength(1);
	});

	test("an input copy whose digest is not the commit's pin fails, and so does a missing one", () => {
		const other = (): VendoredCopy => ({
			sha256: "b".repeat(64),
			uuids: [arm(PINNED_ZMX)],
		});
		expect(audit([arm(PINNED_ZMX)], other)[0]?.detail).toContain(
			"the commit pins",
		);
		expect(audit([arm(PINNED_ZMX)], () => null)[0]?.detail).toContain(
			"no input copy",
		);
	});

	test("a pinned tool the bundle lacks fails", () => {
		const { findings } = vendoredCopies([], pins, pinnedCopy);
		expect(findings.map((f) => [f.where, f.detail])).toEqual([
			[ZMX, "the bundle lacks vendored zmx/zmx"],
		]);
	});

	test("the accepted copies are recorded with their bundle path, digest and UUIDs", () => {
		const of = (copy: typeof pinnedCopy) =>
			vendoredCopies(built([arm(PINNED_ZMX)]), pins, copy).accepted;
		expect(of(pinnedCopy)).toEqual([
			{ path: ZMX, sha256: PIN, uuids: [arm(PINNED_ZMX)] },
		]);
		expect(of(() => null)).toEqual([]);
	});

	test("the committed audit must record each pinned copy with the commit's digest", () => {
		expect(vendoredFindings(pins, [{ path: ZMX, sha256: PIN }])).toEqual([]);
		expect(vendoredFindings(pins, [])).toEqual([
			`the audit records no pinned copy of ${ZMX}`,
		]);
		expect(
			vendoredFindings(pins, [{ path: ZMX, sha256: "b".repeat(64) }])[0],
		).toContain("the commit pins");
		expect(vendoredFindings([], [])).toEqual([
			"the commit pins no vendored binary",
		]);
	});

	test("the dependency map lists the root's vendored files, and a pinned file with another digest stops it", () => {
		const provided = [
			{ name: "zmx/zmx", sha256: PIN },
			{ name: "zmx/.version", sha256: "c".repeat(64) },
		];
		expect(rootVendoredMap(pins, provided)).toEqual([
			{ path: "vendor/zmx/.version", sha256: "c".repeat(64) },
			{ path: "vendor/zmx/zmx", sha256: PIN },
		]);
		expect(() =>
			rootVendoredMap(pins, [{ name: "zmx/zmx", sha256: "d".repeat(64) }]),
		).toThrow("its pin is");
		expect(() => rootVendoredMap(pins, [])).toThrow("is missing");
	});
});
