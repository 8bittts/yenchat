import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";

export type DebugLink = { debug: string; library: string };
const marker = ".vt-debug-only";

export function vtRequest(args: string[]) {
	const index = args.indexOf("--vt-release");
	if (index < 0) return;
	const release = args[index + 1];
	assert(
		release &&
			!release.startsWith("-") &&
			index === args.lastIndexOf("--vt-release"),
		"--vt-release requires one release directory",
	);
	for (const [flag, value] of [
		["--config", "Debug"],
		["--action", "build"],
	] as const) {
		const at = args.indexOf(flag);
		assert(
			at >= 0 && at === args.lastIndexOf(flag) && args[at + 1] === value,
			"VT requires explicit --config Debug --action build",
		);
	}
	assert(
		!["--trace-tools", "--admit-rebuilt-engine", "--clean"].some((name) =>
			args.includes(name),
		),
		"VT needs an independent work directory and the declared engine",
	);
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

export function verifyDebugHost(executable: string, link: DebugLink) {
	const read = (tool: string, flag: string) =>
		execFileSync(tool, [flag, executable], {
			encoding: "utf8",
			maxBuffer: 32 * 1024 * 1024,
		});
	const dependencies = read("/usr/bin/otool", "-L")
		.split("\n")
		.slice(1)
		.map((line) => line.trim().split(" (compatibility version ")[0])
		.filter((path) => path && basename(path) === "libYenVT.dylib");
	assert.deepEqual(
		dependencies,
		[link.library],
		"Expected a single verified VT dependency",
	);
	const bindings = read("/usr/bin/nm", "-mu")
		.split("\n")
		.filter((line) => line.includes(" _yen_vt_probe "));
	assert(
		bindings.length === 1 &&
			bindings[0]?.endsWith(" _yen_vt_probe (from libYenVT)"),
		"VT startup must resolve to libYenVT",
	);
	const definitions = read("/usr/bin/nm", "-gjU").split("\n");
	assert(
		definitions.includes("_yen_init"),
		"Debug host does not contain YENKit",
	);
	const imports = read("/usr/bin/nm", "-guj").split("\n");
	assert(
		imports.includes("_yen_vt_probe"),
		"Debug host lacks its VT startup call",
	);
	assert(
		![...imports, ...definitions].some((s) => s.startsWith("_ghostty_")),
		"Unexpected direct VT import",
	);
}
