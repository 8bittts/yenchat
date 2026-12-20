// The candidate clean root (`_docs/16-rebuild.md` → Clean-root builds and
// maps → Candidate root): the rule that admits a rebuilt engine library, the
// checks the candidate adds to the audit, the map comparison with its
// causes, and the judge of the committed records. Fixtures stand in for the
// root; the real archive cases build two tiny objects with the system
// compiler, and nothing here builds or runs the app.
import { afterAll, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
	mkdirSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Row } from "../scripts/lib/rebuild-data";
import {
	buildMarginKb,
	engineGate,
	privateSpelling,
	scratchOf,
	toolsFolder,
	traceToolsProblem,
} from "../scripts/rebuild/54-tracked-build";
import { buildInCandidateRoot } from "../scripts/rebuild/86-candidate-root";
import {
	pinnedVendorDigests,
	vendoredPinsSha256,
} from "../scripts/rebuild/lib/build-root";
import {
	engineAdmission,
	type LibraryStructure,
	libraryStructure,
	symbolLine,
	withoutLabelNumbers,
} from "../scripts/rebuild/lib/candidate-root";
import {
	candidateHeaderFindings,
	compiledSwiftAll,
	planSourceFindings,
} from "../scripts/rebuild/lib/candidate-root-audit";
import {
	bundleManifest,
	candidateHostTools,
	checkCandidateToolchain,
	memberSections,
	pathCounts,
	sectionSizeDifferences,
} from "../scripts/rebuild/lib/candidate-root-build";
import {
	type CandidateControls,
	type CandidateRecord,
	causeFindings,
	clmRows,
	mapDifferences,
	REQUIRED_CONTROLS,
	recordFindings,
} from "../scripts/rebuild/lib/candidate-root-check";
import type { EngineDecl, HostFile } from "../scripts/rebuild/lib/tracked-host";

const ROOT = join(import.meta.dir, "..");
const sha256Of = (path: string) =>
	createHash("sha256").update(readFileSync(path)).digest("hex");
const temps: string[] = [];
function temp(): string {
	const dir = mkdtempSync(join(tmpdir(), "yen-231-"));
	temps.push(dir);
	return dir;
}
afterAll(() => {
	for (const d of temps) rmSync(d, { recursive: true, force: true });
});

const LIB = "macos-arm64/libyen-internal.a";
const file = (path: string, sha: string, size = 10) => ({
	path,
	sha256: sha,
	size,
});
const DECL: EngineDecl = {
	artifact: "yen-terminal/ghostty/macos/YENKit.xcframework",
	files: [
		file("Info.plist", "p"),
		file("macos-arm64/Headers/yen.h", "h"),
		file(LIB, "lib-declared", 100),
	],
};
const structure = (over: Partial<LibraryStructure> = {}): LibraryStructure => ({
	size: 100,
	sha256: "lib-declared",
	members: 3,
	members_sha256: "m",
	symbols: 9,
	symbols_sha256: "s",
	...over,
});
const disk = (
	lib = file(LIB, "lib-rebuilt", 120),
	extra: EngineDecl["files"] = [],
) => ({
	...DECL,
	files: [...DECL.files.filter((f) => f.path !== LIB), lib, ...extra],
});
const rebuilt = structure({ size: 120, sha256: "lib-rebuilt" });

