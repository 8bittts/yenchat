import { describe, expect, test } from "bun:test";
import {
	linkForm,
	linkVariantProof,
} from "../scripts/rebuild/lib/link-variant";
import {
	BASE,
	codeSlotAt,
	MSGSEND,
	machoOf,
	OBJC_BRANCH,
	OBJC_LOAD,
	OBJC_SELECTOR,
	OBJC_STUBS_AT,
	type Spec,
	STUB_LOAD,
	STUBS_AT,
	UUID_AT,
	variant,
} from "./fixtures/link-macho";

// The link-variant rule (`_docs/16-rebuild.md` → Second build): on Xcode 27.3
// two builds of one commit differ in LC_UUID and in which of two GOT slots that
// bind `_objc_msgSend` each stub loads. A later executable is admitted only
// when every differing byte is in one of those two classes. Each rule is broken
// one fact at a time on small executables `tests/fixtures/link-macho.ts` writes.

const FIRST = machoOf(variant(false));
const LATER = machoOf(variant(true));
const MSGSEND_BINDING = "/usr/lib/libobjc.A.dylib(1) _objc_msgSend";
const hex = (n: number) => `0x${n.toString(16)}`;

/** A copy of `bytes` with the bits `mask` of the byte at `at` changed. */
function flipped(bytes: Buffer, at: number, mask = 0xff): Buffer {
	const out = Buffer.from(bytes);
	out[at] = (out[at] ?? 0) ^ mask;
	return out;
}

const findings = (first: Buffer, later: Buffer) =>
	linkVariantProof(first, later).findings;

describe("a later build that differs only in LC_UUID and in bound stub slots is admitted", () => {
	test("the two variants of the stub slots, with two UUIDs", () => {
		const proof = linkVariantProof(FIRST, LATER);
		expect(proof.findings).toEqual([]);
		expect(proof.facts).toEqual({
			size: FIRST.length,
			differing_bytes: 20,
			uuid_bytes: 16,
			stub_load_bytes: 4,
			stubs: {
				__stubs: { examined: 2, differing: 1 },
				__objc_stubs: { examined: 3, differing: 3 },
			},
			slots: [
				{
					first: hex(BASE + 0x4000),
					later: hex(BASE + 0x4008),
					binding: MSGSEND_BINDING,
					stubs: 1,
				},
				{
					first: hex(BASE + 0x4008),
					later: hex(BASE + 0x4000),
					binding: MSGSEND_BINDING,
					stubs: 3,
				},
			],
		});
	});

	test("equal files, and files that differ in LC_UUID only", () => {
		expect(linkVariantProof(FIRST, FIRST)).toMatchObject({
			findings: [],
			facts: { differing_bytes: 0 },
		});
		const uuid = machoOf({ ...variant(false), uuid: 7 });
		expect(linkVariantProof(FIRST, uuid)).toMatchObject({
			findings: [],
			facts: { differing_bytes: 16, uuid_bytes: 16, stub_load_bytes: 0 },
		});
	});
});

