// The zmx engine call sites and how each dependency option would serve them
// (`66-zmx-options.ts`, `_docs/16-rebuild.md` → zmx and linked engines).
//
// A call site is one source line outside test code that names the engine's
// Zig API: `ghostty_vt.<decl>`, or a member of the engine's `Terminal` or its
// stream through the variables zmx holds them in. Test code is every `test`
// block and every top-level function that only test code calls.

export interface SourceFile {
	path: string;
	text: string;
}

export interface Site {
	file: string;
	line: number;
	expr: string;
	need: string;
}

interface Decl {
	name: string | null;
	isTest: boolean;
	start: number;
	end: number;
}

/** A top-level `test` or function that starts on this line, or null. */
function declStart(raw: string, line: number): Decl | null {
	const test = /^test\b/.test(raw);
	const fn = /^(?:pub )?(?:inline )?fn ([A-Za-z_]\w*)/.exec(raw);
	if (!test && !fn) return null;
	return {
		name: fn ? (fn[1] as string) : null,
		isTest: test,
		start: line,
		end: line,
	};
}

/** Net braces on a line, with comments and string literals removed. */
function braceDelta(line: string): number {
	let d = 0;
	for (const c of line) d += c === "{" ? 1 : c === "}" ? -1 : 0;
	return d;
}

/** Top-level declarations by brace depth: each `test`, `fn` and `pub fn` with its line span. */
export function topLevelDecls(text: string): Decl[] {
	const decls: Decl[] = [];
	let depth = 0;
	let open: Decl | null = null;
	text.split("\n").forEach((raw, i) => {
		const line = raw.replace(/\/\/.*$/, "").replace(/"(?:[^"\\]|\\.)*"/g, '""');
		if (depth === 0 && open === null) open = declStart(raw, i + 1);
		depth += braceDelta(line);
		if (open && depth === 0 && line.includes("}")) {
			open.end = i + 1;
			decls.push(open);
			open = null;
		}
	});
	return decls;
}

function isTestCode(path: string, d: Decl, testOnly: Set<string>): boolean {
	return d.isTest || (d.name !== null && testOnly.has(`${path}:${d.name}`));
}

/**
 * The line ranges that are test code: test blocks and functions that test
 * code calls and nothing else does. An uncalled function counts as product code.
 */
export function testRanges(
	files: SourceFile[],
): Map<string, [number, number][]> {
	const decls = new Map(files.map((f) => [f.path, topLevelDecls(f.text)]));
	const testOnly = new Set<string>();
	let grew = true;
	while (grew) {
		grew = false;
		for (const [path, list] of decls)
			for (const d of list.filter(
				(x) => !isTestCode(path, x, testOnly) && x.name,
			)) {
				if (!calledOnlyFromTests(d, path, files, decls, testOnly)) continue;
				testOnly.add(`${path}:${d.name}`);
				grew = true;
			}
	}
	const out = new Map<string, [number, number][]>();
	for (const [path, list] of decls)
		out.set(
			path,
			list
				.filter((d) => isTestCode(path, d, testOnly))
				.map((d) => [d.start, d.end]),
		);
	return out;
}

function calledOnlyFromTests(
	d: Decl,
	path: string,
	files: SourceFile[],
	decls: Map<string, Decl[]>,
	testOnly: Set<string>,
): boolean {
	const re = new RegExp(`\\b${d.name}\\b`);
	let calls = 0;
	let testCalls = 0;
	for (const f of files) {
		const own = decls.get(f.path) ?? [];
		f.text.split("\n").forEach((line, i) => {
			const n = i + 1;
			if (!re.test(line.replace(/\/\/.*$/, ""))) return;
			if (f.path === path && n >= d.start && n <= d.end) return;
			const inTest = own.some(
				(o) => n >= o.start && n <= o.end && isTestCode(f.path, o, testOnly),
			);
			if (inTest) testCalls++;
			else calls++;
		});
	}
	return calls === 0 && testCalls > 0;
}

/**
 * What zmx asks of the engine, and the released C API that would serve it.
 * `c_api` lists the functions and constants the C option would call; an empty
 * list means the C headers offer no equivalent.
 */
export interface Need {
	need: string;
	match: RegExp;
	c_api: string[];
	note: string;
}

