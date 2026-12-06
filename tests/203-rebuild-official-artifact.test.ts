import { afterAll, beforeAll, describe, expect, spyOn, test } from "bun:test";
import { spawnSync } from "node:child_process";
import {
	appendFileSync,
	cpSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	unlinkSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
	canonicalJsonl,
	readRegistry,
	sha256,
} from "../scripts/lib/rebuild-data";
import {
	archivesWithoutLicense,
	ofdRows,
	versionProbe,
} from "../scripts/rebuild/10-official-artifact";
import {
	classify,
	GTP_RECORD,
	GTP_ROWS,
	MANIFEST_FILE,
	manifestPaths,
	OPEN_BEHAVIORS,
	RULES,
	type Rule,
} from "../scripts/rebuild/11-gate-predicates";
import { fileSites, findSites } from "../scripts/rebuild/lib/gate-predicates";
import { requireGeneratedPath } from "../scripts/rebuild/lib/generated-tree";
import { mustRun } from "../scripts/rebuild/lib/host";
import {
	checkEmptyWork,
	licenseKinds,
	OFD_ROWS,
	OFFICIAL_RECORD,
	type ReleasePin,
	releasePin,
	UPSTREAM_PUBLIC_KEY,
	verifyRelease,
} from "../scripts/rebuild/lib/official-release";
import { shellCwds } from "../scripts/rebuild/lib/shell-cwd";

// The official libghostty-vt distribution pin (_docs/16-rebuild.md →
// Official distribution; _docs/todos.md, Phase 2, first checkbox). A release
// folder passes only when the pinned key signed SHA256SUMS, every file matches
// it, the source tarball is the release tarball, every version equals the pin
// and the header version equals the version the linked library reports. Each
// negative control below breaks one of those on a copy of a fixture release
// built here, with a throwaway key, and must fail for that reason. Nothing
// here uses the network.

const root = process.cwd();
const V = "1.0.2";
const MINISIGN = "minisign";
const MIT =
	"MIT License\n\nPermission is hereby granted, free of charge, to any person obtaining a copy\n";

let base: string;
let keyA: { pub: string; sec: string };
let keyB: { pub: string; sec: string };
let library: string;

const made: string[] = [];

function tmp(label: string): string {
	const dir = mkdtempSync(join(tmpdir(), `yen-203-${label}-`));
	made.push(dir);
	return dir;
}

afterAll(() => {
	for (const dir of made.splice(0))
		rmSync(dir, { recursive: true, force: true });
});

function makeKey(dir: string, label: string): { pub: string; sec: string } {
	const pub = join(dir, `${label}.pub`);
	const sec = join(dir, `${label}.sec`);
	mustRun(MINISIGN, ["-G", "-E", "-W", "-f", "-p", pub, "-s", sec]);
	const key = readFileSync(pub, "utf8").trim().split("\n").pop() as string;
	return { pub: key, sec };
}

function sign(file: string, sec: string): void {
	mustRun(MINISIGN, ["-S", "-s", sec, "-m", file]);
}

const env = { ...process.env, COPYFILE_DISABLE: "1" };

function tarGz(out: string, cwd: string, top: string): void {
	mustRun("tar", ["-czf", out, top], { cwd, env });
}

function zipDir(out: string, cwd: string, top: string): void {
	mustRun("zip", ["-qrX", out, top], { cwd, env });
}

function write(path: string, text: string | Uint8Array): void {
	mkdirSync(join(path, ".."), { recursive: true });
	writeFileSync(path, text);
}

interface FixtureOptions {
	sourceTop?: string;
	libVersion?: string | null;
	headerVersion?: string;
	declaredArchs?: string[];
	depsDirs?: string[];
}

const DEP_URL = "https://deps.example.invalid/pkg-0123.tar.gz";
const DEP_HASH = "pkg-0.0.0-FixtureHashAAAA";

