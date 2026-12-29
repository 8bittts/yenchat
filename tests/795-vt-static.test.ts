import { describe, expect, test } from "bun:test";
import { withoutEngine } from "../scripts/rebuild/54-tracked-build";
import { surfaces } from "../scripts/rebuild/68-linked-engines";
import type { FileFacts } from "../scripts/rebuild/lib/linked-engines";
import {
	staticFindings,
	staticSettings,
} from "../scripts/rebuild/lib/vt-static";

// 2.000 links the signed libghostty-vt release, YenVT and the shader translator
// into the app, and no other engine. scripts/rebuild/144-vt-static.ts links and
// runs a real program; these cases judge each fault that a link can have.

const names = surfaces();
const SPARKLE = "@rpath/Sparkle.framework/Versions/B/Sparkle";

function program(
	defined: string[],
	imported: string[] = [],
	dylibs: string[] = ["/usr/lib/libSystem.B.dylib"],
): FileFacts {
	return {
		path: "yen",
		role: "app-main",
		symbols: { defined: new Set(defined), undefined: new Set(imported) },
		dylibs,
		markers: [],
	};
}
const RELEASED = "ghostty_terminal_new";

describe("a program with the released library as its only engine", () => {
	test("passes, also with C functions of YenVT that carry the app's prefix", () => {
		expect(names.released.has(RELEASED)).toBe(true);
		expect(
			staticFindings(
				program(
					[RELEASED, "yen_vt_pty_open", "yen_shader_translate"],
					[],
					[
						"/usr/lib/libc++.1.dylib",
						"/System/Library/Frameworks/Metal.framework/Versions/A/Metal",
						SPARKLE,
					],
				),
				names,
				[SPARKLE],
			),
		).toEqual([]);
	});

	test("fails without the library", () => {
		expect(staticFindings(program([]), names)).toEqual([
			"the released library is not linked in",
		]);
	});

	test("fails with YENKit, linked in or beside the program", () => {
		const other = "another engine is linked: internal-framework";
		expect(staticFindings(program([RELEASED, "yen_init"]), names)).toEqual([
			other,
		]);
		const beside = "@rpath/YENKit.framework/Versions/A/YENKit";
		expect(staticFindings(program([RELEASED], [], [beside]), names)).toEqual([
			other,
			`library outside the system: ${beside}`,
		]);
	});

	test("fails on a dynamic copy of the library", () => {
		expect(
			staticFindings(program([], [RELEASED], ["libghostty-vt.dylib"]), names),
		).toEqual([
			"the released library is not linked in",
			"another engine is linked: release-dynamic",
			"library outside the system: libghostty-vt.dylib",
		]);
	});

	test("fails on a private engine import and on a library that the bundle does not name", () => {
		expect(
			staticFindings(
				program([RELEASED], ["ghostty_private_call"], [SPARKLE]),
				names,
			),
		).toEqual([
			"private engine import: ghostty_private_call",
			`library outside the system: ${SPARKLE}`,
		]);
	});

	test("judges nothing without the names of both engines", () => {
		for (const empty of ["embedder", "released"] as const)
			expect(() =>
				staticFindings(program([RELEASED]), { ...names, [empty]: new Set() }),
			).toThrow("No engine names to compare");
	});
});

describe("54 --without-engine", () => {
	const app = ["--config", "ReleaseLocal", "--action", "build"];

	test("is a choice of the caller, for a build of the app alone", () => {
		expect(withoutEngine(app)).toBe(false);
		expect(withoutEngine([...app, "--without-engine"])).toBe(true);
		expect(withoutEngine(["--without-engine", ...app.slice(2)])).toBe(true);
		expect(() => withoutEngine(["--without-engine"])).toThrow("--action build");
	});

	test("takes no engine option beside it", () => {
		for (const option of ["--admit-rebuilt-engine", "--vt-release"])
			expect(() => withoutEngine([...app, "--without-engine", option])).toThrow(
				option,
			);
	});
});

describe("the build settings of an app without the engine", () => {
	const link = {
		version: "1.1.0",
		includes: ["/w/modules", "/w/a b/Headers"],
		archives: ["/w/libYenVT.a", "/w/libghostty-vt.a"],
	};

	test("link each archive and take YENKit out of the link step", () => {
		expect(staticSettings(link)).toEqual([
			"ENABLE_DEBUG_DYLIB=NO",
			"EXCLUDED_SOURCE_FILE_NAMES=$(inherited) YENKit.xcframework",
			'OTHER_SWIFT_FLAGS=$(inherited) -D YEN_VT_DEBUG -I "/w/modules" -I "/w/a b/Headers"',
			'OTHER_LDFLAGS=$(inherited) "/w/libYenVT.a" "/w/libghostty-vt.a" -lc++',
		]);
	});

	test("refuse a path that Xcode would expand", () => {
		expect(() =>
			staticSettings({ ...link, archives: ["/w/$(HOME)/libYenVT.a"] }),
		).toThrow();
	});
});
