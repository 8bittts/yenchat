import { expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { sha256 } from "../scripts/lib/rebuild-data";
import { xcodebuildArgs } from "../scripts/rebuild/54-tracked-build";
import * as vt from "../scripts/rebuild/lib/vt-debug";

const args = [
	"--config",
	"Debug",
	"--action",
	"build",
	"--vt-release",
	"signed",
];
const link = {
	includes: ["/test folder/modules", "/test folder/headers"],
	library: "/test folder/libYenVT.dylib",
};
test("only an explicit isolated Debug app build can request VT", () => {
	expect(vt.vtRequest([])).toBeUndefined();
	expect(vt.vtRequest(args)).toBe("signed");
	for (const invalid of [
		args.slice(2),
		args.slice(0, -1),
		[...args, "--vt-release", "other"],
		[...args, "--config", "ReleaseLocal"],
		[...args, "--action", "build-for-testing"],
		[...args, "--clean"],
		[...args, "--trace-tools", "other"],
		[...args, "--admit-rebuilt-engine"],
	]) {
		expect(() => vt.vtRequest(invalid)).toThrow();
	}
});
test("VT flags never reach a candidate or test action", () => {
	for (const config of ["Release", "ReleaseLocal", "Debug"]) {
		const normal = xcodebuildArgs("/scratch", config, "build");
		expect(normal.join(" ")).not.toMatch(
			/YEN_VT_DEBUG|libYenVT|ENABLE_DEBUG_DYLIB/,
		);
		if (config !== "Debug")
			expect(() => xcodebuildArgs("/scratch", config, "build", link)).toThrow();
	}
	expect(() =>
		xcodebuildArgs("/scratch", "Debug", "build-for-testing", link),
	).toThrow();
	const debug = xcodebuildArgs("/scratch", "Debug", "build", link);
	expect(debug).toContain("ENABLE_DEBUG_DYLIB=NO");
	expect(debug).toContain(
		'OTHER_LDFLAGS=$(inherited) "/test folder/libYenVT.dylib"',
	);
	expect(debug).toContain(
		'OTHER_SWIFT_FLAGS=$(inherited) -D YEN_VT_DEBUG -I "/test folder/modules" -I "/test folder/headers"',
	);
	expect(() =>
		xcodebuildArgs("/scratch", "Debug", "build", {
			...link,
			library: "/$(OTHER)",
		}),
	).toThrow();
});
test("one option makes direct panes the default, in a Debug or a Release app", () => {
	const direct = [...args, "--direct-panes"];
	expect(vt.vtRequest(direct)).toBe("signed");
	expect(vt.vtRequest(["--direct-panes", ...args])).toBe("signed");
	const release = direct.with(1, "ReleaseLocal");
	expect(vt.vtRequest(release)).toBe("signed");
	for (const invalid of [
		["--direct-panes"],
		["--config", "ReleaseLocal", "--action", "build", "--direct-panes"],
		[...direct, "--direct-panes"],
		direct.with(1, "Release"),
		direct.with(3, "build-for-testing"),
	])
		expect(() => vt.vtRequest(invalid)).toThrow();
	const swift = (config: string, isDefault: boolean) =>
		xcodebuildArgs("/scratch", config, "build", { ...link, isDefault }).find(
			(arg) => arg.startsWith("OTHER_SWIFT_FLAGS="),
		);
	expect(swift("Debug", true)).toBe(
		'OTHER_SWIFT_FLAGS=$(inherited) -D YEN_VT_DEBUG -D YEN_DIRECT_PANES -D YEN_TYPED_CONFIG -I "/test folder/modules" -I "/test folder/headers"',
	);
	expect(swift("Debug", false)).not.toMatch(/YEN_DIRECT_PANES|YEN_TYPED/);
	expect(() => swift("ReleaseLocal", false)).toThrow();
	expect(() => swift("Release", true)).toThrow();
});
test("the hardened comparison needs both panes without a separate VT dylib", () => {
	const dual = { ...link, isDefault: true };
	expect(() =>
		xcodebuildArgs("/scratch", "ReleaseLocal", "build", dual),
	).toThrow(/static/);
	const built = {
		version: "1.1.0",
		includes: link.includes,
		archives: ["/w/libYenVT.a", "/w/vt.o", "/w/libYenShader.a"],
		withEngine: true as const,
	};
	const flags = xcodebuildArgs(
		"/scratch",
		"ReleaseLocal",
		"build",
		undefined,
		built,
	);
	expect(flags).toContain(
		'OTHER_SWIFT_FLAGS=$(inherited) -D YEN_VT_DEBUG -D YEN_DIRECT_PANES -D YEN_TYPED_CONFIG -I "/test folder/modules" -I "/test folder/headers"',
	);
	expect(flags).toContain(
		'OTHER_LDFLAGS=$(inherited) "/w/libYenVT.a" "/w/vt.o" "/w/libYenShader.a" -lc++',
	);
	expect(flags[1]).toBe(xcodebuildArgs("/scratch", "ReleaseLocal", "build")[1]);
	for (const [config, action] of [
		["Release", "build"],
		["ReleaseLocal", "build-for-testing"],
	] as const) {
		expect(() =>
			xcodebuildArgs("/scratch", config, action, undefined, built),
		).toThrow();
	}
});
test("no source of the app limits a direct pane to a Debug build", () => {
	const limited = ["yen-app/inherited", "yen-terminal/overlays"].flatMap(
		(root) =>
			[...new Bun.Glob("macos/**/*.swift").scanSync({ cwd: root })].filter(
				(file) =>
					/#if .*DEBUG && YEN_VT_DEBUG/.test(
						readFileSync(join(root, file), "utf8"),
					),
			),
	);
	expect(limited).toEqual([]);
});
test("only a build with the library gives Hide Find Bar a key", () => {
	const delegate = "yen-terminal/overlays/macos/Sources/App/AppDelegate.swift";
	const source = (option: string) =>
		spawnSync("/usr/bin/unifdef", [option, delegate], { encoding: "utf8" })
			.stdout;
	const plain = source("-UYEN_VT_DEBUG");
	const item = /"end_search": (\w+),/.exec(plain)?.[1];
	const getter = `private var ${item}: NSMenuItem?`;
	expect(plain).toContain(`${getter} {\n        nil\n    }`);
	expect(source("-DYEN_VT_DEBUG")).toContain(
		`${getter} {\n        menuHideFindBar\n    }`,
	);
});
test("ordinary products cannot share a work folder with a VT build", () => {
	const root = mkdtempSync(join(tmpdir(), "yen-vt-work-"));
	try {
		const work = join(root, "debug");
		expect(() => vt.isolateVTWork(root, true)).toThrow();
		vt.isolateVTWork(work, true);
		expect(() => vt.isolateVTWork(work, false)).toThrow();
		expect(() => vt.isolateVTWork(work, true)).toThrow();
	} finally {
		rmSync(root, { recursive: true, force: true });
	}
});