export const NEEDS: Need[] = [
	{
		need: "terminal-create",
		match: /^ghostty_vt\.Terminal\.init$/,
		c_api: ["ghostty_terminal_new"],
		note: "rows, cols and scrollback limit are creation options",
	},
	{
		need: "terminal-type",
		match: /^ghostty_vt\.Terminal$/,
		c_api: ["GhosttyTerminal"],
		note: "the opaque handle replaces the Zig struct in each signature",
	},
	{
		need: "terminal-free",
		match: /^term\.deinit$/,
		c_api: ["ghostty_terminal_free"],
		note: "",
	},
	{
		need: "vt-write",
		match:
			/^(?:term\.vtStream|vt_stream\.nextSlice|vt_stream\.deinit|stream\.nextSlice|stream\.deinit)$/,
		c_api: ["ghostty_terminal_vt_write"],
		note: "the C API owns the stream; zmx writes bytes to the terminal",
	},
	{
		need: "resize",
		match: /^(?:term\.resize|ghostty_vt\.Terminal\.Resize)$/,
		c_api: ["ghostty_terminal_resize"],
		note: "",
	},
	{
		need: "resize-without-prompt-redraw",
		match: /^term\.flags\.shell_redraws_prompt$/,
		c_api: [],
		note: "zmx turns the shell-redraws-prompt flag off around a resize; the C API exposes no such flag",
	},
	{
		need: "mode-read",
		match: /^term\.modes\.get$/,
		c_api: ["ghostty_terminal_get", "GHOSTTY_TERMINAL_DATA_MODE"],
		note: "",
	},
	{
		need: "mode-set",
		match: /^term\.modes\.set$/,
		c_api: ["ghostty_terminal_set", "GHOSTTY_TERMINAL_OPT_MODE"],
		note: "",
	},
	{
		need: "cursor-style",
		match: /^term\.screens\.active\.cursor\.cursor_style$/,
		c_api: [
			"ghostty_render_state_update",
			"GHOSTTY_RENDER_STATE_DATA_CURSOR_VISUAL_STYLE",
		],
		note: "read through a render state, which the daemon does not keep today",
	},
	{
		need: "cursor-style-is-default",
		match: /^term\.cursor\.is_default$/,
		c_api: [],
		note: "no header names whether a program has set the cursor shape",
	},
	{
		need: "page-positions",
		match: /^term\.screens\.active\.pages$/,
		c_api: [
			"ghostty_terminal_grid_ref",
			"GHOSTTY_POINT_TAG_SCREEN",
			"GHOSTTY_POINT_TAG_ACTIVE",
			"GHOSTTY_TERMINAL_DATA_SCROLLBACK_ROWS",
		],
		note: "the scrollback range becomes points in screen and active coordinates",
	},
	{
		need: "cursor-read",
		match: /^term\.screens\.active\.cursor$/,
		c_api: [
			"ghostty_terminal_get",
			"GHOSTTY_TERMINAL_DATA_CURSOR_X",
			"GHOSTTY_TERMINAL_DATA_CURSOR_Y",
		],
		note: "",
	},
	{
		need: "pwd-read",
		match: /^term\.getPwd$/,
		c_api: ["ghostty_terminal_get", "GHOSTTY_TERMINAL_DATA_PWD"],
		note: "",
	},
	{
		need: "title-read",
		match: /^term\.getTitle$/,
		c_api: ["ghostty_terminal_get", "GHOSTTY_TERMINAL_DATA_TITLE"],
		note: "",
	},
	{
		need: "color-overrides",
		match:
			/^(?:ghostty_vt\.color\.Dynamic|ghostty_vt\.color\.DynamicRGB|term\.colors)/,
		c_api: [
			"ghostty_terminal_get",
			"GHOSTTY_TERMINAL_DATA_COLOR_FOREGROUND",
			"GHOSTTY_TERMINAL_DATA_COLOR_FOREGROUND_DEFAULT",
		],
		note: "an override is a current color that differs from its default",
	},
	{
		need: "snapshot-format",
		match: /^ghostty_vt\.formatter\.(?:TerminalFormatter\.init|Options)$/,
		c_api: [
			"ghostty_formatter_terminal_new",
			"ghostty_formatter_format_alloc",
			"GHOSTTY_FORMATTER_FORMAT_VT",
			"GHOSTTY_FORMATTER_OPT_UNWRAP",
			"GHOSTTY_FORMATTER_OPT_EXTRAS",
		],
		note: "",
	},
	{
		need: "snapshot-range",
		match: /^ghostty_vt\.Selection\.init$/,
		c_api: ["GHOSTTY_FORMATTER_OPT_SELECTION", "ghostty_terminal_grid_ref"],
		note: "",
	},
	{
		need: "input-parser",
		match: /^ghostty_vt\.Parser(?:\.init|\.Action\.CSI)$/,
		c_api: [],
		note: "zmx runs the engine's escape parser over client input to find private CSI replies; the C API has OSC and SGR parsers but no general escape parser",
	},
];