function xcframeworkPlist(archs: string[]): string {
	const list = archs.map((a) => `<string>${a}</string>`).join("");
	return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
<key>AvailableLibraries</key><array><dict>
<key>BinaryPath</key><string>libghostty-vt.a</string>
<key>HeadersPath</key><string>Headers</string>
<key>LibraryIdentifier</key><string>macos-arm64</string>
<key>LibraryPath</key><string>libghostty-vt.a</string>
<key>SupportedArchitectures</key><array>${list}</array>
<key>SupportedPlatform</key><string>macos</string>
</dict></array>
<key>CFBundlePackageType</key><string>XFWK</string>
<key>XCFrameworkFormatVersion</key><string>1.0</string>
</dict></plist>
`;
}

/** Stage the eight release files of version V in `dir`. */
function stage(dir: string, o: FixtureOptions = {}): void {
	const work = tmp("stage");
	const top = o.sourceTop ?? `libghostty-vt-${V}`;
	const src = join(work, "src", top);
	if (o.libVersion !== null)
		write(join(src, "LIB_VERSION"), `${o.libVersion ?? V}\n`);
	write(join(src, "LICENSE"), MIT);
	write(
		join(src, "build.zig.zon"),
		`.{ .dependencies = .{ .pkg = .{ .url = "${DEP_URL}", .hash = "${DEP_HASH}" } } }\n`,
	);
	write(join(src, "deps/libghostty-vt.txt"), `${DEP_URL}\n`);
	tarGz(join(dir, `libghostty-vt-${V}.tar.gz`), join(work, "src"), top);

	const depsTop = `libghostty-vt-${V}-deps`;
	for (const d of o.depsDirs ?? [DEP_HASH]) {
		write(join(work, "deps", depsTop, d, "LICENSE"), MIT);
	}
	tarGz(
		join(dir, `libghostty-vt-${V}-deps.tar.gz`),
		join(work, "deps"),
		depsTop,
	);

	const xc = join(work, "xc", "ghostty-vt.xcframework");
	write(join(xc, "Info.plist"), xcframeworkPlist(o.declaredArchs ?? ["arm64"]));
	const headers = join(xc, "macos-arm64/Headers/ghostty");
	write(
		join(headers, "vt/version.h"),
		`#define GHOSTTY_VT_VERSION "${o.headerVersion ?? V}"\n`,
	);
	write(
		join(headers, "../ghostty/vt.h"),
		"#include <ghostty/vt/version.h>\nconst char *ghostty_version(void);\n",
	);
	cpSync(library, join(xc, "macos-arm64/libghostty-vt.a"));
	zipDir(
		join(dir, `ghostty-vt-${V}.xcframework.zip`),
		join(work, "xc"),
		"ghostty-vt.xcframework",
	);

	write(
		join(work, "docs", `libghostty-vt-${V}-docs`, "index.html"),
		"<html></html>\n",
	);
	zipDir(
		join(dir, `libghostty-vt-${V}-docs.zip`),
		join(work, "docs"),
		`libghostty-vt-${V}-docs`,
	);
	for (const arch of ["x86_64", "aarch64"]) {
		const name = `ghostty-vt-${V}-${arch}-windows-gnu`;
		write(join(work, "win", name, "LICENSE"), MIT);
		zipDir(join(dir, `${name}.zip`), join(work, "win"), name);
	}
	write(join(dir, `ghostty-vt-${V}.wasm`), "wasm fast\n");
	write(join(dir, `ghostty-vt-${V}-small.wasm`), "wasm small\n");
}

const NAMES = [
	`ghostty-vt-${V}-aarch64-windows-gnu.zip`,
	`ghostty-vt-${V}-small.wasm`,
	`ghostty-vt-${V}-x86_64-windows-gnu.zip`,
	`ghostty-vt-${V}.wasm`,
	`ghostty-vt-${V}.xcframework.zip`,
	`libghostty-vt-${V}-deps.tar.gz`,
	`libghostty-vt-${V}-docs.zip`,
	`libghostty-vt-${V}.tar.gz`,
];

/** Write SHA256SUMS, sign every file with `key`, and return the matching pin. */
function finalize(dir: string, key: { pub: string; sec: string }): ReleasePin {
	const artifacts = NAMES.map((name) => ({
		name,
		sha256: sha256(readFileSync(join(dir, name))),
	}));
	writeFileSync(
		join(dir, "SHA256SUMS"),
		artifacts.map((a) => `${a.sha256}  ${a.name}\n`).join(""),
	);
	for (const name of ["SHA256SUMS", ...NAMES]) sign(join(dir, name), key.sec);
	return {
		version: V,
		release_dir: "fixture",
		sha256sums_sha256: sha256(readFileSync(join(dir, "SHA256SUMS"))),
		artifacts,
		public_key: key.pub,
	};
}