describe("engine admission", () => {
	test("an equal library is admitted without reading its structure", () => {
		let read = 0;
		const a = engineAdmission(DECL, DECL, null, () => {
			read++;
			return null;
		});
		expect(a).toEqual({ library: "equal", findings: [] });
		expect(read).toBe(0);
	});

	test("a rebuilt library with the declared members and symbols is admitted by structure", () => {
		expect(engineAdmission(DECL, disk(), structure(), () => rebuilt)).toEqual({
			library: "structure",
			findings: [],
		});
	});

	test("other archive members refuse the library", () => {
		const a = engineAdmission(DECL, disk(), structure(), () => ({
			...rebuilt,
			members_sha256: "other",
		}));
		expect(a.library).toBe("refused");
		expect(a.findings).toEqual([
			"engine: the library's archive members differ",
		]);
	});

	test("other symbols refuse the library", () => {
		const a = engineAdmission(DECL, disk(), structure(), () => ({
			...rebuilt,
			symbols: 10,
		}));
		expect(a.findings).toEqual(["engine: the library's symbols differ"]);
	});

	test("a differing header refuses the artifact even with an equal library", () => {
		const d = {
			...DECL,
			files: DECL.files.map((f) =>
				f.path.endsWith("yen.h") ? { ...f, sha256: "other" } : f,
			),
		};
		const a = engineAdmission(DECL, d, structure(), () => rebuilt);
		expect(a.library).toBe("refused");
		expect(a.findings).toEqual([
			"engine: digest differs for macos-arm64/Headers/yen.h, and only the library may",
		]);
	});

	test("an added or a missing file refuses the artifact", () => {
		expect(
			engineAdmission(
				DECL,
				disk(undefined, [file("x.h", "x")]),
				structure(),
				() => rebuilt,
			).findings,
		).toEqual(["engine: undeclared file x.h"]);
		const missing = {
			...DECL,
			files: DECL.files.filter((f) => f.path !== "Info.plist"),
		};
		expect(
			engineAdmission(DECL, missing, structure(), () => rebuilt).findings,
		).toEqual(["engine: missing file Info.plist"]);
	});

	test("a structure record of another library, or none, refuses a differing library", () => {
		expect(
			engineAdmission(
				DECL,
				disk(),
				structure({ sha256: "older" }),
				() => rebuilt,
			).findings,
		).toEqual(["engine: the structure record is not of the declared library"]);
		expect(engineAdmission(DECL, disk(), null, () => rebuilt).findings).toEqual(
			["engine: no structure record of the declared library"],
		);
	});

	test("a structure read from another file than the one on disk refuses the library", () => {
		expect(
			engineAdmission(DECL, disk(), structure(), () => structure({ size: 120 }))
				.findings,
		).toEqual(["engine: the rebuilt structure is not of the library on disk"]);
	});

	test("a rebuilt library whose structure was not read is refused", () => {
		const a = engineAdmission(DECL, disk(), structure(), () => null);
		expect(a.library).toBe("refused");
		expect(a.findings).toEqual([
			"engine: the rebuilt library's structure was not read",
		]);
	});

	test("the same counts with other member or symbol names refuse the library", () => {
		expect(
			engineAdmission(DECL, disk(), structure(), () => ({
				...rebuilt,
				symbols_sha256: "other",
			})).findings,
		).toEqual(["engine: the library's symbols differ"]);
		expect(
			engineAdmission(DECL, disk(), structure(), () => ({
				...rebuilt,
				members: 4,
			})).findings,
		).toEqual(["engine: the library's archive members differ"]);
	});

	test("a declaration that lists no file refuses the artifact", () => {
		expect(
			engineAdmission(
				{ ...DECL, files: [] },
				disk(),
				structure(),
				() => rebuilt,
			),
		).toEqual({
			library: "refused",
			findings: ["engine: the declaration lists no file"],
		});
	});

	test("an equal library does not admit an artifact with another finding", () => {
		const extra = { ...DECL, files: [...DECL.files, file("x.h", "x")] };
		expect(engineAdmission(DECL, extra, structure(), () => rebuilt)).toEqual({
			library: "refused",
			findings: ["engine: undeclared file x.h"],
		});
	});
});

describe("54 engine gate", () => {
	const declared = (name: string) => [`digest:${name}`];
	const SHARE = "yen-app/engine-share.json";
	const ENGINE = "yen-app/engine.json";

	test("without the flag every file is held to its digest and the admission is never read", () => {
		let read = 0;
		const gate = engineGate(false, declared, () => {
			read++;
			return { library: "structure", findings: [] };
		});
		expect(read).toBe(0);
		expect(gate).toEqual({
			findings: [`digest:${ENGINE}`, `digest:${SHARE}`],
			library: null,
		});
	});

	test("with the flag the library is admitted by structure and the share files stay held to their digest", () => {
		const seen: string[] = [];
		const gate = engineGate(
			true,
			(name) => {
				seen.push(name);
				return name === SHARE ? ["share differs"] : ["never asked"];
			},
			() => ({ library: "structure", findings: [] }),
		);
		expect(seen).toEqual([SHARE]);
		expect(gate).toEqual({ findings: ["share differs"], library: "structure" });
	});

	test("with the flag a refused admission refuses the build", () => {
		const gate = engineGate(
			true,
			() => [],
			() => ({ library: "refused", findings: ["engine: symbols differ"] }),
		);
		expect(gate.findings).toEqual(["engine: symbols differ"]);
		expect(gate.library).toBe("refused");
	});
});

describe("symbol lines", () => {
	test("drop the archive path, the value and the size; keep a name with spaces", () => {
		expect(symbolLine("/x/lib.a[a.o]: _sym T 1f0 20")).toBe("[a.o]: _sym T");
		expect(symbolLine("/x/lib.a[a.o]: _FT_Div U 0 0")).toBe("[a.o]: _FT_Div U");
		expect(symbolLine("lib.a[b.o]: -[A b:c] t 10 4")).toBe("[b.o]: -[A b:c] t");
		expect(symbolLine("lib.a[b.o]: u8,[]const u 0")).toBe(
			"[b.o]: u8,[]const u",
		);
		// The value `c` is also a kind letter; the kind is the first letter that only hex values follow.
		expect(symbolLine("lib.a[bdf.o]: _BDF_Face_Init t c 0")).toBe(
			"[bdf.o]: _BDF_Face_Init t",
		);
		expect(symbolLine("not a symbol line")).toBeNull();
	});
});

describe("local label numbers", () => {
	test("an anonymous local label is compared without its number, every other name as written", () => {
		expect(withoutLabelNumbers("[compiler_rt.o]: l___anon_201331111 s")).toBe(
			"[compiler_rt.o]: l___anon_# s",
		);
		expect(withoutLabelNumbers("[compiler_rt.o]: l___anon_234885543 s")).toBe(
			"[compiler_rt.o]: l___anon_# s",
		);
		for (const kept of [
			"[a.o]: ___anon_12 t",
			"[a.o]: _l___anon_12 T",
			"[a.o]: l___anon_12x s",
			"[a.o]: _main T",
		])
			expect(withoutLabelNumbers(kept)).toBe(kept);
	});
});

