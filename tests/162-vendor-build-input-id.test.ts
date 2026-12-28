import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
	existsSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	rmSync,
	statSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

// Runs the real vendor_source_build() and vendor_binary() offline. A
// shell-function `curl` serves a local tarball, the GitHub lookups are stubbed,
// and the build callback compiles a tiny arm64 program whose bytes embed
// VENDOR_BUILD_INPUT_ID, so a changed input id really changes the output digest.
// YEN requires macOS 27 (Apple silicon only), so every vendored binary must
// come out arm64-only.

const helper = join(import.meta.dir, "..", "scripts/lib/vendor-binary.sh");

let root = "";

beforeAll(() => {
	root = mkdtempSync(join(tmpdir(), "yen-build-input-id-"));
	mkdirSync(join(root, "scripts"), { recursive: true });
	mkdirSync(join(root, "yen-terminal/customizations/vendor/demo"), {
		recursive: true,
	});
	const src = join(root, "src-stage/demo-1.0");
	mkdirSync(src, { recursive: true });
	writeFileSync(
		join(src, "main.c"),
		[
			"#include <stdio.h>",
			"#ifndef INPUT_ID",
			'#define INPUT_ID "none"',
			"#endif",
			'int main(void) { puts("demo 1.0 " INPUT_ID); return 0; }',
			"",
		].join("\n"),
	);
	const tar = spawnSync(
		"tar",
		[
			"-czf",
			join(root, "demo.tar.gz"),
			"-C",
			join(root, "src-stage"),
			"demo-1.0",
		],
		{ encoding: "utf8" },
	);
	expect(tar.status).toBe(0);
}, 30_000);

afterAll(() => {
	if (root) rmSync(root, { recursive: true, force: true });
});

function runVendor(env: Record<string, string>, force = false) {
	const script = [
		// As scripts/48-vendor-zmx.sh runs it.
		"set -euo pipefail",
		`source ${JSON.stringify(helper)}`,
		'vendor_resolve_tag_commit() { [ -z "${OFFLINE:-}" ] || return 1; echo "0123456789abcdef0123456789abcdef01234567"; }',
		'vendor_release_published_date() { echo "2026-01-01"; }',
		// Serve the fixture tarball for the source download; nothing else may reach the network.
		`curl() { [ -z "\${OFFLINE:-}" ] || return 6; local out=""; while [ $# -gt 0 ]; do if [ "$1" = "-o" ]; then out="$2"; shift; fi; shift; done; [ -n "$out" ] || return 22; cp ${JSON.stringify(join(root, "demo.tar.gz"))} "$out"; }`,
		// BUILD_ARCHS lets a test hand back a fat binary, as an upstream build
		// system that defaults to universal output would.
		"build_demo() {",
		'  local src="$1" tmp="$2" arch flags=""',
		'  for arch in ${BUILD_ARCHS:-arm64}; do flags="$flags -arch $arch"; done',
		'  xcrun clang $flags -DINPUT_ID="\\"${VENDOR_BUILD_INPUT_ID:-none}${BUILD_SALT:-}\\"" -o "$tmp/demo-built" "$src/main.c" >&2 || return 1',
		'  echo "$tmp/demo-built"',
		"}",
		`vendor_source_build demo owner/demo demo .demo-baseline demo build_demo ${force} ""`,
	].join("\n");
	const result = spawnSync(
		"/bin/bash",
		["-c", script, join(root, "scripts/fake-vendor.sh")],
		{
			encoding: "utf8",
			env: {
				NODE_ENV: "test",
				PATH: process.env.PATH ?? "/usr/bin:/bin",
				HOME: root,
				VENDOR_LATEST_TAG: "v1.0",
				...env,
			},
		},
	);
	return { status: result.status, out: `${result.stdout}${result.stderr}` };
}

function parseBaseline(path: string): Record<string, string> {
	const text = readFileSync(path, "utf8");
	return Object.fromEntries(
		text
			.split("\n")
			.filter((line) => line.includes("="))
			.map((line) => [
				line.slice(0, line.indexOf("=")),
				line.slice(line.indexOf("=") + 1),
			]),
	);
}

