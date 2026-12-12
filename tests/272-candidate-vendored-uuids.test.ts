// A candidate root's vendored binaries are judged against the pins of the
// commit it builds, never the reference release's: the declared UUIDs of a
// vendored path come from the root's input copy, accepted only when that
// copy's digest is the commit's pin. Every other prebuilt copy (Sparkle)
// keeps the release link map (`_docs/16-rebuild.md` → Candidate root).

import { describe, expect, test } from "bun:test";
import {
	type DeclaredMacho,
	linkMapFindings,
	type MachoFacts,
} from "../scripts/rebuild/lib/build-audit";
import {
	candidateLinkMap,
	type VendoredCopy,
} from "../scripts/rebuild/lib/build-maps";
import { rootVendoredMap } from "../scripts/rebuild/lib/build-root";

const ZMX = "Contents/Resources/bin/zmx";
const SPARKLE = "Contents/Frameworks/Sparkle.framework/Versions/B/Sparkle";
const RELEASE_ZMX = "94D7B6F7-EBE6-3278-8C40-4808B21FB20C";
const PINNED_ZMX = "4A589DBC-8B62-36EF-A8FD-7229F7F5B744";
const SPARKLE_UUID = "11111111-2222-3333-4444-555555555555";
const PIN = "a".repeat(64);

const release: DeclaredMacho[] = [
	{
		path: ZMX,
		linked: [],
		uuids: [{ arch: "arm64", uuid: RELEASE_ZMX }],
		uuid_must_match: true,
	},
	{
		path: SPARKLE,
		linked: [],
		uuids: [{ arch: "arm64", uuid: SPARKLE_UUID }],
		uuid_must_match: true,
	},
];

const pins: [string, string][] = [["zmx/zmx", PIN]];

const pinnedCopy = (path: string): VendoredCopy | null =>
	path === "zmx/zmx"
		? { sha256: PIN, uuids: [{ arch: "arm64", uuid: PINNED_ZMX }] }
		: null;

function built(zmx: string, sparkle = SPARKLE_UUID): MachoFacts[] {
	const facts = (path: string, uuid: string): MachoFacts => ({
		path,
		archs: ["arm64"],
		linked: [],
		rpaths: [],
		uuids: [{ arch: "arm64", uuid }],
	});
	return [facts(ZMX, zmx), facts(SPARKLE, sparkle)];
}

function audit(machos: MachoFacts[], copy = pinnedCopy) {
	const map = candidateLinkMap(release, pins, copy);
	return [...map.findings, ...linkMapFindings(machos, map.declared)];
}

describe("a candidate's vendored binaries follow its commit's pins", () => {
	test("the bundle's pinned copy passes, and a zmx whose UUID is not the pinned input's fails", () => {
		expect(audit(built(PINNED_ZMX))).toEqual([]);
		const wrong = audit(built(RELEASE_ZMX));
		expect(wrong.map((f) => [f.reason, f.where])).toEqual([
			["link-map-uuid", ZMX],
		]);
	});

	test("an input copy whose digest is not the commit's pin fails, and so does a missing one", () => {
		const other = (path: string): VendoredCopy | null => {
			const copy = pinnedCopy(path);
			return copy ? { ...copy, sha256: "b".repeat(64) } : null;
		};
		const unpinned = audit(built(PINNED_ZMX), other);
		expect(unpinned.some((f) => f.detail.includes("the commit pins"))).toBe(
			true,
		);
		const missing = audit(built(PINNED_ZMX), () => null);
		expect(missing.some((f) => f.detail.includes("no input copy"))).toBe(true);
	});

	test("Sparkle still compares with the release link map", () => {
		const map = candidateLinkMap(release, pins, pinnedCopy);
		expect(map.declared.find((d) => d.path === SPARKLE)).toEqual(release[1]);
		const findings = audit(built(PINNED_ZMX, PINNED_ZMX));
		expect(findings.map((f) => [f.reason, f.where])).toEqual([
			["link-map-uuid", SPARKLE],
		]);
	});

	test("a pinned tool the release link map does not list fails", () => {
		const map = candidateLinkMap(release, [["fd/fd", PIN]], () => ({
			sha256: PIN,
			uuids: [{ arch: "arm64", uuid: PINNED_ZMX }],
		}));
		expect(map.findings.map((f) => f.where)).toEqual([
			"Contents/Resources/bin/fd",
		]);
	});

	test("the accepted copies are recorded with their bundle path, digest and UUIDs", () => {
		const map = candidateLinkMap(release, pins, pinnedCopy);
		expect(map.accepted).toEqual([
			{ path: ZMX, sha256: PIN, uuids: [{ arch: "arm64", uuid: PINNED_ZMX }] },
		]);
		expect(candidateLinkMap(release, pins, () => null).accepted).toEqual([]);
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