/** A static library of two members; `path` goes into a string, `fn` names a function. */
function archive(dir: string, path: string, fn: string): string {
	mkdirSync(dir, { recursive: true });
	writeFileSync(
		join(dir, "a.c"),
		`const char *where(void) { return "${path}"; }\nint ${fn}(int x) { return x + 1; }\n`,
	);
	writeFileSync(join(dir, "b.c"), "int other(int y) { return y * 2; }\n");
	for (const n of ["a", "b"]) {
		const r = spawnSync("/usr/bin/cc", [
			"-c",
			"-O1",
			join(dir, `${n}.c`),
			"-o",
			join(dir, `${n}.o`),
		]);
		if (r.status !== 0) throw new Error(`cc exited ${r.status}`);
	}
	const lib = join(dir, "lib.a");
	const r = spawnSync("/usr/bin/ar", [
		"rcs",
		lib,
		join(dir, "a.o"),
		join(dir, "b.o"),
	]);
	if (r.status !== 0) throw new Error(`ar exited ${r.status}`);
	return lib;
}

describe("library structure of real archives", () => {
	const dir = temp();
	const declared = libraryStructure(
		archive(join(dir, "d"), "/root/one/src", "work"),
	);
	test("another build path changes the bytes but not the members or symbols", () => {
		const moved = libraryStructure(
			archive(join(dir, "m"), "/a/much/longer/root/two/src", "work"),
		);
		expect(moved.sha256).not.toBe(declared.sha256);
		expect(moved.members_sha256).toBe(declared.members_sha256);
		expect(moved.symbols_sha256).toBe(declared.symbols_sha256);
	});
	test("another function changes the symbols", () => {
		const other = libraryStructure(
			archive(join(dir, "o"), "/root/one/src", "play"),
		);
		expect(other.members_sha256).toBe(declared.members_sha256);
		expect(other.symbols_sha256).not.toBe(declared.symbols_sha256);
	});
	test("the path strings of each build are counted", () => {
		const lib = archive(join(dir, "c"), "/private/tmp/root-c/src", "work");
		expect(
			pathCounts(lib, { root: "/private/tmp/root-c", none: "/nowhere" }),
		).toEqual({
			root: 1,
			none: 0,
		});
	});
});

describe("54 start margin", () => {
	test("defaults to 6 GiB and accepts 2 to 6 whole GiB", () => {
		expect(buildMarginKb(undefined)).toBe(6 * 1024 * 1024);
		expect(buildMarginKb("3")).toBe(3 * 1024 * 1024);
		for (const bad of ["1", "7", "2.5", "x", ""])
			expect(() => buildMarginKb(bad)).toThrow("--disk-margin-gib");
	});
});

describe("54 compiled lists under /private/tmp", () => {
	test("the short spelling Xcode writes and the long one of the script's folder compare equal", () => {
		expect(privateSpelling("/tmp/w/root-c/src/A.swift")).toBe(
			"/private/tmp/w/root-c/src/A.swift",
		);
		expect(privateSpelling("/var/folders/x")).toBe("/private/var/folders/x");
		expect(privateSpelling("/tmp")).toBe("/private/tmp");
		for (const kept of [
			"/private/tmp/w",
			"/Users/dev/yenchat/A.swift",
			"/tmpx/a",
			"/variable/a",
		])
			expect(privateSpelling(kept)).toBe(kept);
	});
});