/** A signed fixture release: base copy, or freshly staged with options. */
function release(o?: FixtureOptions): { dir: string; pin: ReleasePin } {
	const dir = tmp("release");
	if (o) {
		stage(dir, o);
		return { dir, pin: finalize(dir, keyA) };
	}
	cpSync(base, dir, { recursive: true });
	return {
		dir,
		pin: JSON.parse(readFileSync(join(base, "..", "pin.json"), "utf8")),
	};
}

function verify(dir: string, pin: ReleasePin, minisign = MINISIGN) {
	return verifyRelease(dir, pin, { minisign, scratch: tmp("scratch") });
}

beforeAll(() => {
	const keys = tmp("keys");
	keyA = makeKey(keys, "a");
	keyB = makeKey(keys, "b");
	const lib = tmp("lib");
	write(
		join(lib, "lib.c"),
		`const char *ghostty_version(void) { return "${V}"; }\n`,
	);
	mustRun("xcrun", [
		"clang",
		"-c",
		"-arch",
		"arm64",
		join(lib, "lib.c"),
		"-o",
		join(lib, "lib.o"),
	]);
	library = join(lib, "libghostty-vt.a");
	mustRun("xcrun", ["libtool", "-static", "-o", library, join(lib, "lib.o")]);
	const holder = tmp("base");
	base = join(holder, "release");
	mkdirSync(base);
	stage(base);
	writeFileSync(join(holder, "pin.json"), JSON.stringify(finalize(base, keyA)));
});

describe("official distribution: the fixture release passes", () => {
	test("every check passes and the header and library versions agree", () => {
		const { dir, pin } = release();
		const { facts, xcframework } = verify(dir, pin);
		expect(facts.version).toBe(V);
		expect((facts.files as unknown[]).length).toBe(8);
		expect(facts.source_tarball).toMatchObject({
			lib_version: V,
			top_dir: `libghostty-vt-${V}`,
		});
		expect(
			(facts.dependency_tarball as { packages: unknown[] }).packages,
		).toEqual([{ hash: DEP_HASH, url: DEP_URL }]);
		const probe = versionProbe(
			xcframework,
			[
				{
					identifier: "macos-arm64",
					binary: "macos-arm64/libghostty-vt.a",
					platform: "macos",
					variant: null,
				},
			],
			V,
			tmp("probe"),
		);
		expect(probe).toMatchObject({ header_version: V, library_version: V });
	});
});

