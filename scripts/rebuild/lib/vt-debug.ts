import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { basename, dirname, isAbsolute, join } from "node:path";
import { REPO_ROOT } from "./host";
import { verifyInput } from "./vt-inputs";

export const fontName = "JetBrainsMono-Regular.ttf";
export const paneFont = join(
	REPO_ROOT,
	"yen-terminal/customizations/fonts/tests",
	fontName,
);
export const fontDigest =
	"a0bf60ef0f83c5ed4d7a75d45838548b1f6873372dfac88f71804491898d138f";

export type DebugLink = {
	includes: string[];
	library: string;
	/** Direct panes are the default, and the engine is the developer's choice. */
	isDefault?: boolean;
};
const directOption = "--direct-panes";
const directConfigs = ["Debug", "ReleaseLocal"];
const DIRECT = ["YEN_DIRECT_PANES", "YEN_TYPED_CONFIG"];
const marker = ".vt-debug-only";

function verifyBuild(config = "", action = "", isDefault = false) {
	assert(
		action === "build" &&
			(config === "Debug" || (isDefault && directConfigs.includes(config))),
		"VT requires --action build and --config Debug, or ReleaseLocal with direct panes as the default",
	);
}

export function vtRequest(args: string[]) {
	assert(
		!args.some((arg) => arg.startsWith("--vt-release=")),
		"Use --vt-release <directory>",
	);
	const isDefault = args.includes(directOption);
	if (!args.includes("--vt-release")) {
		assert(!isDefault, `${directOption} requires --vt-release`);
		return;
	}
	const at = args.indexOf(directOption);
	const pairs = isDefault ? args.toSpliced(at, 1) : args;
	const allowed = new Set([
		"--config",
		"--action",
		"--work",
		"--vt-release",
		"--disk-margin-gib",
	]);
	const options = new Map<string, string>();
	for (let i = 0; i < pairs.length; i += 2) {
		const key = pairs[i];
		const value = pairs[i + 1];
		assert(
			key && allowed.has(key) && !options.has(key),
			"Unknown or duplicate VT build option",
		);
		assert(value && !value.startsWith("-"), "Missing VT build option value");
		options.set(key, value);
	}
	verifyBuild(options.get("--config"), options.get("--action"), isDefault);
	const release = options.get("--vt-release");
	assert(release, "--vt-release requires one release directory");
	return release;
}

export function isolateVTWork(work: string, enabled: boolean) {
	const path = join(work, marker);
	if (enabled) {
		mkdirSync(work);
		writeFileSync(path, "Debug VT scratch only\n", { flag: "wx" });
	} else assert(!existsSync(path), "VT work cannot supply a normal build");
}

export function vtConditions(isDefault = false) {
	return ["YEN_VT_DEBUG", ...(isDefault ? DIRECT : [])]
		.map((name) => `-D ${name}`)
		.join(" ");
}

export function vtSettings(config: string, action: string, link?: DebugLink) {
	if (!link) return [];
	verifyBuild(config, action, link.isDefault);
	assert(config === "Debug", "ReleaseLocal requires a static pane library");
	for (const path of [link.library, ...link.includes])
		assert.match(path, /^\/[a-zA-Z0-9_./ -]+$/);
	return [
		"ENABLE_DEBUG_DYLIB=NO",
		`OTHER_SWIFT_FLAGS=$(inherited) ${vtConditions(link.isDefault)} ${link.includes.map((path) => `-I "${path}"`).join(" ")}`,
		`OTHER_LDFLAGS=$(inherited) "${link.library}"`,
	];
}

// Swift mangles a module as its length and name, so this matches YenVT alone.
const moduleSymbol = "_$s5YenVT";
const hostPane = `${moduleSymbol}8HostPaneC`;
type HostEvidence = {
	dependencies: string;
	bindings: string;
	definitions: string;
	imports: string;
};

function lines(text: string) {
	return text
		.split("\n")
		.map((line) => line.trim())
		.filter(Boolean);
}

export function vtExportFlags() {
	return ["-Xlinker", "-exported_symbol", "-Xlinker", `${moduleSymbol}*`];
}