test("app build flags cannot select a PTY or smuggle a second VT option", () => {
	expect(
		vt.vtRequest([...args, "--work", "/scratch", "--disk-margin-gib", "2"]),
	).toBe("signed");
	for (const extra of [
		"--pane-roundtrip",
		"--vt-release=other",
		"--config=Release",
		"--action=test",
		"--unknown",
	]) {
		expect(() => vt.vtRequest([...args, extra])).toThrow();
	}
	expect(() => vt.vtRequest(["--vt-release=other"])).toThrow();
});

const pane = "_$s5YenVT8HostPaneCMa";
const event = "_$s5YenVT9HostEventOMa";
function evidence(names: string[]) {
	return {
		dependencies:
			"host:\n\t/test folder/libYenVT.dylib (compatibility version 0.0.0, current version 0.0.0)\n",
		bindings: names
			.map(
				(name) =>
					`                 (undefined) external ${name} (from libYenVT)`,
			)
			.join("\n"),
		imports: names.join("\n"),
		definitions: "_main\n_yen_init\n",
	};
}

test("only the symbols of the YenVT module may escape the dylib", () => {
	expect(vt.vtExportFlags()).toEqual([
		"-Xlinker",
		"-exported_symbol",
		"-Xlinker",
		"_$s5YenVT*",
	]);
	const library = `${pane}\n${event}\n`;
	vt.verifyVTExports(library, library);
	for (const invalid of [
		[],
		[event],
		[pane, "_ghostty_version"],
		[pane, "_yen_vt_pty_spawn"],
		// A longer module name has another length prefix.
		[pane, "_$s8YenVTPTY3fooyyF"],
	])
		expect(() =>
			vt.verifyVTExports(invalid.join("\n"), invalid.join("\n")),
		).toThrow();
});

test("the VT library excludes public and internal reference drawing code", () => {
	const library = [pane, event].join("\n");
	for (const symbol of [
		"_$s5YenVT18CoreGraphicsDrawerVMa",
		"_$s5YenVT10DrawCachesCMa",
		"_$s5YenVT6BitmapVMa",
		"_$s5YenVT12FrameDrawingMp",
	]) {
		const mixed = [library, symbol].join("\n");
		for (const visible of [library, mixed]) {
			expect(() => vt.verifyVTExports(visible, mixed)).toThrow(
				"reference drawing",
			);
		}
	}
	expect(() => vt.verifyVTExports(library, "")).toThrow();
	expect(() => vt.verifyVTExports(library, pane)).toThrow();
});

