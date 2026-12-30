import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import {
	cpSync,
	existsSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadPlan } from "../scripts/rebuild/53-tracked-host";
import {
	PARTS,
	trackedBuild,
	withoutEngine,
	writeStaticProject,
	xcodebuildArgs,
} from "../scripts/rebuild/54-tracked-build";
import { surfaces } from "../scripts/rebuild/68-linked-engines";
import { memoryRun } from "../scripts/rebuild/127-window-checks";
import { provideShare } from "../scripts/rebuild/lib/app-share";
import { builtInputs } from "../scripts/rebuild/lib/built-inputs";
import { mustRun, REPO_ROOT } from "../scripts/rebuild/lib/host";
import { stampFile } from "../scripts/rebuild/lib/host-inputs";
import {
	ENGINE_MARKERS,
	type FileFacts,
	parseNm,
} from "../scripts/rebuild/lib/linked-engines";
import { renderProject } from "../scripts/rebuild/lib/tracked-project";
import {
	comparisonReady,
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
	markers = defined.length > 0 ? [...ENGINE_MARKERS, "libghostty"] : [],
): FileFacts {
	return {
		path: "yen",
		role: "app-main",
		symbols: { defined: new Set(defined), undefined: new Set(imported) },
		dylibs,
		markers,
	};
}
const RELEASED = "ghostty_terminal_new";