function baseline(): Record<string, string> {
	return parseBaseline(join(root, "yen-terminal/.demo-baseline"));
}

const demoBinary = () =>
	join(root, "yen-terminal/customizations/vendor/demo/demo");

function archs(path: string): string {
	return spawnSync("lipo", ["-archs", path], {
		encoding: "utf8",
	}).stdout.trim();
}

/** Compile the fixture program, which prints this id, for these architectures. */
function compile(buildArchs: string[], out: string, id: string) {
	const result = spawnSync(
		"xcrun",
		[
			"clang",
			...buildArchs.flatMap((arch) => ["-arch", arch]),
			`-DINPUT_ID="${id}"`,
			"-o",
			out,
			join(root, "src-stage/demo-1.0/main.c"),
		],
		{ encoding: "utf8" },
	);
	expect(result.status, result.stderr).toBe(0);
}

function sha256(path: string): string {
	return createHash("sha256").update(readFileSync(path)).digest("hex");
}

function resetDemo() {
	rmSync(join(root, "yen-terminal/.demo-baseline"), { force: true });
	rmSync(join(root, "yen-terminal/customizations/vendor/demo"), {
		recursive: true,
		force: true,
	});
	mkdirSync(join(root, "yen-terminal/customizations/vendor/demo"), {
		recursive: true,
	});
}

describe("vendor_source_build build-input identity", () => {
	test("records the input id, revalidates it, and rebuilds with a new pin when it changes", () => {
		const first = runVendor({ VENDOR_BUILD_INPUT_ID: "engine-aaa" });
		expect(first.status).toBe(0);
		const pinA = baseline();
		expect(pinA.build_input_id).toBe("engine-aaa");
		expect(pinA.output_sha256).toMatch(/^[0-9a-f]{64}$/);

		const same = runVendor({ VENDOR_BUILD_INPUT_ID: "engine-aaa" });
		expect(same.status).toBe(0);
		expect(same.out).toContain(
			"Output digest revalidated against baseline pin",
		);
		expect(same.out).toContain("Already current (v1.0) and arm64-only");

		const changed = runVendor({ VENDOR_BUILD_INPUT_ID: "engine-bbb" });
		expect(changed.status).toBe(0);
		expect(changed.out).toContain(
			"Build inputs changed (engine-aaa -> engine-bbb)",
		);
		expect(changed.out).not.toContain("Integrity verification failed");
		const pinB = baseline();
		expect(pinB.build_input_id).toBe("engine-bbb");
		expect(pinB.output_sha256).not.toBe(pinA.output_sha256);
	});

	test("without an input id a changed output for the same tag still fails closed", () => {
		resetDemo();
		const first = runVendor({});
		expect(first.status).toBe(0);
		expect(baseline().build_input_id).toBeUndefined();

		const drifted = runVendor({ BUILD_SALT: "-drift" }, true);
		expect(drifted.status).not.toBe(0);
		expect(drifted.out).toContain("output digest mismatch vs baseline pin");
		// The refused build did not replace the binary that the pin describes.
		expect(sha256(demoBinary())).toBe(baseline().output_sha256 ?? "");
	});

	test("a release lookup that fails ends the run with its reason", () => {
		resetDemo();
		// The curl stub answers no request without -o, so GitHub is out of reach.
		const offline = runVendor({ VENDOR_LATEST_TAG: "" });
		expect(offline.status).not.toBe(0);
		expect(offline.out).toContain("Could not reach GitHub API");
		expect(offline.out).not.toContain("Latest release:");
	});

	test("installs only the arm64 slice when the build hands back a fat binary", () => {
		resetDemo();
		const built = runVendor({ BUILD_ARCHS: "arm64 x86_64" });
		expect(built.status, built.out).toBe(0);
		expect(archs(demoBinary())).toBe("arm64");
		expect(baseline().architecture).toBe("arm64");
	});
});

