import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
	machinePrivacyContext,
	privacyFindings,
} from "../scripts/lib/rebuild-data";
import { surfaces } from "../scripts/rebuild/68-linked-engines";
import {
	classify,
	ENGINE_MARKERS,
	embedderNames,
	type FileFacts,
	judge,
	markersIn,
	parseNm,
	parseOtoolL,
	type Role,
	type Surfaces,
} from "../scripts/rebuild/lib/linked-engines";

// zmx is the session daemon and links its own copy of the terminal engine, so
// the rebuild must know which engine each executable links
// (_docs/16-rebuild.md → zmx and linked engines). These offline tests prove
// each verifier rule fails for the reason it states.

const root = process.cwd();
const read = (rel: string) => readFileSync(join(root, rel), "utf8");

const SURFACES: Surfaces = {
	embedder: new Set(["yen_surface_new"]),
	released: new Set(["ghostty_terminal_new", "ghostty_terminal_free"]),
};

const NM_EMBEDDER = `0000000100001000 T _yen_surface_new
0000000100002000 T _main
                 U _objc_msgSend
`;
const NM_RELEASE_STATIC = `0000000100001000 T _ghostty_terminal_new
0000000100001100 T _ghostty_terminal_free
`;
const NM_PRIVATE = `                 U _ghostty_simd_decode_utf8
`;
const NM_RELEASE_DYNAMIC = `                 U _ghostty_terminal_new
`;
const OTOOL_SYSTEM = `/x/zmx:
	/usr/lib/libSystem.B.dylib (compatibility version 1.0.0, current version 1356.0.0)
`;
const OTOOL_RELEASE = `/x/zmx:
	@rpath/libghostty-vt.1.dylib (compatibility version 1.0.0, current version 1.0.2)
	/usr/lib/libSystem.B.dylib (compatibility version 1.0.0, current version 1356.0.0)
`;

function facts(
	path: string,
	role: Role,
	nm: string,
	otool: string,
	markers: string[] = [],
): FileFacts {
	return {
		path,
		role,
		symbols: parseNm(nm),
		dylibs: parseOtoolL(otool),
		markers,
	};
}

const ALL_MARKERS = [...ENGINE_MARKERS];
const app = facts("Contents/MacOS/yen", "app-main", NM_EMBEDDER, OTOOL_SYSTEM);
const zmx = facts(
	"Contents/Resources/bin/zmx",
	"separate-process",
	"",
	OTOOL_SYSTEM,
	ALL_MARKERS,
);
const problems = (
	files: FileFacts[],
	mode: "reference" | "direct" = "reference",
) =>
	judge(files, SURFACES, mode).flatMap((v) =>
		v.problems.map((p) => `${v.path}: ${p}`),
	);