describe("a later build is refused", () => {
	test("for a byte outside LC_UUID and the stubs' GOT loads", () => {
		expect(findings(FIRST, flipped(LATER, 0x3000))).toEqual([
			"0x3000 (__TEXT): a byte outside LC_UUID and the stubs' GOT loads differs",
		]);
		// A library name is a load command, like LC_UUID.
		const name = FIRST.indexOf("libSystem") + 3;
		expect(name).toBeGreaterThan(UUID_AT);
		expect(findings(FIRST, flipped(LATER, name))).toEqual([
			`${hex(name)} (load commands): a byte outside LC_UUID and the stubs' GOT loads differs`,
		]);
	});

	test("for a byte of a stub outside its GOT load", () => {
		// Bit 16 of `ldr x1` is in its offset: the stub still reads.
		const at = OBJC_SELECTOR(1) + 2;
		expect(findings(FIRST, flipped(LATER, at, 0x01))).toEqual([
			`${hex(at)} (__TEXT,__objc_stubs): a byte of the stub at ${hex(BASE + OBJC_STUBS_AT + 32)} outside its GOT load differs`,
		]);
	});

	test("for a stub that loads a slot bound to another symbol", () => {
		const later = machoOf(variant(true, { objc: [2, 2, 2] }));
		expect(findings(FIRST, later)).toEqual(
			[0, 1, 2].map(
				(i) =>
					`the stub at ${hex(BASE + OBJC_STUBS_AT + i * 32)}: slot ${hex(BASE + 0x4008)} binds ${MSGSEND_BINDING} and slot ${hex(BASE + 0x4010)} binds /usr/lib/libobjc.A.dylib(1) _objc_retain`,
			),
		);
	});

	test("for a slot bound to the symbol of another library", () => {
		const imports = [MSGSEND, { ...MSGSEND, library: 2 }];
		const spec = (swap: boolean): Spec => ({
			imports,
			slots: [0, 1],
			stubs: [],
			objc: [swap ? 1 : 0],
			uuid: 1,
		});
		expect(findings(machoOf(spec(false)), machoOf(spec(true)))).toEqual([
			`the stub at ${hex(BASE + OBJC_STUBS_AT)}: slot ${hex(BASE + 0x4000)} binds ${MSGSEND_BINDING} and slot ${hex(BASE + 0x4008)} binds /usr/lib/libSystem.B.dylib(2) _objc_msgSend`,
		]);
	});

	test("for a slot bound as a weak import", () => {
		const imports = [MSGSEND, { ...MSGSEND, weak: true }];
		const spec = (swap: boolean): Spec => ({
			imports,
			slots: [0, 1],
			stubs: [],
			objc: [swap ? 1 : 0],
			uuid: 1,
		});
		expect(findings(machoOf(spec(false)), machoOf(spec(true)))).toEqual([
			`the stub at ${hex(BASE + OBJC_STUBS_AT)}: slot ${hex(BASE + 0x4000)} binds ${MSGSEND_BINDING} and slot ${hex(BASE + 0x4008)} binds ${MSGSEND_BINDING} weak`,
		]);
	});

	test("for a slot that is no bind, or an address that is no GOT slot", () => {
		const rebase = (swap: boolean) =>
			machoOf(variant(swap, { slots: [0, null, 1] }));
		expect(findings(rebase(false), rebase(true))).toContain(
			`the stub at ${hex(BASE + STUBS_AT)}: slot ${hex(BASE + 0x4008)} is not a bind`,
		);
		const outside = machoOf(variant(true, { objc: [-1, 0, 0] }));
		expect(findings(FIRST, outside)).toEqual([
			`the stub at ${hex(BASE + OBJC_STUBS_AT)}: ${hex(BASE + 0x4800)} is not a GOT slot`,
		]);
	});

	test("for a stub that is not a GOT load and a branch", () => {
		const broken = (swap: boolean) => {
			const out = machoOf(variant(swap));
			out.writeUInt32LE(0xd503201f, STUBS_AT + 8); // nop in place of br x16
			return out;
		};
		expect(findings(broken(false), broken(true))).toEqual([
			`${hex(STUB_LOAD(0) + 1)} (__TEXT,__stubs): the stub at ${hex(BASE + STUBS_AT)} is not a GOT load and a branch`,
		]);
		const tail = (swap: boolean) => {
			const out = machoOf(variant(swap));
			out.writeUInt32LE(0xd503201f, OBJC_BRANCH(0)); // nop in place of br x16
			return out;
		};
		expect(findings(tail(false), tail(true))).toEqual([
			`${hex(OBJC_LOAD(0) + 1)} (__TEXT,__objc_stubs): the stub at ${hex(BASE + OBJC_STUBS_AT)} is not a GOT load and a branch`,
		]);
	});

	test("for a difference in a stub section none of whose stubs was read", () => {
		const small = (swap: boolean) =>
			machoOf(variant(swap, { objcSize: 24, objc: [swap ? 0 : 1] }));
		expect(findings(small(false), small(true))).toContain(
			`${hex(OBJC_STUBS_AT + 13)} (__TEXT,__objc_stubs): the section differs, and none of its stubs was read`,
		);
		expect(linkVariantProof(small(false), small(true)).facts.stubs).toEqual({
			__stubs: { examined: 2, differing: 1 },
			__objc_stubs: { examined: 0, differing: 0 },
		});
	});

	test("for files of two sizes, a truncated file, and a file that is not an arm64 executable", () => {
		expect(findings(FIRST, Buffer.concat([LATER, Buffer.alloc(8)]))).toEqual([
			`the files differ in size: ${FIRST.length} and ${LATER.length + 8} bytes`,
		]);
		for (const cut of [FIRST.length - 8, 100, 16]) {
			const found = findings(FIRST.subarray(0, cut), LATER.subarray(0, cut));
			expect(found).toHaveLength(2);
			expect(found[0]).toStartWith("the first file cannot be read: ");
			expect(found[1]).toStartWith("the later file cannot be read: ");
		}
		const x86 = Buffer.from(FIRST);
		x86.writeUInt32LE(0x01000007, 4);
		expect(findings(x86, x86)).toEqual([
			"the first file cannot be read: not a thin arm64 Mach-O file",
			"the later file cannot be read: not a thin arm64 Mach-O file",
		]);
	});

	test("findings past the first twenty are counted, not listed", () => {
		let later = LATER;
		for (let i = 0; i < 25; i++) later = flipped(later, 0x3000 + i);
		const found = findings(FIRST, later);
		expect(found).toHaveLength(21);
		expect(found[20]).toBe("and 5 more findings");
	});
});