describe("the kept source archive of vendor_source_build", () => {
	const cache = () => join(root, "source-cache");
	const kept = () =>
		join(cache(), "demo-0123456789abcdef0123456789abcdef01234567.tar.gz");
	const build = (env: Record<string, string> = {}) =>
		runVendor({ VENDOR_SOURCE_CACHE: cache(), ...env }, true);

	test("serves a later build of the same version without the network", () => {
		resetDemo();
		rmSync(cache(), { recursive: true, force: true });
		expect(build().status).toBe(0);
		const pins = readFileSync(join(root, "yen-terminal/.demo-baseline"));
		expect(sha256(kept())).toBe(baseline().source_tarball_sha256 ?? "");

		const offline = build({ OFFLINE: "1" });
		expect(offline.status, offline.out).toBe(0);
		expect(offline.out).toContain("Using the kept source archive");
		expect(readFileSync(join(root, "yen-terminal/.demo-baseline"))).toEqual(
			pins,
		);

		rmSync(cache(), { recursive: true });
		expect(build({ OFFLINE: "1" }).status).toBe(1);
	});

	test("is not used when its digest is not the pinned one", () => {
		resetDemo();
		expect(build().status).toBe(0);
		writeFileSync(kept(), "another archive");
		expect(build({ OFFLINE: "1" }).status).toBe(1);
		const fetched = build();
		expect(fetched.status, fetched.out).toBe(0);
		expect(fetched.out).toContain("Downloading source...");
		expect(sha256(kept())).toBe(baseline().source_tarball_sha256 ?? "");
	});
});

describe("vendor_binary arm64 install", () => {
	// A release asset holding `tool`, built with the given architectures and
	// served by the `curl` stub.
	function stageAsset(buildArchs: string[], salt = "") {
		const stage = join(root, "asset-stage");
		rmSync(stage, { recursive: true, force: true });
		mkdirSync(join(stage, "tool-1.0"), { recursive: true });
		compile(buildArchs, join(stage, "tool-1.0/tool"), `tool${salt}`);
		const tar = spawnSync(
			"tar",
			["-czf", join(root, "tool-asset.tar.gz"), "-C", stage, "tool-1.0"],
			{ encoding: "utf8" },
		);
		expect(tar.status).toBe(0);
	}

	function runBinaryVendor(force = false) {
		const asset = join(root, "tool-asset.tar.gz");
		const script = [
			`source ${JSON.stringify(helper)}`,
			'vendor_release_published_date() { echo "2026-01-01"; }',
			// GitHub's provider-side digest for the asset, so provenance verifies.
			`vendor_release_asset_sha256() { shasum -a 256 ${JSON.stringify(asset)} | awk '{print $1}'; }`,
			// Serve the asset for the one `-o` download; every other request
			// (checksum file probes) is a 404, and nothing reaches the network.
			`curl() { local out=""; while [ $# -gt 0 ]; do if [ "$1" = "-o" ]; then out="$2"; shift; fi; shift; done; [ -n "$out" ] || return 22; cp ${JSON.stringify(asset)} "$out"; }`,
			`vendor_binary tool owner/tool tool tool .tool-baseline "tool-{VNUM}.tar.gz" ${force}`,
		].join("\n");
		const result = spawnSync(
			"/bin/bash",
			["-c", script, join(root, "scripts/fake-vendor.sh")],
			{
				encoding: "utf8",
				env: {
					NODE_ENV: "test",
					PATH: process.env.PATH ?? "/usr/bin:/bin",
					HOME: root,
					VENDOR_LATEST_TAG: "v1.0",
				},
			},
		);
		return { status: result.status, out: `${result.stdout}${result.stderr}` };
	}

	const toolDir = () => join(root, "yen-terminal/customizations/vendor/tool");
	const toolBaseline = () =>
		parseBaseline(join(root, "yen-terminal/.tool-baseline"));

	test("a universal upstream asset is thinned to arm64", () => {
		stageAsset(["arm64", "x86_64"]);
		const installed = runBinaryVendor();
		expect(installed.status, installed.out).toBe(0);
		expect(installed.out).toContain(
			"GitHub release-asset digest verification passed",
		);
		expect(archs(join(toolDir(), "tool"))).toBe("arm64");
		const pin = toolBaseline();
		expect(pin.architecture).toBe("arm64");
		expect(pin.provenance_verification).toBe("github-release-asset-digests");
		expect(pin.source_asset_arm64).toBe("tool-1.0.tar.gz");
		expect(pin.source_sha256_arm64).toBe(
			sha256(join(root, "tool-asset.tar.gz")),
		);
		expect(pin.output_sha256).toBe(sha256(join(toolDir(), "tool")));
		// The installed binary still runs after its other slice is dropped.
		const run = spawnSync(join(toolDir(), "tool"), { encoding: "utf8" });
		expect(run.status).toBe(0);

		const again = runBinaryVendor();
		expect(again.status, again.out).toBe(0);
		expect(again.out).toContain("Already current (v1.0) and arm64-only");
	});

	test("an asset with no arm64 slice fails before any baseline is written", () => {
		rmSync(toolDir(), { recursive: true, force: true });
		rmSync(join(root, "yen-terminal/.tool-baseline"), { force: true });
		stageAsset(["x86_64"]);
		const refused = runBinaryVendor();
		expect(refused.status).not.toBe(0);
		expect(refused.out).toContain("no arm64 slice in tool");
		expect(existsSync(join(root, "yen-terminal/.tool-baseline"))).toBe(false);
		expect(existsSync(join(toolDir(), ".version"))).toBe(false);
	});

	test("a different binary for the same pinned tag fails closed on reinstall", () => {
		rmSync(toolDir(), { recursive: true, force: true });
		rmSync(join(root, "yen-terminal/.tool-baseline"), { force: true });
		stageAsset(["arm64"]);
		expect(runBinaryVendor().status).toBe(0);

		stageAsset(["arm64"], "-swapped");
		const swapped = runBinaryVendor(true);
		expect(swapped.status).not.toBe(0);
		expect(swapped.out).toContain("output digest mismatch vs baseline pin");
		// The refused binary did not replace the one that the pin describes.
		expect(sha256(join(toolDir(), "tool"))).toBe(
			toolBaseline().output_sha256 ?? "",
		);
	});
});

