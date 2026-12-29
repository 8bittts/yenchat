import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
	copyFileSync,
	mkdirSync,
	readdirSync,
	readFileSync,
	statSync,
	writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { sha256 } from "../../lib/rebuild-data";
import { REPO_ROOT } from "./host";
import { verifyShaderFramework } from "./shader-library";
import {
	verifyDebugHost,
	verifyVTExports,
	verifyVTOutput,
	vtExportFlags,
} from "./vt-debug";
import { verifyInput } from "./vt-inputs";

function engineSlice(root: string) {
	const manifest = JSON.parse(
		readFileSync(join(REPO_ROOT, "yen-app/engine.json"), "utf8"),
	) as {
		artifact: string;
		files: { path: string; size: number; sha256: string }[];
	};
	const entries = new Map(manifest.files.map((file) => [file.path, file]));
	assert.equal(
		entries.size,
		manifest.files.length,
		"Duplicate YENKit manifest path",
	);
	const slice = "macos-arm64";
	const dir = join(root, "engine");
	mkdirSync(join(dir, slice, "Headers"), { recursive: true });
	for (const name of [
		"Info.plist",
		...["Headers/module.modulemap", "Headers/yen.h", "libyen-internal.a"].map(
			(file) => join(slice, file),
		),
	]) {
		const entry = entries.get(name);
		assert(entry, name);
		const file = join(dir, name);
		copyFileSync(join(REPO_ROOT, manifest.artifact, name), file);
		assert.equal(statSync(file).size, entry.size);
		verifyInput(file, entry.sha256);
	}
	return join(dir, slice);
}

export function coexist(
	root: string,
	xc: string,
	version: string,
	mode: "startup" | "native" = "startup",
) {
	const engine = engineSlice(root);
	const home = join(root, "probe-home");
	mkdirSync(home);
	const options = {
		cwd: root,
		env: {
			NODE_ENV: "test" as const,
			PATH: "/usr/bin:/bin:/usr/sbin:/sbin",
			HOME: home,
			CFFIXED_USER_HOME: home,
			TMPDIR: home,
		},
	};
	const vt = join(xc, "macos-arm64_x86_64");
	const shader = verifyShaderFramework(
		join(root, "yen-vt/YenShader.xcframework"),
	);
	const shaderHeaders = join(dirname(shader), "Headers");
	const library = join(root, "libYenVT.dylib");
	const probe = join(root, "coexist");
	const app = join(root, "yen-vt");
	const src = join(app, "Sources");
	const debug = join(app, "Debug");
	const pty = join(src, "YenVTPTY");
	const headers = join(pty, "include");
	writeFileSync(
		join(headers, "module.modulemap"),
		'module YenVTPTY { header "yen_vt_pty.h" export * }\n',
		{ flag: "wx" },
	);
	const arch = ["-target", "arm64-apple-macosx27.0"];
	execFileSync(
		"/usr/bin/clang",
		[...arch, "-I", headers, "-c", join(pty, "yen_vt_pty.c"), "-o", "pty.o"],
		options,
	);
	const swift = (...args: string[]) =>
		execFileSync("/usr/bin/swiftc", [...arch, ...args], options);
	const modules = join(root, "modules");
	mkdirSync(modules);
	const pane = join(src, "YenVT");
	const files = readdirSync(pane)
		.filter((name) => name.endsWith(".swift"))
		.sort()
		.map((name) => join(pane, name));
	swift(
		"-swift-version",
		"6",
		"-parse-as-library",
		"-emit-library",
		"-emit-module",
		"-emit-module-path",
		join(modules, "YenVT.swiftmodule"),
		"-module-name",
		"YenVT",
		"-I",
		headers,
		"-I",
		join(vt, "Headers"),
		"-I",
		shaderHeaders,
		...files,
		"pty.o",
		join(vt, "libghostty-vt.a"),
		shader,
		"-lc++",
		...vtExportFlags(),
		"-Xlinker",
		"-install_name",
		"-Xlinker",
		library,
		"-o",
		library,
	);
	// The module exposes no C type, but Swift still loads the C modules it was built with.
	const includes = [modules, headers, join(vt, "Headers"), shaderHeaders];
	const link = { includes, library, digest: sha256(readFileSync(library)) };
	const symbols = (flags: string) =>
		execFileSync("/usr/bin/nm", [flags, library], {
			...options,
			encoding: "utf8",
			maxBuffer: 32 * 1024 * 1024,
		});
	verifyVTExports(symbols("-gjU"), symbols("-jU"));
	const frameworks = [
		"AppKit",
		"Metal",
		"CoreText",
		"CoreGraphics",
		"QuartzCore",
		"Foundation",
		"Carbon",
		"IOSurface",
	];
	swift(
		"-swift-version",
		"5",
		...[...includes, join(engine, "Headers")].flatMap((path) => ["-I", path]),
		join(debug, "Host.swift"),
		join(engine, "libyen-internal.a"),
		library,
		"-lc++",
		...frameworks.flatMap((name) => ["-framework", name]),
		"-o",
		probe,
	);
	verifyDebugHost(probe, link);
	const run = (args: string[]) => {
		verifyInput(library, link.digest);
		return execFileSync(probe, args, {
			...options,
			encoding: "utf8",
			timeout: 30000,
		});
	};
	const startup = run([]);
	verifyVTOutput(version, "startup", startup);
	console.log(startup.trimEnd());
	if (mode === "native") {
		const roundtrip = run(["--pane-roundtrip"]);
		verifyVTOutput(version, mode, startup, roundtrip);
		console.log(roundtrip.trimEnd());
	} else assert.equal(mode, "startup");
	verifyInput(library, link.digest);
	return link;
}
