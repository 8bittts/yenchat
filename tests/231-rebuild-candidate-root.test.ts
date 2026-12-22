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
	chmodSync,
	copyFileSync,
	existsSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	realpathSync,
	renameSync,
	rmSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { canonicalJson, sha256 } from "../scripts/lib/rebuild-data";
import {
	buildMarginKb,
	engineGate,
	prepareWork,
	privateSpelling,
	toolsFolder,
	WORK_MARKER,
} from "../scripts/rebuild/54-tracked-build";
import {
	buildInCandidateRoot,
	removeCandidateRoot,
} from "../scripts/rebuild/86-candidate-root";
import { withClone } from "../scripts/rebuild/87-candidate-audit";
import type { MachoFacts } from "../scripts/rebuild/lib/build-audit";
import {
	machoFiles,
	type VendoredCopy,
	vendoredCopies,
} from "../scripts/rebuild/lib/build-maps";
import {
	commitVendorPins,
	createRoot,
	digestTree,
	rootVendoredMap,
	VENDOR_ROSTER,
	vendoredPinFindings,
	vendoredPinsSha256,
	vendorPins,
} from "../scripts/rebuild/lib/build-root";
import {
	declaredLibraryFindings,
	engineAdmission,
	type LibraryStructure,
	libraryStructure,
	symbolLine,
	withoutLabelNumbers,
} from "../scripts/rebuild/lib/candidate-root";
import {
	candidateHeaderFindings,
	compiledSwiftAll,
	sourceListFindings,
} from "../scripts/rebuild/lib/candidate-root-audit";
import {
	bundleManifest,
	candidateHostTools,
	checkCandidateToolchain,
	memberSections,
	movedHostTools,
	pathCounts,
	sectionSizeDifferences,
} from "../scripts/rebuild/lib/candidate-root-build";
import {
	type CandidateControls,
	type CandidateRecord,
	codeFindings,
	REQUIRED_CONTROLS,
	recordFindings,
	vendoredFindings,
} from "../scripts/rebuild/lib/candidate-root-check";
import {
	archiveMembers,
	codeDifferences,
} from "../scripts/rebuild/lib/engine-code";
import { mustRun } from "../scripts/rebuild/lib/host";
import {
	scannerHomeFindings,
	scannerHomePattern,
} from "../scripts/rebuild/lib/scanner-home";
import type { EngineDecl } from "../scripts/rebuild/lib/tracked-host";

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

