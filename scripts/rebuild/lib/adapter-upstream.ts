// Measure the upstream engine code each host-owned capability would replace
// (`_docs/16-rebuild.md` → Terminal adapter and capability assignment): per
// directory group at the engine pin, the source files, their non-blank lines,
// the Zig files that import the VT core (`src/terminal/`) directly, and those
// that reach it through any chain of `@import`. A group whose files reach the
// VT core cannot be reused on the released library, whose only public form is
// the C API, so reusing it is the extracted host, not direct VT.

import { spawnSync } from "node:child_process";
import { posix } from "node:path";

export interface Group {
	key: string;
	/** Path prefixes (ending in `/`) or exact paths. */
	paths: string[];
	/** What the group is, in one phrase. */
	is: string;
}

export const VT_CORE = "src/terminal/";
/** The root of the released library build: what it compiles ships in libghostty-vt. */
export const LIBVT_ROOT = "src/lib_vt.zig";

export const GROUPS: Group[] = [
	{
		key: "renderer",
		paths: ["src/renderer/", "src/renderer.zig"],
		is: "Metal and OpenGL renderers, shaders, cell and image drawing",
	},
	{
		key: "font",
		paths: ["src/font/"],
		is: "Font discovery, loading, shaping, atlas and metrics",
	},
	{
		key: "termio",
		paths: ["src/termio/", "src/termio.zig"],
		is: "The IO thread, the PTY reader and writer, and the stream handler",
	},
	{
		key: "pty",
		paths: ["src/pty.zig", "src/pty.c", "src/Command.zig"],
		is: "PTY creation and child process spawning",
	},
	{
		key: "os",
		paths: ["src/os/"],
		is: "Operating-system helpers: shell, locale, paths, open, environment",
	},
	{
		key: "config",
		paths: ["src/config/", "src/config.zig"],
		is: "The config file format, parser, defaults, aliases, themes and diagnostics",
	},
	{
		key: "input",
		paths: ["src/input/", "src/input.zig"],
		is: "Key and mouse types, the key encoders, the binding parser and the command list",
	},
	{
		key: "inspector",
		paths: ["src/inspector/"],
		is: "The Dear ImGui terminal inspector",
	},
	{
		key: "cli",
		paths: ["src/cli/", "src/cli.zig"],
		is: "The +action command-line programs",
	},
	{
		key: "apprt-embedded",
		paths: [
			"src/apprt.zig",
			"src/apprt/action.zig",
			"src/apprt/embedded.zig",
			"src/apprt/ipc.zig",
			"src/apprt/runtime.zig",
			"src/apprt/structs.zig",
			"src/apprt/surface.zig",
		],
		is: "The embedder C API, the action list and the apprt glue the macOS app links",
	},
	{
		key: "core",
		paths: ["src/App.zig", "src/Surface.zig", "src/surface_mouse.zig"],
		is: "The engine's app and surface: threads, mailboxes, bindings and actions",
	},
	{ key: "a11y", paths: ["src/a11y/"], is: "Accessibility text extraction" },
	{
		key: "shell-integration",
		paths: ["src/shell-integration/"],
		is: "Shell integration scripts",
	},
	{
		key: "terminal",
		paths: ["src/terminal/"],
		is: "The VT core libghostty-vt releases as a C library",
	},
	{
		key: "macos-app",
		paths: ["macos/Sources/"],
		is: "The upstream macOS app in Swift",
	},
	{
		key: "pkg-macos",
		paths: ["pkg/macos/"],
		is: "Zig bindings for CoreText, CoreGraphics, IOSurface and Foundation",
	},
	{
		key: "pkg-harfbuzz",
		paths: ["pkg/harfbuzz/"],
		is: "Zig bindings for HarfBuzz",
	},
	{
		key: "pkg-dcimgui",
		paths: ["pkg/dcimgui/"],
		is: "The Dear ImGui build the inspector uses",
	},
];

const TEXT_EXT = new Set([
	"zig",
	"c",
	"h",
	"m",
	"cpp",
	"metal",
	"glsl",
	"swift",
	"sh",
	"bash",
	"zsh",
	"fish",
	"elv",
	"nu",
]);

/**
 * Files only a non-macOS build compiles, by path: the OpenGL renderer and its
 * GLSL shaders, the FreeType, HarfBuzz, no-op and web canvas font paths, and
 * the Flatpak, WebAssembly and Windows helpers. Files that mix platforms, such
 * as font discovery, stay counted, so the macOS figure is an upper bound.
 */
export const OTHER_PLATFORM =
	/\/opengl\/|\/OpenGL\.zig$|\/shaders\/glsl\/|\/freetype\.zig$|\/harfbuzz\.zig$|\/noop\.zig$|web_canvas|\/wasm|\/flatpak\.zig$|\/windows\.zig$/;

