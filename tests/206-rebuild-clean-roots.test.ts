import { afterAll, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import {
	existsSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	realpathSync,
	rmSync,
	symlinkSync,
	utimesSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative } from "node:path";
import { sha256 } from "../scripts/lib/rebuild-data";
import {
	commitPins,
	inputFindings,
} from "../scripts/rebuild/86-candidate-root";
import {
	absolutePathFindings,
	buildDescriptions,
	categoryOf,
	emptyPathCheck,
	foreignHeaderFindings,
	linkFindings,
	type MachoFacts,
	pathArgs,
	reasonsOf,
	searchPathFindings,
	staleProductFindings,
	symlinkFindings,
	walkRoot,
	zigInputFindings,
} from "../scripts/rebuild/lib/build-audit";
import { machoFacts } from "../scripts/rebuild/lib/build-maps";
import { stringArrays } from "../scripts/rebuild/lib/build-msgpack";
import {
	archiveFindings,
	attributeChanges,
	commitEnginePin,
	createRoot,
	enginePin,
	fileDigest,
	type HostTool,
	hostToolFindings,
	layoutOf,
	ROOT_MARKER,
	reachableFromHomebrew,
	removalRefusals,
	removeRoot,
	rootEnv,
	rootLocationFindings,
	traceCandidates,
	tracedNames,
	writeToolsFolder,
	writeTraceFolder,
} from "../scripts/rebuild/lib/build-root";
import { gitShow, mustRun, REPO_ROOT } from "../scripts/rebuild/lib/host";

// Clean-root builds and maps (_docs/16-rebuild.md → Clean-root builds and
// maps): the audit fails each synthetic bad root for its stated reason and
// passes a good one, a root takes only the engine archive that its commit
// pins, and no build record holds a path of a temporary folder.

const temps: string[] = [];
afterAll(() => {
	for (const t of temps) rmSync(t, { recursive: true, force: true });
});

function temp(label: string): string {
	const dir = mkdtempSync(join(tmpdir(), `yen-206-${label}-`));
	temps.push(dir);
	return dir;
}

// ---------------------------------------------------------------- the engine archive

describe("the engine archive of a root", () => {
	const SHA = "a".repeat(64);
	const COMMIT = "b".repeat(40);
	const baseline = (commit: string, digest: string) => (path: string) =>
		path === "yen-terminal/.ghostty-baseline"
			? `# Ghostty\nupstream_commit=${commit}\nsource_archive_sha256=${digest}\n`
			: null;
	const PIN = { commit: COMMIT, archive_sha256: SHA };

	test("the pin is the one of the commit's baseline, so an engine update moves it", () => {
		expect(enginePin(baseline(COMMIT, SHA))).toEqual(PIN);
		const text = gitShow(
			mustRun("git", ["rev-parse", "HEAD"]).trim(),
			"yen-terminal/.ghostty-baseline",
		);
		const { commit, archive_sha256 } = commitEnginePin(REPO_ROOT, "HEAD");
		expect(text).toContain(`\nupstream_commit=${commit}\n`);
		expect(text).toContain(`\nsource_archive_sha256=${archive_sha256}\n`);
	});

	test("a missing baseline, and one without the commit or the digest, fail", () => {
		expect(() => enginePin(() => null)).toThrow("the commit has no");
		for (const read of [baseline("main", SHA), baseline(COMMIT, "none")])
			expect(() => enginePin(read)).toThrow(
				"names no commit and archive digest",
			);
	});

	const archive = { name: "engine.tar.gz", sha256: SHA };

	test("the inputs folder holds the pinned archive and nothing else", () => {
		expect(archiveFindings(PIN, [archive])).toEqual([]);
		expect(
			archiveFindings(PIN, [archive, { name: "extra.tar.gz", sha256: SHA }]),
		).toEqual(["undeclared input extra.tar.gz"]);
		expect(archiveFindings(PIN, [])).toEqual([
			"input engine.tar.gz was not provided",
		]);
		const other = "d".repeat(64);
		expect(archiveFindings(PIN, [{ ...archive, sha256: other }])).toEqual([
			`input engine.tar.gz has digest ${other}, the commit pins ${SHA}`,
		]);
	});

	test("an engine update moves what 86 asks for, and each commit keeps its own", () => {
		const dir = temp("bump");
		const repo = join(dir, "repo");
		const put = (path: string, text: string) => {
			mkdirSync(dirname(path), { recursive: true });
			writeFileSync(path, text);
		};
		const git = (...args: string[]): string => {
			const who = { NAME: "fixture", EMAIL: "fixture@fixture.invalid" };
			const r = spawnSync("git", ["-C", repo, ...args], {
				encoding: "utf8",
				env: {
					PATH: process.env.PATH,
					GIT_CONFIG_NOSYSTEM: "1",
					GIT_CONFIG_GLOBAL: "/dev/null",
					...Object.fromEntries(
						Object.entries(who).flatMap(([k, v]) => [
							[`GIT_AUTHOR_${k}`, v],
							[`GIT_COMMITTER_${k}`, v],
						]),
					),
				} as unknown as NodeJS.ProcessEnv,
			});
			expect(r.status, r.stderr).toBe(0);
			return r.stdout.trim();
		};
		const pinEngine = (commit: string, archive: string) =>
			put(
				join(repo, "yen-terminal/.ghostty-baseline"),
				`upstream_commit=${commit}\nsource_archive_sha256=${sha256(archive)}\n`,
			);
		const commitAll = (message: string) => {
			git("add", "-A");
			git("commit", "-q", "-m", message);
			return git("rev-parse", "HEAD");
		};
		const vendor = join(dir, "vendor");
		put(join(vendor, "zmx/zmx"), "zmx");
		for (const name of ["old", "new"])
			put(join(dir, name, "engine.tar.gz"), `${name} engine`);

		put(
			join(repo, "scripts/lib/vendor-manifest.sh"),
			'VENDORS=(\n  "ghostty|Ghostty|x|x|x|"\n  "zmx|zmx|x|x|x|zmx"\n)\n',
		);
		put(
			join(repo, "yen-terminal/.zmx-baseline"),
			`output_sha256=${sha256("zmx")}\n`,
		);
		git("init", "-q", "-b", "main");
		pinEngine("1".repeat(40), "old engine");
		const before = commitAll("the engine before the update");
		pinEngine("2".repeat(40), "new engine");
		const after = commitAll("the engine update");
		// A pin that is not committed is no pin of either commit.
		pinEngine("3".repeat(40), "engine of the working tree");

		expect(commitPins(repo, before).engine.commit).toBe("1".repeat(40));
		expect(commitPins(repo, after).engine.commit).toBe("2".repeat(40));
		const judged = (commit: string, inputs: string) =>
			inputFindings(commitPins(repo, commit), join(dir, inputs), vendor);
		expect(judged(before, "old")).toEqual({ provided: 2, findings: [] });
		expect(judged(after, "new")).toEqual({ provided: 2, findings: [] });
		for (const [commit, given, wanted] of [
			[after, "old", "new"],
			[before, "new", "old"],
		] as const)
			expect(judged(commit, given).findings).toEqual([
				`input engine.tar.gz has digest ${sha256(`${given} engine`)}, the commit pins ${sha256(`${wanted} engine`)}`,
			]);

		// A build without the engine takes no archive, and still checks the vendored tools.
		expect(inputFindings(commitPins(repo, after), null, vendor)).toEqual({
			provided: 1,
			findings: [],
		});
		put(join(vendor, "zmx/zmx"), "another zmx");
		expect(
			inputFindings(commitPins(repo, after), null, vendor).findings,
		).toHaveLength(1);
	});
});

describe("the root location", () => {
	test("a root inside a checkout, around one, or not empty is refused", () => {
		const base = temp("loc");
		const checkout = join(base, "checkout");
		mkdirSync(join(checkout, "x"), { recursive: true });
		const forbidden = [{ label: "the worktree", path: checkout }];
		expect(rootLocationFindings(join(checkout, "root"), forbidden)).toEqual([
			"the root is inside the worktree",
		]);
		expect(rootLocationFindings(base, forbidden)).toContain(
			"the root contains the worktree",
		);
		expect(rootLocationFindings(checkout, forbidden)).toContain(
			"the root folder is not empty",
		);
		expect(rootLocationFindings(join(base, "fresh"), forbidden)).toEqual([]);
	});
});

describe("root removal", () => {
	test("a root the builder created is removed", () => {
		const work = temp("work");
		const root = createRoot(work, "a");
		writeFileSync(join(root, "big"), "x");
		removeRoot(work, "a", root);
		expect(existsSync(root)).toBe(false);
	});

	test("a folder without the marker, or with another root's marker, is refused", () => {
		const work = temp("work");
		const root = join(realpathSync(work), "root-a");
		mkdirSync(root);
		expect(() => removeRoot(work, "a", root)).toThrow(
			`the root holds no ${ROOT_MARKER} marker for a`,
		);
		writeFileSync(join(root, ROOT_MARKER), "clean-root b\n");
		expect(() => removeRoot(work, "a", root)).toThrow("marker for a");
		expect(existsSync(root)).toBe(true);
	});

	test("a path outside the work folder or a symlink is refused", () => {
		const work = temp("work");
		const elsewhere = temp("elsewhere");
		const outside = createRoot(elsewhere, "a");
		expect(removalRefusals(work, "a", outside)).toContain(
			"the root is not root-a directly inside the work folder",
		);
		symlinkSync(outside, join(work, "root-a"));
		expect(
			removalRefusals(work, "a", join(realpathSync(work), "root-a")),
		).toContain("the root is a symlink");
		expect(() =>
			removeRoot(work, "a", join(realpathSync(work), "root-a")),
		).toThrow();
		expect(existsSync(join(outside, ROOT_MARKER))).toBe(true);
	});

	test("a root that already exists is not created again", () => {
		const work = temp("work");
		createRoot(work, "a");
		expect(() => createRoot(work, "a")).toThrow("already exists");
		expect(() => createRoot(work, "..")).toThrow("one letter");
	});
});

describe("the task store reader", () => {
	test("it returns every all-string array, nested in maps and arrays", () => {
		// {"cmd": ["clang", "-I", "/x"], "n": 1} then ["a"]
		const value = Buffer.from([
			0x82, 0xa3, 0x63, 0x6d, 0x64, 0x93, 0xa5, 0x63, 0x6c, 0x61, 0x6e, 0x67,
			0xa2, 0x2d, 0x49, 0xa2, 0x2f, 0x78, 0xa1, 0x6e, 0x01, 0x91, 0xa1, 0x61,
		]);
		expect(stringArrays(value)).toEqual([["clang", "-I", "/x"], ["a"]]);
		expect(() => stringArrays(Buffer.from([0x92, 0xa1]))).toThrow(
			"msgpack: truncated value",
		);
	});
});

const ARM = { arch: "arm64", uuid: "11111111-2222-3333-4444-555555555555" };

function machos(): MachoFacts[] {
	return [
		{
			path: "Contents/MacOS/yen",
			archs: ["arm64"],
			linked: ["/usr/lib/libSystem.B.dylib 1356.0.0"],
			rpaths: ["@executable_path/../Frameworks"],
			uuids: [{ arch: "arm64", uuid: "AAAAAAAA-0000-0000-0000-000000000000" }],
		},
		{
			path: "Contents/Frameworks/Sparkle.framework/Versions/B/Sparkle",
			archs: ["arm64"],
			linked: ["@rpath/Sparkle.framework/Versions/B/Sparkle 2.9.6"],
			rpaths: [],
			uuids: [ARM],
		},
	];
}

const PATHS = [
	"Contents/MacOS/yen",
	"Contents/Frameworks/Sparkle.framework/Versions/B/Sparkle",
];

const BUNDLE = "src/app/YEN.app";
const ENGINE = "src/engine";
const DESC = `${ENGINE}/macos/build/XCBuildData/abc.xcbuilddata`;

/** A small root whose build description, products and caches pass every check. */
function goodRoot(): { root: string; other: string; home: string } {
	const base = temp("root");
	const root = join(base, "root");
	const other = join(base, "other-root");
	const home = join(base, "home");
	const toolchain = join(home, "toolchain");
	for (const d of [
		`${BUNDLE}/Contents/MacOS`,
		`${BUNDLE}/Contents/Resources`,
		`${DESC}`,
		`${ENGINE}/include`,
		`${ENGINE}/macos/build/ReleaseLocal/include`,
		`${ENGINE}/macos/build/YEN.build/Objects-normal/arm64`,
		`${ENGINE}/.zig-cache/h`,
		`${ENGINE}/macos/Sources`,
		"logs",
	])
		mkdirSync(join(root, d), { recursive: true });
	mkdirSync(other, { recursive: true });
	mkdirSync(toolchain, { recursive: true });
	const w = (rel: string, text: string) => writeFileSync(join(root, rel), text);
	w(`${ENGINE}/include/yen.h`, "int yen(void);\n");
	w(`${ENGINE}/macos/build/ReleaseLocal/include/yen.h`, "int yen(void);\n");
	w(`${ENGINE}/macos/Sources/App.swift`, "let x = 1\n");
	const src = join(root, ENGINE, "macos/Sources/App.swift");
	const obj = join(
		root,
		ENGINE,
		"macos/build/YEN.build/Objects-normal/arm64/App.o",
	);
	w(`${ENGINE}/macos/build/YEN.build/Objects-normal/arm64/App.o`, "obj");
	w(
		`${ENGINE}/macos/build/YEN.build/Objects-normal/arm64/App.d`,
		`${obj}: ${src} ${join(toolchain, "lib/std.zig")}\n`,
	);
	w(
		`${ENGINE}/macos/build/YEN.build/Objects-normal/arm64/YEN.SwiftFileList`,
		`${src}\n`,
	);
	w(`${ENGINE}/.zig-cache/h/0123`, `${join(toolchain, "lib/std.zig")}\n`);
	w("logs/app-build.log", "BUILD COMPLETE (build-only)\n");
	w(`${BUNDLE}/Contents/Info.plist`, "<plist/>\n");
	w(`${BUNDLE}/Contents/MacOS/yen`, "exe");
	w(
		`${DESC}/manifest.json`,
		JSON.stringify({
			commands: {
				compile: {
					args: ["swiftc", "-I", join(root, ENGINE, "include"), src],
					inputs: [src],
					outputs: [obj],
				},
			},
		}),
	);
	const past = new Date(Date.now() - 60_000);
	utimesSync(src, past, past);
	return { root, other, home };
}

/** Append arguments to the synthetic root's compile command. */
function addArgs(root: string, extra: string[]): void {
	const m = join(root, DESC, "manifest.json");
	const data = JSON.parse(readFileSync(m, "utf8"));
	data.commands.compile.args.push(...extra);
	writeFileSync(m, JSON.stringify(data));
}

/** A MessagePack array of short strings, the shape of a dependency-scan file's command line. */
function msgpackStrings(items: string[]): Buffer {
	const parts = [Buffer.from([0x90 + items.length])];
	for (const s of items) {
		const b = Buffer.from(s, "utf8");
		parts.push(Buffer.from([0xd9, b.length]), b);
	}
	return Buffer.concat(parts);
}

function audit(r: { root: string; other: string; home: string }) {
	const { files, links } = walkRoot(r.root);
	const forbidden = [
		{ label: "the other root", path: r.other },
		{ label: "the home folder", path: r.home },
	];
	const allowed = [join(r.home, "toolchain")];
	const description = buildDescriptions(r.root, files)[0] ?? "";
	const scope = {
		read: ["/Applications/Xcode.app", ...allowed],
		userCache: join(dirname(r.root), "user-cache"),
	};
	return [
		...absolutePathFindings(r.root, files, [BUNDLE], forbidden, allowed)
			.findings,
		...symlinkFindings(r.root, links),
		...foreignHeaderFindings(r.root, files, ENGINE),
		...searchPathFindings(r.root, description, files, scope),
		...zigInputFindings(r.root, files, scope.read),
		...staleProductFindings(r.root, description),
	];
}

describe("the build audit on synthetic roots", () => {
	test("a good root passes every check and scans every category", () => {
		const r = goodRoot();
		expect(audit(r)).toEqual([]);
		const { files } = walkRoot(r.root);
		const scanned = absolutePathFindings(
			r.root,
			files,
			[BUNDLE],
			[],
			[],
		).scanned;
		// The synthetic root holds no module map.
		expect(
			Object.keys(scanned).filter(
				(category) => scanned[category as keyof typeof scanned] === 0,
			),
		).toEqual(["module-map"]);
		expect(linkFindings(machos(), PATHS)).toEqual([]);
	});

	test("a path of the other root in a dependency file fails as absolute-path", () => {
		const r = goodRoot();
		const d = `${ENGINE}/macos/build/YEN.build/Objects-normal/arm64/App.d`;
		writeFileSync(
			join(r.root, d),
			`${readFileSync(join(r.root, d), "utf8")} ${join(r.other, "include/yen.h")}\n`,
		);
		const f = audit(r);
		expect(reasonsOf(f)).toEqual(["absolute-path"]);
		expect(f[0]?.detail).toBe("dependency-file holds a path of the other root");
	});

	test("a home path that is not the declared toolchain fails; the toolchain does not", () => {
		const r = goodRoot();
		writeFileSync(
			join(r.root, `${ENGINE}/.zig-cache/h/0456`),
			`${join(r.home, "Library/Developer/Xcode/DerivedData/x")}\n`,
		);
		expect(reasonsOf(audit(r))).toEqual(["absolute-path", "zig-input"]);
		expect(audit(r)[0]?.detail).toBe(
			"zig-manifest holds a path of the home folder",
		);
	});

	test("no line of a build log may hold a path of the home folder", () => {
		const r = goodRoot();
		const program = join(r.home, "Library/Simulator/Other.app/Other");
		const log = join(r.root, "logs/watched.log");
		mkdirSync(dirname(log), { recursive: true });
		for (const line of [
			`cd ${program}`,
			`BUDGET_OTHER 360 ${program}:64.5 bun:61`,
		]) {
			writeFileSync(log, `start\n${line}\nend\n`);
			expect(audit(r).map((f) => f.detail)).toEqual([
				"build-log holds a path of the home folder",
			]);
		}
	});

	test("a symlink into the other root fails as symlink-leaves-root", () => {
		const r = goodRoot();
		symlinkSync(r.other, join(r.root, `${ENGINE}/macos/build/other`));
		expect(reasonsOf(audit(r))).toEqual(["symlink-leaves-root"]);
		symlinkSync("../../../../..", join(r.root, `${ENGINE}/macos/build/up`));
		expect(audit(r).map((f) => f.detail)).toContain(
			"a relative symlink that climbs out of the root",
		);
	});

	test("a header from the other build fails as foreign-header", () => {
		const r = goodRoot();
		writeFileSync(
			join(r.root, `${ENGINE}/macos/build/ReleaseLocal/include/yen.h`),
			"int other_build(void);\n",
		);
		expect(reasonsOf(audit(r))).toEqual(["foreign-header"]);
	});

	test("a search path outside the root and the toolchain fails as search-path", () => {
		const r = goodRoot();
		addArgs(r.root, [`-F${join(r.other, "Frameworks")}`]);
		// The other root's path in the build description fails on its own too.
		expect(reasonsOf(audit(r))).toEqual(["absolute-path", "search-path"]);
	});

	test("each class of path argument outside the root fails as search-path", () => {
		const outside = "/opt/homebrew";
		const cases: [string, string[]][] = [
			["a separate include folder", ["-isystem", `${outside}/include`]],
			["a joined include folder", [`-I${outside}/include`]],
			["a system root", ["-isysroot", outside]],
			["a module file", [`-fmodule-file=Foo=${outside}/Foo.pcm`]],
			["a forced include", ["-include", `${outside}/include/x.h`]],
			[
				"a file-system overlay",
				["-Xcc", "-ivfsoverlay", "-Xcc", `${outside}/o.yaml`],
			],
			["a module cache", [`-fmodules-cache-path=${outside}/cache`]],
			["a positional input", ["-c", `${outside}/x.c`]],
		];
		for (const [label, extra] of cases) {
			const r = goodRoot();
			addArgs(r.root, extra);
			expect({ label, reasons: reasonsOf(audit(r)) }).toEqual({
				label,
				reasons: ["search-path"],
			});
		}
	});

	test("a per-user cache path passes only for the declared cache flags", () => {
		const ok = goodRoot();
		const cache = join(dirname(ok.root), "user-cache");
		addArgs(ok.root, [
			"-Xcc",
			"-ivfsstatcache",
			"-Xcc",
			`${cache}/sdk.sdkstatcache`,
		]);
		addArgs(ok.root, [`-fbuild-session-file=${cache}/session`]);
		expect(audit(ok)).toEqual([]);
		for (const extra of [
			(dir: string) => ["-o", `${dir}/out.o`],
			(dir: string) => [`-fmodules-cache-path=${dir}/ModuleCache`],
		]) {
			const r = goodRoot();
			// This root's own cache folder: only the flag decides the result.
			addArgs(r.root, extra(join(dirname(r.root), "user-cache")));
			expect(reasonsOf(audit(r))).toEqual(["search-path"]);
		}
	});

	test("an output path in a read-only folder fails; an input path there passes", () => {
		const reads = goodRoot();
		addArgs(reads.root, ["-isystem", join(reads.home, "toolchain", "include")]);
		expect(audit(reads)).toEqual([]);
		const writes = goodRoot();
		addArgs(writes.root, ["-o", join(writes.home, "toolchain", "out.o")]);
		expect(reasonsOf(audit(writes))).toEqual(["search-path"]);
	});

	test("a relative search path resolves against the task's working folder or fails", () => {
		const inside = goodRoot();
		addArgs(inside.root, [
			"-working-directory",
			join(inside.root, ENGINE),
			"-Iinclude",
		]);
		expect(audit(inside)).toEqual([]);
		const escapes = goodRoot();
		addArgs(escapes.root, [
			"-working-directory",
			join(escapes.root, ENGINE),
			"-I../../../outside",
		]);
		expect(reasonsOf(audit(escapes))).toEqual(["search-path"]);
		const unresolved = goodRoot();
		addArgs(unresolved.root, ["-Iinclude"]);
		expect(reasonsOf(audit(unresolved))).toEqual(["unresolved-relative-path"]);
	});

	test("the tracked host's module cache flags are outputs that must stay in the root", () => {
		for (const flag of [
			"-clang-scanner-module-cache-path",
			"-sdk-module-cache-path",
		]) {
			const inside = goodRoot();
			addArgs(inside.root, [flag, join(inside.root, "dd", "ModuleCache")]);
			expect(audit(inside)).toEqual([]);
			const outside = goodRoot();
			addArgs(outside.root, [flag, "/opt/cache/ModuleCache"]);
			expect(reasonsOf(audit(outside))).toEqual(["search-path"]);
		}
	});

	test("a flag the audit has not classified that names an absolute path fails", () => {
		const r = goodRoot();
		addArgs(r.root, ["-fprofile-instr-use", join(r.root, "profile.data")]);
		expect(reasonsOf(audit(r))).toEqual(["unclassified-path-flag"]);
	});

	test("command lines in dependency-scan and response files are read too", () => {
		const scan = goodRoot();
		writeFileSync(
			join(
				scan.root,
				`${ENGINE}/macos/build/YEN.build/Objects-normal/arm64/A.o.scan`,
			),
			msgpackStrings(["/usr/bin/clang", "-isystem", "/opt/homebrew/include"]),
		);
		expect(reasonsOf(audit(scan))).toEqual(["search-path"]);
		const resp = goodRoot();
		writeFileSync(
			join(
				resp.root,
				`${ENGINE}/macos/build/YEN.build/Objects-normal/arm64/common-args.resp`,
			),
			"-target arm64-apple-macos -I/opt/homebrew/include\n",
		);
		expect(reasonsOf(audit(resp))).toEqual(["search-path"]);
	});

	test("a Zig manifest input outside the root, the Zig folder and the SDK fails as zig-input", () => {
		const r = goodRoot();
		writeFileSync(
			join(r.root, `${ENGINE}/.zig-cache/h/4567`),
			`\u0001\u0002${join(r.root, ENGINE, "src/main.zig")}\u0000/Applications/Xcode.app/Contents/Developer/SDKs/x.h\u0000/opt/homebrew/include/zlib.h\u0000`,
		);
		const f = audit(r);
		expect(reasonsOf(f)).toEqual(["zig-input"]);
		expect(f[0]?.detail).toContain("/opt/homebrew/include/zlib.h");
	});

	test("an output older than its input fails as stale-product", () => {
		const r = goodRoot();
		const obj = join(
			r.root,
			ENGINE,
			"macos/build/YEN.build/Objects-normal/arm64/App.o",
		);
		const past = new Date(Date.now() - 3_600_000);
		utimesSync(obj, past, past);
		expect(reasonsOf(audit(r))).toEqual(["stale-product"]);
	});

	test("a linked library passes as macOS's own or as a file of the bundle, and no other does", () => {
		const linking = (lib: string) => {
			const all = machos();
			(all[0] as MachoFacts).linked.push(lib);
			return linkFindings(all, PATHS);
		};
		for (const lib of [
			"/usr/lib/libcurl.4.dylib 9.0.0",
			"/System/Library/Frameworks/AppKit.framework/Versions/C/AppKit 1.0.0, weak",
			"@rpath/Sparkle.framework/Versions/B/Sparkle 9.9.9",
		])
			expect([lib, linking(lib)]).toEqual([lib, []]);
		for (const lib of [
			"/opt/homebrew/lib/libpng16.16.dylib 1.0.0",
			"/usr/local/lib/libz.1.dylib 1.0.0",
			"@rpath/libswiftCompatibilitySpan.dylib 1.0.0, weak",
			"@loader_path/libz.1.dylib 1.0.0",
		]) {
			const found = linking(lib);
			expect([lib, reasonsOf(found)]).toEqual([lib, ["undeclared-link"]]);
			expect(found[0]?.where).toBe("Contents/MacOS/yen");
		}
	});

	test("reading Mach-O facts fails when a tool fails or a slice has no UUID", () => {
		const dir = temp("macho");
		writeFileSync(join(dir, "not-macho"), "plain text\n");
		expect(() => machoFacts(dir, "not-macho")).toThrow(/lipo/);
		writeFileSync(join(dir, "m.c"), "int main(void) { return 0; }\n");
		const cc = (out: string, extra: string[]) =>
			Bun.spawnSync(
				[
					"clang",
					"-arch",
					"arm64",
					"-o",
					join(dir, out),
					join(dir, "m.c"),
					...extra,
				],
				{ env: { PATH: "/usr/bin:/bin", NODE_ENV: "test" } },
			).exitCode;
		expect(cc("with-uuid", [])).toBe(0);
		expect(machoFacts(dir, "with-uuid").uuids).toHaveLength(1);
		expect(cc("no-uuid", ["-Wl,-no_uuid"])).toBe(0);
		expect(() => machoFacts(dir, "no-uuid")).toThrow(/no UUID/);
	});

	test("path arguments are read in joined, separate, named and wrapped forms", () => {
		expect(
			pathArgs([
				"clang",
				"-I",
				"/a",
				"-F/b",
				"-Lrel",
				"-isystem",
				"/d",
				"-fmodule-file=M=/e",
				"-Xcc",
				"-ivfsoverlay",
				"-Xcc",
				"/f",
				"-c",
				"/g.c",
				"-target",
				"arm64-apple-macos",
				"-x",
			]),
		).toEqual([
			{ flag: "-I", value: "/a" },
			{ flag: "-F", value: "/b" },
			{ flag: "-L", value: "rel" },
			{ flag: "-isystem", value: "/d" },
			{ flag: "-fmodule-file=", value: "/e" },
			{ flag: "-ivfsoverlay", value: "/f" },
			{ flag: "-c", value: "/g.c" },
		]);
	});

	test("a file after a linked library is an input of its own, not the library's value", () => {
		const line = ["clang", "-lstdc++", "/a.a", "-lto_library", "/b.dylib"];
		expect(pathArgs([...line, "-lx", "-other", "/c"])).toEqual([
			{ flag: "positional", value: "/a.a" },
			{ flag: "-lto_library", value: "/b.dylib" },
			{ flag: "-other", value: "/c" },
		]);
	});

	test("the scanned categories follow the path", () => {
		expect(categoryOf(`${BUNDLE}/Contents/MacOS/yen`, [BUNDLE])).toBe(
			"product",
		);
		expect(categoryOf("x/.zig-cache/h/abc", [])).toBe("zig-manifest");
		expect(categoryOf("x/.yen-zig-global-cache/h/abc", [])).toBe(
			"zig-manifest",
		);
		for (const cache of ["decoder-cache", "decoder-global"])
			expect(categoryOf(`host/${cache}/h/abc`, [])).toBe("zig-manifest");
		expect(categoryOf("host/decoder-global/z/abc", [])).toBeNull();
		expect(
			categoryOf("x/build/XCBuildData/a.xcbuilddata/manifest.json", []),
		).toBe("build-description");
		expect(categoryOf("src/a.swift", [])).toBeNull();
	});
});

describe("the empty scan set of the path checks", () => {
	const manifest = `host/decoder-global/h/${"ab".repeat(16)}`;
	const counts = {
		"lines_task-store.msgpack": 1,
		lines_scan: 1,
		path_args: 1,
		zig_inputs: 1,
	};

	test("names each check that read nothing, with and without the engine", () => {
		for (const engine of [true, false]) {
			expect(emptyPathCheck(counts, [manifest], engine)).toBeUndefined();
			for (const key of ["lines_task-store.msgpack", "lines_scan", "path_args"])
				expect(
					emptyPathCheck({ ...counts, [key]: 0 }, [manifest], engine),
				).toBe(key);
			for (const files of [[], ["host/decoder-global/h/timestamp"]])
				expect(emptyPathCheck(counts, files, engine)).toBe("zig_manifests");
		}
	});

	test("wants an absolute Zig input only of a root that builds the engine", () => {
		const relativeOnly = { ...counts, zig_inputs: 0 };
		expect(emptyPathCheck(relativeOnly, [manifest], true)).toBe("zig_inputs");
		expect(emptyPathCheck(relativeOnly, [manifest], false)).toBeUndefined();
	});
});

// ---------------------------------------------------------------- isolation

describe("isolation attribution", () => {
	test("a file written during the build that holds the root's path is attributed to it", () => {
		const base = temp("iso");
		const cache = join(base, "cache");
		mkdirSync(join(cache, "h"), { recursive: true });
		const since = Date.now() - 1000;
		writeFileSync(join(cache, "h", "other"), "/var/elsewhere/build\n");
		expect(attributeChanges(cache, ["h"], since, ["/r/root-a"])).toEqual({
			files_naming_root: 0,
			written_files: 1,
		});
		writeFileSync(join(cache, "h", "ours"), "dep: /r/root-a/src/x.zig\n");
		expect(attributeChanges(cache, ["h"], since, ["/r/root-a"])).toEqual({
			files_naming_root: 1,
			written_files: 2,
		});
		// A file older than the build is not counted.
		expect(
			attributeChanges(cache, ["h"], Date.now() + 60_000, ["/r/root-a"]),
		).toEqual({
			files_naming_root: 0,
			written_files: 0,
		});
	});
});

describe("host tools", () => {
	/** A fake Homebrew prefix with two tools, and a declaration of one of them. */
	function fakeBrew(): { prefix: string; bin: string; declared: HostTool[] } {
		const prefix = temp("brew");
		const bin = join(prefix, "bin");
		mkdirSync(bin, { recursive: true });
		for (const name of ["declared-tool", "undeclared-tool"])
			writeFileSync(join(bin, name), `#!/bin/sh\necho ${name} "$@"\n`, {
				mode: 0o755,
			});
		const real = join(bin, "declared-tool");
		return {
			prefix,
			bin,
			declared: [
				{
					name: "declared-tool",
					path: real,
					version: "declared-tool",
					sha256: fileDigest(real) ?? "",
				},
			],
		};
	}

	const run = (path: string, name: string) =>
		Bun.spawnSync(["/bin/bash", "-c", `${name} ok`], {
			env: { PATH: path, NODE_ENV: "test" },
		});

	test("only declared tools are reachable from the tools folder; the probe sees an undeclared one when Homebrew is on PATH", () => {
		const brew = fakeBrew();
		const tools = join(temp("tools"), "host-tools");
		writeToolsFolder(tools, brew.declared);
		const names = ["declared-tool", "undeclared-tool"];
		expect(
			reachableFromHomebrew(names, `${tools}:/usr/bin:/bin`, brew.prefix),
		).toEqual([]);
		expect(
			run(`${tools}:/usr/bin:/bin`, "declared-tool").stdout.toString(),
		).toBe("declared-tool ok\n");
		expect(run(`${tools}:/usr/bin:/bin`, "undeclared-tool").exitCode).toBe(127);
		expect(
			reachableFromHomebrew(
				names,
				`${tools}:${brew.bin}:/usr/bin:/bin`,
				brew.prefix,
			),
		).toEqual([join(brew.bin, "undeclared-tool")]);
	});

	test("a declared tool whose file changed or is missing fails before the build", () => {
		const brew = fakeBrew();
		writeFileSync(join(brew.bin, "declared-tool"), "#!/bin/sh\necho changed\n");
		expect(() =>
			writeToolsFolder(join(temp("tools"), "t"), brew.declared),
		).toThrow(/no longer has its declared digest/);
		expect(hostToolFindings(brew.declared, () => null)).toEqual([
			`host tool declared-tool: ${join(brew.bin, "declared-tool")} is missing`,
		]);
	});

	test("the trace folder logs each tool the build runs and still runs it", () => {
		const brew = fakeBrew();
		const dir = join(temp("trace"), "trace");
		const log = join(dir, "..", "tools.log");
		const candidates = traceCandidates(brew.bin, ["/usr/bin/uname"]);
		expect(candidates.map((c) => c.name)).toEqual([
			"declared-tool",
			"undeclared-tool",
			"uname",
		]);
		expect(writeTraceFolder(dir, log, candidates)).toBe(3);
		expect(
			run(`${dir}:/usr/bin:/bin`, "undeclared-tool").stdout.toString(),
		).toBe("undeclared-tool ok\n");
		run(`${dir}:/usr/bin:/bin`, "undeclared-tool");
		run(`${dir}:/usr/bin:/bin`, "uname");
		expect(tracedNames(readFileSync(log, "utf8"))).toEqual({
			uname: 1,
			"undeclared-tool": 2,
		});
	});

	test("a name in both Homebrew and the system list resolves to Homebrew, as it did on PATH", () => {
		const brew = fakeBrew();
		writeFileSync(join(brew.bin, "uname"), "#!/bin/sh\necho brew\n", {
			mode: 0o755,
		});
		const c = traceCandidates(brew.bin, ["/usr/bin/uname"]);
		expect(c.filter((x) => x.name === "uname")).toEqual([
			{ name: "uname", real: realpathSync(join(brew.bin, "uname")) },
		]);
	});

	test("the root PATH names the declared tools folder and no Homebrew folder", () => {
		const layout = layoutOf(join(temp("env"), "root"));
		const path = String(rootEnv(layout, "/zig").PATH).split(":");
		expect(path).toContain(join(layout.root, "host-tools"));
		expect(path.filter((p) => p.startsWith("/opt/homebrew"))).toEqual([]);
	});
});

// ---------------------------------------------------------------- committed records

describe("the committed records", () => {
	// `validate.ts` and tests/190 read every file under `rebuild/` for a home
	// path or a private name; a temporary folder of a build is this record's own.
	test("no build record holds a path of a temporary folder", () => {
		const records = join(REPO_ROOT, "rebuild/build");
		const files = readdirSync(records, {
			recursive: true,
			withFileTypes: true,
		})
			.filter((e) => e.isFile())
			.map((e) => join(e.parentPath, e.name));
		expect(files.length).toBeGreaterThan(2);
		expect(
			files
				.filter((f) =>
					/\/(private\/)?tmp\/|\/var\/folders\//.test(readFileSync(f, "utf8")),
				)
				.map((f) => relative(records, f)),
		).toEqual([]);
	});
});