describe("official distribution: each negative control fails for its reason", () => {
	test("a missing minisign fails before any file is read", () => {
		const { dir, pin } = release();
		expect(() => verify(dir, pin, "/nonexistent/minisign")).toThrow(
			/minisign is not installed/,
		);
	});

	test("a dropped file fails", () => {
		const { dir, pin } = release();
		unlinkSync(join(dir, `ghostty-vt-${V}.wasm`));
		expect(() => verify(dir, pin)).toThrow(
			`missing file: ghostty-vt-${V}.wasm`,
		);
	});

	test("an extra file fails", () => {
		const { dir, pin } = release();
		writeFileSync(join(dir, "notes.txt"), "x");
		expect(() => verify(dir, pin)).toThrow("extra file: notes.txt");
	});

	test("one flipped byte in the XCFramework fails its SHA256SUMS line", () => {
		const { dir, pin } = release();
		const path = join(dir, `ghostty-vt-${V}.xcframework.zip`);
		const bytes = readFileSync(path);
		bytes[100] = (bytes[100] as number) ^ 0x01;
		writeFileSync(path, bytes);
		expect(() => verify(dir, pin)).toThrow(
			new RegExp(
				`ghostty-vt-${V}\\.xcframework\\.zip: sha256 [0-9a-f]{64} does not match SHA256SUMS`,
			),
		);
	});

	test("a SHA256SUMS that is not the pinned one fails", () => {
		const { dir, pin } = release();
		appendFileSync(join(dir, "SHA256SUMS"), "\n");
		expect(() => verify(dir, pin)).toThrow(
			"SHA256SUMS does not match the pinned digest",
		);
	});

	test("SHA256SUMS signed by another key fails", () => {
		const { dir, pin } = release();
		sign(join(dir, "SHA256SUMS"), keyB.sec);
		expect(() => verify(dir, pin)).toThrow(
			/SHA256SUMS: signature does not verify with the pinned key/,
		);
	});

	test("one file signed by another key fails even with a matching digest", () => {
		const { dir, pin } = release();
		sign(join(dir, `libghostty-vt-${V}.tar.gz`), keyB.sec);
		expect(() => verify(dir, pin)).toThrow(
			new RegExp(
				`libghostty-vt-${V}\\.tar\\.gz: signature does not verify with the pinned key`,
			),
		);
	});

	test("the archive GitHub generates for a tag fails", () => {
		const { dir, pin } = release({
			sourceTop: `ghostty-vt-${V}`,
			libVersion: null,
		});
		expect(() => verify(dir, pin)).toThrow(
			/is the GitHub-generated tag archive/,
		);
	});

	test("a LIB_VERSION that differs from the pin fails", () => {
		const { dir, pin } = release({ libVersion: "1.0.3-dev+abc1234" });
		expect(() => verify(dir, pin)).toThrow(
			`LIB_VERSION 1.0.3-dev+abc1234 differs from the pinned version ${V}`,
		);
	});

	test("a release file named for another version fails", () => {
		const { dir, pin } = release();
		const renamed = {
			...pin,
			artifacts: pin.artifacts.map((a) =>
				a.name.endsWith(".wasm") && !a.name.includes("small")
					? { ...a, name: "ghostty-vt-tip.wasm" }
					: a,
			),
		};
		expect(() => verify(dir, renamed)).toThrow(
			`ghostty-vt-tip.wasm is not a release file of version ${V}`,
		);
	});

	test("a changed header version fails the release check and the version probe", () => {
		const { dir, pin } = release({ headerVersion: "1.0.3" });
		expect(() => verify(dir, pin)).toThrow(
			`macos-arm64 header GHOSTTY_VT_VERSION 1.0.3 differs from the pinned version ${V}`,
		);
		const xc = join(tmp("xc"), "x");
		mustRun("unzip", [
			"-q",
			join(dir, `ghostty-vt-${V}.xcframework.zip`),
			"-d",
			xc,
		]);
		expect(() =>
			versionProbe(
				join(xc, "ghostty-vt.xcframework"),
				[
					{
						identifier: "macos-arm64",
						binary: "macos-arm64/libghostty-vt.a",
						platform: "macos",
						variant: null,
					},
				],
				V,
				tmp("probe"),
			),
		).toThrow(
			`header version 1.0.3 differs from the version the linked library reports, ${V}`,
		);
	});

	test("a dependency tarball without a listed package fails", () => {
		const { dir, pin } = release({ depsDirs: ["other-0.0.0-Hash"] });
		expect(() => verify(dir, pin)).toThrow(
			`dependency tarball packages differ from libghostty-vt-${V}/deps/libghostty-vt.txt: missing ${DEP_HASH}, extra other-0.0.0-Hash`,
		);
	});

	test("a slice whose architectures differ from Info.plist fails", () => {
		const { dir, pin } = release({ declaredArchs: ["arm64", "x86_64"] });
		expect(() => verify(dir, pin)).toThrow(
			"macos-arm64/libghostty-vt.a: lipo reads arm64, Info.plist declares arm64 x86_64",
		);
	});

	test("a work folder that is not empty, or sits in the repository, fails", () => {
		const full = tmp("work");
		writeFileSync(join(full, "x"), "x");
		expect(() => checkEmptyWork(full)).toThrow("--work must be empty");
		expect(() => checkEmptyWork(join(root, "rebuild"))).toThrow(
			"--work must be outside the repository",
		);
	});
});