describe("vendor_install_arm64 replaces the destination", () => {
	// Writing over a signed Mach-O in place leaves the kernel's record of the
	// old signature on that file, and macOS then kills `lipo` reading it
	// (exit 137). The install writes a new file beside the destination and
	// moves it over, so the destination is a new file.
	function install(source: string, dest: string) {
		return spawnSync(
			"/bin/bash",
			[
				"-c",
				`source ${JSON.stringify(helper)}\nvendor_install_arm64 "$1" "$2"`,
				"install",
				source,
				dest,
			],
			{
				encoding: "utf8",
				env: { NODE_ENV: "test", PATH: process.env.PATH ?? "/usr/bin:/bin" },
			},
		);
	}

	for (const buildArchs of [["arm64"], ["arm64", "x86_64"]]) {
		test(`a ${buildArchs.join("+")} source lands as a new arm64 file with mode 755`, () => {
			const dir = join(root, `install-${buildArchs.join("-")}`);
			rmSync(dir, { recursive: true, force: true });
			mkdirSync(dir, { recursive: true });
			const source = join(dir, "built");
			const dest = join(dir, "tool");
			compile(buildArchs, source, "install");
			writeFileSync(dest, "the previous binary", { mode: 0o644 });
			const before = statSync(dest).ino;

			const result = install(source, dest);
			expect(result.status, `${result.stdout}${result.stderr}`).toBe(0);
			expect(statSync(dest).ino).not.toBe(before);
			expect(statSync(dest).mode & 0o777).toBe(0o755);
			expect(archs(dest)).toBe("arm64");
			if (buildArchs.length === 1) expect(sha256(dest)).toBe(sha256(source));
			expect(readdirSync(dir).sort()).toEqual(["built", "tool"]);
		});
	}
});

