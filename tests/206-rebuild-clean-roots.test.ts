import { afterAll, describe, expect, test } from "bun:test";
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
import {
	canonicalJson,
	canonicalJsonl,
	machinePrivacyContext,
	privacyFindings,
	type Row,
	sha256,
} from "../scripts/lib/rebuild-data";
import {
	ofdRows,
	offlineSummary,
} from "../scripts/rebuild/10-official-artifact";
import {
	DLM_ROWS,
	freshSourceList,
	rowId,
} from "../scripts/rebuild/25-build-audit";
import {
	COMPARE_RECORD,
	CONTROLS_RECORD,
	CRB_ROWS,
	crbRows,
} from "../scripts/rebuild/26-root-compare";
import { OFFLINE_RECORD } from "../scripts/rebuild/27-offline-rebuild";
import { versionDifference } from "../scripts/rebuild/32-vt-build-info";
import {
	absolutePathFindings,
	buildDescriptions,
	categoryOf,
	compiledSwiftSources,
	type DeclaredMacho,
	foreignHeaderFindings,
	linkMapFindings,
	type MachoFacts,
	pathArgs,
	reasonsOf,
	resourceFindings,
	searchPathFindings,
	staleProductFindings,
	staleSourceFindings,
	symlinkFindings,
	walkRoot,
	zigInputFindings,
} from "../scripts/rebuild/lib/build-audit";
import {
	type BundleEntry,
	compareManifests,
	orderFreeJsonDigest,
} from "../scripts/rebuild/lib/build-compare";
import { machoFacts } from "../scripts/rebuild/lib/build-maps";
import { stringArrays } from "../scripts/rebuild/lib/build-msgpack";
import {
	attributeChanges,
	createRoot,
	DECLARED_INPUTS,
	type DeclaredInputs,
	declaredInputsFrom,
	ENV_NAMES,
	fileDigest,
	HOST_TOOLS_TRACE,
	type HostTool,
	hostToolFindings,
	inputFindings,
	layoutOf,
	pinnedVendorDigests,
	type ReferencePins,
	ROOT_MARKER,
	ROOT_SETTINGS,
	reachableFromHomebrew,
	recordableLocations,
	removalRefusals,
	removeRoot,
	rootEnv,
	rootLocationFindings,
	type ToolLocations,
	toolLocationFindings,
	traceCandidates,
	tracedNames,
	writeToolsFolder,
	writeTraceFolder,
	zigGlobalCache,
} from "../scripts/rebuild/lib/build-root";
import { gitShow, REPO_ROOT } from "../scripts/rebuild/lib/host";
import { OFFICIAL_RECORD } from "../scripts/rebuild/lib/official-release";

// Clean-root builds and maps (_docs/16-rebuild.md → Clean-root builds and
// maps): the committed records match what their generators derive, the audit
// fails each synthetic bad root for its stated reason and passes a good one,
// the declared-inputs manifest refuses an undeclared input, and no committed
// file holds a private path or name.

const temps: string[] = [];
afterAll(() => {
	for (const t of temps) rmSync(t, { recursive: true, force: true });
});

function temp(label: string): string {
	const dir = mkdtempSync(join(tmpdir(), `yen-206-${label}-`));
	temps.push(dir);
	return dir;
}

function readJson<T>(path: string): T {
	return JSON.parse(readFileSync(join(REPO_ROOT, path), "utf8")) as T;
}

const ref = readJson<ReferencePins>("rebuild/reference.json");
const manifest = readJson<DeclaredInputs>(DECLARED_INPUTS);

// ---------------------------------------------------------------- manifest