export interface GroupFacts {
	files: number;
	lines: number;
	lines_by_ext: Record<string, number>;
	zig_files: number;
	/** Files and non-blank lines the released library compiles, per `libvtWithin`. */
	libvt_files: number;
	libvt_lines: number;
	/** Non-blank lines of files that only another platform builds (`OTHER_PLATFORM`). */
	other_platform_lines: number;
	/** Lines a host must own or reuse: `lines` minus `libvt_lines`. */
	host_lines: number;
	imports_vt_core: string[];
	reaches_vt_core: number;
	imported_groups: string[];
	packages: string[];
}

/** A fact read from upstream source at the pin: one line containing the text. */
export interface UpstreamFact {
	key: string;
	path: string;
	contains: string;
	shows: string;
}

export const UPSTREAM_FACTS: UpstreamFact[] = [
	{
		key: "font-backend-macos",
		path: "src/font/backend.zig",
		contains:
			"return if (target.os.tag.isDarwin()) .coretext else .fontconfig_freetype;",
		shows: "macOS builds use the CoreText font backend.",
	},
	{
		key: "font-shaper-coretext",
		path: "src/font/shape.zig",
		contains: ".coretext => coretext.Shaper,",
		shows: "The CoreText backend shapes with CoreText, not HarfBuzz.",
	},
	{
		key: "renderer-metal",
		path: "src/renderer/backend.zig",
		contains: "if (target.os.tag.isDarwin()) return .metal;",
		shows: "macOS builds render with Metal.",
	},
	{
		key: "license-mit",
		path: "LICENSE",
		contains: "MIT License",
		shows: "The engine source is MIT licensed.",
	},
];

export function inGroup(path: string, group: Group): boolean {
	return group.paths.some((p) =>
		p.endsWith("/") ? path.startsWith(p) : path === p,
	);
}

function ext(path: string): string {
	const dot = path.lastIndexOf(".");
	return dot < 0 ? "" : path.slice(dot + 1);
}

/** Read every listed blob at `commit` in one `git cat-file --batch` call. */
export function readBlobs(
	repo: string,
	commit: string,
	paths: string[],
): Map<string, string> {
	const input = `${paths.map((p) => `${commit}:${p}`).join("\n")}\n`;
	const r = spawnSync("git", ["cat-file", "--batch"], {
		cwd: repo,
		input,
		maxBuffer: 1 << 30,
	});
	if (r.status !== 0) throw new Error(`git cat-file exited ${r.status}`);
	const buf = r.stdout as Buffer;
	const out = new Map<string, string>();
	let off = 0;
	for (const path of paths) {
		const nl = buf.indexOf(10, off);
		const header = buf.subarray(off, nl).toString();
		const [, type, size] = header.split(" ");
		if (type !== "blob") throw new Error(`${path}: ${header}`);
		const end = nl + 1 + Number(size);
		out.set(path, buf.subarray(nl + 1, end).toString());
		off = end + 1;
	}
	return out;
}

export function listTree(repo: string, commit: string): string[] {
	const r = spawnSync("git", ["ls-tree", "-r", "--name-only", commit], {
		cwd: repo,
		encoding: "utf8",
		maxBuffer: 1 << 28,
	});
	if (r.status !== 0)
		throw new Error(`git ls-tree exited ${r.status}: ${r.stderr}`);
	return r.stdout.split("\n").filter(Boolean);
}

/** Zig `@import` targets of one file: resolved repo paths or `pkg:<name>`. */
export function zigImports(
	path: string,
	text: string,
	known: Set<string>,
): string[] {
	const out: string[] = [];
	for (const m of text.matchAll(/@import\("([^"]+)"\)/g)) {
		const target = m[1] as string;
		if (!target.endsWith(".zig")) {
			out.push(`pkg:${target}`);
			continue;
		}
		const resolved = posix.normalize(posix.join(posix.dirname(path), target));
		if (known.has(resolved)) out.push(resolved);
	}
	return out;
}

/**
 * The files the released library compiles from one group: the group's files
 * that `src/lib_vt.zig` imports by name, and what those import inside the same
 * group. The walk stays inside the group, because Zig resolves imports lazily
 * and a textual walk across groups would claim nearly the whole tree.
 */
export function libvtWithin(
	members: Set<string>,
	imports: Map<string, string[]>,
): Set<string> {
	const seen = new Set<string>();
	const stack = (imports.get(LIBVT_ROOT) ?? []).filter((t) => members.has(t));
	while (stack.length > 0) {
		const file = stack.pop() as string;
		if (seen.has(file)) continue;
		seen.add(file);
		for (const t of imports.get(file) ?? []) if (members.has(t)) stack.push(t);
	}
	return seen;
}