describe("the link form, which each build records alone", () => {
	test("is equal for the two variants of the stub slots", () => {
		expect(linkForm(FIRST)).toEqual(linkForm(LATER));
		expect(linkForm(FIRST).stubs).toBe(5);
	});

	test("differs for another symbol, another byte, or a stub load outside the GOT", () => {
		const base = linkForm(FIRST).sha256;
		expect(
			linkForm(machoOf(variant(true, { objc: [2, 2, 2] }))).sha256,
		).not.toBe(base);
		expect(linkForm(flipped(LATER, 0x3000)).sha256).not.toBe(base);
		expect(linkForm(flipped(LATER, OBJC_SELECTOR(0))).sha256).not.toBe(base);
		expect(
			linkForm(machoOf(variant(true, { objc: [-1, 0, 0] }))).sha256,
		).not.toBe(base);
	});

	test("differs when the slots the stubs load are no binds", () => {
		const unbound = (objc: number) =>
			linkForm(
				machoOf(
					variant(false, {
						slots: [0, null, null, 1],
						stubs: [0, 3],
						objc: [objc],
					}),
				),
			);
		expect(unbound(1).sha256).not.toBe(unbound(2).sha256);
		expect(unbound(1).stubs).toBe(2);
	});

	test("of a signed file sets aside only the code hashes of the pages it masks", () => {
		const signed = (swap: boolean, entitlements = "<plist/>") =>
			machoOf(variant(swap, { signed: entitlements }));
		const first = linkForm(signed(false));
		expect(linkForm(signed(true)).sha256).toBe(first.sha256);
		expect(first.code_pages).toBe(3);
		expect(linkForm(signed(true, "<plist>x</plist>")).sha256).not.toBe(
			first.sha256,
		);
		// Page 3 holds no masked byte, so its hash is compared.
		const page3 = signed(true);
		expect(linkForm(flipped(page3, codeSlotAt(page3, 3))).sha256).not.toBe(
			first.sha256,
		);
		const page1 = signed(true);
		expect(linkForm(flipped(page1, codeSlotAt(page1, 1))).sha256).toBe(
			first.sha256,
		);
	});

	test("throws for a file it cannot read", () => {
		expect(() => linkForm(FIRST.subarray(0, 100))).toThrow();
		expect(() => linkForm(FIRST.subarray(0, FIRST.length - 8))).toThrow();
	});
});

test("the fixture's stub loads are where the tests flip them", () => {
	expect(OBJC_LOAD(0)).toBe(OBJC_STUBS_AT + 12);
	expect(FIRST.readUInt32LE(STUB_LOAD(0)) >>> 22).toBe(0xf9400000 >>> 22);
	expect(FIRST.readUInt32LE(OBJC_LOAD(2)) >>> 22).toBe(0xf9400000 >>> 22);
});