describe("official distribution: the committed record", () => {
	const record = JSON.parse(readFileSync(join(root, OFFICIAL_RECORD), "utf8"));
	const pin = releasePin(root);

	test("pins the files, digests and key of rebuild/reference.json", () => {
		expect(pin.public_key).toBe(UPSTREAM_PUBLIC_KEY);
		expect(record.version).toBe(pin.version);
		expect(record.sha256sums.sha256).toBe(pin.sha256sums_sha256);
		expect(record.key.public_key).toBe(pin.public_key);
		expect(record.key.sources.length).toBeGreaterThanOrEqual(2);
		const files = record.files.map((f: { name: string; sha256: string }) => ({
			name: f.name,
			sha256: f.sha256,
		}));
		expect(files).toEqual(pin.artifacts);
		expect(record.version_probe.header_version).toBe(
			record.version_probe.library_version,
		);
	});

	test("its rows are the bytes the generator derives from it", () => {
		expect(canonicalJsonl(ofdRows(record))).toBe(
			readFileSync(join(root, OFD_ROWS), "utf8"),
		);
		expect(record.archives_without_license).toEqual(
			archivesWithoutLicense(record),
		);
		const spec = readRegistry(root).sets.find((s) => s.id_prefix === "OFD");
		expect(spec?.file).toBe("rows/official-distribution.jsonl");
	});

	test("a requirement the record does not show fails row generation", () => {
		const broken = {
			...record,
			version_probe: { ...record.version_probe, library_version: "1.0.3" },
		};
		expect(() => ofdRows(broken)).toThrow(
			"OFD-release.no-tip: the record does not show it",
		);
	});

	test("license kinds come from the license text", () => {
		expect(licenseKinds(MIT)).toEqual(["MIT"]);
		expect(
			licenseKinds(
				"UNICODE LICENSE V3\nPermission is hereby granted, free of charge",
			),
		).toEqual(["Unicode-3.0"]);
		expect(licenseKinds("All rights reserved.")).toEqual(["unclassified"]);
	});
});

// Generated-tree predicates (_docs/16-rebuild.md → Generated-tree
// predicates): every gate predicate that tests a path in yen-terminal/ghostty
// or yen-terminal/customizations/vendor is re-found and classified, none may
// pass or skip silently when its path is absent, and the one opt-out
// (YEN_ALLOW_MISSING_VENDOR_TREE=1) must be printed. The scratch-copy runs
// below have no generated tree at all.

const read = (file: string): string => readFileSync(join(root, file), "utf8");
// Built from parts so this file's own fixtures are not predicate sites.
const MIRROR = `yen-terminal${"/"}ghostty`;
const VENDOR = `customizations${"/"}vendor`;

function withoutLine(text: string): string {
	return text
		.split("\n")
		.filter((l) => l.length > 0)
		.map((l) => {
			const { line: _line, ...row } = JSON.parse(l);
			return JSON.stringify(row);
		})
		.join("\n");
}

describe("generated-tree predicates: the committed classification", () => {
	const result = classify(findSites(root), RULES, read);

	test("every site has exactly one rule and none passes or skips silently", () => {
		expect(result.findings).toEqual([]);
		expect(result.rows.length).toBeGreaterThan(100);
		for (const row of result.rows) {
			expect(OPEN_BEHAVIORS).not.toContain(row.behavior);
		}
	});

	test("the committed rows are the classification, line numbers aside", () => {
		expect(withoutLine(read(GTP_ROWS))).toBe(withoutLine(result.rowsText));
		const record = JSON.parse(read(GTP_RECORD));
		expect(record.sites).toBe(result.rows.length);
		const spec = readRegistry(root).sets.find((s) => s.id_prefix === "GTP");
		expect(spec?.file).toBe("rows/gate-predicates.jsonl");
	});
});

