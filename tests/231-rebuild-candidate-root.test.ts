// The candidate clean root (`_docs/16-rebuild.md` → Clean-root builds and
// maps → Candidate root): the rule that admits a rebuilt engine library, the
// refusals before a build, the pins of the host tools and vendored binaries,
// the checks the candidate adds to the audit, and the judge of the committed
// records. Fixtures stand in for the root; the archive cases compile tiny
// objects with the system compiler, and nothing here builds or runs the app.
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
	chmodSync,
	cpSync,
	existsSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	realpathSync,
	rmSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { sha256 } from "../scripts/lib/rebuild-data";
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
	CANDIDATE_TOOLCHAIN,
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
} from "../scripts/rebuild/lib/candidate-root-check";
import {
	archiveMembers,
	codeDifferences,
} from "../scripts/rebuild/lib/engine-code";
import { mustRun } from "../scripts/rebuild/lib/host";
import type { LibraryRecord } from "../scripts/rebuild/lib/released-library";
import {
	scannerHomeFindings,
	scannerHomePattern,
} from "../scripts/rebuild/lib/scanner-home";
import {
	ASSET_SYMBOLS,
	type EngineDecl,
} from "../scripts/rebuild/lib/tracked-host";
import { vtPin } from "../scripts/rebuild/lib/vt-static";

const ROOT = join(import.meta.dir, "..");
const VT = vtPin();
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

	test("each other difference refuses the artifact, and names what differs", () => {
		const header = DECL.files.map((f) =>
			f.path.endsWith("yen.h") ? { ...f, sha256: "other" } : f,
		);
		const noFile: EngineDecl = { ...DECL, files: [] };
		const plus = [file("x.h", "x")];
		for (const [finding, { decl = DECL, on = disk(), held, read }] of [
			[
				"the library's archive members differ",
				{ read: { ...rebuilt, members_sha256: "other" } },
			],
			[
				"the library's archive members differ",
				{ read: { ...rebuilt, members: 4 } },
			],
			["the library's symbols differ", { read: { ...rebuilt, symbols: 10 } }],
			[
				"the library's symbols differ",
				{ read: { ...rebuilt, symbols_sha256: "other" } },
			],
			["the rebuilt library's structure was not read", { read: null }],
			[
				"the rebuilt structure is not of the library on disk",
				{ read: structure({ size: 120 }) },
			],
			["no structure record of the declared library", { held: null }],
			[
				"the structure record is not of the declared library",
				{ held: structure({ sha256: "older" }) },
			],
			// The next cases hold the declared library, which excuses no other file.
			[
				"digest differs for macos-arm64/Headers/yen.h, and only the library may",
				{ on: { ...DECL, files: header } },
			],
			[
				"undeclared file x.h",
				{ on: { ...DECL, files: [...DECL.files, ...plus] } },
			],
			["undeclared file x.h", { on: disk(undefined, plus) }],
			[
				"missing file Info.plist",
				{ on: { ...DECL, files: DECL.files.slice(1) } },
			],
			["the declaration lists no file", { decl: noFile }],
		] as [
			string,
			{
				decl?: EngineDecl;
				on?: EngineDecl;
				held?: LibraryStructure | null;
				read?: LibraryStructure | null;
			},
		][])
			expect(
				engineAdmission(
					decl,
					on,
					held === undefined ? structure() : held,
					() => (read === undefined ? rebuilt : read),
				),
			).toEqual({ library: "refused", findings: [`engine: ${finding}`] });
	});
});