describe("the declared-inputs manifest", () => {
	test("it is what the generator derives from the reference pins", () => {
		const key = readJson<{ app: { info_plist: { SUPublicEDKey: string } } }>(
			"rebuild/captures/reference-artifact.json",
		).app.info_plist.SUPublicEDKey;
		const vendored = manifest.files
			.filter((f) => f.role === "vendored")
			.map((f) => ({
				path: f.name.replace(/^vendor\//, ""),
				sha256: f.sha256,
			}));
		const derived = declaredInputsFrom(
			ref,
			sha256(gitShow(ref.release.record_commit, ref.release.record_path)),
			vendored,
			sha256(key),
			readJson<{ tools: HostTool[] }>(HOST_TOOLS_TRACE).tools,
		);
		expect(canonicalJson(derived)).toBe(
			readFileSync(join(REPO_ROOT, DECLARED_INPUTS), "utf8"),
		);
	});

	test("every pinned vendored binary carries its reference digest", () => {
		for (const [path, digest] of pinnedVendorDigests(ref)) {
			expect(
				manifest.files.find((f) => f.name === `vendor/${path}`)?.sha256,
			).toBe(digest);
		}
	});

	test("a vendored binary with another digest is refused when the manifest is derived", () => {
		const vendored = pinnedVendorDigests(ref).map(([path, digest]) => ({
			path,
			sha256: path === "fd/fd" ? "0".repeat(64) : digest,
		}));
		expect(() =>
			declaredInputsFrom(ref, "a".repeat(64), vendored, "b", []),
		).toThrow("vendored fd/fd does not carry its pinned digest");
	});

	const exact = manifest.files.map((f) => ({ name: f.name, sha256: f.sha256 }));

	test("the exact declared set passes", () => {
		expect(inputFindings(manifest, exact)).toEqual([]);
	});

	test("an undeclared input is refused", () => {
		expect(
			inputFindings(manifest, [
				...exact,
				{ name: "extra.tar.gz", sha256: "c".repeat(64) },
			]),
		).toEqual(["undeclared input extra.tar.gz"]);
	});

	test("a declared input with another digest is refused", () => {
		const changed = exact.map((f) =>
			f.name === "engine.tar.gz" ? { ...f, sha256: "d".repeat(64) } : f,
		);
		expect(inputFindings(manifest, changed)[0]).toStartWith(
			"input engine.tar.gz has digest",
		);
	});

	test("a missing declared input and an empty set are refused", () => {
		expect(
			inputFindings(
				manifest,
				exact.filter((f) => f.name !== "zmx.tar.gz"),
			),
		).toEqual(["declared input zmx.tar.gz was not provided"]);
		expect(inputFindings(manifest, [])).toContain("no input was provided");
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

describe("the bundle comparison", () => {
	const file = (path: string, sha: string, extra = {}): BundleEntry => ({
		path,
		type: "file",
		sha256: sha,
		embeds_root: false,
		...extra,
	});

	test("equal manifests have no difference, and signatures are set aside", () => {
		const a: BundleEntry[] = [
			{ path: "Contents", type: "dir" },
			file("Contents/x", "1"),
			{ path: "Contents/_CodeSignature/CodeResources", type: "signature" },
		];
		const r = compareManifests(a, a);
		expect(r.differing).toEqual([]);
		expect(r.files_compared).toBe(1);
		expect(r.signature_files).toEqual([
			"Contents/_CodeSignature/CodeResources",
		]);
	});

	test("each kind of difference is named with its reason", () => {
		const a: BundleEntry[] = [
			file("Contents/a", "1"),
			file("Contents/b", "1", { embeds_root: true }),
			{ path: "Contents/c", type: "link", target: "x" },
			{
				path: "Contents/I.plist",
				type: "plist",
				sha256: "1",
				plist: { K: 1, L: 2 },
			},
			{ path: "Contents/M", type: "macho", sha256: "1", uuids: "arm64:A" },
			file("Contents/only-a", "1"),
			file("Contents/order.json", "1", { json_order_free_sha256: "J" }),
			file("Contents/value.json", "1", { json_order_free_sha256: "J" }),
		];
		const b: BundleEntry[] = [
			file("Contents/a", "2"),
			file("Contents/b", "2", { embeds_root: true }),
			{ path: "Contents/c", type: "link", target: "y" },
			{
				path: "Contents/I.plist",
				type: "plist",
				sha256: "2",
				plist: { K: 1, L: 3 },
			},
			{ path: "Contents/M", type: "macho", sha256: "2", uuids: "arm64:B" },
			file("Contents/order.json", "2", { json_order_free_sha256: "J" }),
			file("Contents/value.json", "2", { json_order_free_sha256: "K" }),
		];
		expect(
			compareManifests(a, b).differing.map((d) => [d.path, d.why]),
		).toEqual([
			["Contents/a", "content differs"],
			["Contents/b", "embeds its own root's absolute path"],
			["Contents/c", "targets differ"],
			["Contents/I.plist", "keys differ: L"],
			["Contents/M", "different UUIDs: the linked code differs"],
			["Contents/only-a", "only in root a"],
			[
				"Contents/order.json",
				"JSON equal except for the order of array elements",
			],
			["Contents/value.json", "content differs"],
		]);
	});

	test("the order-free JSON digest ignores array order and nothing else", () => {
		expect(orderFreeJsonDigest('{"a":[1,{"b":[2,3]}],"c":1}')).toBe(
			orderFreeJsonDigest('{"c":1,"a":[{"b":[3,2]},1]}'),
		);
		expect(orderFreeJsonDigest('{"a":[1,2]}')).not.toBe(
			orderFreeJsonDigest('{"a":[1,3]}'),
		);
		expect(orderFreeJsonDigest("not json")).toBeUndefined();
	});
});

// ---------------------------------------------------------------- synthetic roots

const ARM = { arch: "arm64", uuid: "11111111-2222-3333-4444-555555555555" };

function declared(): DeclaredMacho[] {
	return [
		{
			path: "Contents/MacOS/yen",
			linked: ["/usr/lib/libSystem.B.dylib 1356.0.0"],
			uuids: [ARM],
			uuid_must_match: false,
		},
		{
			path: "Contents/Frameworks/Sparkle.framework/Versions/B/Sparkle",
			linked: ["@rpath/Sparkle.framework/Versions/B/Sparkle 2.9.6"],
			uuids: [ARM],
			uuid_must_match: true,
		},
	];
}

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
		...staleSourceFindings(compiledSwiftSources(r.root, files), [
			`${ENGINE}/macos/Sources/App.swift`,
		]),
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
		for (const [category, n] of Object.entries(scanned)) {
			if (category === "module-map" || category === "generated-header")
				continue;
			expect({ category, n }).toEqual({ category, n: expect.any(Number) });
			expect(n).toBeGreaterThan(0);
		}
		expect(linkMapFindings(machos(), declared())).toEqual([]);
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

	test("a program of the home folder that ran beside the build is no path of the build; any other line is", () => {
		const r = goodRoot();
		const program = join(r.home, "Library/Simulator/Other.app/Other");
		const judged = (line: string, rel = "logs/watched.log") => {
			mkdirSync(dirname(join(r.root, rel)), { recursive: true });
			writeFileSync(join(r.root, rel), `BUDGET_LOAD 4.1\n${line}\nend\n`);
			const found = audit(r).map((f) => f.detail);
			rmSync(join(r.root, rel));
			return found;
		};
		const home = ["build-log holds a path of the home folder"];
		// The form DISK_WATCHDOG prints: a total, then each busy program with its share.
		expect(judged(`BUDGET_OTHER 360 ${program}:64.5 bun:61`)).toEqual([]);
		expect(judged(`cd ${program}`)).toEqual(home);
		expect(judged(`BUDGET_OTHER 360 ${program}`)).toEqual(home);
		expect(judged(`BUDGET_OTHER ${program}:64.5`)).toEqual(home);
		expect(judged(`x BUDGET_OTHER 360 ${program}:64.5`)).toEqual(home);
		expect(judged(`BUDGET_OTHER 360 a:1 -I${program} b`)).toEqual(home);
		// Only a log has such lines.
		expect(
			judged(
				`BUDGET_OTHER 360 ${program}:64.5`,
				`${ENGINE}/macos/build/YEN.build/x.d`,
			),
		).toEqual(["dependency-file holds a path of the home folder"]);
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
		const m = join(r.root, DESC, "manifest.json");
		const data = JSON.parse(readFileSync(m, "utf8"));
		data.commands.compile.args.push(`-F${join(r.other, "Frameworks")}`);
		writeFileSync(m, JSON.stringify(data));
		const reasons = reasonsOf(audit(r));
		expect(reasons).toContain("search-path");
		// The other root's path in the build description fails on its own too.
		expect(reasons).toEqual(["absolute-path", "search-path"]);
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

	test("a compiled source a fresh build lacks fails as stale-source", () => {
		const r = goodRoot();
		const list = join(
			r.root,
			ENGINE,
			"macos/build/YEN.build/Objects-normal/arm64/YEN.SwiftFileList",
		);
		writeFileSync(
			list,
			`${readFileSync(list, "utf8")}${join(r.root, ENGINE, "macos/Sources/Removed.swift")}\n`,
		);
		const f = audit(r);
		expect(reasonsOf(f)).toEqual(["stale-source"]);
		expect(f[0]?.where).toBe(`${ENGINE}/macos/Sources/Removed.swift`);
	});

	test("a link map change fails for its own reason", () => {
		const extra = machos();
		(extra[0] as MachoFacts).linked.push("/usr/lib/libcurl.4.dylib 9.0.0");
		expect(reasonsOf(linkMapFindings(extra, declared()))).toEqual([
			"undeclared-link",
		]);
		const unknown = [
			...machos(),
			{ ...(machos()[0] as MachoFacts), path: "Contents/MacOS/helper" },
		];
		expect(reasonsOf(linkMapFindings(unknown, declared()))).toEqual([
			"undeclared-macho",
		]);
		const stale = machos();
		(stale[1] as MachoFacts).uuids = [
			{ arch: "arm64", uuid: "99999999-0000-0000-0000-000000000000" },
		];
		expect(reasonsOf(linkMapFindings(stale, declared()))).toEqual([
			"link-map-uuid",
		]);
		// A built (not copied) binary may change its UUID: the main executable differs above.
		expect(linkMapFindings(machos(), declared())).toEqual([]);
	});

	test("a copied binary must carry exactly the declared (arch, UUID) set", () => {
		const X86 = {
			arch: "x86_64",
			uuid: "66666666-7777-8888-9999-000000000000",
		};
		const twoArch = declared();
		(twoArch[1] as DeclaredMacho).uuids = [ARM, X86];
		const missingArch = machos();
		expect(reasonsOf(linkMapFindings(missingArch, twoArch))).toEqual([
			"link-map-uuid",
		]);
		const none = machos();
		(none[1] as MachoFacts).uuids = [];
		expect(reasonsOf(linkMapFindings(none, declared()))).toEqual([
			"link-map-uuid",
		]);
		const extra = machos();
		(extra[1] as MachoFacts).uuids = [ARM, X86];
		expect(reasonsOf(linkMapFindings(extra, declared()))).toEqual([
			"link-map-uuid",
		]);
		const both = machos();
		(both[1] as MachoFacts).uuids = [ARM, X86];
		expect(linkMapFindings(both, twoArch)).toEqual([]);
		const noneDeclared = declared();
		(noneDeclared[1] as DeclaredMacho).uuids = [];
		const noneRead = machos();
		(noneRead[1] as MachoFacts).uuids = [];
		expect(reasonsOf(linkMapFindings(noneRead, noneDeclared))).toEqual([
			"link-map-uuid",
		]);
	});

	test("without --declare-fresh a missing or altered fresh list fails; it never compares a list with itself", () => {
		const dir = temp("fresh");
		const path = join(dir, "compiled-sources.json");
		const compiled = ["a.swift", "b.swift"];
		expect(() => freshSourceList(path, false, compiled)).toThrow(
			/no fresh source list/,
		);
		expect(freshSourceList(path, true, compiled)).toEqual(compiled);
		writeFileSync(
			path,
			JSON.stringify({ sha256: sha256("a.swift"), sources: ["a.swift"] }),
		);
		expect(freshSourceList(path, false, compiled)).toEqual(["a.swift"]);
		expect(
			reasonsOf(
				staleSourceFindings(compiled, freshSourceList(path, false, compiled)),
			),
		).toEqual(["stale-source"]);
		writeFileSync(
			path,
			JSON.stringify({ sha256: sha256("x"), sources: ["a.swift"] }),
		);
		expect(() => freshSourceList(path, false, compiled)).toThrow(/digest/);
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

	test("an undeclared or a missing bundle path fails", () => {
		const declaredPaths = ["Contents", "Contents/Info.plist"];
		expect(
			reasonsOf(
				resourceFindings(
					[...declaredPaths, "Contents/Resources/extra.txt"],
					declaredPaths,
				),
			),
		).toEqual(["undeclared-resource"]);
		expect(reasonsOf(resourceFindings(["Contents"], declaredPaths))).toEqual([
			"missing-resource",
		]);
		expect(resourceFindings(declaredPaths, declaredPaths)).toEqual([]);
	});

	test("a header version that differs from the library's fails", () => {
		const same = {
			HEADER_GHOSTTY_VT_VERSION: { value: "1.0.2" },
			ghostty_version: { value: "1.0.2" },
		};
		expect(versionDifference(same)).toBeNull();
		expect(
			versionDifference({
				...same,
				HEADER_GHOSTTY_VT_VERSION: { value: "1.0.1" },
			}),
		).toBe(
			"header version 1.0.1 differs from the version the linked library reports, 1.0.2",
		);
		expect(versionDifference({})).toBe(
			"the probe printed no header or library version",
		);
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

	test("the scanned categories follow the path", () => {
		expect(categoryOf(`${BUNDLE}/Contents/MacOS/yen`, [BUNDLE])).toBe(
			"product",
		);
		expect(categoryOf("x/.zig-cache/h/abc", [])).toBe("zig-manifest");
		expect(categoryOf("x/.yen-zig-global-cache/h/abc", [])).toBe(
			"zig-manifest",
		);
		expect(
			categoryOf("x/build/XCBuildData/a.xcbuilddata/manifest.json", []),
		).toBe("build-description");
		expect(categoryOf("src/a.swift", [])).toBeNull();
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

describe("tool locations", () => {
	const root = "/private/tmp/w/root-a";
	const cache = "/var/folders/xy/C";
	const good = (): ToolLocations => ({
		settings: {
			...Object.fromEntries(
				ROOT_SETTINGS.map((k) => [k, `${root}/src/macos/build`]),
			),
			HOME: `${root}/home`,
			CACHE_ROOT: `${cache}/com.apple.DeveloperTools/Xcode`,
			SDK_STAT_CACHE_DIR: `${cache}/com.apple.DeveloperTools/Xcode`,
			DEPLOYMENT_LOCATION: "NO",
			SWIFT_ENABLE_EXPLICIT_MODULES: "YES",
		},
		zig: { home: `${root}/home/.cache/zig` },
		swiftpm: {
			cache: `${root.replace("/private", "")}/home/Library/Caches/org.swift.swiftpm`,
		},
		user_cache: cache,
	});

	test("tools that name folders inside the root pass", () => {
		expect(toolLocationFindings(good(), root)).toEqual([]);
		expect(recordableLocations(good(), root).zig_global_cache).toEqual({
			home: "<root home>/.cache/zig",
		});
	});

	test("each tool that answers outside the root fails for its own reason", () => {
		const cases: [(t: ToolLocations) => void, string][] = [
			[
				(t) => {
					t.settings.HOME = "/Users/someone";
				},
				"Xcode HOME is outside the root",
			],
			[
				(t) => {
					const { OBJROOT: _gone, ...rest } = t.settings;
					t.settings = rest;
				},
				"Xcode names no OBJROOT",
			],
			[
				(t) => {
					t.settings.CACHE_ROOT = "/Library/Caches/x";
				},
				"Xcode CACHE_ROOT is outside the per-user cache folder",
			],
			[
				(t) => {
					t.settings.COMPILATION_CACHE_ENABLE_CACHING = "YES";
				},
				"the compilation cache is on, and its store is outside the root",
			],
			[
				(t) => {
					t.settings.SWIFT_ENABLE_EXPLICIT_MODULES = "NO";
				},
				"implicit modules use a module cache outside the root",
			],
			[
				(t) => {
					t.settings.DEPLOYMENT_LOCATION = "YES";
				},
				"DSTROOT is a deployment location outside the root",
			],
			[
				(t) => {
					t.zig.home = "/Users/someone/.cache/zig";
				},
				"zig global cache (home) is outside the root",
			],
			[
				(t) => {
					t.zig = {};
				},
				"zig env was not read",
			],
			[
				(t) => {
					t.swiftpm = { cache: "/Users/someone/Library/Caches" };
				},
				"swiftpm cache links outside the root",
			],
			[
				(t) => {
					t.swiftpm = {};
				},
				"the Swift package manager made no link in the root's home",
			],
		];
		for (const [change, reason] of cases) {
			const t = good();
			change(t);
			expect(toolLocationFindings(t, root)).toEqual([reason]);
		}
	});

	test("zig env's global cache field is read", () => {
		expect(
			zigGlobalCache(
				'.{\n    .global_cache_dir = "/w/root-a/home/.cache/zig",\n}',
			),
		).toBe("/w/root-a/home/.cache/zig");
		expect(zigGlobalCache(".{}")).toBeNull();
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

	test("the committed manifest declares exactly the tools the trace build ran", () => {
		const trace = committed<{
			tools: HostTool[];
			calls: Record<string, number>;
		}>(HOST_TOOLS_TRACE);
		const manifest = committed<{ host_tools: HostTool[] }>(DECLARED_INPUTS);
		expect(manifest.host_tools).toEqual(trace.tools);
		expect(trace.tools.map((t) => t.name).sort()).toEqual(
			Object.keys(trace.calls).sort(),
		);
	});
});

describe("row ids", () => {
	test("a subject with characters ids do not allow still gives a valid, unique id", () => {
		const a = rowId(
			"DLM",
			"macho",
			"Contents/Frameworks/Sparkle.framework/Versions/B/Sparkle",
		);
		const b = rowId(
			"DLM",
			"macho",
			"Contents/Frameworks/Sparkle.framework/Versions/B/Sparkle ",
		);
		expect(a).toMatch(/^DLM-macho\.[A-Za-z0-9.-]+\.[0-9a-f]{10}$/);
		expect(a).not.toBe(b);
	});
});

// ---------------------------------------------------------------- committed records

function committed<T>(path: string): T {
	return readJson<T>(path);
}

describe("the committed records", () => {
	test("each root record names the environment the builder sets and passed isolation", () => {
		for (const name of ["a", "b"]) {
			const r = committed<{
				env_names: string[];
				isolation_failures: string[];
				declared_inputs_sha256: string;
				host_tools: string[];
				tool_locations: {
					xcode_root_settings: Record<string, string>;
					zig_global_cache: Record<string, string>;
				};
				steps: { step: string; marker: string }[];
			}>(`rebuild/build/root-${name}.json`);
			expect(r.env_names).toEqual([...ENV_NAMES]);
			expect(r.isolation_failures).toEqual([]);
			expect(r.tool_locations.xcode_root_settings.HOME).toBe("<root home>");
			for (const v of Object.values(r.tool_locations.zig_global_cache))
				expect(v).toMatch(/^<root( home)?>\//);
			expect(r.declared_inputs_sha256).toBe(sha256(canonicalJson(manifest)));
			expect(r.host_tools).toEqual(manifest.host_tools.map((t) => t.name));
			expect(r.steps.map((s) => s.step)).toEqual([
				"host-tools",
				"source",
				"inputs",
				"mirror",
				"tool-locations",
				"engine-fetch",
				"app-build",
				"zmx-patch",
				"zmx-fetch",
				"zmx-build",
			]);
			for (const s of r.steps) expect(s.marker.length).toBeGreaterThan(0);
		}
	});

	test("the fresh source list matches its digest", () => {
		const f = committed<{ sha256: string; sources: string[] }>(
			"rebuild/build/compiled-sources.json",
		);
		expect(f.sources.length).toBeGreaterThan(0);
		expect(sha256(f.sources.join("\n"))).toBe(f.sha256);
	});

	test("the CRB rows are what the generator derives from the compare and controls records", () => {
		const rows = crbRows(committed(COMPARE_RECORD), committed(CONTROLS_RECORD));
		expect(canonicalJsonl(rows)).toBe(
			readFileSync(join(REPO_ROOT, CRB_ROWS), "utf8"),
		);
		const controls = rows.filter((r) => r.kind === "control");
		expect(controls.length).toBe(6);
		for (const c of controls) expect(c.result).toBe("failed-as-expected");
	});

	test("the DLM Mach-O rows are the link map of audit a", () => {
		const audit = committed<{ link_map: MachoFacts[]; findings: unknown[] }>(
			"rebuild/build/audit-a.json",
		);
		expect(audit.findings).toEqual([]);
		const rows = readFileSync(join(REPO_ROOT, DLM_ROWS), "utf8")
			.trim()
			.split("\n")
			.map((l) => JSON.parse(l) as Row)
			.filter((r) => r.kind === "macho");
		const byPath = (x: { path: string }, y: { path: string }) =>
			x.path.localeCompare(y.path);
		expect(
			rows
				.map((r) => ({ path: String(r.subject), linked: r.linked }))
				.sort(byPath),
		).toEqual(
			audit.link_map
				.map((m) => ({ path: m.path, linked: m.linked }))
				.sort(byPath),
		);
	});

	test("the official record carries the offline rebuild summary with that record's digest", () => {
		const offline = readFileSync(join(REPO_ROOT, OFFLINE_RECORD), "utf8");
		const official = committed<Row>(OFFICIAL_RECORD);
		expect(official.offline_rebuild).toEqual(offlineSummary(offline));
		expect((official.offline_rebuild as Row).sha256).toBe(sha256(offline));
	});

	test("deps.offline-rebuild fails without the summary or when the network was not denied", () => {
		const official = committed<Row>(OFFICIAL_RECORD);
		const { offline_rebuild: _summary, ...without } = official;
		expect(() => ofdRows(without)).toThrow(
			"OFD-deps.offline-rebuild: the record does not show it",
		);
		const open = {
			...official,
			offline_rebuild: {
				...(official.offline_rebuild as Row),
				network_denied: false,
			},
		};
		expect(() => ofdRows(open)).toThrow(
			"OFD-deps.offline-rebuild: the record does not show it",
		);
	});

	test("no committed file of the slice holds a private path or name", () => {
		const ctx = machinePrivacyContext();
		const files = [
			// Recursive, so the candidate root's records under `candidate/` are read too.
			...readdirSync(join(REPO_ROOT, "rebuild/build"), {
				recursive: true,
				withFileTypes: true,
			})
				.filter((e) => e.isFile())
				.map((e) => relative(REPO_ROOT, join(e.parentPath, e.name))),
			CRB_ROWS,
			DLM_ROWS,
		];
		expect(files.length).toBeGreaterThan(2);
		for (const f of files) {
			const text = readFileSync(join(REPO_ROOT, f), "utf8");
			expect({ f, findings: privacyFindings(text, f, ctx) }).toEqual({
				f,
				findings: [],
			});
			expect({
				f,
				tmp: /\/(private\/)?tmp\/|\/var\/folders\//.test(text),
			}).toEqual({ f, tmp: false });
		}
	});
});