describe("generated-tree predicates: each negative control fails", () => {
	const sites = findSites(root);

	test("a new predicate with no rule fails", () => {
		const added = fileSites(
			"tests/45-overlay-patching.test.ts",
			`const extra = join(repoRoot, "${MIRROR}/new");\nif (!existsSync(extra)) return;\n`,
		);
		expect(added.length).toBe(1);
		const problems = classify([...sites, ...added], RULES, read).findings;
		expect(problems.map((p) => p.problem)).toContain(
			"0 rules match `if (!existsSync(extra)) return;`; need exactly 1",
		);
	});

	test("a rule that matches no site fails", () => {
		const stray = {
			...(RULES[0] as Rule),
			id: "stray",
			match: /never-present/,
		};
		const problems = classify(sites, [...RULES, stray], read).findings;
		expect(problems).toContainEqual({
			where: "rule stray",
			problem: "matches no predicate site",
		});
	});

	test("a site that skips with the path absent fails", () => {
		const rules = RULES.map((r) =>
			r.id === "tests.164-zmx" ? { ...r, behavior: "skips" as const } : r,
		);
		const problems = classify(sites, rules, read).findings.map(
			(f) => f.problem,
		);
		expect(
			problems.some((p) => p.startsWith("skips when the path is absent")),
		).toBe(true);
	});

	test("a guarded rule whose guard is gone fails", () => {
		const rules = RULES.map((r) =>
			r.id === "05.built-app-later-checks"
				? { ...r, guard: () => "no such guard" }
				: r,
		);
		const problems = classify(sites, rules, read).findings.map(
			(f) => f.problem,
		);
		expect(problems).toContain(
			"guard not in scripts/05-detect-failures.sh: no such guard",
		);
	});

	test("discovery finds every path form and skips comments", () => {
		const shell = fileSites(
			"scripts/x.sh",
			`GHOSTTY="$REPO_ROOT/${MIRROR}"\nPROJ="$GHOSTTY/macos"\n# [ -d "$PROJ" ]\nif [ -d "$PROJ" ]; then\n[ -x "$TERMINAL_DIR/${"ghostty"}/zig-out" ] || exit 1\n[ -f "$CUSTOMIZATIONS_DIR/${"vendor"}/zmx/zmx" ]\n`,
		);
		expect(shell.map((s) => s.line)).toEqual([4, 5, 6]);
		const ts = fileSites(
			"tests/x.test.ts",
			`import { MIRROR_X } from "./m";\nconst cfg = join(\n\troot,\n\t"yen-terminal", "${"ghostty"}",\n);\nif (!existsSync(cfg)) {}\nif (existsSync(join(root, MIRROR_X))) {}\nconst v = "${VENDOR}";\n`,
			new Set(["MIRROR_X"]),
		);
		expect(ts.map((s) => s.line)).toEqual([6, 7]);
	});

	/** Sites of a shell fixture, with its working folders resolved. */
	function shellSites(file: string, text: string) {
		const facts = shellCwds(new Map([[file, text.split("\n")]])).facts;
		return fileSites(file, text, new Set(), facts.get(file));
	}

	test("a path relative to yen-terminal/ is found and resolved", () => {
		const found = shellSites(
			"scripts/x.sh",
			`REPO_ROOT="$(cd "$(dirname "$0")/.." && pwd)"\ncd "$REPO_ROOT/yen-terminal"\n[ -f "${"ghostty"}/src/x.zig" ] && echo found\nX="${"ghostty"}/macos/Y.swift"\nif [ -f "$X" ]; then :; fi\n[ -f "overlays/z" ] && echo not-a-tree-path\n`,
		);
		expect(found.map((s) => [s.line, s.tree_ref, s.problem])).toEqual([
			[3, `${MIRROR}/src/x.zig`, undefined],
			[5, `${MIRROR}/macos/Y.swift`, undefined],
		]);
	});

	test("a path relative to the mirror after cd is found", () => {
		const found = shellSites(
			"scripts/x.sh",
			`cd "$REPO_ROOT/yen-terminal"\ncd ${"ghostty"}\ncd macos\n[ -f "Ghostty.sdef" ] && mv Ghostty.sdef YEN.sdef\ncd ..\n[ -d "src/build" ] && echo\n`,
		);
		expect(found.map((s) => s.tree_ref)).toEqual([
			`${MIRROR}/macos/Ghostty.sdef`,
			`${MIRROR}/src/build`,
		]);
	});

	test("a relative mirror path with no known working folder fails", () => {
		const found = shellSites(
			"scripts/x.sh",
			`[ -f "${"ghostty"}/src/x.zig" ] && echo found\n`,
		);
		expect(found.length).toBe(1);
		const problem = String(found[0]?.problem);
		expect(problem).toContain("working folder is unknown");
		const problems = classify([...sites, ...found], RULES, read).findings;
		expect(problems.map((p) => p.problem)).toContain(problem);
	});

	test("a call to a path-testing function is a predicate", () => {
		const found = shellSites(
			"scripts/x.sh",
			`present() {\n    local kind="$1" path="$2"\n    [ -f "$path" ]\n}\ncd "$REPO_ROOT/yen-terminal"\nif present f "${"ghostty"}/src/x.zig"; then :; fi\npresent f "README.md"\n`,
		);
		expect(found.map((s) => [s.line, s.tree_ref])).toEqual([
			[6, `${MIRROR}/src/x.zig`],
		]);
	});

	test("phase drivers and call sites carry the working folder", () => {
		const at = (file: string, ref: string) =>
			sites.some((s) => s.file === file && s.tree_ref === `${MIRROR}/${ref}`);
		// 07-patches.sh is sourced by apply-overlays.sh after `cd "$SCRIPT_DIR"`.
		expect(
			at(
				"scripts/lib/overlay-phases/07-patches.sh",
				"macos/Sources/Helpers/Fullscreen.swift",
			),
		).toBe(true);
		// 02-renames.sh starts inside the mirror, where 01-branding.sh left it.
		expect(
			at(
				"scripts/lib/overlay-phases/02-renames.sh",
				"macos/Ghostty.entitlements",
			),
		).toBe(true);
		// verify_overlay_renames runs from its one call site in 02-renames.sh.
		expect(
			at("scripts/lib/overlay-rename-preflight.sh", "src/cli/yen.zig"),
		).toBe(true);
		expect(sites.filter((s) => s.problem)).toEqual([]);
	});

	test("a manifest guard whose path is not listed fails", () => {
		const rules = RULES.map((r) =>
			r.id === "02.cli" ? { ...r, manifest: ["ghostty/no/such.zig"] } : r,
		);
		const problems = classify(sites, rules, read).findings.map(
			(f) => f.problem,
		);
		expect(problems).toContain(
			`not in GHOSTTY_REQUIRED_PATHS: ${MIRROR}/no/such.zig`,
		);
	});

	test("the opt-out helper fails without the variable and prints when it is set", () => {
		const absent = join(tmp("absent"), "zmx");
		const saved = process.env.YEN_ALLOW_MISSING_VENDOR_TREE;
		delete process.env.YEN_ALLOW_MISSING_VENDOR_TREE;
		try {
			expect(() =>
				requireGeneratedPath(absent, "the check", "restore it"),
			).toThrow(
				/is absent, so the check cannot run: restore it, or set YEN_ALLOW_MISSING_VENDOR_TREE=1/,
			);
			process.env.YEN_ALLOW_MISSING_VENDOR_TREE = "1";
			const warn = spyOn(console, "warn").mockImplementation(() => undefined);
			try {
				expect(requireGeneratedPath(absent, "the check", "restore it")).toBe(
					false,
				);
				expect(String(warn.mock.calls[0]?.[0])).toContain(
					"SKIP|generated-tree|the check|",
				);
			} finally {
				warn.mockRestore();
			}
		} finally {
			if (saved === undefined) delete process.env.YEN_ALLOW_MISSING_VENDOR_TREE;
			else process.env.YEN_ALLOW_MISSING_VENDOR_TREE = saved;
		}
	});
});

