// Build and run a minimal C program that links the pinned libghostty-vt
// XCFramework and prints every `ghostty_build_info()` key the release header
// declares, then record its output (`_docs/16-rebuild.md` → Engine surface).
// The program is generated from build_info.h, so a key the release adds is
// queried without an edit here. It runs from an empty environment.
//
// Usage: bun scripts/rebuild/32-vt-build-info.ts --work <scratch dir>

import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { canonicalJson, sha256 } from "../lib/rebuild-data";
import { writeChecked } from "./lib/checked-write";
import { argValue, checkWorkDir, freshDir, mustRun } from "./lib/host";
import {
	BUILD_INFO_FILE,
	fetchRelease,
	type HeaderFact,
	headerFacts,
} from "./lib/vt-release";

const PRINTERS: Record<string, (key: string) => string> = {
	"bool *": (key) =>
		`{ bool v = false; GhosttyResult r = ghostty_build_info(${key}, &v); printf("${key}=%s result=%d\\n", v ? "true" : "false", (int)r); }`,
	"size_t *": (key) =>
		`{ size_t v = 0; GhosttyResult r = ghostty_build_info(${key}, &v); printf("${key}=%zu result=%d\\n", v, (int)r); }`,
	"GhosttyString *": (key) =>
		`{ GhosttyString v = {0}; GhosttyResult r = ghostty_build_info(${key}, &v); printf("${key}=%.*s result=%d\\n", (int)v.len, (const char *)v.ptr, (int)r); }`,
	"GhosttyOptimizeMode *": (key) =>
		`{ GhosttyOptimizeMode v = 0; GhosttyResult r = ghostty_build_info(${key}, &v); printf("${key}=%d result=%d\\n", (int)v, (int)r); }`,
};

export function probeSource(keys: HeaderFact[]): string {
	const body = keys.map((k) => {
		const printer = PRINTERS[k.value_type ?? ""];
		if (!printer) throw new Error(`${k.name}: no printer for ${k.value_type}`);
		return `  ${printer(k.name)}`;
	});
	return [
		"#include <ghostty/vt.h>",
		"#include <stdbool.h>",
		"#include <stdio.h>",
		"int main(void) {",
		'  printf("HEADER_GHOSTTY_VT_VERSION=%s\\n", GHOSTTY_VT_VERSION);',
		'  printf("ghostty_version=%s\\n", ghostty_version());',
		...body,
		"  return 0;",
		"}",
		"",
	].join("\n");
}

export function parseOutput(
	text: string,
): Record<string, { value: string; result: number | null }> {
	const out: Record<string, { value: string; result: number | null }> = {};
	for (const line of text.split("\n").filter((l) => l.length > 0)) {
		const m = line.match(/^([A-Za-z_]+)=(.*?)(?: result=(-?\d+))?$/);
		if (!m) throw new Error(`unexpected probe line: ${line}`);
		out[m[1] as string] = {
			value: m[2] as string,
			result: m[3] === undefined ? null : Number(m[3]),
		};
	}
	return out;
}

/**
 * Compile the probe against one header folder and static library, run it
 * from an empty environment, and return its output.
 */
export function runProbe(
	dir: string,
	headers: string,
	library: string,
	source: string,
): string {
	writeFileSync(join(dir, "main.c"), source);
	const exe = join(dir, "probe");
	mustRun("xcrun", [
		"clang",
		"-std=c11",
		"-Wall",
		"-Werror",
		"-I",
		headers,
		join(dir, "main.c"),
		library,
		"-o",
		exe,
	]);
	return mustRun("/usr/bin/env", ["-i", exe]);
}

/**
 * The header version the probe compiled against must equal the version the
 * linked library reports (`_docs/16-rebuild.md` → Official distribution).
 */
export function versionDifference(
	values: Record<string, { value: string }>,
): string | null {
	const header = values.HEADER_GHOSTTY_VT_VERSION?.value;
	const library = values.ghostty_version?.value;
	if (!header || !library)
		return "the probe printed no header or library version";
	return header === library
		? null
		: `header version ${header} differs from the version the linked library reports, ${library}`;
}

function optimizeNames(facts: HeaderFact[]): string[] {
	return facts
		.filter((f) => f.enum === "GhosttyOptimizeMode")
		.map((f) => f.name);
}

function main(): void {
	const work = checkWorkDir(argValue("--work"));
	const release = fetchRelease(work);
	const facts = headerFacts(
		readFileSync(join(release.headers, "ghostty/vt/build_info.h"), "utf8"),
		"ghostty/vt/build_info.h",
	);
	const keys = facts.filter(
		(f) =>
			f.enum === "GhosttyBuildInfo" && f.name !== "GHOSTTY_BUILD_INFO_INVALID",
	);
	const source = probeSource(keys);
	const dir = freshDir(work, "vt-probe");
	const output = runProbe(dir, release.headers, release.library, source);
	const values = parseOutput(output);
	const versions = versionDifference(values);
	if (versions) throw new Error(versions);
	const failed = Object.entries(values).filter(
		([, v]) => v.result !== null && v.result !== 0,
	);
	if (failed.length > 0) {
		throw new Error(
			`build_info failed for ${failed.map(([k]) => k).join(", ")}`,
		);
	}
	const compiler = mustRun("xcrun", ["clang", "--version"]).split("\n")[0];
	writeChecked(
		BUILD_INFO_FILE,
		canonicalJson({
			arch: mustRun("uname", ["-m"]).trim(),
			command:
				"xcrun clang -std=c11 -Wall -Werror -I <Headers> main.c libghostty-vt.a; env -i ./probe",
			compiled_against: values.HEADER_GHOSTTY_VT_VERSION?.value,
			compiler,
			evidence: "executed",
			optimize_modes: optimizeNames(facts),
			output_sha256: sha256(output),
			program_sha256: sha256(source),
			values,
			xcframework: release.xcframeworkZip,
		}),
	);
	console.log(
		`RAN|vt-build-info|keys=${keys.length} library=${values.ghostty_version?.value} headers=${values.HEADER_GHOSTTY_VT_VERSION?.value}`,
	);
}

if (import.meta.main) main();
