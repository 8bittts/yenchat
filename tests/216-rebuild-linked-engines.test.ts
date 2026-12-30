import { describe, expect, test } from "bun:test";
import { arm64UUID, surfaces } from "../scripts/rebuild/68-linked-engines";
import { heldAs } from "../scripts/rebuild/lib/candidate-gates";
import { CONTROLS } from "../scripts/rebuild/lib/candidate-gates-controls";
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

// The released engine names itself in its default version reply, and YEN's
// prepared engine has its own name there.
const PREPARED_MARKERS = [...ENGINE_MARKERS, "libyen"];
const ALL_MARKERS = [...ENGINE_MARKERS, "libghostty"];
const app = facts("Contents/MacOS/yen", "app-main", NM_EMBEDDER, OTOOL_SYSTEM);
const zmx = facts(
	"Contents/Resources/bin/zmx",
	"separate-process",
	"",
	OTOOL_SYSTEM,
	ALL_MARKERS,
);
const problems = (files: FileFacts[], surfaces: Surfaces = SURFACES) =>
	judge(files, surfaces).flatMap((v) =>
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

	test("the signed release declares Win32 key events absent from the embedder snapshot", () => {
		const current = surfaces();
		const names = [
			"ghostty_key_event_get_win32",
			"ghostty_key_event_set_win32",
		];
		for (const name of names) {
			const linked = classify(
				{
					path: "main",
					role: "app-main",
					markers: [],
					dylibs: [],
					symbols: parseNm(` U _${name}\n`),
				},
				current,
			);
			expect(linked.private_imports).toEqual([]);
			expect(linked.families).toEqual(["release-dynamic"]);
		}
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
		// A longer string that starts or ends with the name is another string.
		for (const other of ["libghostty-vt", "xlibghostty", "libyen.dylib"])
			expect(
				markersIn(new TextEncoder().encode(`\0${other}\0`)),
				other,
			).toEqual([]);
	});

	test("a zmx built from the prepared engine is refused", () => {
		for (const markers of [
			PREPARED_MARKERS,
			[...ALL_MARKERS, "libyen"],
			[...ENGINE_MARKERS],
		]) {
			const mirror = facts(zmx.path, zmx.role, "", OTOOL_SYSTEM, markers);
			expect(classify(mirror, SURFACES).families).toEqual(["prepared-module"]);
			expect(problems([app, mirror])).toEqual([
				"Contents/Resources/bin/zmx: not the released engine",
			]);
		}
	});

	test("engine strings alone cannot identify the app engine", () => {
		const unknown = facts(app.path, "app-main", "", OTOOL_SYSTEM, ALL_MARKERS);
		expect(problems([unknown, zmx])).toEqual([
			"Contents/MacOS/yen: missing engine API symbols",
		]);
	});

	test("the shipped shape passes: one internal engine in the app, the released Zig module in zmx", () => {
		expect(classify(app, SURFACES).families).toEqual(["internal-framework"]);
		expect(classify(zmx, SURFACES).families).toEqual(["zig-module"]);
		expect(problems([app, zmx])).toEqual([]);
	});

	test("the bundle requires one zmx executable even when the main engine is present", () => {
		for (const copies of [[], [zmx, zmx]]) {
			expect(problems([app, ...copies])).toEqual([
				`(bundle): expected one zmx executable, found ${copies.length}`,
			]);
		}
	});

	test("the released library beside the Zig module is a second engine, by its import or its link alone", () => {
		for (const [nm, otool] of [
			[NM_RELEASE_DYNAMIC, OTOOL_SYSTEM],
			["", OTOOL_RELEASE],
		] as const) {
			const two = facts(
				"Contents/Resources/bin/zmx",
				"separate-process",
				nm,
				otool,
				ALL_MARKERS,
			);
			expect(problems([app, two])).toEqual([
				"Contents/Resources/bin/zmx: two engines in one executable: release-dynamic, zig-module",
			]);
		}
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

	test("an unbranded copy of the internal engine counts as a second engine", () => {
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
		expect(problems([unbranded, zmx], surfaces)).toEqual([
			"Contents/MacOS/yen: two engines in one executable: internal-framework, release-static",
		]);
		// With the branded names alone the file would show one engine.
		expect(classify(unbranded, SURFACES).families).toEqual(["release-static"]);
	});

	test("some of the marker strings are not a static copy, so the engine is missing", () => {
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

	test("an engine in another file, and a bundle without the app executable, fail", () => {
		const extra = facts(
			"Contents/Frameworks/x.dylib",
			"other",
			NM_RELEASE_STATIC,
			OTOOL_SYSTEM,
		);
		expect(problems([app, zmx, extra])).toEqual([
			"Contents/Frameworks/x.dylib: duplicate engine outside the app and zmx: release-static",
		]);
		expect(problems([zmx])).toEqual([
			"(bundle): expected one app main executable, found 0",
		]);
	});
});

test("the second-engine control requires the exact static or embedded pair", () => {
	const control = CONTROLS.find((item) => item.id === "second-engine");
	if (!control) throw new Error("missing second-engine control");
	const reason = (pair: string) =>
		`Contents/MacOS/yen: two engines in one executable: ${pair}`;
	const run = (pair: string) => ({
		id: control.id,
		ran: ["linked-engines"],
		failed: { "linked-engines": [reason(pair)] },
		restored: true,
	});
	const direct = run("release-static, release-dynamic");
	expect(heldAs(control, direct)).toBe(true);
	expect(heldAs(control, run("internal-framework, release-dynamic"))).toBe(
		true,
	);
	expect(heldAs(control, run("internal-framework, release-static"))).toBe(
		false,
	);
	expect(heldAs(control, { ...direct, expected: direct.failed })).toBe(false);
	expect(heldAs(control, { ...direct, failed: {} })).toBe(false);
	direct.failed["linked-engines"].push("unexpected");
	expect(heldAs(control, direct)).toBe(false);
});

test("the app build identity needs one nonzero arm64 UUID", () => {
	const uuid = "D9456011-FAFA-42FB-A15D-78CC6C501B3B";
	const line = `UUID: ${uuid} (arm64) /a path/yen\n`;
	expect(arm64UUID(line)).toBe(uuid);
	for (const bad of [
		"",
		line + line,
		line.replace("arm64", "x86_64"),
		line.replace(uuid, "00000000-0000-0000-0000-000000000000"),
		line.replace(uuid, "invalid"),
	])
		expect(() => arm64UUID(bad)).toThrow("expected one arm64 UUID");
});
