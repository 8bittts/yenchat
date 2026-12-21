import { afterAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
	type CandidateBuild,
	type LaterBuild,
	linksOf,
	readFirstBuild,
	readLaterBuilds,
	type SealRecord,
	sameBuildFindings,
	sealOf,
} from "../scripts/rebuild/lib/candidate-builds";
import { linkForm } from "../scripts/rebuild/lib/link-variant";
import { PAIR_ROOT } from "./fixtures/candidate-pair";
import { machoOf, variant } from "./fixtures/link-macho";

// The link-variant rule where a later build is judged (`sameBuildFindings`,
// `_docs/16-rebuild.md` → Second build): an app executable whose bytes
// without a signature differ is admitted only when both builds' records hold
// one link form for it, and the first build's executable is the later one
// with the first build's signature record sealed, up to the same bytes.
// The pair fixture is two Xcode 27.2 builds with equal bytes; each test makes
// it a 27.3 pair by editing the records, one fact at a time.

const EXE = "Contents/MacOS/yen";
const SEAL = "Contents/_CodeSignature/CodeResources";
const PLIST = "Contents/Info.plist";
const D = (n: number) => n.toString(16).padStart(64, "0");
const clone = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T;
const FIRST = readFirstBuild(PAIR_ROOT);
const SECOND = readLaterBuilds(PAIR_ROOT)[0] as LaterBuild;
const UNSIGNED = `${EXE}: the files differ without their signatures`;
const CHAIN = [
	`${EXE}: no signature record that differs explains its signature`,
	`${SEAL}: the first build's executable is not the later one with the first build's record sealed`,
];

const temp = mkdtempSync(join(tmpdir(), "yen-309-"));
afterAll(() => rmSync(temp, { recursive: true, force: true }));

interface Pair {
	first: CandidateBuild;
	again: LaterBuild;
}

function seal(b: LaterBuild): SealRecord {
	const found = b.seals[SEAL];
	if (!found) throw new Error("no seal");
	return found;
}

/**
 * The pair as Xcode 27.3 builds it: the executables differ without their
 * signatures, so the later one resealed is not the first, and both records
 * hold one link form.
 */
function linkPair(p: Pair): void {
	const entry = p.again.bundle.entries.find((e) => e.path === EXE);
	if (!entry) throw new Error("no executable");
	entry.unsigned_sha256 = D(1);
	seal(p.again).resealed_sha256 = D(2);
	p.first.bundle.links = {
		[EXE]: { unsigned_sha256: D(10), signed_sha256: D(11), stubs: 1055 },
	};
	p.again.bundle.links = {
		[EXE]: { unsigned_sha256: D(10), signed_sha256: D(12), stubs: 1055 },
	};
	seal(p.again).resealed_link_sha256 = D(11);
}

function judge(edit: (p: Pair) => void): string[] {
	const pair: Pair = { first: clone(FIRST), again: clone(SECOND) };
	linkPair(pair);
	edit(pair);
	return sameBuildFindings(pair.first, pair.again);
}

const linkOf = (b: CandidateBuild) => {
	const found = b.bundle.links?.[EXE];
	if (!found) throw new Error("no link record");
	return found;
};

describe("a later build whose executable is a link variant of the first", () => {
	test("is admitted when both link forms hold", () => {
		expect(judge(() => undefined)).toEqual([]);
	});

	test("the pair fixture, with equal bytes and no link records, is admitted as before", () => {
		expect(sameBuildFindings(clone(FIRST), clone(SECOND))).toEqual([]);
	});
});

describe("a link variant is refused", () => {
	test("when either build has no link record for the executable", () => {
		for (const side of ["first", "again"] as const)
			expect(
				judge((p) => {
					p[side].bundle.links = {};
				}),
			).toContain(UNSIGNED);
	});

	test("when the link forms without signatures differ", () => {
		expect(
			judge((p) => {
				linkOf(p.again).unsigned_sha256 = D(13);
			}),
		).toEqual([
			`${EXE}: the files differ without their signatures, and their link forms differ`,
			// The executable's own finding stands for its signature, as for any Mach-O file.
			CHAIN[1] as string,
		]);
	});

	test("when a link form is missing on one side", () => {
		expect(
			judge((p) => {
				Reflect.deleteProperty(linkOf(p.first), "unsigned_sha256");
			}),
		).toContain(UNSIGNED);
	});

	test("when the resealed later executable is not the first one's link form", () => {
		for (const edit of [
			(p: Pair) => {
				seal(p.again).resealed_link_sha256 = D(14);
			},
			(p: Pair) => {
				Reflect.deleteProperty(seal(p.again), "resealed_link_sha256");
			},
			(p: Pair) => {
				Reflect.deleteProperty(linkOf(p.first), "signed_sha256");
			},
		])
			expect(judge(edit)).toEqual(CHAIN);
	});

	test("when the record's executable holds the record's digest twice, or another record is placed", () => {
		for (const edit of [
			(p: Pair) => {
				seal(p.again).slots = 2;
			},
			(p: Pair) => {
				seal(p.again).placed_sha256 = D(15);
			},
		])
			expect(judge(edit)).toEqual(CHAIN);
	});
});

describe("the link records come from the bundle's bytes", () => {
	function app(name: string, swap: boolean): string {
		const dir = join(temp, name, "YEN.app");
		mkdirSync(join(dir, "Contents/MacOS"), { recursive: true });
		mkdirSync(join(dir, "Contents/_CodeSignature"), { recursive: true });
		writeFileSync(
			join(dir, PLIST),
			'<?xml version="1.0" encoding="UTF-8"?>\n<plist version="1.0"><dict><key>CFBundleExecutable</key><string>yen</string></dict></plist>\n',
		);
		writeFileSync(join(dir, SEAL), `record ${name}\n`);
		writeFileSync(
			join(dir, EXE),
			machoOf(variant(swap, { signed: "<plist/>" })),
		);
		return dir;
	}

	test("both variants of a signed executable have one link form, with and without the signature", () => {
		const entries = [{ path: EXE, type: "macho" as const }];
		const a = linksOf(app("links-a", false), entries, temp)[EXE];
		const b = linksOf(app("links-b", true), entries, temp)[EXE];
		expect(a?.stubs).toBe(5);
		expect(a?.unsigned_sha256).toMatch(/^[0-9a-f]{64}$/);
		expect(b?.unsigned_sha256).toBe(String(a?.unsigned_sha256));
		expect(b?.signed_sha256).toBe(String(a?.signed_sha256));
		expect(a?.unsigned_sha256).not.toBe(String(a?.signed_sha256));
	});

	test("a file that is not a thin arm64 executable has no link record", () => {
		const dir = join(temp, "links-text", "YEN.app");
		mkdirSync(join(dir, "Contents/MacOS"), { recursive: true });
		writeFileSync(join(dir, EXE), "#!/bin/sh\n");
		expect(linksOf(dir, [{ path: EXE, type: "macho" }], temp)).toEqual({});
	});

	test("the resealed executable's link form is the signed file's link form", () => {
		const dir = app("reseal", true);
		const s = sealOf(dir, SEAL, D(1));
		expect(s.slots).toBe(0);
		expect(s.resealed_link_sha256).toBe(
			linkForm(machoOf(variant(true, { signed: "<plist/>" }))).sha256,
		);
	});
});