test("the comparison requires both renderers inside the app before signing", () => {
	const both = ["yen_init", RELEASED, "$s5YenVT8HostPaneC"];
	const system = ["/usr/lib/libSystem.B.dylib", SPARKLE];
	expect(comparisonReady(program(both, [], system))).toBe(true);
	for (const name of both)
		expect(comparisonReady(program(both.filter((n) => n !== name)))).toBe(
			false,
		);
	for (const deps of [
		[],
		[...system, "/scratch/libYenVT.dylib"],
		["@rpath/libYenVT.dylib"],
	])
		expect(comparisonReady(program(both, [], deps))).toBe(false);
});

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

	test("fails with a second engine whose functions are hidden, by its name for itself or by one function", () => {
		// The released library names itself libghostty; only the prepared engine says libyen.
		const both = [...ENGINE_MARKERS, "libghostty", "libyen"];
		expect(
			staticFindings(program([RELEASED], [], undefined, both), names),
		).toEqual(["another engine is linked: prepared-module"]);

		const nm = `0000000100003f50 T _${RELEASED}\n0000000100003f90 t _yen_init\n                 U _malloc\n`;
		expect([...parseNm(nm).defined]).toEqual([RELEASED]);
		const symbols = parseNm(nm, true);
		expect([...symbols.defined]).toEqual([RELEASED, "yen_init"]);
		expect([...symbols.undefined]).toEqual(["malloc"]);
		expect(staticFindings({ ...program([]), symbols }, names)).toEqual([
			"another engine is linked: internal-framework",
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

describe.skipIf(process.platform !== "darwin")("a run of 54", () => {
	const argv = process.argv;
	const link = { version: "1.1.0", includes: [], archives: [] };
	let work = "";
	beforeEach(() => {
		work = mkdtempSync(join(tmpdir(), "yen-tracked-run-"));
		process.argv = [
			...["bun", "54", "--without-engine", "--work", work],
			...["--config", "ReleaseLocal", "--action", "build"],
		];
	});
	afterEach(() => {
		process.argv = argv;
		rmSync(work, { recursive: true, force: true });
	});

	const app = () => join(work, "dd/Build/Products/ReleaseLocal/YEN.app");
	const INNER = "Contents/Frameworks/Inner.app";
	const DEEP = `${INNER}/Contents/Frameworks/Deep.app`;

	/** The parts of a build that makes and signs an app from this C source, which names its library, and the parts that ran. */
	function parts(code: string, says = "  - VT library    : 1.1.0") {
		const ran: string[] = [];
		return {
			ran,
			provideShare: async () => {
				ran.push("resources");
				return "";
			},
			staticLibrary: async () => {
				ran.push("library");
				return link;
			},
			buildOne: () => {
				ran.push("app");
				const contents = join(app(), "Contents");
				const folder = join(contents, "MacOS");
				mkdirSync(folder, { recursive: true });
				const source = join(work, "app.c");
				writeFileSync(
					source,
					`#include <stdio.h>\n${code}\nint main(void) { puts(${JSON.stringify(says)}); return 0; }\n`,
				);
				mustRun("/usr/bin/clang", [
					...["-target", "arm64-apple-macosx27.0"],
					...[source, "-o", join(folder, "yen")],
				]);
				const nested = [DEEP, INNER].map((path) => join(app(), path));
				for (const bundle of nested)
					cpSync(folder, join(bundle, "Contents/MacOS"), { recursive: true });
				for (const bundle of [...nested, app()]) {
					writeFileSync(
						join(bundle, "Contents/Info.plist"),
						'<?xml version="1.0"?><plist version="1.0"><dict><key>CFBundleExecutable</key><string>yen</string></dict></plist>\n',
					);
					mustRun("/usr/bin/codesign", ["-fs", "-", bundle]);
				}
				return {
					files: 1,
					marker: "** BUILD SUCCEEDED **",
					targets: {},
					warnings: 0,
					errors: 0,
					findings: [],
				};
			},
			unregisterUnder: () => [],
		};
	}
	const stamp = () => join(work, stampFile("ReleaseLocal"));
	const OWN = `int ${RELEASED}(void) { return 0; }`;

	test("makes the resources before the app, and stamps an app with the released library alone", async () => {
		const steps = parts(OWN);
		expect(await trackedBuild(steps)).toBe(true);
		expect(steps.ran).toEqual(["resources", "library", "app"]);
		expect(existsSync(stamp())).toBe(true);
	});

	test("stamps no build of the tracked project, so 127 and a native lane refuse the folder", async () => {
		await trackedBuild(parts(OWN));
		expect(JSON.parse(readFileSync(stamp(), "utf8")).scratch).toBe(
			"--without-engine",
		);
		expect(() => builtInputs(work, "ReleaseLocal")).toThrow(
			"the last build was a scratch build (--without-engine)",
		);
		cpSync(stamp(), join(work, stampFile("Debug")));
		writeFileSync(
			join(work, "27.log"),
			`Executable: ${work}/dd/Build/Products/Debug/YEN.app/Contents/MacOS/yen\n`,
		);
		expect(() => memoryRun(work, work)).toThrow(
			"--debug-work holds a scratch build",
		);
	});

	test("takes the real resource step when no caller replaces it", () => {
		expect(PARTS.provideShare).toBe(provideShare);
	});

	test("builds no app without its resources", async () => {
		const steps = parts(OWN);
		steps.provideShare = () => Promise.reject(new Error("no resources"));
		await expect(trackedBuild(steps)).rejects.toThrow("no resources");
		expect(steps.ran).not.toContain("app");
	});

	test("refuses an app that holds a bundle with another file than it was signed with, and leaves no stamp", async () => {
		const steps = parts(OWN);
		const { buildOne } = steps;
		steps.buildOne = () => {
			const receipt = buildOne();
			writeFileSync(join(app(), DEEP, "Contents/Info.plist"), "x\n");
			return receipt;
		};
		await expect(trackedBuild(steps)).rejects.toThrow(
			"the built app's signature is not valid",
		);
		expect(existsSync(stamp())).toBe(false);
	});

	test("refuses an app whose library is not the pinned one, or that does not name it, and leaves no stamp", async () => {
		for (const says of ["  - VT library    : 1.0.2", "YEN 1.1.0"]) {
			await expect(trackedBuild(parts(OWN, says))).rejects.toThrow(
				"the built app's library is not 1.1.0",
			);
			expect(existsSync(stamp())).toBe(false);
		}
	});

	test("refuses an app that holds a hidden second engine, and leaves no stamp", async () => {
		const hidden = `${OWN}\n__attribute__((used, visibility("hidden"))) int yen_init(void) { return 0; }`;
		await expect(trackedBuild(parts(hidden))).rejects.toThrow(
			"static link refused: another engine is linked: internal-framework",
		);
		expect(existsSync(stamp())).toBe(false);
	});
});

describe("the build settings of an app without the engine", () => {
	const link = {
		version: "1.1.0",
		includes: ["/w/modules", "/w/a b/Headers"],
		archives: ["/w/libYenVT.a", "/w/libghostty-vt.a"],
	};

	test("link each archive and find each module", () => {
		expect(staticSettings(link)).toEqual([
			"ENABLE_DEBUG_DYLIB=NO",
			'OTHER_SWIFT_FLAGS=$(inherited) -D YEN_VT_DEBUG -D YEN_DIRECT_PANES -D YEN_TYPED_CONFIG -D YEN_WITHOUT_ENGINE -I "/w/modules" -I "/w/a b/Headers"',
			'OTHER_LDFLAGS=$(inherited) "/w/libYenVT.a" "/w/libghostty-vt.a" -lc++',
		]);
	});

	test("belong to a project in the work folder that names no YENKit and starts at yen-app", () => {
		const { model } = loadPlan(REPO_ROOT);
		const committed = renderProject(model);
		const project = renderProject(model, "/r/yen-app");
		const engine = /YENKit|A5D495A1299BEC7E00DD1313|A571AB1D2A206FCF00248498/;
		expect(committed).toMatch(engine);
		expect(project).not.toMatch(engine);
		const left = committed
			.split("\n")
			.filter((line) => !engine.test(line))
			.join("\n");
		expect(project.replace(/projectDirPath = [^;]*;/, "")).toBe(
			left.replace(/projectDirPath = [^;]*;/, ""),
		);
		expect(project).toContain('projectDirPath = "/r/yen-app";');
		const at = (library?: typeof link) => {
			const args = xcodebuildArgs(
				"/work",
				"ReleaseLocal",
				"build",
				undefined,
				library,
			);
			return args[args.indexOf("-project") + 1];
		};
		const work = mkdtempSync(join(tmpdir(), "yen-static-project-"));
		try {
			const written = writeStaticProject(work, model);
			expect(written).toBe(join(work, "YEN.xcodeproj"));
			expect(readFileSync(join(written, "project.pbxproj"), "utf8")).toBe(
				renderProject(model, join(REPO_ROOT, "yen-app")),
			);
			const scheme = readFileSync(
				join(written, "xcshareddata/xcschemes/YEN.xcscheme"),
				"utf8",
			);
			const containers = [
				...scheme.matchAll(/ReferencedContainer = "([^"]*)"/g),
			].map((m) => m[1]);
			expect(containers).toEqual(Array(4).fill(`container:${written}`));
		} finally {
			rmSync(work, { recursive: true });
		}
		expect(at(link)).toBe("/work/YEN.xcodeproj");
		expect(at()).toBe(join(REPO_ROOT, "yen-app/YEN.xcodeproj"));
	});

	test("refuse a path that Xcode would expand", () => {
		expect(() =>
			staticSettings({ ...link, archives: ["/w/$(HOME)/libYenVT.a"] }),
		).toThrow();
	});
});