/** A scratch folder holding only these repository paths: no generated tree. */
function scratchCopy(paths: string[]): string {
	const dir = tmp("copy");
	for (const path of paths)
		cpSync(join(root, path), join(dir, path), { recursive: true });
	return dir;
}

function runIn(dir: string, cmd: string, args: string[], optOut: boolean) {
	const { YEN_ALLOW_MISSING_VENDOR_TREE: _opt, ...env } = process.env;
	if (optOut) env.YEN_ALLOW_MISSING_VENDOR_TREE = "1";
	const r = spawnSync(cmd, args, {
		cwd: dir,
		env,
		encoding: "utf8",
		timeout: 60_000,
	});
	return { status: r.status, out: `${r.stdout}${r.stderr}` };
}

const ZMX_TESTS: [string, string[], string | null][] = [
	[
		"tests/164-zmx-snapshot-unwrap.test.ts",
		["tests/fixtures/zmx-snapshot-wrap.py"],
		null,
	],
	[
		"tests/165-cli-sessions.test.ts",
		["yen-cli"],
		"the vendored zmx is present",
	],
	[
		"tests/173-cli-sessions-directory-mode.test.ts",
		["yen-cli"],
		"the vendored zmx is present",
	],
	[
		"tests/179-cli-sessions-inherited-zmx-session.test.ts",
		["yen-cli"],
		"the vendored zmx is present",
	],
	[
		"tests/181-zmx-daemon-shutdown.test.ts",
		["scripts/manual/36-zmx-shutdown-probe.py"],
		null,
	],
];

