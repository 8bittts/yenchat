import { describe, expect, test } from "bun:test";
import {
	type BinaryFacts,
	binaryFindings,
	debugFolder,
	movzValue,
	slotAddress,
	zigCacheNames,
} from "../scripts/rebuild/lib/rollback-executables";

const app = (): BinaryFacts => ({
	path: "Contents/MacOS/yen",
	bytes: 1000,
	equal_size: true,
	differing: 16 + 4 + 3,
	uuid: 16,
	zig_cache_name: 0,
	length_constants: { bytes: 4, deltas: [39, 39] },
	import_slots: { bytes: 3, symbols: [["_objc_msgSend", "_objc_msgSend"]] },
	unexplained: 0,
	fixups_equal: true,
	debug_map: { entries: 5, objects_equal: true, folder_delta: 39 },
});
const changed = (edit: (f: BinaryFacts) => void): string[] => {
	const f = app();
	edit(f);
	return binaryFindings(f);
};

describe("what may differ between two links of one executable", () => {
	test("its UUID, its folder's length and the choice of equal import slots", () => {
		expect(binaryFindings(app())).toEqual([]);
	});

	test("no other byte", () => {
		expect(
			changed((f) => {
				f.unexplained = 1;
				f.differing++;
			}),
		).toEqual(["Contents/MacOS/yen: 1 differing bytes have no proven cause"]);
	});

	test("every differing byte is counted under one cause", () => {
		expect(
			changed((f) => {
				f.differing++;
			}),
		).toEqual(["Contents/MacOS/yen: the causes do not add up to the bytes"]);
	});

	test("not its size", () => {
		expect(
			changed((f) => {
				f.equal_size = false;
			}),
		).toEqual(["Contents/MacOS/yen: the sizes differ"]);
	});

	test("a file nobody read proves nothing", () => {
		expect(
			changed((f) => {
				f.bytes = 0;
			}),
		).toEqual(["Contents/MacOS/yen: no byte was compared"]);
	});

	test("a constant that does not follow the folder's length", () => {
		expect(
			changed((f) => {
				f.length_constants.deltas[1] = 38;
			}),
		).toEqual([
			"Contents/MacOS/yen: a constant does not differ by the folder's length",
		]);
	});

	test("slots that bind two functions", () => {
		expect(
			changed((f) => {
				f.import_slots.symbols = [["_objc_msgSend", "_free"]];
			}),
		).toEqual(["Contents/MacOS/yen: a stub reaches another function"]);
	});

	test("a slot without a symbol", () => {
		expect(
			changed((f) => {
				f.import_slots.symbols = [["", ""]];
			}),
		).toEqual(["Contents/MacOS/yen: a stub reaches another function"]);
	});

	test("other fixups", () => {
		expect(
			changed((f) => {
				f.fixups_equal = false;
			}),
		).toEqual(["Contents/MacOS/yen: the fixups differ"]);
	});

	test("a debug map that names other objects", () => {
		expect(
			changed((f) => {
				if (f.debug_map) f.debug_map.objects_equal = false;
			}),
		).toEqual(["Contents/MacOS/yen: the debug maps name other objects"]);
	});
});

describe("the decoders", () => {
	test("movz w2, #146 and #107 hold their values for one register", () => {
		expect(movzValue(0x52801242)).toEqual({ register: 2, value: 146 });
		expect(movzValue(0x52800d62)).toEqual({ register: 2, value: 107 });
		expect(movzValue(0xd65f03c0)).toBeNull();
	});

	test("adrp and ldr at an address give the slot they load", () => {
		// adrp x16, +1 page; ldr x16, [x16, #8]
		expect(slotAddress(0xb0000010, 0xf9400610, 0x100001004)).toBe(0x100002008);
		expect(slotAddress(0xd4200020, 0xf9400610, 0x100001004)).toBeNull();
		expect(slotAddress(0xb0000010, 0xd61f0200, 0x100001004)).toBeNull();
	});

	test("only the 32 digits of a Zig cache folder are its name", () => {
		const hash = "0123456789abcdef0123456789abcdef";
		const data = Buffer.from(`xx.zig-cache/o/${hash}/hwy/base.h\0${hash}`);
		expect(zigCacheNames(data)).toEqual([{ from: 15, to: 47 }]);
	});

	test("the folder of a debug map, and its objects below it", () => {
		const a = debugFolder("0 - 03 OSO /r/one/x/a.o\n0 - 03 OSO /r/one/y/b.o\n");
		expect(a).toEqual({ folder: "/r/one", objects: ["/x/a.o", "/y/b.o"] });
		expect(debugFolder("0 T _main\n")).toBeNull();
	});
});