describe("the candidate root unregisters its app products", () => {
	test("after success and after failure, keeping the build's error", () => {
		const events: string[] = [];
		const unregister = (dir: string) => {
			events.push(`unregister ${dir}`);
			return ["/Users/dev/root-c/host/dd/YEN.app"];
		};
		const out = buildInCandidateRoot(
			"/Users/dev/root-c",
			() => "built",
			unregister,
		);
		expect(out.field).toBe("unregistered=1 remaining=0");
		expect(() =>
			buildInCandidateRoot(
				"/Users/dev/root-c",
				() => {
					throw new Error("host-build exited 65");
				},
				unregister,
			),
		).toThrow("host-build exited 65");
		expect(events).toEqual([
			"unregister /Users/dev/root-c",
			"unregister /Users/dev/root-c",
		]);
	});

	test("main builds only through the seam", () => {
		const text = readFileSync(
			join(ROOT, "scripts/rebuild/86-candidate-root.ts"),
			"utf8",
		);
		const build =
			/\nfunction buildMode\(\): void \{\n([\s\S]*?)\n\}\n/.exec(text)?.[1] ??
			"";
		expect(build).toContain("buildInCandidateRoot(layout.root, () =>");
		expect(build.match(/rootSteps\(/g)?.length).toBe(1);
	});
});

describe("the candidate toolchain pin", () => {
	const candidate = { zig: "0.17.0", xcode_build: "27C47", sdk_build: "26C57" };
	const reference = (
		JSON.parse(
			readFileSync(join(ROOT, "rebuild/build/declared-inputs.json"), "utf8"),
		) as { toolchain: Record<string, string> }
	).toolchain;

	test("the candidate builds on Xcode 27C47, SDK 26C57 and Zig 0.17.0", () => {
		expect(() =>
			checkCandidateToolchain({
				...candidate,
				sdk_version: "27.3",
				swift: "swiftlang-x",
			}),
		).not.toThrow();
	});

	test("each other tool build fails, naming the tool and the candidate pin", () => {
		for (const [key, other] of [
			["zig", "0.16.0"],
			["xcode_build", "27B52"],
			["sdk_build", "26B118"],
		] as const)
			expect(() =>
				checkCandidateToolchain({ ...candidate, [key]: other }),
			).toThrow(`toolchain ${key} is ${other}; the candidate pins`);
		const { zig: _zig, ...noZig } = candidate;
		expect(() => checkCandidateToolchain(noZig)).toThrow("toolchain zig is");
	});

	test("the pin is the candidate's own, not the reference's declared toolchain", () => {
		expect(reference.xcode_build).not.toBe(candidate.xcode_build);
		expect(() => checkCandidateToolchain(reference)).toThrow(
			"the candidate pins",
		);
	});

	test("86 checks its root against the candidate pin only", () => {
		const text = readFileSync(
			join(ROOT, "scripts/rebuild/86-candidate-root.ts"),
			"utf8",
		);
		const build =
			/\nfunction buildMode\(\): void \{\n([\s\S]*?)\n\}\n/.exec(text)?.[1] ??
			"";
		expect(build).toContain("checkCandidateToolchain(toolchain)");
		expect(text).not.toMatch(/\bcheckToolchain\b/);
	});
});

describe("the candidate host-tools pin", () => {
	const PIN = "rebuild/build/candidate/host-tools-trace.json";
	/** A tree with a pinned tool, and a 1.313 list whose only tool is missing. */
	const tree = (tools?: (real: string, sha: string) => unknown[]) => {
		const root = temp();
		const real = join(root, "bin-real", "tool");
		mkdirSync(join(root, "bin-real"), { recursive: true });
		writeFileSync(real, "#!/bin/sh\necho tool 1.0\n", { mode: 0o755 });
		const sha = sha256Of(real);
		mkdirSync(join(root, "rebuild/build/candidate"), { recursive: true });
		writeFileSync(
			join(root, "rebuild/build/declared-inputs.json"),
			JSON.stringify({
				host_tools: [
					{
						name: "old",
						path: join(root, "gone/old"),
						sha256: "0".repeat(64),
						version: "old 1",
					},
				],
			}),
		);
		if (tools)
			writeFileSync(
				join(root, PIN),
				JSON.stringify({
					calls: { tool: 1 },
					tools: tools(real, sha),
				}),
			);
		return { root, real, sha, work: join(root, "work") };
	};
	const tool = (path: string, sha: string) => ({
		name: "tool",
		path,
		sha256: sha,
		version: "tool 1.0",
	});

	test("a build writes a wrapper for each pinned tool and never reads the 1.313 list", () => {
		const t = tree((real, sha) => [tool(real, sha)]);
		expect(candidateHostTools(t.root)).toEqual([tool(t.real, t.sha)]);
		const dir = toolsFolder(t.work, t.root);
		expect(readFileSync(join(dir, "tool"), "utf8")).toContain(
			JSON.stringify(t.real),
		);
		expect(spawnSync("/bin/ls", [dir], { encoding: "utf8" }).stdout).toBe(
			"tool\n",
		);
	});

	test("a pinned tool whose bytes changed fails the build", () => {
		const t = tree((real) => [tool(real, "f".repeat(64))]);
		expect(() => toolsFolder(t.work, t.root)).toThrow(
			`host tool tool: ${t.real} no longer has its declared digest`,
		);
	});

	test("a pinned tool whose path moved, as a Homebrew upgrade moves it, fails the build", () => {
		const t = tree((real, sha) => [
			tool(real.replace("bin-real", "bin-older"), sha),
		]);
		expect(() => toolsFolder(t.work, t.root)).toThrow("is missing");
	});

	test("without the candidate pin a build fails and does not fall back to the 1.313 list", () => {
		const t = tree();
		expect(() => toolsFolder(t.work, t.root)).toThrow(PIN);
		const empty = tree(() => []);
		expect(() => toolsFolder(empty.work, empty.root)).toThrow("no host tools");
	});

	test("54 and 86 read the candidate pin, not the declared host tools", () => {
		const read = (p: string) => readFileSync(join(ROOT, p), "utf8");
		const host = read("scripts/rebuild/54-tracked-build.ts");
		const root = read("scripts/rebuild/86-candidate-root.ts");
		expect(host).not.toContain("declared-inputs.json");
		expect(host).toContain("candidateHostTools(root)");
		expect(root).not.toContain("manifest.host_tools");
		expect(root.match(/candidateHostTools\(\)/g)?.length).toBeGreaterThan(0);
	});

	test("54 traces only as a scratch build: never recorded and never stamped as the plan's build", () => {
		expect(traceToolsProblem(["--trace-tools", "/w/tools"])).toBeNull();
		expect(traceToolsProblem(["--trace-tools", "/w/tools", "--record"])).toBe(
			"--trace-tools is a trace build and cannot be recorded",
		);
		expect(
			scratchOf({
				drop: undefined,
				dropTest: undefined,
				trace: "/w/tools",
				through: 5,
				last: 5,
			}),
		).toBe("--trace-tools");
	});

	test("the committed pin lists exactly the tools its trace ran, each with path, version and digest", () => {
		const pin = JSON.parse(readFileSync(join(ROOT, PIN), "utf8")) as {
			calls: Record<string, number>;
			tools: { name: string; path: string; version: string; sha256: string }[];
		};
		expect(pin.tools.map((t) => t.name).sort()).toEqual(
			Object.keys(pin.calls).sort(),
		);
		for (const t of pin.tools) {
			expect(t.path.startsWith("/")).toBe(true);
			expect(t.version.length).toBeGreaterThan(0);
			expect(t.sha256).toMatch(/^[0-9a-f]{64}$/);
		}
	});
});

describe("audit checks the candidate adds", () => {
	test("a product header copy must be a byte copy of the engine's include file", () => {
		const root = temp();
		mkdirSync(join(root, "src/e/include"), { recursive: true });
		mkdirSync(join(root, "host/dd/Build/Products/ReleaseLocal/include"), {
			recursive: true,
		});
		writeFileSync(join(root, "src/e/include/yen.h"), "engine\n");
		const copy = "host/dd/Build/Products/ReleaseLocal/include/yen.h";
		writeFileSync(join(root, copy), "engine\n");
		expect(candidateHeaderFindings(root, [copy], "src/e")).toEqual([]);
		writeFileSync(join(root, copy), "libghostty-vt\n");
		expect(
			candidateHeaderFindings(root, [copy], "src/e").map((f) => f.reason),
		).toEqual(["foreign-header"]);
	});

	const plan = (host: string, targets: string[], order = 1): HostFile =>
		({
			path: host,
			cls: "overlay",
			host,
			targets,
			order,
		}) as unknown as HostFile;
	const PLAN = [
		plan("yen-terminal/overlays/macos/Sources/A.swift", ["YEN"]),
		plan("yen-terminal/overlays/macos/Tests/T.swift", ["YENTests"]),
		plan("yen-terminal/overlays/macos/Sources/Late.swift", ["YEN"], 9),
	];

	test("compiled sources must be admitted to a built target or derived by Xcode", () => {
		const ok = [
			"src/yen-terminal/overlays/macos/Sources/A.swift",
			"host/dd/Build/Intermediates.noindex/YEN.build/DerivedSources/GeneratedAssetSymbols.swift",
		];
		expect(planSourceFindings(ok, PLAN, 5)).toEqual([]);
		const bad = [
			"src/yen-terminal/overlays/macos/Tests/T.swift",
			"src/yen-terminal/overlays/macos/Sources/Late.swift",
			"src/yen-terminal/overlays/macos/Sources/Probe.swift",
			"host/other/Stray.swift",
		];
		expect(planSourceFindings(bad, PLAN, 5).map((f) => f.where)).toEqual(bad);
		expect(planSourceFindings(ok, [], 5)).toEqual([
			{
				reason: "stale-source",
				where: "plan",
				detail: "the admission plan admits no Swift source",
			},
		]);
	});

	test("a source the compiler read from outside the root reaches the check", () => {
		const root = temp();
		const list =
			"host/dd/Build/Intermediates.noindex/YEN.build/ReleaseLocal/YEN.build/Objects-normal/arm64/YEN.SwiftFileList";
		mkdirSync(join(root, list, ".."), { recursive: true });
		const outside =
			"/Users/dev/yenchat/yen-terminal/overlays/macos/Sources/A.swift";
		const derivedOutside =
			"/Users/dev/dd/YEN.build/DerivedSources/GeneratedAssetSymbols.swift";
		writeFileSync(
			join(root, list),
			`${root}/src/yen-terminal/overlays/macos/Sources/A.swift\n${outside}\n${derivedOutside}\n`,
		);
		const compiled = compiledSwiftAll(root, [list]);
		expect(compiled).toEqual([
			derivedOutside,
			outside,
			"src/yen-terminal/overlays/macos/Sources/A.swift",
		]);
		expect(planSourceFindings(compiled, PLAN, 5).map((f) => f.where)).toEqual([
			derivedOutside,
			outside,
		]);
	});
});

describe("bundle facts", () => {
	test("the manifest lists files with digests, folders and links", () => {
		const b = join(temp(), "YEN.app");
		mkdirSync(join(b, "Contents/MacOS"), { recursive: true });
		writeFileSync(join(b, "Contents/MacOS/yen"), "x");
		symlinkSync("MacOS/yen", join(b, "Contents/link"));
		expect(bundleManifest(b)).toEqual([
			{ path: "Contents", type: "dir" },
			{ path: "Contents/link", type: "link", target: "MacOS/yen" },
			{ path: "Contents/MacOS", type: "dir" },
			{
				path: "Contents/MacOS/yen",
				type: "file",
				size: 1,
				sha256:
					"2d711642b726b04401627ca9fbac32f5c8530fb1903cc4db02258717921a4881",
			},
		]);
	});

	test("section sizes are compared per member, by position", () => {
		const text = (n: number) =>
			`lib.a(a.o):\nSegment : 9\n\tSection (__TEXT, __text): 32\n\tSection (__TEXT, __cstring): ${n}\nlib.a(a.o):\n\tSection (__TEXT, __text): 8\n`;
		expect(
			sectionSizeDifferences(memberSections(text(5)), memberSections(text(5))),
		).toEqual({
			members_only_one_side: 0,
			sections: {},
		});
		expect(
			sectionSizeDifferences(memberSections(text(5)), memberSections(text(7))),
		).toEqual({
			members_only_one_side: 0,
			sections: { "__TEXT,__cstring": 1 },
		});
	});

	test("a member one library lacks is counted, not compared", () => {
		const one = memberSections("lib.a(a.o):\n\tSection (__TEXT, __text): 32\n");
		const two = memberSections(
			"lib.a(a.o):\n\tSection (__TEXT, __text): 32\nlib.a(b.o):\n\tSection (__TEXT, __text): 8\n",
		);
		expect(sectionSizeDifferences(one, two)).toEqual({
			members_only_one_side: 1,
			sections: {},
		});
	});

	test("an empty bundle is refused", () => {
		const b = join(temp(), "Empty.app");
		mkdirSync(b, { recursive: true });
		expect(() => bundleManifest(b)).toThrow(/an empty bundle/);
	});

	test("a root given by its long spelling is counted where the file holds the short one", () => {
		const f = join(temp(), "strings.bin");
		writeFileSync(f, "x /tmp/root-s/src/a.zig y /tmp/root-s/src/b.zig z");
		expect(pathCounts(f, { root: "/private/tmp/root-s" })).toEqual({ root: 2 });
	});
});

describe("map comparison", () => {
	const ref: Row[] = [
		{ id: "DLM-zig.engine.p.1", kind: "zig-package", subject: "p" },
		{ id: "DLM-zig.zmx.q.2", kind: "zig-package", subject: "q" },
		{
			id: "DLM-macho.yen.3",
			kind: "macho",
			subject: "Contents/MacOS/yen",
			archs: ["arm64"],
			linked: ["L"],
			rpaths: [],
			uuids: [{ arch: "arm64", uuid: "A" }],
		},
	];
	const cand: Row[] = [
		{ id: "DLM-zig.engine.p.1", kind: "zig-package", subject: "p" },
		{
			id: "DLM-macho.yen.3",
			kind: "macho",
			subject: "Contents/MacOS/yen",
			archs: ["arm64"],
			linked: ["L"],
			rpaths: [],
			uuids: [{ arch: "arm64", uuid: "B" }],
		},
	];

	test("finds each field that differs and each entry on one side only", () => {
		expect(mapDifferences(cand, ref)).toEqual([
			{ group: "macho", subject: "Contents/MacOS/yen", field: "uuids" },
			{ group: "zig.zmx", subject: "q", field: "only-reference" },
		]);
	});

	test("finds a linked library, a vendored digest and a candidate-only entry", () => {
		const yen = cand[1] as Row;
		const more: Row[] = [
			cand[0] as Row,
			{ ...yen, linked: ["L", "Extra"], uuids: [{ arch: "arm64", uuid: "A" }] },
			{
				id: "DLM-vendored.t.4",
				kind: "vendored",
				subject: "bin/t",
				sha256: "new",
			},
			{ id: "DLM-zig.engine.r.5", kind: "zig-package", subject: "r" },
		];
		const refMore: Row[] = [
			...ref,
			{
				id: "DLM-vendored.t.4",
				kind: "vendored",
				subject: "bin/t",
				sha256: "old",
			},
		];
		expect(mapDifferences(more, refMore)).toEqual([
			{ group: "macho", subject: "Contents/MacOS/yen", field: "linked" },
			{ group: "vendored", subject: "bin/t", field: "sha256" },
			{ group: "zig.engine", subject: "r", field: "only-candidate" },
			{ group: "zig.zmx", subject: "q", field: "only-reference" },
		]);
	});

	test("a cause for another subject or another field explains nothing", () => {
		const diffs = mapDifferences(cand, ref);
		const zmx = { group: "zig.zmx", field: "only-reference", cause: "no zmx" };
		expect(
			causeFindings(diffs, [
				{
					group: "macho",
					subject: "Contents/MacOS/other",
					field: "uuids",
					cause: "x",
				},
				zmx,
			]),
		).toEqual([
			"cause macho/Contents/MacOS/other/uuids matches no difference",
			"difference macho/Contents/MacOS/yen/uuids has no cause",
		]);
		expect(
			causeFindings(diffs, [
				{
					group: "macho",
					subject: "Contents/MacOS/yen",
					field: "linked",
					cause: "x",
				},
				zmx,
			]),
		).toEqual([
			"cause macho/Contents/MacOS/yen/linked matches no difference",
			"difference macho/Contents/MacOS/yen/uuids has no cause",
		]);
	});

	test("every difference needs a cause, and every cause a difference", () => {
		const diffs = mapDifferences(cand, ref);
		const causes = [
			{
				group: "macho",
				subject: "Contents/MacOS/yen",
				field: "uuids",
				cause: "built per root",
			},
			{ group: "zig.zmx", field: "only-reference", cause: "no zmx build" },
		];
		expect(causeFindings(diffs, causes)).toEqual([]);
		expect(causeFindings(diffs, causes.slice(1))).toEqual([
			"difference macho/Contents/MacOS/yen/uuids has no cause",
		]);
		expect(
			causeFindings(diffs, [
				...causes,
				{ group: "vendored", field: "sha256", cause: "x" },
			]),
		).toEqual(["cause vendored/*/sha256 matches no difference"]);
		expect(
			causeFindings(diffs, [
				{ ...causes[0], cause: " " } as never,
				causes[1] as never,
			]),
		).toEqual(["cause macho/uuids: empty cause"]);
	});

	test("rows carry the reference row, the differing fields and their causes", () => {
		const rows = clmRows(cand, ref, [
			{ group: "macho", field: "uuids", cause: "built per root" },
			{ group: "zig.zmx", field: "only-reference", cause: "no zmx build" },
		]);
		const yen = rows.find((r) => r.subject === "Contents/MacOS/yen");
		expect(yen?.reference).toBe("DLM-macho.yen.3");
		expect(yen?.differs).toEqual(["uuids"]);
		expect(yen?.causes).toEqual(["built per root"]);
		expect(rows.find((r) => r.subject === "q")?.side).toBe("reference");
		expect(rows.find((r) => r.subject === "p")?.differs).toEqual([]);
	});
});

describe("record judge", () => {
	const COMMIT = "40cc147a".padEnd(40, "0");
	const inputs = { files: 900, sha256: "sha256:abc" };
	const PINS = "p".repeat(64);
	const record = (): CandidateRecord => ({
		commit: COMMIT,
		host_inputs: { ...inputs },
		vendored_pins_sha256: PINS,
		steps: [{ step: "source", marker: `HEAD=${COMMIT}` }],
		bundle: {
			files: 484,
			manifest_sha256: "m",
			yen_commit: COMMIT.slice(0, 7),
		},
		engine: {
			admission: { library: "structure", findings: [] },
			files: [
				...DECL.files.filter((f) => f.path !== LIB),
				file(LIB, "lib-rebuilt", 120),
			],
			library_difference: {
				sections: {
					members: 277,
					members_only_one_side: 0,
					sections: { "__DWARF,__debug_line": 89, "__DWARF,__debug_str": 268 },
				},
			},
		},
		unregistered: "unregistered=2 remaining=0",
		isolation_failures: [],
	});
	const controls = (): CandidateControls => ({
		baseline_reasons: [],
		after_reasons: [],
		controls: Object.entries(REQUIRED_CONTROLS).map(([name, expected]) => ({
			name,
			expected,
			reasons: expected.split(","),
		})),
	});
	const judge = (
		r = record(),
		c = controls(),
		current = inputs,
		audit = { findings: [] as unknown[], bundle_paths: 484 },
	) =>
		recordFindings({
			record: r,
			audit,
			controls: c,
			current,
			decl: DECL,
			pins: PINS,
		});

	test("a consistent record passes", () => {
		expect(judge()).toEqual([]);
	});

	test("a root checked against other vendored pins than its commit's baselines fails", () => {
		const r = record();
		r.vendored_pins_sha256 = "o".repeat(64);
		expect(judge(r)).toEqual([
			"the root's vendored files were checked against other pins than its commit's baselines",
		]);
		const { vendored_pins_sha256: _gone, ...bare } = record();
		expect(judge(bare as CandidateRecord)).toEqual([
			"the root's vendored files were checked against other pins than its commit's baselines",
		]);
	});

	test("a root built with the reference zmx for a commit that pins another zmx fails", () => {
		const reference = pinnedVendorDigests(
			JSON.parse(readFileSync(join(ROOT, "rebuild/reference.json"), "utf8")),
		);
		const commit = reference.map(([p, d]): [string, string] =>
			p === "zmx/zmx" ? [p, "c".repeat(64)] : [p, d],
		);
		const r = record();
		r.vendored_pins_sha256 = vendoredPinsSha256(reference);
		expect(
			recordFindings({
				record: r,
				audit: { findings: [], bundle_paths: 484 },
				controls: controls(),
				current: inputs,
				decl: DECL,
				pins: vendoredPinsSha256(commit),
			}),
		).toEqual([
			"the root's vendored files were checked against other pins than its commit's baselines",
		]);
	});

	test("a record of other host inputs fails", () => {
		expect(
			judge(record(), controls(), { files: 900, sha256: "sha256:other" }),
		).toEqual([
			"the root was built from other host inputs than this tree holds",
		]);
	});

	test("a record of the same digest over another number of files fails", () => {
		expect(judge(record(), controls(), { ...inputs, files: 901 })).toEqual([
			"the root was built from other host inputs than this tree holds",
		]);
	});

	test("a short commit fails", () => {
		const r = record();
		r.commit = COMMIT.slice(0, 12);
		r.steps = [{ step: "source", marker: `HEAD=${r.commit}` }];
		expect(judge(r)).toEqual(["the record names no full commit"]);
	});

	test("an admission that is refused, or holds a finding, fails whatever the other field says", () => {
		const refused = record();
		refused.engine.admission = { library: "refused", findings: [] };
		expect(judge(refused)).toEqual(["the engine was not admitted (refused)"]);
		const finding = record();
		finding.engine.admission = { library: "structure", findings: ["x"] };
		expect(judge(finding)).toEqual(["the engine was not admitted (structure)"]);
	});

	test("a recorded engine that lacks a declared file fails", () => {
		const r = record();
		r.engine.files = r.engine.files.filter((f) => f.path !== "Info.plist");
		expect(judge(r)).toEqual([
			"the recorded engine lacks Info.plist",
			"the recorded engine holds another number of files",
		]);
	});

	test("a library admitted as equal must carry the declared digest", () => {
		const r = record();
		r.engine.admission = { library: "equal", findings: [] };
		expect(judge(r)).toEqual([
			`the recorded engine's ${LIB} is not the declared file`,
		]);
	});

	test("a library admitted by structure may differ in size in its debug sections only", () => {
		const sections = (over: Record<string, unknown>) => {
			const r = record();
			r.engine.library_difference = {
				sections: {
					members: 277,
					members_only_one_side: 0,
					sections: { "__DWARF,__debug_str": 268 },
					...over,
				},
			};
			return judge(r);
		};
		expect(sections({})).toEqual([]);
		expect(sections({ sections: {} })).toEqual([]);
		expect(
			sections({
				sections: { "__DWARF,__debug_str": 268, "__TEXT,__text": 1 },
			}),
		).toEqual([
			"the rebuilt engine library differs in size outside its debug sections: __TEXT,__text",
		]);
		expect(sections({ members_only_one_side: 1 })).toEqual([
			"the rebuilt engine library and the declared one do not hold the same members",
		]);
		expect(sections({ members: 0 })).toEqual([
			"the receipt compared no member of the rebuilt engine library",
		]);
	});

	test("a receipt that does not say how a rebuilt library differs fails", () => {
		const none = record();
		none.engine = {
			admission: none.engine.admission,
			files: none.engine.files,
		};
		expect(judge(none)).toEqual([
			"the receipt does not compare the rebuilt engine library's sections with the declared one's",
		]);
		const text = record();
		text.engine.library_difference = "not compared: no declared library here";
		expect(judge(text)).toEqual([
			"the receipt does not compare the rebuilt engine library's sections with the declared one's",
		]);
	});

	test("a library admitted as equal needs no section comparison", () => {
		const r = record();
		r.engine = {
			admission: { library: "equal", findings: [] },
			files: [...DECL.files],
		};
		expect(judge(r)).toEqual([]);
	});

	test("an isolation failure fails", () => {
		const r = record();
		r.isolation_failures = ["operator DerivedData names the root"];
		expect(judge(r)).toEqual(["the root's isolation failed"]);
	});

	test("a control recorded with another expectation fails", () => {
		const c = controls();
		const first = c.controls[0] as { expected: string; reasons: string[] };
		first.expected = "undeclared-resource";
		first.reasons = ["foreign-header"];
		expect(judge(record(), c)).toEqual([
			"control header-from-other-build did not fail for exactly foreign-header",
		]);
	});

	test("a record of another commit fails", () => {
		const r = record();
		r.steps = [{ step: "source", marker: `HEAD=${"f".repeat(40)}` }];
		expect(judge(r)).toEqual([
			"the root's source step checked out another commit",
		]);
		const s = record();
		s.bundle.yen_commit = "deadbee";
		expect(judge(s)).toEqual(["the bundle was stamped with another commit"]);
	});

	test("an engine refused, or a declared file that differs, fails", () => {
		const r = record();
		r.engine.admission = { library: "refused", findings: ["x"] };
		expect(judge(r)).toEqual(["the engine was not admitted (refused)"]);
		const h = record();
		h.engine.files = h.engine.files.map((f) =>
			f.path.endsWith(".h") ? { ...f, sha256: "z" } : f,
		);
		expect(judge(h)).toEqual([
			"the recorded engine's macos-arm64/Headers/yen.h is not the declared file",
		]);
	});

	test("a record left in LaunchServices, an audit finding or another bundle fails", () => {
		const r = record();
		r.unregistered = "unregistered=2 remaining=1";
		expect(judge(r)).toEqual(["the LaunchServices cleanup left a record"]);
		expect(
			judge(record(), controls(), inputs, {
				findings: [{}],
				bundle_paths: 484,
			}),
		).toEqual(["the audit holds findings"]);
		expect(
			judge(record(), controls(), inputs, { findings: [], bundle_paths: 485 }),
		).toEqual(["the audit read another bundle than the receipt"]);
	});

	test("a control that fails for another reason too, or did not run, fails", () => {
		const c = controls();
		(c.controls[0] as { reasons: string[] }).reasons = [
			"absolute-path",
			"foreign-header",
		];
		expect(judge(record(), c)).toEqual([
			"control header-from-other-build did not fail for exactly foreign-header",
		]);
		// The build setting must reach both the build database and the scans.
		const s = controls();
		const setting = s.controls.find(
			(x) => x.name === "build-setting-names-other-root",
		) as { reasons: string[] };
		setting.reasons = ["search-path"];
		expect(judge(record(), s)).toEqual([
			"control build-setting-names-other-root did not fail for exactly absolute-path,search-path",
		]);
		const d = controls();
		d.controls = d.controls.slice(1);
		expect(judge(record(), d)).toEqual([
			"control header-from-other-build did not run",
		]);
		const e = controls();
		e.after_reasons = ["undeclared-resource"];
		expect(judge(record(), e)).toEqual([
			"the audit failed after the controls were undone",
		]);
	});
});