/** Zig files that reach the VT core through imports, over the whole source tree. */
export function reachVtCore(imports: Map<string, string[]>): Set<string> {
	const reached = new Set<string>();
	let changed = true;
	while (changed) {
		changed = false;
		for (const [file, targets] of imports) {
			if (reached.has(file) || file.startsWith(VT_CORE)) continue;
			if (targets.some((t) => t.startsWith(VT_CORE) || reached.has(t))) {
				reached.add(file);
				changed = true;
			}
		}
	}
	return reached;
}

function groupOf(path: string): string | undefined {
	return GROUPS.find((g) => inGroup(path, g))?.key;
}

export function groupFacts(
	group: Group,
	files: Map<string, string>,
	imports: Map<string, string[]>,
	reached: Set<string>,
): GroupFacts {
	const members = [...files.keys()].filter((p) => inGroup(p, group)).sort();
	const libvt = libvtWithin(new Set(members), imports);
	const byExt: Record<string, number> = {};
	let lines = 0;
	let libvtLines = 0;
	let otherLines = 0;
	for (const p of members) {
		const n = (files.get(p) as string)
			.split("\n")
			.filter((l) => l.trim().length > 0).length;
		byExt[ext(p)] = (byExt[ext(p)] ?? 0) + n;
		lines += n;
		if (libvt.has(p)) libvtLines += n;
		else if (OTHER_PLATFORM.test(p)) otherLines += n;
	}
	const zig = members.filter((p) => p.endsWith(".zig"));
	const targets = zig.flatMap((p) => imports.get(p) ?? []);
	return {
		files: members.length,
		lines,
		lines_by_ext: byExt,
		zig_files: zig.length,
		libvt_files: members.filter((p) => libvt.has(p)).length,
		libvt_lines: libvtLines,
		other_platform_lines: otherLines,
		host_lines: lines - libvtLines,
		imports_vt_core:
			group.key === "terminal"
				? []
				: zig.filter((p) =>
						(imports.get(p) ?? []).some((t) => t.startsWith(VT_CORE)),
					),
		reaches_vt_core:
			group.key === "terminal"
				? zig.length
				: zig.filter((p) => reached.has(p)).length,
		imported_groups: [
			...new Set(
				targets
					.filter((t) => !t.startsWith("pkg:"))
					.map((t) => groupOf(t) ?? t.split("/").slice(0, 2).join("/")),
			),
		]
			.filter((g) => g !== group.key)
			.sort(),
		packages: [
			...new Set(
				targets.filter((t) => t.startsWith("pkg:")).map((t) => t.slice(4)),
			),
		].sort(),
	};
}

/** Measure every group and check every upstream fact at `commit` in `repo`. */
export function measureUpstream(
	repo: string,
	commit: string,
): {
	groups: Record<string, GroupFacts & { is: string; paths: string[] }>;
	facts: Record<
		string,
		{ path: string; line: number; text: string; shows: string }
	>;
} {
	const tree = listTree(repo, commit);
	const wanted = tree.filter(
		(p) =>
			TEXT_EXT.has(ext(p)) &&
			(p.startsWith("src/") || GROUPS.some((g) => inGroup(p, g))),
	);
	const files = readBlobs(repo, commit, wanted);
	const known = new Set(wanted.filter((p) => p.endsWith(".zig")));
	const imports = new Map<string, string[]>();
	for (const p of known)
		imports.set(p, zigImports(p, files.get(p) as string, known));
	const reached = reachVtCore(imports);
	if ((imports.get(LIBVT_ROOT) ?? []).length === 0) {
		throw new Error(`${LIBVT_ROOT} imports nothing at ${commit}`);
	}
	const groups: Record<string, GroupFacts & { is: string; paths: string[] }> =
		{};
	for (const g of GROUPS) {
		const facts = groupFacts(g, files, imports, reached);
		if (facts.files === 0)
			throw new Error(`group ${g.key} matched no file at ${commit}`);
		groups[g.key] = { ...facts, is: g.is, paths: g.paths };
	}
	const factText = readBlobs(
		repo,
		commit,
		UPSTREAM_FACTS.map((f) => f.path),
	);
	const facts: Record<
		string,
		{ path: string; line: number; text: string; shows: string }
	> = {};
	for (const f of UPSTREAM_FACTS) {
		const lines = (factText.get(f.path) as string).split("\n");
		const hits = lines.flatMap((l, i) =>
			l.includes(f.contains) ? [i + 1] : [],
		);
		if (hits.length !== 1)
			throw new Error(
				`${f.path}: "${f.contains}" matches ${hits.length} lines`,
			);
		const line = hits[0] as number;
		facts[f.key] = {
			path: f.path,
			line,
			text: (lines[line - 1] as string).trim(),
			shows: f.shows,
		};
	}
	return { groups, facts };
}