export function verifyVTExports(text: string, definitions: string) {
	const names = lines(text);
	assert(
		names.some((name) => name.startsWith(hostPane)),
		"The VT dylib does not export its host pane",
	);
	assert.deepEqual(
		names.filter((name) => !name.startsWith(moduleSymbol)),
		[],
		"Unexpected VT dylib exports",
	);
	const defined = new Set(lines(definitions));
	assert(
		names.every((name) => defined.has(name)),
		"Incomplete VT library definitions",
	);
	const reference = [
		"CoreGraphicsDrawer",
		"DrawCaches",
		"Bitmap",
		"FrameDrawing",
	].map((type) => `${moduleSymbol}${type.length}${type}`);
	for (const name of defined) {
		assert(
			!reference.some((prefix) => name.startsWith(prefix)),
			"The VT library includes test reference drawing code",
		);
	}
}

export function verifyVTBindings(library: string, evidence: HostEvidence) {
	assert(
		isAbsolute(library) && basename(library) === "libYenVT.dylib",
		"Invalid VT install path",
	);
	const dependencies = lines(evidence.dependencies)
		.slice(1)
		.map((line) => line.split(" (compatibility version ")[0])
		.filter((path) => path && basename(path) === "libYenVT.dylib");
	assert.deepEqual(
		dependencies,
		[library],
		"Expected a single verified VT dependency",
	);

	const definitions = lines(evidence.definitions);
	const imports = lines(evidence.imports);
	assert(
		definitions.includes("_yen_init"),
		"Debug host does not contain YENKit",
	);
	assert(
		![...imports, ...definitions].some((s) => s.startsWith("_ghostty_")),
		"Unexpected direct VT import",
	);
	const vtName = (s: string) => s.startsWith(moduleSymbol);
	assert.deepEqual(definitions.filter(vtName), [], "Host defines VT symbols");
	const wanted = imports.filter(vtName).sort();
	assert(
		wanted.some((name) => name.startsWith(hostPane)),
		"The host does not use the VT host pane",
	);
	const bindings = lines(evidence.bindings)
		.filter(
			(line) =>
				line.endsWith("(from libYenVT)") ||
				line.split(/\s+/).some((word) => vtName(word)),
		)
		.map((line) => line.replace(/\s+/g, " "))
		.sort();
	assert.deepEqual(
		bindings,
		wanted.map((name) => `(undefined) external ${name} (from libYenVT)`),
		"VT imports require strong bindings to libYenVT",
	);
}

export function verifyDebugHost(
	executable: string,
	link: DebugLink & { digest: string },
) {
	verifyInput(link.library, link.digest);
	verifyInput(join(dirname(link.library), fontName), fontDigest);
	const read = (tool: string, flag: string) =>
		execFileSync(tool, [flag, executable], {
			encoding: "utf8",
			maxBuffer: 32 * 1024 * 1024,
		});
	verifyVTBindings(link.library, {
		dependencies: read("/usr/bin/otool", "-L"),
		bindings: read("/usr/bin/nm", "-mu"),
		definitions: read("/usr/bin/nm", "-gjU"),
		imports: read("/usr/bin/nm", "-guj"),
	});
}

export function verifyVTOutput(
	version: string,
	mode: "startup" | "native",
	startup: string,
	roundtrip?: string,
) {
	const engine = /^YENKit ([0-9][0-9A-Za-z.+_-]*), VT /.exec(startup)?.[1];
	assert(engine, "Missing YENKit version");
	const prefix =
		"YENKit " +
		engine +
		", VT " +
		version +
		", 80x24 write and read passed\n" +
		"Startup verified zero children and zero PTY masters\n";
	assert.equal(startup, prefix, "Unexpected VT startup output");
	if (mode === "startup") {
		assert.equal(roundtrip, undefined, "Unexpected PTY run during startup");
		return;
	}
	assert.equal(mode, "native");
	assert.equal(
		roundtrip,
		prefix +
			"Rejected an invalid launch without a child or PTY\n" +
			"PTY input, focus, title, resize, exit and close passed\n" +
			"Live child release and reaping passed\n" +
			"Forced close passed\n" +
			"First grid 1x 41x9, 2x 43x9 passed\n",
		"Incomplete VT pane round trip",
	);
}