describe("the declared library of the checkout that runs 86", () => {
	const root = temp();
	const lib = join(root, DECL.artifact, LIB);
	const declares = (sha: string) => ({
		...DECL,
		files: [file(LIB, sha, 4)],
	});

	test("must be there with the declared bytes, or the rebuilt library has nothing to be compared with", () => {
		expect(declaredLibraryFindings(root, declares("x"))).toEqual([
			`this checkout does not hold the engine library yen-app/engine.json declares (${DECL.artifact}/${LIB} is missing): build the engine, declare it and commit the declaration first`,
		]);
		mkdirSync(join(lib, ".."), { recursive: true });
		writeFileSync(lib, "code");
		expect(declaredLibraryFindings(root, declares("x"))).toEqual([
			`this checkout does not hold the engine library yen-app/engine.json declares (${DECL.artifact}/${LIB} has digest ${sha256Of(lib)}): build the engine, declare it and commit the declaration first`,
		]);
		expect(declaredLibraryFindings(root, declares(sha256Of(lib)))).toEqual([]);
	});

	test("86 asks before it makes the root, and judges the comparison before it builds the host", () => {
		const text = readFileSync(
			join(ROOT, "scripts/rebuild/86-candidate-root.ts"),
			"utf8",
		);
		const body = (name: string) =>
			new RegExp(
				`\\nfunction ${name}\\([^\\n]*\\{\\n([\\s\\S]*?)\\n\\}\\n`,
			).exec(text)?.[1] ?? "";
		const build = body("buildMode");
		expect(build).toContain("declaredLibraryFindings(");
		expect(build.indexOf("declaredLibraryFindings(")).toBeLessThan(
			build.indexOf("prepare()"),
		);
		expect(body("engineFacts")).toContain("differenceFindings(");
		const steps = body("rootSteps");
		expect(steps).toContain("engineFacts(ctx)");
		expect(steps.indexOf("engineFacts(ctx)")).toBeLessThan(
			steps.indexOf("buildHost(ctx)"),
		);
	});

	test("86 compares the host inputs before the engine build and again after the host build", () => {
		const text = readFileSync(
			join(ROOT, "scripts/rebuild/86-candidate-root.ts"),
			"utf8",
		);
		const steps =
			/\nfunction rootSteps\([^\n]*\{\n([\s\S]*?)\n\}\n/.exec(text)?.[1] ?? "";
		const first = steps.indexOf("requireSameInputs(ctx)");
		expect(first).toBeGreaterThan(steps.indexOf("fetchSource(ctx)"));
		expect(first).toBeLessThan(steps.indexOf("buildEngine(ctx)"));
		expect(steps.indexOf("hostInputFacts(ctx)")).toBeGreaterThan(
			steps.indexOf("buildHost(ctx)"),
		);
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

describe("54 --clean", () => {
	/** A folder that holds a DerivedData folder with one file in it. */
	function withDerivedData(): { work: string; product: string } {
		const work = temp();
		const product = join(work, "dd/Build/product");
		mkdirSync(dirname(product), { recursive: true });
		writeFileSync(product, "x");
		return { work, product };
	}

	test("keeps the dd of a folder that 54 did not mark", () => {
		const { work, product } = withDerivedData();
		expect(() => prepareWork(work, true)).toThrow("not a marked work folder");
		expect(readdirSync(work)).toEqual(["dd"]);
		expect(existsSync(product)).toBe(true);
	});

	test("removes the dd of its own folder, and takes a new one", () => {
		const { work } = withDerivedData();
		writeFileSync(join(work, WORK_MARKER), "");
		expect(prepareWork(work, true)).toBe(work);
		expect(readdirSync(work)).toEqual([WORK_MARKER]);
		const fresh = join(work, "fresh");
		expect(prepareWork(fresh, true)).toBe(fresh);
		expect(readdirSync(fresh)).toEqual([WORK_MARKER]);
	});

	test("makes no folder inside the repository, also through a link", () => {
		const link = join(temp(), "repo");
		symlinkSync(ROOT, link);
		for (const inside of [join(ROOT, "tmp-231"), join(link, "tmp-231")]) {
			expect(() => prepareWork(inside, true)).toThrow("outside the repository");
			expect(existsSync(inside)).toBe(false);
		}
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

	test("a record that stays fails with its path and keeps the build's error", () => {
		const stays = () => {
			throw new Error("still registered: /Users/dev/root-c/YEN.app");
		};
		expect(() =>
			buildInCandidateRoot("/Users/dev/root-c", () => "built", stays),
		).toThrow("still registered: /Users/dev/root-c/YEN.app");
		expect(() =>
			buildInCandidateRoot(
				"/Users/dev/root-c",
				() => {
					throw new Error("host-build exited 65");
				},
				stays,
			),
		).toThrow(
			"host-build exited 65; still registered: /Users/dev/root-c/YEN.app",
		);
	});

	test("a folder that the builder did not mark keeps its records and its files", () => {
		const work = realpathSync(temp());
		const root = join(work, "root-c");
		mkdirSync(root);
		writeFileSync(join(root, "kept"), "");
		const asked: string[] = [];
		const unregister = (dir: string) => {
			asked.push(dir);
			return ["/Users/dev/root-c/host/dd/YEN.app"];
		};
		expect(() => removeCandidateRoot(work, unregister)).toThrow("marker");
		expect(asked).toEqual([]);
		expect(existsSync(join(root, "kept"))).toBe(true);

		rmSync(root, { recursive: true });
		createRoot(work, "c");
		expect(removeCandidateRoot(work, unregister)).toBe(1);
		expect(asked).toEqual([root]);
		expect(existsSync(root)).toBe(false);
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

describe("the audit's list of Mach-O files", () => {
	const MAGICS = [
		"feedface",
		"cefaedfe",
		"feedfacf",
		"cffaedfe",
		"cafebabe",
		"bebafeca",
		"cafebabf",
		"bfbafeca",
	];

	test("holds a file of every Mach-O magic number, and no other file", () => {
		const bundle = temp();
		for (const magic of MAGICS)
			writeFileSync(join(bundle, magic), Buffer.from(`${magic}00`, "hex"));
		writeFileSync(join(bundle, "short"), Buffer.from("cffa", "hex"));
		writeFileSync(join(bundle, "text"), "#!/bin/sh\n");
		mkdirSync(join(bundle, "folder"));
		symlinkSync("cffaedfe", join(bundle, "link"));
		expect(
			machoFiles(bundle, [...MAGICS, "short", "text", "folder", "link"]),
		).toEqual(MAGICS);
	});

	test("fails on a file that it cannot read", () => {
		const bundle = temp();
		const path = join(bundle, "tool");
		writeFileSync(path, Buffer.from("cffaedfe", "hex"));
		chmodSync(path, 0o000);
		expect(() => machoFiles(bundle, ["tool"])).toThrow("EACCES");
		expect(() => machoFiles(bundle, ["gone"])).toThrow("ENOENT");
	});
});

describe("the candidate toolchain pin", () => {
	const candidate = { zig: "0.17.0", xcode_build: "27C47", sdk_build: "26C57" };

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
	/** A tree whose pin lists the given tools, or a tree without the pin. */
	const tree = (tools?: (real: string, sha: string) => unknown[]) => {
		const root = temp();
		const real = join(root, "bin-real", "tool");
		mkdirSync(join(root, "bin-real"), { recursive: true });
		writeFileSync(real, "#!/bin/sh\necho tool 1.0\n", { mode: 0o755 });
		const sha = sha256Of(real);
		mkdirSync(join(root, "rebuild/build/candidate"), { recursive: true });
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

	test("a build writes a wrapper for each pinned tool", () => {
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

	test("without the candidate pin, or with an empty one, a build fails", () => {
		const t = tree();
		expect(() => toolsFolder(t.work, t.root)).toThrow(PIN);
		const empty = tree(() => []);
		expect(() => toolsFolder(empty.work, empty.root)).toThrow("no host tools");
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

	const EXPECTED = ["yen-terminal/overlays/macos/Sources/A.swift"];

	test("compiled sources must be tracked for a built target or derived by Xcode", () => {
		const ok = [
			"src/yen-terminal/overlays/macos/Sources/A.swift",
			"host/dd/Build/Intermediates.noindex/YEN.build/DerivedSources/GeneratedAssetSymbols.swift",
		];
		expect(sourceListFindings(ok, EXPECTED)).toEqual([]);
		const bad = [
			"src/yen-terminal/overlays/macos/Tests/T.swift",
			"src/yen-terminal/overlays/macos/Sources/Probe.swift",
			"host/other/Stray.swift",
		];
		expect(
			sourceListFindings([...ok, ...bad], EXPECTED).map((f) => f.where),
		).toEqual(bad);
		expect(sourceListFindings(ok, [])).toEqual([
			{
				reason: "stale-source",
				where: "src",
				detail: "git tracks no Swift source for a built target",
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
		expect(sourceListFindings(compiled, EXPECTED).map((f) => f.where)).toEqual([
			derivedOutside,
			outside,
		]);
	});
});

describe("the clone that undoes the build-setting control", () => {
	function folder(): { dir: string; keep: string } {
		const work = temp();
		const dir = join(work, "dd");
		mkdirSync(dir);
		for (const name of ["a", "b", "c"]) writeFileSync(join(dir, name), name);
		return { dir, keep: join(work, "keep") };
	}

	test("goes back after steps that return and after steps that throw", () => {
		const { dir, keep } = folder();
		withClone(dir, keep, () => writeFileSync(join(dir, "a"), "changed"));
		expect(readFileSync(join(dir, "a"), "utf8")).toBe("a");
		expect(() =>
			withClone(dir, keep, () => {
				rmSync(join(dir, "b"));
				throw new Error("the build failed");
			}),
		).toThrow("the build failed");
		expect(readdirSync(dir).sort()).toEqual(["a", "b", "c"]);
		expect(existsSync(keep)).toBe(false);
	});

	test("never replaces the folder when the clone is not complete", () => {
		const { dir, keep } = folder();
		chmodSync(join(dir, "b"), 0o000);
		let ran = false;
		expect(() =>
			withClone(dir, keep, () => {
				ran = true;
			}),
		).toThrow("cp -cRp exited 1");
		expect(ran).toBe(false);
		expect(readdirSync(dir).sort()).toEqual(["a", "b", "c"]);
		expect(existsSync(keep)).toBe(false);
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

describe("record judge", () => {
	const COMMIT = "40cc147a".padEnd(40, "0");
	const inputs = { files: 900, sha256: "sha256:abc" };
	const PINS: [string, string][] = [["zmx/zmx", "a".repeat(64)]];
	const copies = (pins: [string, string][]) =>
		pins.map(([path, sha256]) => ({
			path: `Contents/Resources/bin/${path.split("/").at(-1)}`,
			sha256,
		}));
	const SAME_CODE = {
		bytes: 18_891_600,
		differing: {},
		members: 277,
		members_only_one_side: 0,
	};
	const record = (): CandidateRecord => ({
		commit: COMMIT,
		host_inputs: { ...inputs },
		vendored_pins_sha256: vendoredPinsSha256(PINS),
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
				code: { ...SAME_CODE },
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
		bundle_manifest_sha256: "m",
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
		audit: {
			findings: unknown[];
			bundle_paths: number;
			bundle_manifest_sha256?: string;
		} = { findings: [], bundle_paths: 484, bundle_manifest_sha256: "m" },
	) =>
		recordFindings({
			record: r,
			audit: { ...audit, vendored_copies: copies(PINS) },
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
		const reference: [string, string][] = [["zmx/zmx", "b".repeat(64)]];
		const commit = reference.map(([p, d]): [string, string] =>
			p === "zmx/zmx" ? [p, "c".repeat(64)] : [p, d],
		);
		const r = record();
		r.vendored_pins_sha256 = vendoredPinsSha256(reference);
		expect(
			recordFindings({
				record: r,
				audit: {
					findings: [],
					bundle_paths: 484,
					bundle_manifest_sha256: "m",
					vendored_copies: copies(commit),
				},
				controls: controls(),
				current: inputs,
				decl: DECL,
				pins: commit,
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
				code: { ...SAME_CODE },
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

	test("a library admitted by structure must hold the declared library's code bytes in every section", () => {
		const code = (over?: Record<string, unknown>) => {
			const r = record();
			r.engine.library_difference = {
				...(r.engine.library_difference as object),
				code: over && { ...SAME_CODE, ...over },
			};
			return judge(r);
		};
		expect(code({})).toEqual([]);
		// The embedded Metal library is no exception.
		expect(code({ differing: { "__TEXT,__const": ["yen_zcu.o"] } })).toEqual([
			"the rebuilt engine library holds other bytes in __TEXT,__const: yen_zcu.o",
		]);
		expect(code()).toEqual([
			"the receipt compared no code of the rebuilt engine library",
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
		first.expected = "undeclared-link";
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

	test("a record left in LaunchServices or an audit finding fails", () => {
		const r = record();
		r.unregistered = "unregistered=2 remaining=1";
		expect(judge(r)).toEqual(["the LaunchServices cleanup left a record"]);
		expect(
			judge(record(), controls(), inputs, {
				findings: [{}],
				bundle_paths: 484,
				bundle_manifest_sha256: "m",
			}),
		).toEqual(["the audit holds findings"]);
	});

	test("an audit or controls of another bundle fail, and so do records that name none", () => {
		for (const named of [{ bundle_manifest_sha256: "other" }, {}]) {
			expect(
				judge(record(), controls(), inputs, {
					findings: [],
					bundle_paths: 484,
					...named,
				}),
			).toEqual(["the audit read another bundle than the receipt"]);
			const { bundle_manifest_sha256: _gone, ...bare } = controls();
			expect(judge(record(), { ...bare, ...named })).toEqual([
				"the controls ran on another bundle than the receipt",
			]);
		}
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
		e.after_reasons = ["undeclared-link"];
		expect(judge(record(), e)).toEqual([
			"the audit failed after the controls were undone",
		]);
	});
});

describe("the pinned host tools", () => {
	// Homebrew keeps each revision of a formula in its own folder, so a revision
	// bump moves a tool whose bytes stay the same. The candidate build identifies
	// a tool by its digest at the path it has today, and never rewrites the pin.

	const PIN = "rebuild/build/candidate/host-tools-trace.json";
	const temps: string[] = [];
	afterAll(() => {
		for (const dir of temps) rmSync(dir, { recursive: true, force: true });
	});

	const script = (version: string, bytes = "") =>
		`#!/bin/sh\n${bytes}cat "$(dirname "$0")/../version" 2>/dev/null || echo ${version}\n`;

	/** A Homebrew prefix and a checkout whose pin names revision 1 of `tool`. */
	function mac() {
		const dir = mkdtempSync(join(tmpdir(), "yen-host-tools-"));
		temps.push(dir);
		const keg = (revision: string) => join(dir, "Cellar/tool", revision);
		const install = (revision: string, text = script("tool 1.0")) => {
			const real = join(keg(revision), "bin/tool");
			mkdirSync(dirname(real), { recursive: true });
			writeFileSync(real, text);
			chmodSync(real, 0o755);
			const link = join(dir, "bin/tool");
			mkdirSync(dirname(link), { recursive: true });
			rmSync(link, { force: true });
			symlinkSync(real, link);
			return real;
		};
		const first = install("1.0_1");
		const pin = {
			tools: [
				{
					name: "tool",
					path: first,
					sha256: createHash("sha256")
						.update(readFileSync(first))
						.digest("hex"),
					version: "tool 1.0",
				},
			],
		};
		mkdirSync(dirname(join(dir, PIN)), { recursive: true });
		writeFileSync(join(dir, PIN), JSON.stringify(pin));
		const brew = join(dir, "bin");
		return {
			dir,
			first,
			install,
			drop: (revision: string) => rmSync(keg(revision), { recursive: true }),
			version: (revision: string, line: string) =>
				writeFileSync(join(keg(revision), "version"), `${line}\n`),
			find: () => candidateHostTools(dir, brew),
			wrapper: () =>
				readFileSync(
					join(toolsFolder(join(dir, "work"), dir, brew), "tool"),
					"utf8",
				),
			pin: () => readFileSync(join(dir, PIN), "utf8"),
		};
	}

	describe("a pinned host tool", () => {
		test("runs from its pinned path while the bytes there match", () => {
			const m = mac();
			expect(m.find()[0]?.path).toBe(m.first);
			expect(movedHostTools(m.dir, m.find())).toEqual([]);
		});

		test("runs from the path a revision bump gave it, and the pin stays as it was", () => {
			const m = mac();
			const pin = m.pin();
			const second = m.install("1.0_2");
			m.drop("1.0_1");
			const [found] = m.find();
			expect(found?.path.endsWith("/Cellar/tool/1.0_2/bin/tool")).toBe(true);
			expect(m.wrapper()).toContain("/Cellar/tool/1.0_2/bin/tool");
			expect(movedHostTools(m.dir, m.find())).toEqual([
				`tool runs from ${found?.path}, pinned at ${m.first} with the same digest`,
			]);
			expect(second.endsWith("1.0_2/bin/tool")).toBe(true);
			expect(m.pin()).toBe(pin);
		});

		test("fails when its new path holds other bytes", () => {
			const m = mac();
			m.install("1.1", script("tool 1.0", "# other\n"));
			m.drop("1.0_1");
			expect(m.find).toThrow(
				/host tool tool: .*1\.0_1\/bin\/tool is missing; .*1\.1\/bin\/tool has another digest/,
			);
			expect(m.wrapper).toThrow("has another digest");
		});

		test("fails when the same launcher now reports another version", () => {
			const m = mac();
			m.install("1.1");
			m.version("1.1", "tool 1.1");
			m.drop("1.0_1");
			expect(m.find).toThrow('reports "tool 1.1", not "tool 1.0"');
		});

		test("fails when no tool of its name is left", () => {
			const m = mac();
			m.drop("1.0_1");
			expect(m.find).toThrow(
				`host tool tool: ${m.first} is missing; no tool of that name on this Mac`,
			);
		});

		test("fails without a pin, whatever the Mac holds", () => {
			const m = mac();
			renameSync(join(m.dir, PIN), join(m.dir, "away.json"));
			expect(m.find).toThrow(PIN);
		});
	});
});

describe("the code bytes of a rebuilt engine library", () => {
	// A rebuilt engine library holds the declared library's code
	// (_docs/16-rebuild.md → Candidate root): every section outside the debug
	// information is compared byte for byte, member by member. The libraries here
	// are compiled from C in two folders, so their debug paths differ as the
	// paths of two engine builds do.

	const temp = mkdtempSync(join(tmpdir(), "yen-engine-code-"));
	afterAll(() => rmSync(temp, { force: true, recursive: true }));

	function must(command: string, args: string[], cwd: string): void {
		const r = spawnSync(command, args, { cwd, encoding: "utf8" });
		if (r.status !== 0) throw new Error(`${command}: ${r.stderr}`);
	}

	let built = 0;
	/** A static library of `sources`, one member each, compiled with debug information in its own folder. */
	function library(sources: Record<string, string>): string {
		const dir = join(temp, `root-${built++}-${"x".repeat(built * 9)}`);
		mkdirSync(dir);
		const objects: string[] = [];
		for (const [name, text] of Object.entries(sources)) {
			writeFileSync(join(dir, `${name}.c`), text);
			must(
				"/usr/bin/clang",
				["-arch", "arm64", "-g", "-O1", "-c", join(dir, `${name}.c`)],
				dir,
			);
			objects.push(`${name}.o`);
		}
		must("/usr/bin/ar", ["-rcs", "lib.a", ...objects], dir);
		return join(dir, "lib.a");
	}

	const ONE = {
		a: "int other(int); int f(int x) { return other(x) + 3; }",
		a_member_with_a_long_name: 'const char *g(void) { return "text"; }',
	};

	describe("the sections of two builds of one library", () => {
		const declared = library(ONE);

		test("are equal outside the debug information, in every member", () => {
			const diff = codeDifferences(declared, library(ONE));
			expect(diff).toEqual({
				bytes: diff.bytes,
				differing: {},
				members: 2,
				members_only_one_side: 0,
			});
			expect(diff.bytes).toBeGreaterThan(0);
			expect(codeFindings(diff)).toEqual([]);
		});

		test("differ when one instruction changes and every size stays", () => {
			const other = library({ ...ONE, a: ONE.a.replace("+ 3", "+ 4") });
			const diff = codeDifferences(declared, other);
			expect(diff.differing).toEqual({ "__TEXT,__text": ["a.o"] });
			expect(codeFindings(diff)).toEqual([
				"the rebuilt engine library holds other bytes in __TEXT,__text: a.o",
			]);
		});

		test("differ when one string changes and every size stays", () => {
			const other = library({
				...ONE,
				a_member_with_a_long_name: 'const char *g(void) { return "tent"; }',
			});
			expect(codeDifferences(declared, other).differing).toEqual({
				"__TEXT,__cstring": ["a_member_with_a_long_name.o"],
			});
		});

		test("differ when a call goes to another function", () => {
			const other = library({
				...ONE,
				a: "int othex(int); int f(int x) { return othex(x) + 3; }",
			});
			expect(codeDifferences(declared, other).differing).toEqual({
				relocations: ["a.o"],
			});
		});

		test("a member that one library lacks is a finding", () => {
			const diff = codeDifferences(declared, library({ a: ONE.a }));
			expect(diff.members_only_one_side).toBe(1);
			expect(codeFindings(diff).join()).toContain("not hold the same members");
		});
	});

	describe("a library that cannot be read", () => {
		test("is refused: no archive, no member, no object file", () => {
			const bad = join(temp, "bad.a");
			writeFileSync(bad, "text");
			expect(() => archiveMembers(bad)).toThrow("not a static library");
			writeFileSync(bad, "!<arch>\n");
			expect(() => archiveMembers(bad)).toThrow("no member");
			expect(existsSync(bad)).toBe(true);
		});

		test("a record that compared no byte is a finding", () => {
			const empty = {
				bytes: 0,
				differing: {},
				members: 0,
				members_only_one_side: 0,
			};
			expect(codeFindings(empty)).toEqual([
				"the receipt compared no code of the rebuilt engine library",
			]);
		});
	});
});

// The vendored binaries a candidate must carry (`_docs/16-rebuild.md` →
// Candidate root). The roster in `scripts/lib/vendor-manifest.sh` names each
// tool and its binary, and the tool's `yen-terminal/.<tool>-baseline` pins the
// bytes. Both are read at the commit the candidate was built from, so a tool
// that leaves the roster leaves this check with it.
describe("the vendored pins of a candidate", () => {
	const repoRoot = join(import.meta.dir, "..");
	const VENDOR = join(repoRoot, "yen-terminal/customizations/vendor");
	const A = "a".repeat(64);
	const B = "b".repeat(64);

	const ROSTER = `YEN_VENDOR_MANIFEST=(
    "engine|source|Engine|Terminal Engine|||"
    "files|binary|Files|File Manager|owner/files|fm|15-files.sh"
    "keeper|source-built|Keeper|Sessions|owner/keeper|keeper|48-keeper.sh"
)
`;
	const TREE: Record<string, string> = {
		[VENDOR_ROSTER]: ROSTER,
		"yen-terminal/.files-baseline": `# fixture\noutput_sha256=${A}\n`,
		"yen-terminal/.keeper-baseline": `# fixture\noutput_sha256=${B}\n`,
	};
	const pinsOf = (change: Record<string, string | null> = {}) =>
		vendorPins((path) => ({ ...TREE, ...change })[path] ?? null);

	describe("the candidate's vendored pins", () => {
		test("each rostered binary takes the digest its baseline pins; the engine source has none", () => {
			expect(pinsOf()).toEqual([
				["files/fm", A],
				["keeper/keeper", B],
			]);
		});

		test("a missing baseline, a baseline without a digest and an unreadable roster fail", () => {
			expect(() => pinsOf({ "yen-terminal/.keeper-baseline": null })).toThrow(
				"the commit has no yen-terminal/.keeper-baseline",
			);
			expect(() =>
				pinsOf({ "yen-terminal/.files-baseline": "source_commit=x\n" }),
			).toThrow("yen-terminal/.files-baseline pins no digest for files/fm");
			expect(() => pinsOf({ [VENDOR_ROSTER]: null })).toThrow(VENDOR_ROSTER);
			expect(() =>
				pinsOf({ [VENDOR_ROSTER]: "YEN_VENDOR_MANIFEST=()\n" }),
			).toThrow("names no vendored binary");
		});

		test("the pins at this checkout's commit are the digests its baseline files hold", () => {
			const head = mustRun("git", ["rev-parse", "HEAD"], { cwd: repoRoot });
			const pins = commitVendorPins(repoRoot, head.trim());
			const digests = readdirSync(join(repoRoot, "yen-terminal"))
				.filter((name) => /^\..+-baseline$/.test(name))
				.flatMap(
					(name) =>
						/^output_sha256=([0-9a-f]{64})$/m.exec(
							readFileSync(join(repoRoot, "yen-terminal", name), "utf8"),
						)?.[1] ?? [],
				);
			expect(digests.length).toBeGreaterThan(0);
			expect(pins.map(([, digest]) => digest).sort()).toEqual(digests.sort());
		});
	});

	describe("the vendored folder against its pins", () => {
		const pins = pinsOf();
		const provided = () => [
			...pins.map(([name, digest]) => ({ name, sha256: digest })),
			{ name: "keeper/.version", sha256: "1".repeat(64) },
		];

		test("a folder that carries every pin passes, with the version file a tool keeps", () => {
			expect(vendoredPinFindings(pins, provided())).toEqual([]);
		});

		test("a changed digest and a missing binary fail", () => {
			const changed = provided().map((p) =>
				p.name === "keeper/keeper" ? { ...p, sha256: "0".repeat(64) } : p,
			);
			expect(vendoredPinFindings(pins, changed)).toEqual([
				`vendored keeper/keeper has digest ${"0".repeat(64)}, its pin is ${B}`,
			]);
			const missing = provided().filter((p) => p.name !== "files/fm");
			expect(vendoredPinFindings(pins, missing)).toEqual([
				"vendored files/fm is missing",
			]);
		});

		test("a tool off the roster and an unpinned file of a rostered tool fail", () => {
			expect(
				vendoredPinFindings(pins, [
					...provided(),
					{ name: "gone/gone", sha256: "2".repeat(64) },
					{ name: "gone/.version", sha256: "2".repeat(64) },
					{ name: "files/helper", sha256: "2".repeat(64) },
				]),
			).toEqual([
				"vendored files/helper has no pin",
				"vendored gone/.version has no pin",
				"vendored gone/gone has no pin",
			]);
		});

		test("the vendored binaries on this disk pass, and one changed byte in any of them fails", () => {
			const real = commitVendorPins(repoRoot, "HEAD");
			const dir = mkdtempSync(join(tmpdir(), "yen-vendored-"));
			try {
				for (const [path] of real) {
					mkdirSync(dirname(join(dir, path)), { recursive: true });
					copyFileSync(join(VENDOR, path), join(dir, path));
				}
				expect(vendoredPinFindings(real, digestTree(dir))).toEqual([]);
				for (const [path, digest] of real) {
					const file = join(dir, path);
					const bytes = readFileSync(file);
					const changed = Buffer.from(bytes);
					changed.writeUInt8(
						changed.readUInt8(changed.length - 1) ^ 1,
						changed.length - 1,
					);
					writeFileSync(file, changed);
					expect(vendoredPinFindings(real, digestTree(dir))).toEqual([
						`vendored ${path} has digest ${sha256(changed)}, its pin is ${digest}`,
					]);
					writeFileSync(file, bytes);
				}
			} finally {
				rmSync(dir, { recursive: true, force: true });
			}
		});

		test("the pins' digest is of the path-to-digest pairs only", () => {
			expect(vendoredPinsSha256(pins)).toBe(
				sha256(canonicalJson(Object.fromEntries(pins))),
			);
			const other = pins.map(([p]): [string, string] => [p, "0".repeat(64)]);
			expect(vendoredPinsSha256(other)).not.toBe(vendoredPinsSha256(pins));
		});
	});
});

// A candidate root's vendored binaries are judged against the pins of the
// commit it builds: the UUIDs of a bundled tool must be those of the root's
// input copy, accepted only when that copy's digest is the commit's pin
// (`_docs/16-rebuild.md` → Candidate root).
describe("the vendored binaries of a candidate", () => {
	const ZMX = "Contents/Resources/bin/zmx";
	const OTHER_ZMX = "94D7B6F7-EBE6-3278-8C40-4808B21FB20C";
	const PINNED_ZMX = "4A589DBC-8B62-36EF-A8FD-7229F7F5B744";
	const PIN = "a".repeat(64);

	const pins: [string, string][] = [["zmx/zmx", PIN]];
	const arm = (uuid: string) => ({ arch: "arm64", uuid });

	const pinnedCopy = (path: string): VendoredCopy | null =>
		path === "zmx/zmx" ? { sha256: PIN, uuids: [arm(PINNED_ZMX)] } : null;

	const built = (uuids: MachoFacts["uuids"]): MachoFacts[] => [
		{ path: ZMX, archs: ["arm64"], linked: [], rpaths: [], uuids },
	];

	const audit = (uuids: MachoFacts["uuids"], copy = pinnedCopy) =>
		vendoredCopies(built(uuids), pins, copy).findings;

	describe("a candidate's vendored binaries follow its commit's pins", () => {
		test("the bundle's pinned copy passes, and a zmx whose UUID is not the pinned input's fails", () => {
			expect(audit([arm(PINNED_ZMX)])).toEqual([]);
			expect(audit([arm(OTHER_ZMX)]).map((f) => [f.reason, f.where])).toEqual([
				["link-map-uuid", ZMX],
			]);
		});

		test("the bundled file must have exactly the copy's architectures and UUIDs", () => {
			const intel = { arch: "x86_64", uuid: OTHER_ZMX };
			expect(audit([])).toHaveLength(1);
			expect(audit([arm(PINNED_ZMX), intel])).toHaveLength(1);
			const both = () => ({ sha256: PIN, uuids: [intel, arm(PINNED_ZMX)] });
			expect(audit([arm(PINNED_ZMX), intel], both)).toEqual([]);
			expect(audit([arm(PINNED_ZMX)], both)).toHaveLength(1);
			expect(audit([], () => ({ sha256: PIN, uuids: [] }))).toHaveLength(1);
		});

		test("an input copy whose digest is not the commit's pin fails, and so does a missing one", () => {
			const other = (): VendoredCopy => ({
				sha256: "b".repeat(64),
				uuids: [arm(PINNED_ZMX)],
			});
			expect(audit([arm(PINNED_ZMX)], other)[0]?.detail).toContain(
				"the commit pins",
			);
			expect(audit([arm(PINNED_ZMX)], () => null)[0]?.detail).toContain(
				"no input copy",
			);
		});

		test("a pinned tool the bundle lacks fails", () => {
			const { findings } = vendoredCopies([], pins, pinnedCopy);
			expect(findings.map((f) => [f.where, f.detail])).toEqual([
				[ZMX, "the bundle lacks vendored zmx/zmx"],
			]);
		});

		test("the accepted copies are recorded with their bundle path, digest and UUIDs", () => {
			const of = (copy: typeof pinnedCopy) =>
				vendoredCopies(built([arm(PINNED_ZMX)]), pins, copy).accepted;
			expect(of(pinnedCopy)).toEqual([
				{ path: ZMX, sha256: PIN, uuids: [arm(PINNED_ZMX)] },
			]);
			expect(of(() => null)).toEqual([]);
		});

		test("the committed audit must record each pinned copy with the commit's digest", () => {
			expect(vendoredFindings(pins, [{ path: ZMX, sha256: PIN }])).toEqual([]);
			expect(vendoredFindings(pins, [])).toEqual([
				`the audit records no pinned copy of ${ZMX}`,
			]);
			expect(
				vendoredFindings(pins, [{ path: ZMX, sha256: "b".repeat(64) }])[0],
			).toContain("the commit pins");
			expect(vendoredFindings([], [])).toEqual([
				"the commit pins no vendored binary",
			]);
		});

		test("the dependency map lists the root's vendored files, and a pinned file with another digest stops it", () => {
			const provided = [
				{ name: "zmx/zmx", sha256: PIN },
				{ name: "zmx/.version", sha256: "c".repeat(64) },
			];
			expect(rootVendoredMap(pins, provided)).toEqual([
				{ path: "vendor/zmx/.version", sha256: "c".repeat(64) },
				{ path: "vendor/zmx/zmx", sha256: PIN },
			]);
			expect(() =>
				rootVendoredMap(pins, [{ name: "zmx/zmx", sha256: "d".repeat(64) }]),
			).toThrow("its pin is");
			expect(() => rootVendoredMap(pins, [])).toThrow("is missing");
		});
	});
});

// A candidate root whose path the release scanner reads as a home folder
// (`scripts/lib/build-paths.sh` → HOME_FOLDER_REGEX) puts that path into every
// executable as built, so 08's as-built controls fail for a reason that is
// not theirs. 86 refuses such a root before it creates one
// (`_docs/16-rebuild.md` → Candidate root).
describe("a root the release scanner reads as a home folder", () => {
	const ROOT = join(import.meta.dir, "..");

	function library(text: string | null): string {
		const dir = mkdtempSync(join(tmpdir(), "yen-scanner-home-"));
		if (text !== null) {
			mkdirSync(join(dir, "scripts/lib"), { recursive: true });
			writeFileSync(join(dir, "scripts/lib/build-paths.sh"), text);
		}
		return dir;
	}

	describe("the release scanner's home-folder pattern", () => {
		test("is read from the library, as the library's own shell sets it", () => {
			const shell = spawnSync(
				"/bin/bash",
				[
					"-c",
					'source ./scripts/lib/build-paths.sh && printf "%s" "$HOME_FOLDER_REGEX"',
				],
				{ cwd: ROOT, encoding: "utf8" },
			);
			expect(shell.status).toBe(0);
			expect(shell.stdout.length).toBeGreaterThan(0);
			expect(scannerHomePattern(ROOT)).toBe(shell.stdout);
		});

		test("a root the scanner reads as a home folder is refused", () => {
			const pattern = scannerHomePattern(ROOT);
			for (const root of [
				"/Users/Shared/yen-rebuild-roots/loop/root-c",
				"/Users/dev/work/root-c",
			]) {
				const findings = scannerHomeFindings([root], pattern);
				expect(findings).toHaveLength(1);
				expect(findings[0]).toContain(root);
				expect(findings[0]).toContain(
					"matches the release scanner's home-folder pattern",
				);
			}
		});

		test("a root outside the home folders passes", () => {
			const pattern = scannerHomePattern(ROOT);
			expect(
				scannerHomeFindings(
					["/private/var/tmp/yen-loop/root-c", "/Volumes/Build/root-c"],
					pattern,
				),
			).toEqual([]);
		});

		test("each path given is judged: a link and its target both count", () => {
			const pattern = scannerHomePattern(ROOT);
			expect(
				scannerHomeFindings(
					["/private/var/tmp/yen-loop/root-c", "/Users/Shared/root-c"],
					pattern,
				),
			).toHaveLength(1);
		});

		test("the pattern is read, not copied: another library pattern moves the verdict", () => {
			const dir = library(
				"#!/usr/bin/env bash\nHOME_FOLDER_REGEX='/private/var/tmp/[^/]'\n",
			);
			const pattern = scannerHomePattern(dir);
			expect(pattern).toBe("/private/var/tmp/[^/]");
			expect(
				scannerHomeFindings(["/private/var/tmp/yen-loop/root-c"], pattern),
			).toHaveLength(1);
			expect(scannerHomeFindings(["/Users/Shared/root-c"], pattern)).toEqual(
				[],
			);
		});

		test("a missing library or not exactly one assignment fails closed", () => {
			expect(() => scannerHomePattern(library(null))).toThrow(
				"scripts/lib/build-paths.sh",
			);
			expect(() =>
				scannerHomePattern(library("#!/usr/bin/env bash\n")),
			).toThrow("HOME_FOLDER_REGEX");
			expect(() =>
				scannerHomePattern(
					library("HOME_FOLDER_REGEX='/Users/[^/]'\nHOME_FOLDER_REGEX='/x'\n"),
				),
			).toThrow("HOME_FOLDER_REGEX");
			expect(() =>
				scannerHomePattern(library("HOME_FOLDER_REGEX=''\n")),
			).toThrow("HOME_FOLDER_REGEX");
		});

		test("a pattern grep cannot read fails closed", () => {
			expect(() => scannerHomeFindings(["/private/var/tmp/x"], "[")).toThrow(
				"grep",
			);
		});
	});

	describe("86 refuses such a root", () => {
		test("before it creates one, with the pattern read from this checkout", () => {
			const text = readFileSync(
				join(ROOT, "scripts/rebuild/86-candidate-root.ts"),
				"utf8",
			);
			const prepare =
				/\nfunction prepare\(\)[^\n]*\{\n([\s\S]*?)\n\}\n/.exec(text)?.[1] ??
				"";
			const check = prepare.indexOf("scannerHomeFindings(");
			expect(check).toBeGreaterThan(-1);
			expect(prepare).toContain("scannerHomePattern(REPO_ROOT)");
			expect(check).toBeLessThan(prepare.indexOf("createRoot("));
		});
	});
});
