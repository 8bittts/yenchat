import { describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const repoRoot = join(import.meta.dir, "..");
const normalizer = join(repoRoot, "scripts/lib/normalize-overlay-buildzig.py");
const updateScript = join(repoRoot, "scripts/10-update-ghostty.sh");
const overlayBuildZig = join(repoRoot, "yen-terminal/overlays/build.zig");

const upstream = [
	"pub fn build(b: *std.Build) !void {",
	"        // If we're not a dependency, we rename the static lib.",
	"        const static_lib_name = if (windows)",
	'            "ghostty-vt-static.lib"',
	"        else",
	'            "libghostty-vt.a";',
	'            .source_dir = b.path("include/ghostty"),',
	'            .install_subdir = "ghostty",',
	"        if (config.emit_macos_app) {",
	"            macos_app.install();",
	"        }",
	'        const c_src = wf.add("vt_h_test.c", "#include <ghostty/vt.h>\\n");',
	'        try c_deps.add(b, .@"ghostty-vt-h", mod, &config, .{});',
	'        try c_deps.add(b, .@"ghostty-h", mod, &config, .{});',
	'            _ = wf.addCopyFile(b.path("include/ghostty/vt/version.h"), "version.h");',
	"}",
	"",
].join("\n");

const overlay = [
	"pub fn build(b: *std.Build) !void {",
	"        // If we're not a dependency, we rename the static lib.",
	"        // YEN: match the branded names YENLibVt writes.",
	"        // This overlay is excluded from branding.",
	"        const static_lib_name = if (windows)",
	'            "yen-vt-static.lib"',
	"        else",
	'            "libyen-vt.a";',
	"            // YEN: prepare-engine.sh renames include/ghostty to include/yen.",
	'            .source_dir = b.path("include/yen"),',
	'            .install_subdir = "yen",',
	"        if (config.emit_macos_app) {",
	"            macos_app.install();",
	"        }",
	'        const c_src = wf.add("vt_h_test.c", "#include <yen/vt.h>\\n");',
	"        // YEN: c_deps.zig is branded, so its header keys are yen-h / yen-vt-h.",
	'        try c_deps.add(b, .@"yen-vt-h", mod, &config, .{});',
	'        try c_deps.add(b, .@"yen-h", mod, &config, .{});',
	'            _ = wf.addCopyFile(b.path("include/yen/vt/version.h"), "version.h");',
	"}",
	"",
].join("\n");

function normalize(text: string): string {
	const res = spawnSync("python3", [normalizer, "/dev/stdin"], {
		encoding: "utf8",
		input: text,
	});
	expect(res.status, res.stderr).toBe(0);
	return res.stdout;
}

function blankless(text: string): string {
	return text
		.split("\n")
		.filter((l) => l.trim() !== "")
		.join("\n");
}

describe("[3a/5] build.zig drift normalizer", () => {
	test("reverses every documented YEN customization and nothing else", () => {
		const step = "macos_app.install();";
		for (const lines of [step, `${step}\n// unrelated comment\nextra();`]) {
			const own = normalize(overlay.replace(step, lines));
			expect(blankless(own)).toBe(blankless(upstream.replace(step, lines)));
		}
	});

	test("the real overlay normalizes to an unbranded build.zig", () => {
		const out = normalize(readFileSync(overlayBuildZig, "utf8"));
		expect(out).not.toMatch(/yen/i);
	});

	// tests/692 runs the whole script, but no case there has drift in build.zig.
	test("10-update-ghostty.sh stops on what the normalizer leaves", () => {
		const phase = readFileSync(updateScript, "utf8").split(
			'normalize-overlay-buildzig.py" overlays/build.zig',
		)[1];
		expect(phase).toMatch(
			/ERROR: upstream build\.zig changed outside.*\n(?: {16}.*\n)*? {16}exit 1\n/,
		);
	});
});