describe("linked-engine verifier", () => {
	test("the upstream surface at the pin gives both function sets", () => {
		const { embedder, released } = surfaces();
		for (const name of ["ghostty_app_new", "yen_app_new"])
			expect(`${name} ${embedder.has(name)}`).toBe(`${name} true`);
		expect(released.has("ghostty_terminal_new")).toBe(true);
		expect([...embedder].filter((n) => released.has(n))).toEqual([]);
	});

	test("the parsers read nm and otool output", () => {
		const nm = parseNm(NM_EMBEDDER);
		expect([...nm.defined].sort()).toEqual(["main", "yen_surface_new"]);
		expect([...nm.undefined]).toEqual(["objc_msgSend"]);
		expect(parseOtoolL(OTOOL_RELEASE)).toEqual([
			"@rpath/libghostty-vt.1.dylib",
			"/usr/lib/libSystem.B.dylib",
		]);
		expect(
			markersIn(new TextEncoder().encode(`x${ALL_MARKERS.join("\0")}`)),
		).toEqual(ALL_MARKERS);
	});

	test("the reference shape passes: one internal engine in the app, the Zig module in zmx", () => {
		expect(classify(app, SURFACES).families).toEqual(["internal-framework"]);
		expect(classify(zmx, SURFACES).families).toEqual(["zig-module"]);
		expect(problems([app, zmx])).toEqual([]);
	});

	test("a direct build with the released static library passes", () => {
		const direct = facts(
			"Contents/MacOS/yen",
			"app-main",
			NM_RELEASE_STATIC,
			OTOOL_SYSTEM,
			ALL_MARKERS,
		);
		expect(classify(direct, SURFACES).families).toEqual(["release-static"]);
		expect(problems([direct, zmx], "direct")).toEqual([]);
	});

	test("two engines in one executable fail", () => {
		const two = facts(
			"Contents/Resources/bin/zmx",
			"separate-process",
			NM_RELEASE_DYNAMIC,
			OTOOL_RELEASE,
			ALL_MARKERS,
		);
		expect(problems([app, two])).toEqual([
			"Contents/Resources/bin/zmx: two engines in one executable: release-dynamic, zig-module",
		]);
	});

	test("a private engine import fails", () => {
		const priv = facts(
			"Contents/Resources/bin/zmx",
			"separate-process",
			NM_PRIVATE,
			OTOOL_SYSTEM,
			ALL_MARKERS,
		);
		expect(problems([app, priv])).toEqual([
			"Contents/Resources/bin/zmx: private import: ghostty_simd_decode_utf8",
		]);
	});

	test("an unbranded copy of the internal engine fails in a direct build", () => {
		const surfaces: Surfaces = {
			embedder: embedderNames(
				[
					{ name: "ghostty_surface_new", mirror_name: "yen_surface_new" },
					// A name the released headers declare is never an embedder name.
					{ name: "ghostty_terminal_new", mirror_name: "yen_terminal_new" },
				],
				SURFACES.released,
			),
			released: SURFACES.released,
		};
		expect([...surfaces.embedder].sort()).toEqual([
			"ghostty_surface_new",
			"yen_surface_new",
			"yen_terminal_new",
		]);
		const unbranded = facts(
			"Contents/MacOS/yen",
			"app-main",
			`${NM_RELEASE_STATIC}0000000100003000 T _ghostty_surface_new\n`,
			OTOOL_SYSTEM,
		);
		expect(
			judge([unbranded, zmx], surfaces, "direct").flatMap((v) => v.problems),
		).toEqual([
			"two engines in one executable: internal-framework, release-static",
			"internal-framework symbols in a direct build",
		]);
		// With the branded names alone the same file passes, which is the gap.
		expect(problems([unbranded, zmx], "direct")).toEqual([]);
	});

	test("some of the marker strings are not a static copy", () => {
		const partial = facts(
			"Contents/Resources/bin/zmx",
			"separate-process",
			"",
			OTOOL_SYSTEM,
			ALL_MARKERS.slice(1),
		);
		expect(classify(partial, SURFACES).static_copy).toBe(false);
		expect(problems([app, partial])).toEqual([
			"Contents/Resources/bin/zmx: missing engine",
		]);
	});

	test("a link of the released library counts with no visible import", () => {
		const linked = facts(
			"Contents/Resources/bin/zmx",
			"separate-process",
			"",
			OTOOL_RELEASE,
			ALL_MARKERS,
		);
		expect(classify(linked, SURFACES).families).toEqual([
			"release-dynamic",
			"zig-module",
		]);
		expect(problems([app, linked])).toEqual([
			"Contents/Resources/bin/zmx: two engines in one executable: release-dynamic, zig-module",
		]);
	});

	test("a missing engine fails", () => {
		const bare = facts(
			"Contents/Resources/bin/zmx",
			"separate-process",
			"",
			OTOOL_SYSTEM,
		);
		expect(problems([app, bare])).toEqual([
			"Contents/Resources/bin/zmx: missing engine",
		]);
	});

	test("an engine in another file and internal symbols in a direct build fail", () => {
		const extra = facts(
			"Contents/Frameworks/x.dylib",
			"other",
			NM_RELEASE_STATIC,
			OTOOL_SYSTEM,
		);
		expect(problems([app, zmx, extra])).toEqual([
			"Contents/Frameworks/x.dylib: duplicate engine outside the app and zmx: release-static",
		]);
		expect(problems([app, zmx], "direct")).toEqual([
			"Contents/MacOS/yen: internal-framework symbols in a direct build",
		]);
		expect(problems([zmx])).toEqual([
			"(bundle): expected one app main executable, found 0",
		]);
	});
});

describe("privacy", () => {
	test("every committed linked-engine file passes the privacy check", () => {
		const context = machinePrivacyContext();
		const files = [
			"rebuild/rows/linked-engines.jsonl",
			"rebuild/zmx/linked-engines.json",
			"scripts/rebuild/68-linked-engines.ts",
			"scripts/rebuild/lib/linked-engines.ts",
		];
		for (const file of files)
			expect(
				`${file}: ${privacyFindings(read(file), file, context)
					.map((f) => f.problem)
					.join(", ")}`,
			).toBe(`${file}: `);
	});
});
