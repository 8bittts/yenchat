import {
	cpSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	statSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

export const REPO = join(import.meta.dir, "../..");
export const PREP = "scripts/lib/engine-prep";
export const DRIVER = "yen-terminal/prepare-engine.sh";
export const MIRROR = "yen-terminal/ghostty";

export interface PlanEntry {
	target: string;
	reason: string;
	edits: Record<string, number>;
}

export function readPlan(): Record<string, PlanEntry> {
	return JSON.parse(readFileSync(join(REPO, PREP, "patch-plan.json"), "utf8"));
}

export function payload(edit: string, side: "old" | "new"): string {
	return readFileSync(
		join(REPO, PREP, "patches", `${edit}.${side}`),
		"utf8",
	).replace(/\n+$/, "");
}

export function put(root: string, rel: string, text: string): void {
	mkdirSync(dirname(join(root, rel)), { recursive: true });
	writeFileSync(join(root, rel), text);
}

/** Upstream's name for a file that the preparation renames. */
const UPSTREAM_NAME: Record<string, string> = {
	"src/cli/yen.zig": "src/cli/ghostty.zig",
};

/** Files the preparation renames, rewrites or checks, as upstream ships them. */
const UPSTREAM: Record<string, string> = {
	"build.zig": "// upstream build\n",
	"build.zig.zon":
		'.{ .name = .ghostty, .url = "https://deps.files.ghostty.org/zlib.tar.gz" }\n',
	"build.zig.zon.json": '{ "name": "ghostty" }\n',
	"dist/cmake/ghostty-vt-config.cmake.in": 'set(V "@GHOSTTY_VT_VERSION@")\n',
	"include/ghostty.h": "#ifndef GHOSTTY_H\n",
	"include/ghostty/vt.h": "// ghostty vt\n",
	"src/build/GhosttyLib.zig": "// GhosttyLib\n",
	"src/build/GhosttyXCFramework.zig": "// GhosttyXCFramework\n",
	"src/build/mdgen/main_ghostty_1.zig": "// ghostty.1\n",
	"src/build_config.zig":
		'pub const bundle_id = "com.mitchellh.ghostty";\nconst repo = "https://github.com/ghostty-org/ghostty";\n',
	"src/config/config-template": "# See https://ghostty.org/docs/config\n",
	"src/main_ghostty.zig": '_ = @import("cli/ghostty.zig");\n',
	"src/renderer/shaders/shadertoy_prefix.glsl": "// GHOSTTY\n",
	"src/terminfo/ghostty.zig": "// ghostty terminfo\n",
	"src/shell-integration/zsh/ghostty-integration": "# ghostty\n",
	"macos/Sources/App/AppDelegate.swift": "class Ghostty {}\n",
	"macos/Ghostty.sdef": "<Ghostty/>\n",
	"images/Ghostty.icon/icon.json": '{ "name": "Ghostty" }\n',
};

/**
 * A checkout with the real driver, plan and Zig overlays, and a small mirror
 * that holds every patch anchor of the plan as often as the plan expects it.
 */
export function engineTree(): string {
	const root = mkdtempSync(join(tmpdir(), "yen-engine-prep-"));
	for (const rel of [
		PREP,
		DRIVER,
		"yen-terminal/overlays/src",
		"yen-terminal/overlays/build.zig",
	])
		cpSync(join(REPO, rel), join(root, rel), { recursive: true });
	const files: Record<string, string> = { ...UPSTREAM };
	for (const { target, edits } of Object.values(readPlan())) {
		const upstream = UPSTREAM_NAME[target] ?? target;
		for (const [edit, places] of Object.entries(edits))
			files[upstream] =
				`${files[upstream] ?? ""}${`${payload(edit, "old")}\n`.repeat(places)}`;
	}
	for (const [rel, text] of Object.entries(files))
		put(root, join(MIRROR, rel), text);
	return root;
}

/** Every file under `dir` with its bytes, keyed by path. */
export function snapshot(dir: string): Record<string, string> {
	const out: Record<string, string> = {};
	for (const rel of readdirSync(dir, { recursive: true }) as string[]) {
		const full = join(dir, rel);
		if (statSync(full).isFile()) out[rel] = readFileSync(full, "latin1");
	}
	return out;
}
