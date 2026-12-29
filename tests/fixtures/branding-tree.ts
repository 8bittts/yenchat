// A checkout that `scripts/04-verify-branding.sh` can run in: the tracked host
// and its shared sources copied from this repository, and a small engine
// mirror written here with the text the gate's engine checks require. There is
// no `macos` or `images` folder in that mirror, because nothing ships from one.

import { spawnSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

const COPIED = [
	"app/docs",
	"scripts/lib",
	"scripts/04-verify-branding.sh",
	"scripts/manual/39-build-app-icns.sh",
	"yen-app",
	"yen-terminal/customizations/icons",
	"yen-terminal/customizations/shell-integration",
	"yen-terminal/customizations/theme-curated-manifest.txt",
	"yen-terminal/customizations/themes",
	"yen-terminal/overlays",
];

const CONFIG = `@"copy-on-select": CopyOnSelect = switch (builtin.os.tag) {
    .macos => .both,
},
@"undo-timeout": Duration = .{ .duration = 5 },
@"macos-applescript": bool = true,
@"window-save-state": WindowSaveState = .always,
if (std.mem.eql(u8, value orelse "", "true")) {
    .macos => .both,
}
// Shift+Enter fix
.{ .key = .{ .physical = .enter }, .mods = .{ .shift = true } },
.{ .text = "\\\\x0d" },
// Toggle quick terminal (YEN default)
.{ .toggle_quick_terminal = {} },
);
`;

const SURFACE = `if (button == .left and action == .release) {
    if (self.config.copy_on_select != .none) {
        self.queueRender();
    }
// Handle link clicking.
.@"context-menu" => {
    // Preserve the current selection state on right-click and
    return false;
},
`;

const CLI = `pub const ActionTier = enum { public };
const support = "YEN_CLI_SUPPORT_ACTIONS";
const internal = "YEN_CLI_INTERNAL_ACTIONS";
pub fn shouldShowInHelp() bool {}
`;

/** Engine files whose text the gate reads; every other declared engine path gets a placeholder. */
const ENGINE_TEXT: Record<string, string> = {
	"ghostty/src/Surface.zig": SURFACE,
	"ghostty/src/build_config.zig": 'const id = "com.yenchat.yen";\n',
	"ghostty/src/cli/help.zig": "if (action.shouldShowInHelp()) {}\n",
	"ghostty/src/cli/yen.zig": CLI,
	"ghostty/src/config/Config.zig": CONFIG,
};

export interface DeclaredPath {
	kind: string;
	path: string;
}

/** The gate's required paths, as its own library declares them, relative to `yen-terminal/`. */
export function declaredPaths(root: string): DeclaredPath[] {
	const r = spawnSync(
		"/bin/bash",
		[
			"-c",
			`source "$1/scripts/lib/ghostty-paths.sh"; printf '%s\\n' "\${GHOSTTY_REQUIRED_PATHS[@]}"`,
			"paths",
			root,
		],
		{ encoding: "utf8" },
	);
	if (r.status !== 0) throw new Error(r.stderr);
	return r.stdout
		.trim()
		.split("\n")
		.map((l) => ({ kind: l.slice(0, 1), path: l.slice(2) }));
}

/** Write the checkout and return its root. */
export function brandingTree(repoRoot: string): string {
	const root = mkdtempSync(join(tmpdir(), "yen-branding-"));
	for (const path of COPIED) {
		mkdirSync(dirname(join(root, path)), { recursive: true });
		cpSync(join(repoRoot, path), join(root, path), {
			recursive: true,
			verbatimSymlinks: true,
		});
	}
	const terminal = join(root, "yen-terminal");
	for (const { kind, path } of declaredPaths(root)) {
		if (!path.startsWith("ghostty/") || /^ghostty\/(macos|images)/.test(path))
			continue;
		const at = join(terminal, path);
		mkdirSync(kind === "d" ? at : dirname(at), { recursive: true });
		if (kind === "f") writeFileSync(at, ENGINE_TEXT[path] ?? "x\n");
	}
	return root;
}

export function runBranding(
	root: string,
	env: Record<string, string> = {},
): { status: number; out: string } {
	const r = spawnSync(
		"/bin/bash",
		[join(root, "scripts/04-verify-branding.sh")],
		{
			encoding: "utf8",
			cwd: root,
			env: { ...process.env, YEN_ALLOW_MISSING_VENDOR_TREE: "", ...env },
		},
	);
	return { status: r.status ?? -1, out: `${r.stdout}${r.stderr}` };
}