describe("54 engine gate", () => {
	const declared = (name: string) => [`digest:${name}`];
	const ENGINE = "yen-app/engine.json";

	test("without the flag every file is held to its digest and the admission is never read", () => {
		let read = 0;
		const gate = engineGate(false, declared, () => {
			read++;
			return { library: "structure", findings: [] };
		});
		expect(read).toBe(0);
		expect(gate).toEqual({
			findings: [`digest:${ENGINE}`],
			library: null,
		});
	});

	test("with the flag the library is admitted by structure and no digest is read", () => {
		const gate = engineGate(true, declared, () => ({
			library: "structure",
			findings: [],
		}));
		expect(gate).toEqual({ findings: [], library: "structure" });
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
});

describe("86 refuses to start a build", () => {
	// A checkout of its own: the scripts, one commit of what 86 reads at the
	// commit, and stand-ins for the engine library and Zig. Each refusal comes
	// before 86 fetches a source or runs an engine step.
	const dir = realpathSync(temp());
	const repo = join(dir, "checkout");
	const work = join(dir, "work");
	const scanner = join(repo, "scripts/lib/build-paths.sh");
	const put = (path: string, text: string, mode = 0o644) => {
		mkdirSync(dirname(path), { recursive: true });
		writeFileSync(path, text, { mode });
	};
	const build = () => {
		const r = spawnSync(
			process.execPath,
			[
				join(repo, "scripts/rebuild/86-candidate-root.ts"),
				"--work",
				work,
				"--inputs",
				join(dir, "inputs"),
			],
			{
				cwd: repo,
				encoding: "utf8",
				env: { ...process.env, PATH: `${join(dir, "bin")}:/usr/bin:/bin` },
			},
		);
		return `${r.status} ${r.stderr}`;
	};

	beforeAll(() => {
		cpSync(join(ROOT, "scripts"), join(repo, "scripts"), { recursive: true });
		for (const name of readdirSync(join(ROOT, "yen-terminal")))
			if (name.endsWith("-baseline"))
				cpSync(
					join(ROOT, "yen-terminal", name),
					join(repo, "yen-terminal", name),
				);
		put(
			join(repo, "public/stable/version.json"),
			'{"sha256":"","releaseDate":""}\n',
		);
		const bytes = "library";
		put(
			join(repo, "yen-app/engine.json"),
			JSON.stringify({
				...DECL,
				files: [file(LIB, sha256(bytes), bytes.length)],
			}),
		);
		for (const args of [
			["init", "-q"],
			["add", "-A"],
			[
				"-c",
				"user.name=fixture",
				"-c",
				"user.email=fixture@localhost",
				"commit",
				"-qm",
				"fixture",
			],
		])
			mustRun("git", ["-C", repo, ...args]);
		put(join(dir, "bin/zig"), "#!/bin/sh\necho 0.16.0\n", 0o755);
		mkdirSync(join(dir, "inputs"));
		mkdirSync(work);
	});

	test("without the declared library, in a root the scanner reads as a home folder, and on another toolchain", () => {
		expect(build()).toStartWith(
			"1 FAIL|candidate-root|this checkout does not hold the engine library",
		);
		expect(readdirSync(work)).toEqual([]);

		put(join(repo, DECL.artifact, LIB), "library");
		// The pattern of the checkout that runs 86 decides, not a copy of it.
		const library = readFileSync(scanner, "utf8");
		put(
			scanner,
			library.replace(/^HOME_FOLDER_REGEX=.*$/m, `HOME_FOLDER_REGEX='${work}'`),
		);
		expect(build()).toStartWith(
			`1 FAIL|candidate-root|the root path ${work}/root-c matches the release scanner's home-folder pattern`,
		);
		expect(readdirSync(work)).toEqual([]);

		put(scanner, library);
		expect(build()).toStartWith(
			"1 FAIL|candidate-root|toolchain zig is 0.16.0; the candidate pins",
		);
		expect(readdirSync(join(work, "root-c"))).not.toContain("src");
	}, 60_000);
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

test("the candidate toolchain is the pinned Zig, Xcode and SDK build, each by its own name", () => {
	const facts = { ...CANDIDATE_TOOLCHAIN, sdk_version: "0", swift: "x" };
	expect(() => checkCandidateToolchain(facts)).not.toThrow();
	for (const key of ["zig", "xcode_build", "sdk_build"] as const) {
		expect(() => checkCandidateToolchain({ ...facts, [key]: "1" })).toThrow(
			`toolchain ${key} is 1; the candidate pins ${CANDIDATE_TOOLCHAIN[key]}`,
		);
		const { [key]: _gone, ...without } = facts;
		expect(() => checkCandidateToolchain(without)).toThrow(
			`toolchain ${key} is undefined`,
		);
	}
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

	const EXPECTED = [
		"yen-terminal/overlays/macos/Sources/A.swift",
		ASSET_SYMBOLS,
	];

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
		expect(sourceListFindings([], EXPECTED)).toEqual([
			{
				reason: "stale-source",
				where: "src/yen-terminal/overlays/macos/Sources/A.swift",
				detail: "tracked for a built target, but not compiled",
			},
		]);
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

	test("section sizes are compared per member, by position, and a member one library lacks is counted", () => {
		const text = (n: number) =>
			`lib.a(a.o):\nSegment : 9\n\tSection (__TEXT, __text): 32\n\tSection (__TEXT, __cstring): ${n}\nlib.a(a.o):\n\tSection (__TEXT, __text): 8\n`;
		const against = (other: string) =>
			sectionSizeDifferences(memberSections(text(5)), memberSections(other));
		expect(against(text(5))).toEqual({
			members_only_one_side: 0,
			sections: {},
		});
		expect(against(text(7))).toEqual({
			members_only_one_side: 0,
			sections: { "__TEXT,__cstring": 1 },
		});
		expect(
			against(`${text(5)}lib.a(b.o):\n\tSection (__TEXT, __text): 8\n`),
		).toEqual({ members_only_one_side: 1, sections: {} });
	});

	test("an empty bundle is refused", () => {
		const b = join(temp(), "Empty.app");
		mkdirSync(b, { recursive: true });
		expect(() => bundleManifest(b)).toThrow(/an empty bundle/);
	});

	test("the paths of a build are counted in both spellings of its folder", () => {
		const f = join(temp(), "strings.bin");
		writeFileSync(
			f,
			"x /tmp/root-s/src/a.zig y /private/tmp/root-s/src/b.zig z /tmp/root-t/c",
		);
		expect(
			pathCounts(f, { root: "/private/tmp/root-s", none: "/nowhere" }),
		).toEqual({ root: 2, none: 0 });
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
	type EngineReceipt = CandidateRecord & {
		engine: NonNullable<CandidateRecord["engine"]>;
	};
	const record = (): EngineReceipt => ({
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
			files: disk().files.map((f) => ({ ...f })),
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
	const input = () => ({
		record: record(),
		audit: {
			findings: [] as unknown[],
			bundle_paths: 484,
			bundle_manifest_sha256: "m" as string | undefined,
			vendored_copies: copies(PINS),
		},
		controls: controls(),
		current: { ...inputs },
		decl: DECL,
		vt: VT,
		pins: PINS,
	});
	type Input = ReturnType<typeof input>;

	/** The findings after `edit` changes one consistent set of records. */
	function after(edit?: (i: Input) => unknown): string[] {
		const i = input();
		edit?.(i);
		return recordFindings(i as Parameters<typeof recordFindings>[0]);
	}
	/** The findings on a receipt of an app without the engine. */
	function released(edit: (library: LibraryRecord) => unknown = () => 0) {
		const library: LibraryRecord = {
			version: VT.version,
			archive: VT.macos.library,
			engines: ["release-static"],
			findings: [],
		};
		edit(library);
		return after((i) => Object.assign(i.record, { engine: null, library }));
	}
	const ALONE = "the app does not hold the released library alone:";

	test("a receipt without the engine passes with the pinned library as the app's only engine", () => {
		expect(released()).toEqual([]);
		for (const edit of [
			(l: LibraryRecord) => (l.version = "1.0.0"),
			(l: LibraryRecord) => (l.archive = "0".repeat(64)),
		])
			expect(released(edit)).toEqual([
				"the app links another release of the library than this tree pins",
			]);
		expect(released((l) => (l.engines = []))).toEqual([`${ALONE} no engine`]);
		expect(released((l) => l.engines.push("prepared-module"))).toEqual([
			`${ALONE} release-static, prepared-module`,
		]);
		expect(released((l) => l.findings.push("changed Headers/vt.h"))).toEqual([
			"the library was refused: changed Headers/vt.h",
		]);
	});

	test("a receipt names exactly one of the engine and the library", () => {
		expect(after((i) => Object.assign(i.record, { engine: null }))).toEqual([
			"the receipt names no terminal engine",
		]);
		expect(
			after((i) =>
				Object.assign(i.record, {
					library: {
						version: VT.version,
						archive: VT.macos.library,
						engines: ["release-static"],
						findings: [],
					},
				}),
			),
		).toEqual(["the receipt names both the engine and the released library"]);
	});

	/** The recorded comparison of the two libraries. */
	const compared = (i: Input) =>
		i.record.engine.library_difference as {
			code?: Record<string, unknown>;
			sections: Record<string, unknown>;
		};
	const control = (i: Input, name: string) =>
		i.controls.controls.find((c) => c.name === name) as {
			expected: string;
			reasons: string[];
		};
	const OTHER_PINS =
		"the root's vendored files were checked against other pins than its commit's baselines";
	const OTHER_INPUTS =
		"the root was built from other host inputs than this tree holds";
	const NOT_COMPARED =
		"the receipt does not compare the rebuilt engine library's sections with the declared one's";
	const NO_CODE = "the receipt compared no code of the rebuilt engine library";
	const NOT_EXACTLY =
		"control header-from-other-build did not fail for exactly foreign-header";
	const SETTING = "build-setting-names-other-root";
	const SHIPPED = "Contents/Resources/bin/zmx";

	test("consistent records pass, with the library equal or rebuilt", () => {
		expect(after()).toEqual([]);
		// Which debug sections differ, and whether any does, is no finding.
		expect(
			after((i) => Object.assign(compared(i).sections, { sections: {} })),
		).toEqual([]);
		expect(
			after((i) => {
				i.record.engine = {
					admission: { library: "equal", findings: [] },
					files: [...DECL.files],
				};
			}),
		).toEqual([]);
	});

	test("records that break one rule fail for that rule alone", () => {
		for (const [finding, edit] of [
			// The commit, its pins and its inputs
			[
				"the record names no full commit",
				(i) => {
					i.record.commit = COMMIT.slice(0, 12);
					i.record.steps = [
						{ step: "source", marker: `HEAD=${i.record.commit}` },
					];
				},
			],
			[
				"the root's source step checked out another commit",
				(i) => {
					i.record.steps = [
						{ step: "source", marker: `HEAD=${"f".repeat(40)}` },
					];
				},
			],
			[
				"the bundle was stamped with another commit",
				(i) => {
					i.record.bundle.yen_commit = "deadbee";
				},
			],
			[
				OTHER_PINS,
				(i) => {
					i.record.vendored_pins_sha256 = vendoredPinsSha256([
						["zmx/zmx", "b".repeat(64)],
					]);
				},
			],
			[
				OTHER_PINS,
				(i) => Object.assign(i.record, { vendored_pins_sha256: undefined }),
			],
			[
				OTHER_INPUTS,
				(i) => {
					i.current.sha256 = "sha256:other";
				},
			],
			[
				OTHER_INPUTS,
				(i) => {
					i.current.files = 901;
				},
			],
			// The engine
			[
				"the engine was not admitted (refused)",
				(i) => {
					i.record.engine.admission.library = "refused";
				},
			],
			[
				"the engine was not admitted (structure)",
				(i) => i.record.engine.admission.findings.push("x"),
			],
			[
				"the recorded engine lacks Info.plist; the recorded engine holds another number of files",
				(i) => i.record.engine.files.shift(),
			],
			[
				"the recorded engine's Info.plist is not the declared file",
				(i) => Object.assign(i.record.engine.files[0] ?? {}, { sha256: "z" }),
			],
			[
				"the recorded engine's Info.plist is not the declared file",
				(i) => Object.assign(i.record.engine.files[0] ?? {}, { size: 11 }),
			],
			[
				`the recorded engine's ${LIB} is not the declared file`,
				(i) => {
					i.record.engine.admission.library = "equal";
				},
			],
			[
				NOT_COMPARED,
				(i) =>
					Object.assign(i.record.engine, { library_difference: undefined }),
			],
			[
				NOT_COMPARED,
				(i) => {
					i.record.engine.library_difference = "not compared";
				},
			],
			[
				"the rebuilt engine library differs in size outside its debug sections: __TEXT,__text",
				(i) => {
					compared(i).sections.sections = { "__TEXT,__text": 1 };
				},
			],
			[
				"the rebuilt engine library and the declared one do not hold the same members",
				(i) => {
					compared(i).sections.members_only_one_side = 1;
				},
			],
			[
				"the receipt compared no member of the rebuilt engine library",
				(i) => {
					compared(i).sections.members = 0;
				},
			],
			[NO_CODE, (i) => Object.assign(compared(i), { code: undefined })],
			[NO_CODE, (i) => Object.assign(compared(i).code ?? {}, { bytes: 0 })],
			[
				// The embedded Metal library is no exception.
				"the rebuilt engine library holds other bytes in __TEXT,__const: yen_zcu.o",
				(i) =>
					Object.assign(compared(i).code ?? {}, {
						differing: { "__TEXT,__const": ["yen_zcu.o"] },
					}),
			],
			// What the build left on this Mac
			[
				"the LaunchServices cleanup left a record",
				(i) => {
					i.record.unregistered = "unregistered=2 remaining=1";
				},
			],
			[
				"the root's isolation failed",
				(i) =>
					i.record.isolation_failures.push(
						"operator DerivedData names the root",
					),
			],
			// The audit
			["the audit holds findings", (i) => i.audit.findings.push({})],
			[
				"the audit read another bundle than the receipt",
				(i) => {
					i.audit.bundle_manifest_sha256 = "other";
				},
			],
			[
				"the audit read another bundle than the receipt",
				(i) => Object.assign(i.audit, { bundle_manifest_sha256: undefined }),
			],
			[
				`the audit records no pinned copy of ${SHIPPED}`,
				(i) => i.audit.vendored_copies.pop(),
			],
			[
				`the recorded copy of ${SHIPPED} has digest ${"b".repeat(64)}; the commit pins ${"a".repeat(64)}`,
				(i) =>
					Object.assign(i.audit.vendored_copies[0] ?? {}, {
						sha256: "b".repeat(64),
					}),
			],
			[
				"the commit pins no vendored binary",
				(i) => {
					i.pins = [];
					i.record.vendored_pins_sha256 = vendoredPinsSha256([]);
				},
			],
			// The controls
			[
				"the controls ran on another bundle than the receipt",
				(i) => {
					i.controls.bundle_manifest_sha256 = "other";
				},
			],
			[
				"the controls ran on another bundle than the receipt",
				(i) => Object.assign(i.controls, { bundle_manifest_sha256: undefined }),
			],
			[
				"the audit failed before the controls",
				(i) => i.controls.baseline_reasons.push("undeclared-link"),
			],
			[
				"the audit failed after the controls were undone",
				(i) => i.controls.after_reasons.push("undeclared-link"),
			],
			[
				"control header-from-other-build did not run",
				(i) => i.controls.controls.shift(),
			],
			[
				NOT_EXACTLY,
				(i) => {
					control(i, "header-from-other-build").reasons = [
						"absolute-path",
						"foreign-header",
					];
				},
			],
			[
				NOT_EXACTLY,
				(i) => {
					control(i, "header-from-other-build").expected = "undeclared-link";
				},
			],
			[
				// The build setting must reach both the build database and the scans.
				`control ${SETTING} did not fail for exactly absolute-path,search-path`,
				(i) => {
					control(i, SETTING).reasons = ["search-path"];
				},
			],
		] as [string, (i: Input) => unknown][])
			expect(after(edit).join("; ")).toBe(finding);
	});
});

describe("a pinned host tool", () => {
	// Homebrew keeps each revision of a formula in its own folder, so a revision
	// bump moves a tool whose bytes stay the same. The candidate build identifies
	// a tool by its digest at the path it has today, and never rewrites the pin.

	const PIN = "rebuild/build/candidate/host-tools-trace.json";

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

	const script = (version: string, bytes = "") =>
		`#!/bin/sh\n${bytes}cat "$(dirname "$0")/../version" 2>/dev/null || echo ${version}\n`;

	/** A Homebrew prefix and a checkout whose pin names revision 1 of `tool`. */
	function mac() {
		const dir = temp();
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
					sha256: sha256Of(first),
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
			tools: () => toolsFolder(join(dir, "work"), dir, brew),
			pin: () => readFileSync(join(dir, PIN), "utf8"),
		};
	}

	test("runs through a wrapper of its pinned path while the bytes there match", () => {
		const m = mac();
		expect(m.find()[0]?.path).toBe(m.first);
		expect(movedHostTools(m.dir, m.find())).toEqual([]);
		expect(readdirSync(m.tools())).toEqual(["tool"]);
		expect(readFileSync(join(m.tools(), "tool"), "utf8")).toContain(
			JSON.stringify(m.first),
		);
	});

	test("runs from the path a revision bump gave it, and the pin stays as it was", () => {
		const m = mac();
		const pin = m.pin();
		m.install("1.0_2");
		m.drop("1.0_1");
		const [found] = m.find();
		expect(found?.path.endsWith("/Cellar/tool/1.0_2/bin/tool")).toBe(true);
		expect(readFileSync(join(m.tools(), "tool"), "utf8")).toContain(
			JSON.stringify(found?.path),
		);
		expect(movedHostTools(m.dir, m.find())).toEqual([
			`tool runs from ${found?.path}, pinned at ${m.first} with the same digest`,
		]);
		expect(m.pin()).toBe(pin);
	});

	test("fails when its new path holds other bytes", () => {
		const m = mac();
		m.install("1.1", script("tool 1.0", "# other\n"));
		m.drop("1.0_1");
		expect(m.find).toThrow(
			/host tool tool: .*1\.0_1\/bin\/tool is missing; .*1\.1\/bin\/tool has another digest/,
		);
		expect(m.tools).toThrow("has another digest");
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

	test("fails without a pin, or with an empty one, whatever the Mac holds", () => {
		const m = mac();
		writeFileSync(join(m.dir, PIN), '{"tools":[]}');
		expect(m.tools).toThrow("no host tools");
		rmSync(join(m.dir, PIN));
		expect(m.tools).toThrow(PIN);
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

		test("differ when a string or the target of a call changes and every size stays", () => {
			const text = library({
				...ONE,
				a_member_with_a_long_name: 'const char *g(void) { return "tent"; }',
			});
			expect(codeDifferences(declared, text).differing).toEqual({
				"__TEXT,__cstring": ["a_member_with_a_long_name.o"],
			});
			const call = library({
				...ONE,
				a: "int othex(int); int f(int x) { return othex(x) + 3; }",
			});
			expect(codeDifferences(declared, call).differing).toEqual({
				relocations: ["a.o"],
			});
		});

		test("a member that one library lacks is a finding", () => {
			const diff = codeDifferences(declared, library({ a: ONE.a }));
			expect(diff.members_only_one_side).toBe(1);
			expect(codeFindings(diff).join()).toContain("not hold the same members");
		});
	});

	test("a file that is no archive, or an archive with no member, is refused", () => {
		const bad = join(temp, "bad.a");
		writeFileSync(bad, "text");
		expect(() => archiveMembers(bad)).toThrow("not a static library");
		writeFileSync(bad, "!<arch>\n");
		expect(() => archiveMembers(bad)).toThrow("no member");
	});
});

// The vendored binaries a candidate must carry (`_docs/16-rebuild.md` →
// Candidate root). The roster in `scripts/lib/vendor-manifest.sh` names each
// tool and its binary, and the tool's `yen-terminal/.<tool>-baseline` pins the
// bytes. Both are read at the commit the candidate was built from, so a tool
// that leaves the roster leaves this check with it.
describe("the vendored pins of a candidate", () => {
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
			const head = mustRun("git", ["rev-parse", "HEAD"], { cwd: ROOT });
			const pins = commitVendorPins(ROOT, head.trim());
			const digests = readdirSync(join(ROOT, "yen-terminal"))
				.filter((name) => /^\..+-baseline$/.test(name))
				.flatMap(
					(name) =>
						/^output_sha256=([0-9a-f]{64})$/m.exec(
							readFileSync(join(ROOT, "yen-terminal", name), "utf8"),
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
		test("the bundled file has exactly the architectures and UUIDs of the pinned input copy, or fails", () => {
			const intel = { arch: "x86_64", uuid: OTHER_ZMX };
			const both = () => ({ sha256: PIN, uuids: [intel, arm(PINNED_ZMX)] });
			expect(audit([arm(PINNED_ZMX)])).toEqual([]);
			expect(audit([arm(PINNED_ZMX), intel], both)).toEqual([]);
			for (const [uuids, copy] of [
				[[arm(OTHER_ZMX)], pinnedCopy],
				[[], pinnedCopy],
				[[arm(PINNED_ZMX), intel], pinnedCopy],
				[[arm(PINNED_ZMX)], both],
				[[], () => ({ sha256: PIN, uuids: [] })],
			] as const)
				expect(audit([...uuids], copy).map((f) => [f.reason, f.where])).toEqual(
					[["link-map-uuid", ZMX]],
				);
		});

		test("another or a missing input copy, and a pinned tool the bundle lacks, fail", () => {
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
	function library(text: string | null): string {
		const dir = temp();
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

		test("matches each path given, a link or its target, and no path outside the home folders", () => {
			const home = "/Users/Shared/root-c";
			const outside = [
				"/private/var/tmp/yen-loop/root-c",
				"/Volumes/Build/root-c",
			];
			const pattern = scannerHomePattern(ROOT);
			expect(scannerHomeFindings(outside, pattern)).toEqual([]);
			expect(
				scannerHomeFindings([...outside, home, "/Users/dev/root-c"], pattern),
			).toEqual(
				[home, "/Users/dev/root-c"].map(
					(path) =>
						`the root path ${path} matches the release scanner's home-folder pattern (HOME_FOLDER_REGEX in scripts/lib/build-paths.sh)`,
				),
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
});
