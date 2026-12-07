// The direct pane app build (`_docs/16-rebuild.md` → Direct pane app):
// each rule `78-direct-app.ts --check` applies to the committed receipt,
// proved on a fixture that breaks it, plus offline scans of the app's start
// and of the negative control's header patch. No build, no network.
import { describe, expect, test } from "bun:test";
import {
	existsSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import {
	machinePrivacyContext,
	privacyFindings,
} from "../scripts/lib/rebuild-data";
import { sourcesDigest } from "../scripts/rebuild/95-vt-pane-ledger";
import {
	BUILD_RECEIPT,
	BUNDLE_ID,
	type BuildReceipt,
	EXECUTABLE_PATH,
	NEGATIVE_HEADER_VERSION,
	type PathScan,
	packageDigests,
	patchHeaderVersion,
	receiptFindings,
	scanPaths,
	sourcesFinding,
	stabNames,
	treeReceiptFindings,
} from "../scripts/rebuild/lib/direct-app";
import { readInputs } from "../scripts/rebuild/lib/vt-pane-run";

const ROOT = join(import.meta.dir, "..");
const inputs = readInputs(ROOT);
const tree = packageDigests(ROOT);
const HEX = "a".repeat(64);

function receipt(): BuildReceipt {
	return {
		app: {
			archive: { name: "yen-direct-app.tgz", sha256: HEX },
			bundle_id: BUNDLE_ID,
			executable: EXECUTABLE_PATH,
			files: [
				{
					path: "Contents/Info.plist",
					sha256: "b".repeat(64),
					size: 10,
					macho_archs: null,
				},
				{
					path: EXECUTABLE_PATH,
					sha256: "c".repeat(64),
					size: 20,
					macho_archs: ["arm64"],
				},
			],
			header_version: inputs.version,
			signature: "adhoc",
		},
		artifact: {
			header_version: inputs.version,
			sha256sums_sha256: inputs.sha256sums_sha256,
			version: inputs.version,
			xcframework: inputs.xcframework.name,
			xcframework_sha256: inputs.xcframework.sha256,
		},
		checks: {
			engine_files: 1,
			frameworks: [],
			linked_engines: {
				families: { [EXECUTABLE_PATH]: ["release-static"] },
				files: 1,
				mode: "direct",
				problems: [],
			},
			non_arm64: [],
			paths: { rules: { "debug-map-object": 3 }, findings: [] },
		},
		negative: {
			archive: { name: "yen-direct-mismatch.tgz", sha256: "d".repeat(64) },
			executable_sha256: "e".repeat(64),
			header_version: NEGATIVE_HEADER_VERSION,
		},
		sources: { ...tree },
		unregister: { remaining: 0, unregistered: 0 },
	};
}

function broken(edit: (r: BuildReceipt) => void): string[] {
	const r = receipt();
	edit(r);
	return receiptFindings(r, inputs, tree);
}

describe("receipt rules", () => {
	test("a receipt of the pinned direct bundle has no finding", () => {
		expect(receiptFindings(receipt(), inputs, tree)).toEqual([]);
	});

	test("a receipt built from other sources than the tree's fails, each package with its own message", () => {
		expect(sourcesFinding("yen-vt")).toBe(
			"the receipt was built from other yen-vt sources than the tree's; run 78-direct-app.ts again",
		);
		expect(sourcesFinding("yen-direct")).toBe(
			"the receipt was built from other yen-direct sources than the tree's; run 78-direct-app.ts again",
		);
		expect(
			broken((r) => {
				r.sources["yen-vt"] = HEX;
			}),
		).toEqual([sourcesFinding("yen-vt")]);
		expect(
			broken((r) => {
				r.sources["yen-direct"] = HEX;
			}),
		).toEqual([sourcesFinding("yen-direct")]);
		expect(
			broken((r) => {
				(r as { sources?: unknown }).sources = undefined;
			}),
		).toEqual([sourcesFinding("yen-vt"), sourcesFinding("yen-direct")]);
		expect(
			receiptFindings(receipt(), inputs, { ...tree, "yen-vt": HEX }),
		).toEqual([sourcesFinding("yen-vt")]);
		// A tree with no digest for a package never equals a receipt that names none.
		const none = receipt();
		(none as { sources?: unknown }).sources = {};
		expect(receiptFindings(none, inputs, {})).toEqual([
			sourcesFinding("yen-vt"),
			sourcesFinding("yen-direct"),
		]);
	});

	test("a receipt of another pin fails", () => {
		expect(
			broken((r) => {
				r.artifact.version = "1.0.1";
			}),
		).toContain("the receipt is of another pin than yen-vt/vt-inputs.json");
		expect(
			broken((r) => {
				r.artifact.xcframework_sha256 = HEX;
			}),
		).toContain("the receipt is of another pin than yen-vt/vt-inputs.json");
		expect(
			broken((r) => {
				r.app.header_version = "1.0.1";
			}),
		).toContain("the receipt is of another pin than yen-vt/vt-inputs.json");
	});

	test("a linked-engine finding fails", () => {
		const f = broken((r) => {
			r.checks.linked_engines.problems = [
				`${EXECUTABLE_PATH}: internal-framework symbols in a direct build`,
			];
		});
		expect(f).toContain(
			`linked-engine finding: ${EXECUTABLE_PATH}: internal-framework symbols in a direct build`,
		);
	});

	test("a check that did not run in direct mode fails", () => {
		expect(
			broken((r) => {
				r.checks.linked_engines.mode = "reference";
			}),
		).toContain("the linked-engine check did not run in direct mode");
	});

	test("an executable whose engine is not the static release fails", () => {
		expect(
			broken((r) => {
				r.checks.linked_engines.families[EXECUTABLE_PATH] = [
					"internal-framework",
				];
			}),
		).toContain(
			"the executable's engine is internal-framework, not release-static",
		);
		expect(
			broken((r) => {
				r.checks.linked_engines.families[EXECUTABLE_PATH] = [];
			}),
		).toContain("the executable's engine is none, not release-static");
	});

	test("a second engine file or a framework fails", () => {
		expect(
			broken((r) => {
				r.checks.engine_files = 2;
			}),
		).toContain("2 files hold an engine, not one");
		expect(
			broken((r) => {
				r.checks.frameworks = ["Contents/Frameworks/YENKit.framework"];
			}),
		).toContain(
			"framework in the bundle: Contents/Frameworks/YENKit.framework",
		);
	});

	test("a Mach-O file that is not arm64 only fails", () => {
		expect(
			broken((r) => {
				(r.app.files[1] as { macho_archs: string[] }).macho_archs = [
					"arm64",
					"x86_64",
				];
			}),
		).toContain(`Mach-O file not arm64 only: ${EXECUTABLE_PATH}`);
	});

	test("a local path outside the debug map fails", () => {
		expect(
			broken((r) => {
				r.checks.paths.findings = [`${EXECUTABLE_PATH}: work folder`];
			}),
		).toContain(`local path in ${EXECUTABLE_PATH}: work folder`);
	});

	test("a negative control on the pinned header, or equal to the app, fails", () => {
		expect(
			broken((r) => {
				r.negative.header_version = inputs.version;
			}),
		).toContain("the negative control's header names the pinned version");
		expect(
			broken((r) => {
				r.negative.executable_sha256 = "c".repeat(64);
			}),
		).toContain("the negative control is the same executable");
	});

	test("an unsigned bundle or a record left in LaunchServices fails", () => {
		expect(
			broken((r) => {
				r.app.signature = "other";
			}),
		).toContain("the bundle is not ad hoc signed");
		expect(
			broken((r) => {
				r.unregister.remaining = 1;
			}),
		).toContain("LaunchServices records stay under the work folder");
	});
});

describe("receipt rules, one field at a time", () => {
	const PIN = "the receipt is of another pin than yen-vt/vt-inputs.json";

	test("an artifact header of another version fails", () => {
		expect(
			broken((r) => {
				r.artifact.header_version = "1.0.1";
			}),
		).toEqual([PIN]);
	});

	test("another bundle id fails", () => {
		expect(
			broken((r) => {
				r.app.bundle_id = "com.example.other";
			}),
		).toEqual(["bundle id com.example.other"]);
	});

	test("another executable path, or no digest for the executable, fails", () => {
		const reason = "the receipt names no main executable";
		// The other path exists in the file list, so only the name rule can fail it.
		expect(
			broken((r) => {
				r.app.executable = "Contents/Info.plist";
			}),
		).toContain(reason);
		expect(
			broken((r) => {
				r.app.files = r.app.files.filter((f) => f.path !== EXECUTABLE_PATH);
			}),
		).toContain(reason);
	});

	test("a second engine family in the executable fails with the release first", () => {
		expect(
			broken((r) => {
				r.checks.linked_engines.families[EXECUTABLE_PATH] = [
					"release-static",
					"internal-framework",
				];
			}),
		).toEqual([
			"the executable's engine is release-static,internal-framework, not release-static",
		]);
	});

	test("a file the build listed as not arm64 only fails", () => {
		expect(
			broken((r) => {
				r.checks.non_arm64 = ["Contents/MacOS/Helper"];
			}),
		).toEqual(["Mach-O file not arm64 only: Contents/MacOS/Helper"]);
	});
});

describe("path scan", () => {
	const nm = [
		"0000000000000000 - 00 0001    OSO /scratch/w/app/build/YenDirect.o",
		"0000000000000000 - 00 0000     SO /scratch/w/app/yen-direct/Sources/YenDirect/",
		"0000000000000000 a /scratch/w/app/build/YenDirect.swiftmodule",
		"0000000100003f50 T _main",
		"0000000100003f60 a /scratch/w/not-a-module.txt",
	].join("\n");

	test("stab names carry their rule; other symbols carry none", () => {
		const stabs = stabNames(nm);
		expect(stabs.get("/scratch/w/app/build/YenDirect.o")).toBe(
			"debug-map-object",
		);
		expect(stabs.get("/scratch/w/app/yen-direct/Sources/YenDirect/")).toBe(
			"debug-map-source",
		);
		expect(stabs.get("/scratch/w/app/build/YenDirect.swiftmodule")).toBe(
			"debug-map-swift-module",
		);
		expect(stabs.size).toBe(3);
	});

	test("a stab of another kind allows no path", () => {
		const other = [
			"0000000100003f70 - 01 0000   FUN /scratch/w/app/build/fun.o",
			"0000000000000000 - 00 0000  GSYM /scratch/w/app/build/global.o",
		].join("\n");
		expect(stabNames(other).size).toBe(0);
	});

	test("a debug-map entry is counted by rule, any other occurrence is a finding", () => {
		const bytes = Buffer.from(
			"\0/scratch/w/app/build/YenDirect.o\0text\0/scratch/w/app/leak.swift\0",
		);
		const scan: PathScan = { rules: {}, findings: [] };
		scanPaths(
			"exe",
			bytes,
			[{ label: "work folder", prefix: "/scratch/w" }],
			stabNames(nm),
			scan,
		);
		expect(scan.rules).toEqual({ "debug-map-object": 1 });
		expect(scan.findings).toEqual(["exe: work folder"]);
	});

	test("a path inside a longer string is a finding even when a stab name is its prefix", () => {
		const bytes = Buffer.from("\0see /scratch/w/app/build/YenDirect.o\0");
		const scan: PathScan = { rules: {}, findings: [] };
		scanPaths(
			"exe",
			bytes,
			[{ label: "work folder", prefix: "/scratch/w" }],
			stabNames(nm),
			scan,
		);
		expect(scan.findings).toEqual(["exe: work folder"]);
	});
});

describe("negative control header", () => {
	const header = [
		"#define GHOSTTY_VT_VERSION_MAJOR 1",
		"#define GHOSTTY_VT_VERSION_MINOR 0",
		"#define GHOSTTY_VT_VERSION_PATCH 2",
		'#define GHOSTTY_VT_VERSION "1.0.2"',
	].join("\n");

	test("the patch names the other version and its patch number", () => {
		const out = patchHeaderVersion(header, NEGATIVE_HEADER_VERSION);
		expect(out).toContain(
			`#define GHOSTTY_VT_VERSION "${NEGATIVE_HEADER_VERSION}"`,
		);
		expect(out).toContain("#define GHOSTTY_VT_VERSION_PATCH 3");
		expect(out).not.toContain('"1.0.2"');
	});

	test("a header without the version define is refused", () => {
		expect(() => patchHeaderVersion("#define OTHER 1", "1.0.3")).toThrow(
			"the header defines no GHOSTTY_VT_VERSION to replace",
		);
	});

	test("a version that is not major.minor.patch is refused", () => {
		expect(() => patchHeaderVersion(header, "1.0")).toThrow(
			"1.0 is not major.minor.patch",
		);
	});

	test("a header that lacks either define is refused", () => {
		const reason = "the header defines no GHOSTTY_VT_VERSION to replace";
		expect(() =>
			patchHeaderVersion('#define GHOSTTY_VT_VERSION "1.0.2"', "1.0.3"),
		).toThrow(reason);
		expect(() =>
			patchHeaderVersion("#define GHOSTTY_VT_VERSION_PATCH 2", "1.0.3"),
		).toThrow(reason);
	});

	test("the negative control names another version than the pin", () => {
		expect(NEGATIVE_HEADER_VERSION).not.toBe(inputs.version);
	});
});

describe("the app's start", () => {
	const main = readFileSync(
		join(ROOT, "yen-direct/Sources/YenDirect/main.swift"),
		"utf8",
	);

	test("the version comparison and its exit come before AppKit starts", () => {
		const compare = main.indexOf("guard header == linked else");
		const exit = main.indexOf("exit(versionMismatchExit)");
		const appkit = main.indexOf("NSApplication.shared");
		expect(compare).toBeGreaterThan(0);
		expect(exit).toBeGreaterThan(compare);
		expect(appkit).toBeGreaterThan(exit);
		expect(main).toContain("let versionMismatchExit: Int32 = 3");
	});

	test("the self-test reads only a private named pasteboard and posts no system event", () => {
		const sources = [
			"SelfTest.swift",
			"PaneWindowController.swift",
			"AppDelegate.swift",
		]
			.map((f) =>
				readFileSync(join(ROOT, "yen-direct/Sources/YenDirect", f), "utf8"),
			)
			.join("\n");
		const selfTest = readFileSync(
			join(ROOT, "yen-direct/Sources/YenDirect/SelfTest.swift"),
			"utf8",
		);
		expect(selfTest).not.toContain(".general");
		expect(sources).not.toMatch(/CGEvent|\.post\(|CGEventPost|pbcopy|pbpaste/);
		expect(selfTest).toContain("NSPasteboard(name: Self.pasteboardName)");
	});

	test("the bundle template names the direct app's identifier", () => {
		const plist = readFileSync(
			join(ROOT, "yen-direct/bundle/Info.plist"),
			"utf8",
		);
		expect(plist).toContain(`<string>${BUNDLE_ID}</string>`);
	});
});

describe("the committed receipt", () => {
	const path = join(ROOT, BUILD_RECEIPT);

	test("exists, passes every rule and holds no private token", () => {
		expect(existsSync(path)).toBe(true);
		const text = readFileSync(path, "utf8");
		expect(
			receiptFindings(JSON.parse(text) as BuildReceipt, inputs, tree),
		).toEqual([]);
		expect(
			privacyFindings(text, BUILD_RECEIPT, machinePrivacyContext()),
		).toEqual([]);
	});
});

describe("the sources digest", () => {
	// A fake tree of the two packages, so each edit is one file.
	function fakeTree(): string {
		const root = mkdtempSync(join(tmpdir(), "yen-233-sources-"));
		const files: Record<string, string> = {
			"yen-vt/Package.swift": "// package",
			"yen-vt/Sources/YenVT/Pane.swift": "struct Pane {}",
			"yen-vt/Sources/YenVTPTY/yen_vt_pty.c": "int f(void);",
			"yen-vt/Sources/YenVTPTY/include/yen_vt_pty.h": "int f(void);",
			"yen-vt/README.md": "readme",
			"yen-vt/.build/debug/Generated.swift": "// build output",
			"yen-direct/Package.swift": "// app package",
			"yen-direct/Sources/YenDirect/main.swift": "print(1)",
			"yen-direct/bundle/Info.plist": "<plist/>",
		};
		for (const [rel, text] of Object.entries(files)) {
			mkdirSync(dirname(join(root, rel)), { recursive: true });
			writeFileSync(join(root, rel), text);
		}
		return root;
	}

	function after(rel: string): Record<string, string> {
		const root = fakeTree();
		try {
			writeFileSync(join(root, rel), "changed");
			return packageDigests(root);
		} finally {
			rmSync(root, { recursive: true, force: true });
		}
	}

	const root = fakeTree();
	const base = packageDigests(root);
	const vtLikeRun93 = sourcesDigest(root);
	rmSync(root, { recursive: true, force: true });

	test("the yen-vt digest is the one 93-vt-pane-run.ts records", () => {
		expect(base["yen-vt"]).toBe(vtLikeRun93);
		expect(tree["yen-vt"]).toBe(sourcesDigest(ROOT));
		expect(Object.keys(base).sort()).toEqual(["yen-direct", "yen-vt"]);
	});

	test("a Swift, C or header change moves only its package's digest", () => {
		for (const rel of [
			"yen-vt/Sources/YenVT/Pane.swift",
			"yen-vt/Sources/YenVTPTY/yen_vt_pty.c",
			"yen-vt/Sources/YenVTPTY/include/yen_vt_pty.h",
			"yen-vt/Package.swift",
		]) {
			const d = after(rel);
			expect(d["yen-vt"]).not.toBe(base["yen-vt"]);
			expect(d["yen-direct"]).toBe(base["yen-direct"] as string);
		}
		for (const rel of [
			"yen-direct/Sources/YenDirect/main.swift",
			"yen-direct/Package.swift",
			"yen-direct/bundle/Info.plist",
		]) {
			const d = after(rel);
			expect(d["yen-direct"]).not.toBe(base["yen-direct"]);
			expect(d["yen-vt"]).toBe(base["yen-vt"] as string);
		}
	});

	test("the check digests the tree it is given, not the receipt", () => {
		const fixture = fakeTree();
		try {
			const r = receipt();
			r.sources = packageDigests(fixture);
			expect(treeReceiptFindings(r, inputs, fixture)).toEqual([]);
			writeFileSync(
				join(fixture, "yen-vt/Sources/YenVT/Pane.swift"),
				"struct Pane { let changed = 1 }",
			);
			expect(treeReceiptFindings(r, inputs, fixture)).toEqual([
				sourcesFinding("yen-vt"),
			]);
			writeFileSync(join(fixture, "yen-direct/bundle/Info.plist"), "<plist />");
			expect(treeReceiptFindings(r, inputs, fixture)).toEqual([
				sourcesFinding("yen-vt"),
				sourcesFinding("yen-direct"),
			]);
		} finally {
			rmSync(fixture, { recursive: true, force: true });
		}
	});

	test("files the build does not compile or bundle do not count", () => {
		expect(after("yen-vt/README.md")).toEqual(base);
		expect(after("yen-vt/.build/debug/Generated.swift")).toEqual(base);
	});
});