test("the host binds the pane strongly to the verified dylib", () => {
	const both = evidence([pane, event]);
	vt.verifyVTBindings(link.library, both);
	for (const names of [[], [event]])
		expect(() => vt.verifyVTBindings(link.library, evidence(names))).toThrow();
	const without = evidence([pane]);
	for (const patch of [
		{ imports: without.imports },
		{ bindings: without.bindings },
		{
			bindings: both.bindings.replace(
				`${event} (from libYenVT)`,
				`${event} (from libOther)`,
			),
		},
		{
			bindings: both.bindings.replace(
				`external ${event}`,
				`weak external ${event}`,
			),
		},
		{ bindings: `${both.bindings}\n${evidence([event]).bindings}` },
		{ definitions: both.definitions + event },
	])
		expect(() =>
			vt.verifyVTBindings(link.library, { ...both, ...patch }),
		).toThrow();
});

test("reject foreign paths, missing engine, and leaked native interfaces", () => {
	const valid = evidence([pane, event]);
	for (const patch of [
		{ dependencies: "" },
		{ dependencies: valid.dependencies.repeat(2) },
		{ dependencies: valid.dependencies.replace("/test folder", "@rpath") },
		{ definitions: "_main" },
		{
			bindings: `${valid.bindings}\n(undefined) external _other (from libYenVT)`,
		},
		{ definitions: "_yen_init\n_ghostty_init" },
		{ imports: `${valid.imports}\n_ghostty_version` },
	])
		expect(() =>
			vt.verifyVTBindings(link.library, { ...valid, ...patch }),
		).toThrow();
});

const startup =
	"YENKit 1.3.1-dev, VT 1.1.0, 80x24 write and read passed\nStartup verified zero children and zero PTY masters\n";
const roundtrip =
	startup +
	"Rejected an invalid launch without a child or PTY\n" +
	"PTY input, focus, title, resize, exit and close passed\nLive child release and reaping passed\n" +
	"Forced close passed\n" +
	"First grid 1x 41x9, 2x 43x9 passed\n";

test("startup proves zero PTYs and the native proof requires the exact round trip", () => {
	vt.verifyVTOutput("1.1.0", "startup", startup);
	vt.verifyVTOutput("1.1.0", "native", startup, roundtrip);
	expect(() =>
		vt.verifyVTOutput("1.1.0", "startup", startup, roundtrip),
	).toThrow();
	for (const wrong of [
		"",
		roundtrip,
		`${startup.split("\n")[0]}\n`,
		startup.replace("zero children", "one child"),
		startup.replace("1.1.0", "1.2.0"),
		startup.replace("1.3.1-dev", "standalone"),
		`noise ${startup}`,
	]) {
		expect(() => vt.verifyVTOutput("1.1.0", "startup", wrong)).toThrow();
	}
	for (const wrong of [
		undefined,
		"",
		startup,
		roundtrip + roundtrip,
		roundtrip.slice(0, roundtrip.indexOf("First grid")),
		roundtrip.replace("43x9", "41x9"),
		roundtrip.replace("1.3.1-dev", "1.3.2"),
		roundtrip.split("Live child")[0],
	]) {
		expect(() =>
			vt.verifyVTOutput("1.1.0", "native", startup, wrong),
		).toThrow();
	}
});

test("native evidence needs both startup checks and every lifetime step in order", () => {
	for (const missing of ["", `${startup.split("\n")[0]}\n`, roundtrip]) {
		expect(() =>
			vt.verifyVTOutput("1.1.0", "native", missing, roundtrip),
		).toThrow();
	}
	const lines = roundtrip.trimEnd().split("\n");
	for (const [index, line] of lines.entries()) {
		for (const replacement of [[], [line, line]]) {
			const wrong = lines.toSpliced(index, 1, ...replacement);
			expect(() =>
				vt.verifyVTOutput("1.1.0", "native", startup, `${wrong.join("\n")}\n`),
			).toThrow();
		}
		if (index === 0) continue;
		const reordered = lines.toSpliced(index, 1).toSpliced(index - 1, 0, line);
		expect(() =>
			vt.verifyVTOutput(
				"1.1.0",
				"native",
				startup,
				`${reordered.join("\n")}\n`,
			),
		).toThrow();
	}
});

test("Debug verification requires the pinned font next to the linked library", () => {
	const root = mkdtempSync(join(tmpdir(), "yen-vt-font-"));
	try {
		const library = join(root, "libYenVT.dylib");
		const font = join(root, "JetBrainsMono-Regular.ttf");
		writeFileSync(library, "fixture");
		const digest = sha256("fixture");
		const verify = () =>
			vt.verifyDebugHost(join(root, "unused"), { ...link, library, digest });
		expect(verify).toThrow(/JetBrainsMono-Regular\.ttf/);
		writeFileSync(font, "wrong bytes");
		expect(verify).toThrow(/VT input changed: .*JetBrainsMono-Regular\.ttf/);
	} finally {
		rmSync(root, { recursive: true, force: true });
	}
});
