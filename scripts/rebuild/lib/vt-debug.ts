import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { basename, dirname, isAbsolute, join } from "node:path";
import { verifyInput } from "./vt-inputs";

export const fontName = "JetBrainsMono-Regular.ttf";
export const fontDigest =
	"a0bf60ef0f83c5ed4d7a75d45838548b1f6873372dfac88f71804491898d138f";

export type DebugLink = { debug: string; library: string };
const marker = ".vt-debug-only";

export function vtRequest(args: string[]) {
	assert(
		!args.some((arg) => arg.startsWith("--vt-release=")),
		"Use --vt-release <directory>",
	);
	if (!args.includes("--vt-release")) return;
	const allowed = new Set([
		"--config",
		"--action",
		"--work",
		"--vt-release",
		"--disk-margin-gib",
	]);
	const options = new Map<string, string>();
	for (let i = 0; i < args.length; i += 2) {
		const key = args[i];
		const value = args[i + 1];
		assert(
			key && allowed.has(key) && !options.has(key),
			"Unknown or duplicate VT build option",
		);
		assert(value && !value.startsWith("-"), "Missing VT build option value");
		options.set(key, value);
	}
	assert(
		options.get("--config") === "Debug" && options.get("--action") === "build",
		"VT requires explicit --config Debug --action build",
	);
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

export function vtSettings(config: string, action: string, link?: DebugLink) {
	if (!link) return [];
	assert(
		config === "Debug" && action === "build",
		"VT requires a Debug app build",
	);
	for (const path of [link.library, link.debug])
		assert.match(path, /^\/[a-zA-Z0-9_./ -]+$/);
	return [
		"ENABLE_DEBUG_DYLIB=NO",
		`OTHER_SWIFT_FLAGS=$(inherited) -D YEN_VT_DEBUG -I "${link.debug}"`,
		`OTHER_LDFLAGS=$(inherited) "${link.library}"`,
	];
}

const probe = "_yen_vt_probe";
const exportsV2 = ["_yen_vt_make_pane_v2", probe];
type Caller = "app" | "coexist";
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
	return exportsV2.flatMap((name) => [
		"-Xlinker",
		"-exported_symbol",
		"-Xlinker",
		name,
	]);
}

export function verifyVTExports(text: string, definitions: string) {
	assert.deepEqual(
		lines(text).sort(),
		exportsV2,
		"Unexpected VT dylib exports",
	);
	const strong = lines(definitions).map((line) => {
		const match = /^[\da-fA-F]+\s+\(__TEXT,__text\)\s+external\s+(\S+)$/.exec(
			line,
		);
		assert(match, "Expected a strong VT text export");
		return match[1];
	});
	assert.deepEqual(strong.sort(), exportsV2, "Unexpected VT definitions");
}

export function verifyVTBindings(
	library: string,
	caller: Caller | "probe",
	evidence: HostEvidence,
) {
	assert(
		caller === "app" || caller === "coexist" || caller === "probe",
		"Unknown VT caller",
	);
	const expected = caller === "probe" ? [probe] : exportsV2;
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
	const vtName = (s: string) => s.startsWith("_yen_vt_");
	assert.deepEqual(definitions.filter(vtName), [], "Host defines VT symbols");
	assert.deepEqual(
		imports.filter(vtName).sort(),
		expected,
		"Unexpected VT imports",
	);
	const bindings = lines(evidence.bindings)
		.filter(
			(line) =>
				/(?:^|\s)_(?:yen_vt|ghostty)_/.test(line) ||
				line.endsWith("(from libYenVT)"),
		)
		.map((line) => line.replace(/\s+/g, " "))
		.sort();
	assert.deepEqual(
		bindings,
		expected.map((name) => `(undefined) external ${name} (from libYenVT)`),
		"VT imports require strong bindings to libYenVT",
	);
}

export function verifyDebugHost(
	executable: string,
	link: DebugLink & { digest: string },
	caller: Caller = "app",
) {
	assert(caller === "app" || caller === "coexist", "Unknown VT host");
	verifyInput(link.library, link.digest);
	verifyInput(join(dirname(link.library), fontName), fontDigest);
	const read = (tool: string, flag: string) =>
		execFileSync(tool, [flag, executable], {
			encoding: "utf8",
			maxBuffer: 32 * 1024 * 1024,
		});
	verifyVTBindings(link.library, caller, {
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
			"Rejected 7 invalid requests without a child or PTY\n" +
			"PTY input, PONG 27 91, exit 23, close and ownership passed\n" +
			"Live child release and reaping passed\n" +
			"Natural, late, implicit and forced close callbacks passed\n" +
			"Physical startup 1x 41x9, 2x 43x9, layout flags and teardown passed\n" +
			"Hosted focus transitions and teardown passed\n",
		"Incomplete VT pane round trip",
	);
}