describe("48-vendor-zmx.sh build step", () => {
	// The hwy dependency compiles its cache path into a string, so a build
	// that honors a caller's ZIG_LOCAL_CACHE_DIR carries that folder's path
	// and no longer reproduces the pinned output.
	const recipe = readFileSync(
		join(import.meta.dir, "..", "scripts/48-vendor-zmx.sh"),
		"utf8",
	);
	const fn = (name: string) => {
		const body = new RegExp(`^${name}\\(\\) \\{[\\s\\S]*?^\\}`, "m").exec(
			recipe,
		)?.[0];
		expect(body, `48-vendor-zmx.sh defines ${name}`).toBeDefined();
		return body as string;
	};

	test("neither Zig cache of a caller reaches zig build", () => {
		const dir = mkdtempSync(join(root, "zmx-env-"));
		const bin = join(dir, "bin");
		mkdirSync(bin);
		// A stand-in zig records its environment and produces the binary.
		writeFileSync(
			join(bin, "zig"),
			[
				"#!/bin/sh",
				`env > ${JSON.stringify(join(dir, "zig-env.txt"))}`,
				`printf '%s\\n' "$@" > ${JSON.stringify(join(dir, "zig-args.txt"))}`,
				'while [ $# -gt 0 ]; do [ "$1" = "--prefix" ] && prefix="$2"; shift; done',
				'mkdir -p "$prefix/bin" && printf x > "$prefix/bin/zmx" && chmod 755 "$prefix/bin/zmx"',
				"",
			].join("\n"),
			{ mode: 0o755 },
		);
		mkdirSync(join(dir, "src"));
		const result = spawnSync(
			"/bin/bash",
			[
				"-c",
				`${fn("build_arch_binary")}\nbuild_arch_binary "$1" aarch64-macos "$2"`,
				"build",
				join(dir, "src"),
				join(dir, "out"),
			],
			{
				encoding: "utf8",
				env: {
					NODE_ENV: "test",
					PATH: `${bin}:/usr/bin:/bin`,
					ZIG_LOCAL_CACHE_DIR: join(dir, "caller-local-cache"),
					ZIG_GLOBAL_CACHE_DIR: join(dir, "caller-global-cache"),
				},
			},
		);
		expect(result.status, result.stderr).toBe(0);
		expect(result.stdout.trim()).toBe(join(dir, "out/bin/zmx"));
		const seen = readFileSync(join(dir, "zig-env.txt"), "utf8").split("\n");
		expect(seen.filter((l) => l.startsWith("ZIG_LOCAL_CACHE_DIR="))).toEqual(
			[],
		);
		expect(seen).toContain(
			`ZIG_GLOBAL_CACHE_DIR=${join(dir, "src/.zig-global-cache")}`,
		);
		// ReleaseSafe ends a session cleanly where the library has undefined
		// behavior, and --system makes Zig fetch nothing.
		const args = readFileSync(join(dir, "zig-args.txt"), "utf8");
		expect(args).toContain("-Doptimize=ReleaseSafe\n");
		expect(args).toContain(`--system\n${join(dir, "src/yen-packages")}\n`);
	});

	/** The status of one string gate over a file, under the recipe's own shell options. */
	const gate = (name: string, file: string) =>
		spawnSync(
			"/bin/bash",
			[
				"-c",
				`set -euo pipefail\nZMX_BUILD_ROOT="/private/tmp/yen-vendor-zmx-build"\n${fn("zmx_strings_count")}\n${fn(name)}\n${name} "$1"`,
				"check",
				file,
			],
			{ encoding: "utf8", env: { NODE_ENV: "test", PATH: "/usr/bin:/bin" } },
		).status;
	const stringsFile = (strings: string[]) => {
		const file = join(mkdtempSync(join(root, "zmx-strings-")), "zmx");
		writeFileSync(file, `\0${strings.join("\0")}\0`);
		return file;
	};

	test("the string gates refuse a temporary, home or build-root folder path and the engine's upstream name", () => {
		// What a correct build holds: the cache path relative to the build root,
		// and the system's own /private/tmp.
		// The released engine names itself in its default version reply.
		const clean = [
			".zig-cache/o/0123abcd/hwy/base.h",
			"/private/tmp",
			"yen",
			"libghostty",
		];
		expect(gate("zmx_build_path_free", stringsFile(clean))).toBe(0);
		expect(gate("zmx_build_name_free", stringsFile(clean))).toBe(0);
		for (const leaked of [
			"/var/folders/ab/cdef/T/yen-s8b.x/zmx-local/o/0123abcd/hwy/base.h",
			"/private/var/folders/ab/cdef/T/work/hwy/base.h",
			"/Users/dev/.cache/zig/o/0123abcd/hwy/base.h",
			"/private/tmp/yen-vendor-zmx-build/.zig-cache/o/0123abcd/hwy/base.h",
		])
			expect(
				gate("zmx_build_path_free", stringsFile([...clean, leaked])),
				leaked,
			).toBe(1);
		for (const name of ["libGhostty.a", "libghostty-vt", "_ghostty_simd"])
			expect(
				gate("zmx_build_name_free", stringsFile([...clean, name])),
				name,
			).toBe(1);
	});

	test("the engine gate accepts the released engine and refuses YEN's prepared one", () => {
		const release = ["zmx", "libghostty", "/private/tmp"];
		expect(gate("zmx_build_is_release", stringsFile(release))).toBe(0);
		for (const other of [
			["zmx", "libyen", "/private/tmp"],
			[...release, "libyen"],
			["zmx", "/private/tmp"],
		])
			expect(gate("zmx_build_is_release", stringsFile(other))).toBe(1);
	});

	test("the string gates judge a large binary, and not one they cannot read", () => {
		// The recipe runs under `set -euo pipefail`. A quiet grep exits at its
		// first match, strings then dies on the closed pipe, and pipefail turns
		// the match into a failed pipeline: a leak read as no leak. A real zmx
		// is megabytes of strings, so the stand-in overfills a pipe and the match is early.
		const filler = Array.from(
			{ length: 30_000 },
			(_, i) => `string number ${i} of the stand-in`,
		);
		for (const [name, leak] of [
			["zmx_build_path_free", "/var/folders/ab/cdef/T/w/x"],
			["zmx_build_name_free", "libGhostty.a"],
		] as const) {
			expect(gate(name, stringsFile([leak, ...filler])), name).toBe(1);
			expect(gate(name, join(root, "absent")), name).not.toBe(0);
		}
	});

	test("the build stops when a string gate finds a leak in the new binary", () => {
		const build = fn("build_zmx");
		for (const gate of [
			"zmx_build_is_release",
			"zmx_build_name_free",
			"zmx_build_path_free",
		])
			expect(build).toMatch(
				new RegExp(`^\\s*${gate} "\\$arm64" \\|\\| \\{ .*return 1; \\}$`, "m"),
			);
	});

	test("the string gates read the symbol table, not only the sections", () => {
		// An unstripped Mach-O keeps its object paths (the debug map) and its
		// symbol names in the string table, which `strings -a <file>` skips.
		// The stand-in holds its leaks only there: the program's own text has
		// no path and no engine name.
		const dir = join(mkdtempSync(join(root, "zmx-symtab-")), "Users/dev");
		mkdirSync(dir, { recursive: true });
		writeFileSync(
			join(dir, "m.c"),
			"int ghostty_probe(void) { return 7; }\nint main(void) { return ghostty_probe(); }\n",
		);
		for (const args of [
			["-g", "-c", join(dir, "m.c"), "-o", join(dir, "m.o")],
			[join(dir, "m.o"), "-o", join(dir, "exe")],
		])
			expect(spawnSync("xcrun", ["clang", ...args]).status).toBe(0);
		// The object path holds a home folder.
		for (const name of ["zmx_build_path_free", "zmx_build_name_free"])
			expect(gate(name, join(dir, "exe")), name).toBe(1);
	});
});

test("the baseline of each bundled tool pins the digest of its binary", () => {
	for (const tool of ["yazi", "zmx"])
		expect(
			readFileSync(
				join(import.meta.dir, `../yen-terminal/.${tool}-baseline`),
				"utf8",
			),
			tool,
		).toMatch(/^output_sha256=[0-9a-f]{64}$/m);
});