const SITE_RE =
	/\bghostty_vt(?:\.[A-Za-z_]\w*)+|\b(?:term|vt_stream|stream)(?:\.[A-Za-z_]\w*)+/g;

/** Every engine call site outside test code; a site whose expression no need matches fails. */
export function engineSites(files: SourceFile[]): Site[] {
	const tests = testRanges(files);
	const sites: Site[] = [];
	for (const f of files) {
		const ranges = tests.get(f.path) ?? [];
		f.text.split("\n").forEach((raw, i) => {
			const n = i + 1;
			if (ranges.some(([a, b]) => n >= a && n <= b)) return;
			const line = raw.replace(/\/\/.*$/, "");
			for (const m of line.matchAll(SITE_RE)) {
				const expr = trimExpr(m[0]);
				if (expr === null) continue;
				const need = NEEDS.find((nd) => nd.match.test(expr));
				if (!need)
					throw new Error(`${f.path}:${n}: engine use ${expr} has no need`);
				sites.push({ file: f.path, line: n, expr, need: need.need });
			}
		});
	}
	return sites;
}

/** Drop the struct-literal and stdlib tails a match can carry; null for a non-engine variable. */
function trimExpr(expr: string): string | null {
	if (expr === "ghostty_vt") return null;
	const keep = [
		"term.screens.active.cursor.cursor_style",
		"term.screens.active.cursor",
		"term.screens.active.pages",
		"term.flags.shell_redraws_prompt",
		"term.cursor.is_default",
		"term.modes.get",
		"term.modes.set",
		"term.colors",
	];
	return keep.find((k) => expr === k || expr.startsWith(`${k}.`)) ?? expr;
}

export interface NeedFact {
	need: string;
	sites: number;
	c_api: string[];
	/** True when every name in `c_api` is declared in the release headers; null when `c_api` is empty. */
	in_headers: boolean | null;
	note: string;
}

/** Group sites by need and check each need's C names against the release header text. */
export function needFacts(sites: Site[], headers: string): NeedFact[] {
	return NEEDS.filter((n) => sites.some((s) => s.need === n.need)).map((n) => ({
		need: n.need,
		sites: sites.filter((s) => s.need === n.need).length,
		c_api: n.c_api,
		in_headers:
			n.c_api.length === 0
				? null
				: n.c_api.every((name) => new RegExp(`\\b${name}\\b`).test(headers)),
		note: n.note,
	}));
}

/** Whether a recipe edit still applies under an option, and how that is known. */
export type EditStatus = "applies" | "replaced" | "not-needed" | "rewritten";

/** Visible text of an HTML page, one paragraph per line. */
export function pageText(html: string): string {
	return html
		.replace(/<script[\s\S]*?<\/script>/g, "")
		.replace(/<(?:p|li|h\d|div)\b[^>]*>/g, "\n")
		.replace(/<[^>]+>/g, "")
		.replace(/&#160;/g, " ")
		.replace(/&quot;/g, '"')
		.replace(/&amp;/g, "&")
		.split("\n")
		.map((l) => l.trim())
		.filter(Boolean)
		.join("\n");
}

/** The sentence of `text` that contains `needle`; a missing needle fails. */
export function quote(text: string, needle: string, page: string): string {
	const line = text.split("\n").find((l) => l.includes(needle));
	if (!line) throw new Error(`${page} no longer says "${needle}"`);
	const sentence = line.split(/(?<=\.)\s+/).find((s) => s.includes(needle));
	return (sentence ?? line).trim();
}
