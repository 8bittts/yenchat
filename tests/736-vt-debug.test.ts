import { expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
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
	debug: "/test folder/includes",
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
		'OTHER_SWIFT_FLAGS=$(inherited) -D YEN_VT_DEBUG -I "/test folder/includes"',
	);
	expect(() =>
		xcodebuildArgs("/scratch", "Debug", "build", {
			...link,
			library: "/$(OTHER)",
		}),
	).toThrow();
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

const probe = "_yen_vt_probe";
const factory = "_yen_vt_make_pane_v2";
const legacy = "_yen_vt_make_pane_v1";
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

function definitions(names: string[]) {
	return names
		.map((name) => `0000000000004080 (__TEXT,__text) external ${name}`)
		.join("\n");
}

test("only the probe and versioned pane factory may escape the dylib", () => {
	expect(vt.vtExportFlags()).toEqual([
		"-Xlinker",
		"-exported_symbol",
		"-Xlinker",
		factory,
		"-Xlinker",
		"-exported_symbol",
		"-Xlinker",
		probe,
	]);
});

test("both export inventories must independently match v2", () => {
	const names = [factory, probe].join("\n");
	const details = definitions([probe, factory]);
	vt.verifyVTExports(names, details);
	for (const invalid of [
		[],
		[probe],
		[factory],
		[factory, probe, probe],
		[factory, probe, "_ghostty_version"],
		[probe, legacy],
		[probe, legacy, factory],
		[probe, "_yen_vt_make_pane_v3"],
	]) {
		expect(() => vt.verifyVTExports(invalid.join("\n"), details)).toThrow();
		expect(() => vt.verifyVTExports(names, definitions(invalid))).toThrow();
	}
});

const callers = ["app", "coexist"] as const;

test("legacy and mixed factories cannot satisfy either caller", () => {
	for (const names of [
		[probe, legacy],
		[probe, legacy, factory],
	]) {
		expect(() =>
			vt.verifyVTExports(names.join("\n"), definitions(names)),
		).toThrow();
		for (const caller of callers)
			expect(() =>
				vt.verifyVTBindings(link.library, caller, evidence(names)),
			).toThrow();
	}
});

test("weak or non-code definitions cannot satisfy a matching name list", () => {
	const names = [probe, factory];
	for (const name of names) {
		for (const section of ["(__TEXT,__text) weak", "(__DATA,__data)"]) {
			const details = definitions(names).replace(
				`(__TEXT,__text) external ${name}`,
				`${section} external ${name}`,
			);
			expect(() => vt.verifyVTExports(names.join("\n"), details)).toThrow();
		}
	}
});

test("the app binds only the startup probe and coexist binds both strong symbols", () => {
	// Keep the pre-split app as a separate fixture. Live app verification always requires both imports.
	const app = evidence([probe]);
	vt.verifyVTBindings(link.library, "probe", app);
	expect(() =>
		vt.verifyVTBindings(link.library, "probe", evidence([probe, factory])),
	).toThrow();
	expect(() =>
		vt.verifyVTBindings(link.library, "probe", {
			...app,
			bindings: app.bindings.replace("external", "weak external"),
		}),
	).toThrow();
	vt.verifyVTBindings(link.library, "coexist", evidence([probe, factory]));
});

test("the split Debug app and test host require both strong VT imports", () => {
	const both = evidence([probe, factory]);
	for (const caller of callers) {
		vt.verifyVTBindings(link.library, caller, both);
		for (const names of [
			[],
			[probe],
			[factory],
			[probe, factory, factory],
			[probe, factory, "_yen_vt_private"],
		])
			expect(() =>
				vt.verifyVTBindings(link.library, caller, evidence(names)),
			).toThrow();
	}
	for (const name of [probe, factory]) {
		const without = evidence([name === probe ? factory : probe]);
		for (const patch of [
			{ imports: without.imports },
			{ imports: both.imports.replace(name, legacy) },
			{ bindings: both.bindings.replace(name, legacy) },
			{ bindings: without.bindings },
			{
				bindings: both.bindings.replace(
					`${name} (from libYenVT)`,
					`${name} (from libOther)`,
				),
			},
			{
				bindings: both.bindings.replace(
					`external ${name}`,
					`weak external ${name}`,
				),
			},
			{ bindings: `${both.bindings}\n${evidence([name]).bindings}` },
			{ definitions: both.definitions + name },
		])
			for (const caller of callers)
				expect(() =>
					vt.verifyVTBindings(link.library, caller, { ...both, ...patch }),
				).toThrow();
	}
});

test("reject foreign paths, missing engine, and leaked native interfaces", () => {
	const valid = evidence([factory, probe]);
	vt.verifyVTBindings(link.library, "coexist", valid);
	for (const patch of [
		{ dependencies: "" },
		{ dependencies: valid.dependencies.repeat(2) },
		{ dependencies: valid.dependencies.replace("/test folder", "@rpath") },
		{ definitions: "_main" },
		{
			bindings: `${valid.bindings}\n(undefined) external _other (from libYenVT)`,
		},
		{
			bindings: `${valid.bindings}\n(undefined) external _ghostty_version (from foreign)`,
		},
		{ definitions: "_yen_init\n_ghostty_init" },
		{ imports: `${valid.imports}\n_ghostty_version` },
		{ imports: `${valid.imports}\n_yen_vt_private` },
		{
			bindings:
				valid.bindings +
				"\n(undefined) external _yen_vt_private (from libYenVT)",
		},
	])
		for (const caller of callers)
			expect(() =>
				vt.verifyVTBindings(link.library, caller, { ...valid, ...patch }),
			).toThrow();
});

const startup =
	"YENKit 1.3.1-dev, VT 1.1.0, 80x24 write and read passed\nStartup verified zero children and zero PTY masters\n";
const roundtrip =
	startup +
	"Rejected 7 invalid requests without a child or PTY\n" +
	"PTY input, PONG 27 91, exit 23, close and ownership passed\nLive child release and reaping passed\n" +
	"Natural, late, implicit and forced close callbacks passed\n" +
	"Physical startup 1x 41x9, 2x 43x9, layout flags and teardown passed\n" +
	"Hosted focus transitions and teardown passed\n";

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
		roundtrip.slice(0, roundtrip.indexOf("Physical startup")),
		roundtrip.slice(0, roundtrip.indexOf("Hosted focus")),
		roundtrip.replace("43x9", "41x9"),
		roundtrip.replace("1.3.1-dev", "1.3.2"),
		roundtrip.replace("exit 23", "exit 0"),
		roundtrip.replace("27 91", "91 27"),
		roundtrip.replace("Rejected 7", "Rejected 0"),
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