describe("generated-tree predicates: scratch copies with no generated tree", () => {
	for (const [file, extra, filter] of ZMX_TESTS) {
		test(`${file} fails without the opt-out and prints it with the opt-out`, () => {
			const dir = scratchCopy([
				file,
				"scripts/rebuild/lib/generated-tree.ts",
				...extra,
			]);
			const args = ["test", `./${file}`, ...(filter ? ["-t", filter] : [])];
			const closed = runIn(dir, process.execPath, args, false);
			expect(closed.status).not.toBe(0);
			expect(closed.out).toContain("is absent, so");
			const open = runIn(dir, process.execPath, args, true);
			expect(open.status, open.out).toBe(0);
			expect(open.out).toContain("SKIP|generated-tree|");
		}, 60_000);
	}

	test("02-sync-versions fails without the generated project and prints the opt-out", () => {
		const dir = scratchCopy([
			"scripts/02-sync-versions.sh",
			"scripts/lib/gate-receipt.sh",
			"scripts/lib/version-utils.sh",
			"scripts/lib/python-utils.sh",
			"scripts/lib/json-utils.py",
			"scripts/lib/units/02-sync-versions.units",
			"public/stable/version.json",
			"package.json",
		]);
		const closed = runIn(dir, "bash", ["scripts/02-sync-versions.sh"], false);
		expect(closed.status).not.toBe(0);
		expect(closed.out).toContain(
			"yen-terminal/ghostty/macos/YEN.xcodeproj/project.pbxproj is absent",
		);
		const open = runIn(dir, "bash", ["scripts/02-sync-versions.sh"], true);
		expect(open.status, open.out).toBe(0);
		expect(open.out).toContain("SKIP|generated-tree|02-sync-versions|");
	}, 60_000);

	test("04-verify-branding fails on each path a GTP guard requires and on a missing lazygit", () => {
		const dir = scratchCopy([
			"scripts/04-verify-branding.sh",
			"scripts/lib/gate-receipt.sh",
			"scripts/lib/upstream.sh",
			MANIFEST_FILE,
			"scripts/lib/sparkle-runtime-floor.sh",
			"scripts/lib/units/04-verify-branding.units",
		]);
		// Every listed path exists as an empty stub, except the ones the GTP
		// rows rely on, so the gate must report each of those as missing.
		const cited = new Set(
			readFileSync(join(root, GTP_ROWS), "utf8")
				.trim()
				.split("\n")
				.map((l) => String(JSON.parse(l).guard ?? ""))
				.filter((g) => g.startsWith("GHOSTTY_REQUIRED_PATHS: "))
				.flatMap((g) => g.slice("GHOSTTY_REQUIRED_PATHS: ".length).split(", ")),
		);
		expect(cited.size).toBeGreaterThan(20);
		const entries = [
			...read(MANIFEST_FILE).matchAll(/^\s*"([fd])\|([^"]+)"$/gm),
		].map((m) => [m[1] as string, m[2] as string] as const);
		expect(entries.length).toBe(manifestPaths(read).size);
		const removed = (p: string) =>
			[...cited].some((c) => p === c || p.startsWith(`${c}/`));
		mkdirSync(join(dir, "yen-terminal"), { recursive: true });
		for (const [kind, path] of entries) {
			if (removed(path)) continue;
			const full = join(dir, "yen-terminal", path);
			if (kind === "d") mkdirSync(full, { recursive: true });
			else {
				mkdirSync(join(full, ".."), { recursive: true });
				writeFileSync(full, "");
			}
		}
		const run = runIn(dir, "bash", ["scripts/04-verify-branding.sh"], false);
		expect(run.status).not.toBe(0);
		const reported = [
			...run.out.matchAll(/upstream path missing \(moved or removed\): (.+)/g),
		].map((m) => m[1] as string);
		for (const target of cited) {
			const hit = reported.some(
				(r) => r === target || r.startsWith(`${target}/`),
			);
			expect(hit, target).toBe(true);
		}
		expect(run.out).toContain("Lazygit vendor binary missing");
	}, 60_000);

	test("05-detect-failures fails on a built app without App Intents metadata", () => {
		const message = "App Intents metadata bundle missing";
		const dir = scratchCopy(["scripts", "public/stable/version.json"]);
		const resources = join(dir, MIRROR, "zig-out/YEN.app/Contents/Resources");
		mkdirSync(resources, { recursive: true });
		const absent = runIn(dir, "bash", ["scripts/05-detect-failures.sh"], false);
		expect(absent.status).not.toBe(0);
		expect(absent.out).toContain(message);
		// The stub app fails other checks too, so the control is the message.
		mkdirSync(join(resources, "Metadata.appintents"));
		const present = runIn(
			dir,
			"bash",
			["scripts/05-detect-failures.sh"],
			false,
		);
		expect(present.out).toContain("RECEIPT gate=05-detect-failures");
		expect(present.out).not.toContain(message);
	}, 120_000);
});
