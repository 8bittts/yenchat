import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { spawnSync } from "node:child_process";
import {
	mkdirSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

// The file browser's config and its preview plugins (_docs/14-file-browser.md).
// The keys, openers and previewers below are what a user of the browser sees;
// tests/438 checks that every name and program in the config exists. Each
// plugin runs here under `lua` with stand-ins for Yazi's API. A stand-in cannot
// show a changed Yazi API, so a vendor update also needs a look at the browser.

setDefaultTimeout(30_000);

const CONFIG = join(
	import.meta.dir,
	"../yen-terminal/customizations/yazi-config",
);
const plugin = (name: string) =>
	JSON.stringify(join(CONFIG, `plugins/${name}.yazi/main.lua`));

type Rule = Record<string, unknown>;
const parse = (file: string) =>
	Bun.TOML.parse(readFileSync(join(CONFIG, file), "utf8")) as Record<
		string,
		Record<string, Rule[]>
	>;

describe("the file browser's config", () => {
	const yazi = parse("yazi.toml");
	const previewers = yazi.plugin?.prepend_previewers ?? [];
	/** The plugin of the first previewer rule with this url or mime text; Yazi runs the first match. */
	const at = (key: "mime" | "url", text: string) =>
		previewers.findIndex((r) => String(r[key] ?? "").includes(text));

	test("the YEN keys run what the manual says", () => {
		const keys = parse("keymap.toml").mgr?.prepend_keymap ?? [];
		const table = keys.map((k) => [
			[k.on].flat().join(" "),
			[k.run].flat().join("; "),
		]);
		expect(Object.fromEntries(table)).toEqual({
			"<Space>": "shell --orphan -- yen-quicklook %h >/dev/null 2>&1",
			"<Tab>": "toggle; arrow 1",
			"?": "help",
			"~": "cd ~",
			e: "shell --block -- yen-yazi-edit %h",
			"g o": "shell --orphan -- open -- %h",
			"g r": "shell --orphan -- open -R -- %h",
			s: "plugin search-guard fd",
			S: "plugin search-guard rg",
		});
	});

	test("Enter shows a text file in the pager, and a bulk rename opens in the editor", () => {
		expect(yazi.opener?.view?.map((r) => [r.run, r.block])).toEqual([
			["less -R -+F -- %s", true],
		]);
		expect(yazi.opener?.edit?.map((r) => [r.run, r.block])).toEqual([
			["yen-yazi-edit %s", true],
		]);
		const rules = yazi.open?.prepend_rules ?? [];
		const use = (key: string, value: string) =>
			rules.find((r) => r[key] === value)?.use;
		expect(use("url", "bulk-create.txt")).toBe("edit");
		expect(use("url", "bulk-rename.txt")).toBe("edit");
		expect(use("mime", "text/*")).toEqual(["view", "edit", "reveal"]);
		expect(use("url", "*.ndjson")).toEqual(["view", "edit", "reveal"]);
	});

	test("each kind of file reaches YEN's own previewer", () => {
		const run = (key: "mime" | "url", text: string) =>
			previewers[at(key, text)]?.run;
		expect({
			archive: run("mime", "zip"),
			json: run("mime", "json"),
			ndjson: run("url", "*.ndjson"),
			pdf: run("mime", "application/pdf"),
			svg: run("mime", "image/svg+xml"),
			text: run("mime", "text/*"),
			video: run("mime", "video/*"),
		}).toEqual({
			archive: "archive-native",
			json: "code-guard",
			ndjson: "code-guard",
			pdf: "pdf-native",
			svg: "svg-native",
			text: "code-guard",
			video: "video-native",
		});
	});

	test("a .svgz file is a picture, not a gzip archive", () => {
		const svgz = at("url", "*.svgz");
		expect(previewers[svgz]?.run).toBe("svg-native");
		expect(at("mime", "gzip")).toBeGreaterThan(svgz);
	});

	// Yazi ignores a section or a rule key it does not know, so a color goes missing without an error.
	test("the theme uses only the names this Yazi reads", () => {
		const theme = parse("theme.toml");
		expect(Object.keys(theme).sort()).toEqual([
			"cmp",
			"confirm",
			"filetype",
			"flavor",
			"help",
			"icon",
			"indicator",
			"input",
			"mgr",
			"notify",
			"pick",
			"spot",
			"status",
			"tabs",
			"tasks",
			"which",
		]);
		expect(Object.keys(theme.tabs ?? {})).toEqual(["active", "inactive"]);
		expect(Object.keys(theme.mgr ?? {}).sort()).toEqual([
			"border_style",
			"border_symbol",
			"count_copied",
			"count_cut",
			"count_selected",
			"cwd",
			"find_keyword",
			"find_position",
			"marker_copied",
			"marker_cut",
			"marker_selected",
		]);
		expect(Object.keys(theme.help ?? {})).toEqual([
			"chord",
			"action",
			"hovered",
		]);
		expect(Object.keys(theme.icon ?? {})).toEqual([
			"prepend_globs",
			"append_globs",
		]);
		const rules = theme.filetype?.rules ?? [];
		expect(rules.length).toBeGreaterThan(0);
		expect(rules.filter((r) => !("url" in r) && !("mime" in r))).toEqual([]);
	});

	// A broken link is a link too, and Yazi takes the first rule that matches.
	test("a broken link has its own color, not the color of a link", () => {
		const rules = parse("theme.toml").filetype?.rules ?? [];
		const at = (is: string) => rules.findIndex((r) => r.is === is);
		expect(at("orphan")).toBeGreaterThanOrEqual(0);
		expect(at("orphan")).toBeLessThan(at("link"));
	});

	// Yazi cuts `x-` and `vnd.` from the type that `file` prints
	// (`match_mimetype` in its `mime.local` plugin), so a rule that keeps one
	// matches no file.
	test("every mime rule names a type as Yazi writes it", () => {
		const mimes = ["yazi.toml", "theme.toml"].flatMap((file) =>
			Object.values(parse(file))
				.flatMap((section) => Object.values(section))
				.flat()
				.map((rule) => rule?.mime)
				.filter((mime): mime is string => typeof mime === "string"),
		);
		expect(mimes.length).toBeGreaterThan(20);
		expect(mimes.filter((m) => /[/{,](?:x-|vnd\.)/.test(m))).toEqual([]);
	});

	test("the mouse reports no motion", () => {
		expect(yazi.mgr?.mouse_events as unknown).toEqual([
			"click",
			"scroll",
			"touch",
		]);
	});
});

describe("Space on a file with no media extension", () => {
	/** The program yen-quicklook starts for a file of this macOS type. */
	function shownBy(type: string): string {
		const dir = mkdtempSync(join(tmpdir(), "yen-quicklook-test-"));
		try {
			const bin = join(dir, "bin");
			mkdirSync(bin);
			const stub = (name: string, body: string) =>
				writeFileSync(join(bin, name), `#!/bin/bash\n${body}\n`, {
					mode: 0o755,
				});
			stub("mdls", `echo '${type}'`);
			for (const name of ["open", "qlmanage"])
				stub(name, `echo "${name} $*" >> '${dir}/calls'`);
			const file = join(dir, "clip");
			writeFileSync(file, "x");
			const r = spawnSync(join(CONFIG, "../bin/yen-quicklook"), [file], {
				encoding: "utf8",
				env: {
					HOME: dir,
					NODE_ENV: "test",
					PATH: `${bin}:/usr/bin:/bin`,
					TMPDIR: dir,
				},
				timeout: 20_000,
			});
			expect([r.status, r.stderr]).toEqual([0, ""]);
			return readFileSync(join(dir, "calls"), "utf8").replace(file, "FILE");
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	}

	// qlmanage can crash on audio and video.
	for (const type of ["public.movie", "public.video", "public.audio"])
		test(`opens a ${type} in its player`, () => {
			expect(shownBy(type)).toBe("open -- FILE\n");
		});

	test("shows any other file in Quick Look", () => {
		expect(shownBy("public.data")).toBe("qlmanage -p -- FILE\n");
	});
});

/** What `script` prints; the script must succeed and say nothing on standard error. */
function lua(script: string): string {
	const r = spawnSync("lua", ["-"], {
		encoding: "utf8",
		input: script,
		timeout: 20_000,
	});
	expect(r.error).toBeUndefined();
	expect([r.status, r.stderr]).toEqual([0, ""]);
	return r.stdout;
}

/**
 * Yazi's API as the plugins use it. `stats` holds a stat per path and `answer`
 * what a program prints or fails with; `say` prints what the plugin did.
 * Yazi 26.9's `fs.cha` takes a Url and raises on a string or a Path: a
 * permissive stand-in once hid three plugins that passed the wrong type, and
 * every PDF, video and archive preview showed a Lua error.
 */
const API = `
local function say(...) print(table.concat({ ... }, " ")) end
local YaziUrl = {}
YaziUrl.__index = YaziUrl
YaziUrl.__tostring = function(self) return self.raw end
Url = function(raw) return setmetatable({ raw = tostring(raw) }, YaziUrl) end
stats = {}
fs = { cha = function(target)
  if getmetatable(target) ~= YaziUrl then
    error("bad argument #1: expected userdata of type 'UrlBuf', got " .. type(target))
  end
  return stats[target.raw]
end }
Err = function(fmt, ...) return { err = string.format(fmt, ...) } end
rt = { preview = { image_delay = 0, max_width = 800, max_height = 600 } }
ui = { Text = function(items) return { items = items, area = function(self) return self end } end }
ya = {
  clamp = function(low, value, high) return math.max(low, math.min(value, high)) end,
  emit = function(name, args) say("emit", name, args[1]) end,
  err = function() end,
  file_cache = function() return Url("/cache") end,
  image_show = function(url) say("show", tostring(url)) end,
  preview_widget = function(_, shown) if shown then say("error", shown.err) end end,
  sleep = function() end,
}
-- Yazi runs each peek and each preload in a new Lua state, so what a plugin
-- keeps in a table of its own is gone at the next one; seek runs in the main one.
function load_plugin(path)
  local function new(name)
    return function(_, job)
      local M = dofile(path)
      return M[name](M, job)
    end
  end
  return setmetatable({ peek = new("peek"), preload = new("preload") }, { __index = dofile(path) })
end
answer = function() return "" end
Command = setmetatable({ PIPED = 1 }, { __call = function(_, name)
  local words = { name }
  local c = {}
  function c:arg(word)
    for _, w in ipairs(type(word) == "table" and word or { word }) do words[#words + 1] = tostring(w) end
    return self
  end
  function c:stdout() return self end
  function c:stderr() return self end
  function c:output()
    local line = table.concat(words, " ")
    say("run", line)
    local printed, failure = answer(line)
    return { status = { success = failure == nil, code = failure and 1 or 0 }, stdout = printed, stderr = failure }
  end
  return c
end })
`;

describe("a preview that a helper draws", () => {
	const RENDER = {
		"/a.mp4": "run yen-vidthumb /a.mp4 /cache --max-width 800 --max-height 600",
		"/a.pdf":
			"run yen-pdfthumb /a.pdf /cache --page 0 --max-width 800 --max-height 600",
		"/a.svg": "run yen-svgthumb /a.svg /cache --max-dimension 800",
	};
	const CASES = [
		["video-native", "/a.mp4"],
		["pdf-native", "/a.pdf"],
		["svg-native", "/a.svg"],
	] as const;
	/** What each peek of `path` at these skips does; `before` runs ahead of the first. */
	const peeks = (name: string, path: string, before: string, skips = [0]) =>
		lua(`${API}
stats["${path}"] = { len = 1, mtime = 2, mode = 33188 }
local M = load_plugin(${plugin(name)})
local function peek(skip)
  M:peek({ skip = skip, area = {}, file = { path = "${path}", url = "${path}" } })
end
${before}
${skips.map((s) => `peek(${s})`).join("\n")}`)
			.trimEnd()
			.split("\n");
	const RENDERS =
		'answer = function() stats["/cache"] = { len = 9 }; return "" end';

	for (const [name, path] of CASES) {
		test(`${name} renders at the pane's preview size, once, and shows the image`, () => {
			expect(peeks(name, path, RENDERS, [0, 0])).toEqual([
				RENDER[path],
				"show /cache",
				"show /cache",
			]);
		});

		test(`${name} renders again over an empty image`, () => {
			const before = `stats["/cache"] = { len = 0 }\n${RENDERS}`;
			expect(peeks(name, path, before)).toEqual([RENDER[path], "show /cache"]);
		});

		test(`${name} shows the helper's error and no image when the render fails`, () => {
			const out = peeks(
				name,
				path,
				'answer = function() return "", "bad file" end',
			);
			expect(out).toHaveLength(2);
			expect(out[0]).toBe(RENDER[path]);
			expect(out[1]).toStartWith("error ");
			expect(out[1]).toContain("bad file");
		});
	}

	test("a video at 50 percent asks for its length and shows the frame there", () => {
		const half = `answer = function(line)
  if line:find("--duration", 1, true) then return "120.00\\n" end
  stats["/cache"] = { len = 9 }
end`;
		expect(peeks("video-native", "/a.mp4", half, [50])).toEqual([
			"run yen-vidthumb /a.mp4 --duration",
			"run yen-vidthumb /a.mp4 /cache --seek 60.00 --max-width 800 --max-height 600",
			"show /cache",
		]);
	});

	test("a page past the end goes back to the last page", () => {
		// The helper's own words, so a change of its message fails here.
		const refusal = /fail\("(page index out of range: .*)"\)/.exec(
			readFileSync(join(import.meta.dir, "../yen-pdfthumb/main.swift"), "utf8"),
		)?.[1];
		const said = refusal
			?.replace("\\(pageIndex)", "40")
			.replace("\\(pageCount)", "12");
		expect(said).toMatch(/40.*12/);
		expect(
			peeks(
				"pdf-native",
				"/a.pdf",
				`answer = function() return "", "Error: ${said}\\n" end`,
				[40],
			),
		).toEqual([
			"run yen-pdfthumb /a.pdf /cache --page 40 --max-width 800 --max-height 600",
			"emit peek 11",
		]);
	});

	test("a broken PDF whose name reads like that error is asked for once", () => {
		const path = "/page index out of range: 1 (pages: 5).pdf";
		expect(
			peeks(
				"pdf-native",
				path,
				`answer = function() return "", "Error: cannot open ${path}\\n" end`,
				[0],
			),
		).toEqual([
			`run yen-pdfthumb ${path} /cache --page 0 --max-width 800 --max-height 600`,
			expect.stringContaining("cannot open"),
		]);
	});

	test("a failed SVG render returns the error type that Yazi reads from preload", () => {
		const out = lua(`${API}
answer = function() return "", "bad file\\n" end
local ok, err = load_plugin(${plugin("svg-native")}):preload({ file = { path = "/x.svg" } })
print(ok, type(err), err.err)`);
		expect(out).toEndWith("false\ttable\tSVG preview unavailable: bad file\n");
	});
});

describe("an archive listing", () => {
	/** A bsdtar whose listing `line(n)` gives; it counts reads and stops a runaway loop. */
	const tar = (line: string) => `
reads, killed = 0, false
Command = setmetatable({ PIPED = 1 }, { __call = function()
  local c = {}
  function c:arg() return self end
  function c:stdout() return self end
  function c:stderr() return self end
  function c:spawn()
    return {
      read_line = function()
        reads = reads + 1
        if reads > 20000 then error("read the whole archive") end
        local text = (${line})(reads)
        if text then return text .. "\\n", 0 end
        return nil, 2
      end,
      start_kill = function() killed = true end,
    }
  end
  return c
end })
-- Yazi's paths are Rust's: the parent of "a" is an empty path, which has no
-- parent, and every path starts with it.
local Path_mt = { __tostring = function(p) return p.raw end, __len = function(p) return #p.raw end }
Path = { os = function(raw) return setmetatable({ raw = raw }, Path_mt) end }
Path_mt.__eq = function(a, b) return a.raw == b.raw end
Path_mt.__index = function(p, key)
  if key == "starts_with" then
    return function(_, base) return #base == 0 or p == base or p.raw:sub(1, #base + 1) == base.raw .. "/" end
  elseif key == "parent" and p.raw ~= "" then
    return Path.os(p.raw:match("^(.*)/") or "")
  end
end
local M = dofile(${plugin("archive-native")})
local files, err = M.list_archive("/x.zip")
assert(not err, tostring(err))
`;

	test("stops reading at its limit of 5000 entries", () => {
		const out = lua(`${tar('function(n) return "n" .. n end')}
print(#files, reads, killed)`);
		expect(out).toBe("5000\t5000\ttrue\n");
	});

	test("leaves out macOS metadata and keeps a name that only looks like it", () => {
		const out = lua(`${tar(
			'function(n) return ({ "__MACOSX/", "__MACOSX/._a", "a", "__MACOSX.txt" })[n] end',
		)}
for _, f in ipairs(files) do print(tostring(f.path)) end`);
		expect(out).toBe("__MACOSX.txt\na\n");
	});

	/** Each row of the listing as its depth and path. */
	const tree = (entries: string[], locale = "C") =>
		lua(`assert(os.setlocale("${locale}"))
${tar(`function(n) return (${JSON.stringify(entries).replace("[", "{").replace("]", "}")})[n] end`)}
for _, f in ipairs(files) do print(f.depth .. " " .. tostring(f.path)) end`)
			.trimEnd()
			.split("\n");

	test("starts at the archive's top level, with no nameless row above it", () => {
		expect(tree(["top.txt", "dir/", "dir/a.txt", "dir/sub/b.txt"])).toEqual([
			"0 dir",
			"1 dir/a.txt",
			"1 dir/sub",
			"2 dir/sub/b.txt",
			"0 top.txt",
		]);
	});

	test("names each folder once, also beside a name that starts the same way", () => {
		expect(tree(["lib/", "lib.rs", "lib-old/x", "lib/a.rs"])).toEqual([
			"0 lib",
			"1 lib/a.rs",
			"0 lib-old",
			"1 lib-old/x",
			"0 lib.rs",
		]);
	});

	// macOS says that 2 kanji are equal in the order of a language, and Yazi runs
	// in the user's language.
	test("names each folder once when the language gives 2 names the same place", () => {
		const user = "en_US.UTF-8";
		expect(tree(["日本/1", "中国/1", "日本/2", "中国/2"], user)).toEqual([
			"0 中国",
			"1 中国/1",
			"1 中国/2",
			"0 日本",
			"1 日本/1",
			"1 日本/2",
		]);
		expect(tree(["Zoo", "ant/b", "ant/A"], user)).toEqual([
			"0 ant",
			"1 ant/A",
			"1 ant/b",
			"0 Zoo",
		]);
	});

	test("shows only the rows of the pane, and a nameless path by its full text", () => {
		// Yazi's ui.truncate raises on nil, and File:icon() is deprecated in 26.9.
		const out = lua(`${API}
ya.preview_widget = function(_, w) widget = w end
ui.Line = function(parts) return parts end
ui.width = function() return 0 end
ui.truncate = function(value)
  if type(value) ~= "string" then
    error("bad argument #1: error converting Lua " .. type(value) .. " to string")
  end
  return value
end
File = function(value)
  value.icon = function() error("File:icon() is deprecated, use th.icon:match(file)") end
  return value
end
th = { icon = { match = function() return nil end } }
Cha = function(value) return value end
local M = dofile(${plugin("archive-native")})
M.list_archive = function()
  local files = {}
  for i = 1, 20 do files[i] = { path = { name = "file" .. i }, depth = 0, is_dir = false } end
  files[12].path = setmetatable({}, { __tostring = function() return "nameless12" end })
  return files, nil
end
M:peek({ area = { h = 5, w = 80 }, skip = 10, file = { path = "/a.zip", url = "/a.zip" } })
for _, row in ipairs(widget.items) do print(row[3]) end`);
		expect(out).toBe("file11\nnameless12\nfile13\nfile14\nfile15\n");
	});
});

describe("a large or minified text file", () => {
	/** code-guard over a file of this text; `opens` counts reads of the file. */
	const guard = (text: string) => `${API}
local source = ${text}
opens = 0
io = { open = function()
  opens = opens + 1
  local at = 0
  return {
    seek = function(_, whence) at = 0; return whence == "end" and #source or 0 end,
    read = function(_, n)
      if at >= #source then return nil end
      local s = source:sub(at + 1, at + n); at = at + n; return s
    end,
    close = function() end,
  }
end }
ya.preview_widget = function(_, w) widget = w end
require = function(name) return { peek = function() print("built-in " .. name) end } end
stats["/x.js"] = { len = #source, mtime = 7, mode = 33188 }
local M = load_plugin(${plugin("code-guard")})
local function peek(width, height)
  M:peek({ skip = 0, area = { w = width, h = height }, file = { path = "/x.js", url = "/x.js" } })
end
`;
	/** The body lines the preview shows for `text` in a pane `width` columns wide. */
	const shown = (text: string, width: number) =>
		lua(`${guard(JSON.stringify(text))}
peek(${width}, 4000)
for i = 4, #widget.items do print(widget.items[i]) end`)
			.replace(/\n$/, "")
			.split("\n");

	test("over 1 MB is plain text, and a smaller one with short lines keeps its colors", () => {
		const lines = (count: number) =>
			lua(`${guard(`("0123456\\n"):rep(${count})`)}
peek(80, 10)
if widget then print(widget.items[1]) end`);
		expect(lines(131_072)).toBe("built-in code\n");
		expect(lines(131_073)).toBe("Plain preview (large file, 1.0 MB).\n");
	});

	test("shows every character inside the pane's width", () => {
		const text = "0123456789".repeat(300);
		for (const width of [37, 80, 250]) {
			const lines = shown(text, width);
			expect(Math.max(...lines.map((l) => l.length))).toBe(width);
			expect(lines.join("")).toBe(text);
		}
	});

	test("never cuts a character in two", () => {
		const text = `x${"é漢🙂".repeat(300)}`;
		const lines = shown(text, 40);
		expect(lines.join("")).toBe(text);
		expect(lines.filter((l) => Buffer.byteLength(l) > 40)).toEqual([]);
	});

	test("scrolls to the end of the part it reads, and says where that part ends", () => {
		// 300,000 bytes with one line break: the preview reads 262,144 of them.
		const out = lua(`${guard('("x"):rep(299999) .. "\\n"')}
ya.emit = function(_, args) print("back to " .. args[1]) end
local function last(skip)
  widget = nil
  M:peek({ skip = skip, area = { w = 80, h = 10 }, file = { path = "/x.js", url = "/x.js" } })
  if widget then print(#widget.items, widget.items[#widget.items]) end
end
last(3272); last(3273)`);
		// 3 heading lines, 3277 lines of text, a blank line and the notice.
		expect(out).toBe("10\t… truncated after 256.0 KB of data\nback to 3272\n");
	});

	test("scrolls a tenth of the pane for each step, down and up", () => {
		// What Yazi does with the emitted peek, and the seek of its own `code` plugin.
		const out = lua(`${guard('("x"):rep(2048) .. "\\n"')}
cx = { active = { current = { hovered = { url = "/x.js" } }, preview = { skip = 10 } } }
ya.emit = function(_, args)
  local preview = cx.active.preview
  preview.skip = args.upper_bound and math.min(preview.skip, args[1]) or args[1]
end
require = function() return { seek = function(_, job)
  ya.emit("peek", { cx.active.preview.skip + job.units * job.area.h // 10 })
end } end
for _, units in ipairs({ 1, 5, -1 }) do
  M:seek({ units = units, area = { h = 20 }, file = { path = "/x.js", url = "/x.js" } })
  print(cx.active.preview.skip)
end`);
		expect(out).toBe("12\n22\n20\n");
	});
});

test("the preview benchmark measures the plain preview that ships", () => {
	const dir = mkdtempSync(join(tmpdir(), "yen-preview-benchmark-"));
	try {
		const script = "scripts/manual/28-run-file-browser-preview-benchmark.sh";
		mkdirSync(join(dir, "scripts/manual"), { recursive: true });
		mkdirSync(join(dir, "yen-terminal"));
		symlinkSync(
			join(CONFIG, ".."),
			join(dir, "yen-terminal/customizations"),
			"dir",
		);
		writeFileSync(
			join(dir, script),
			readFileSync(join(import.meta.dir, "..", script), "utf8"),
		);
		for (const name of ["yen-vidthumb", "yen-pdfthumb", "yen-svgthumb"]) {
			mkdirSync(join(dir, name));
			writeFileSync(join(dir, name, name), "#!/bin/sh\necho 4\n", {
				mode: 0o755,
			});
		}
		const fixture = join(dir, "fixture");
		writeFileSync(fixture, "x");
		const r = spawnSync("/bin/bash", [join(dir, script)], {
			encoding: "utf8",
			env: {
				ARCHIVE_ENTRIES: "3",
				HOME: dir,
				NODE_ENV: "test",
				PATH: process.env.PATH,
				PDF_FIXTURE: fixture,
				SVG_FIXTURE_COMPLEX: fixture,
				SVG_FIXTURE_LARGE: fixture,
				TMPDIR: dir,
				VIDEO_FIXTURE: fixture,
			},
		});
		expect(r.stderr).toBe("");
		expect(r.stdout).toMatch(/^code-guard-first,0,\d+\.\d+,0$/m);
		expect(r.stdout).toMatch(/^code-guard-scroll,0,\d+\.\d+,0$/m);
		expect(r.stdout).toMatch(/^svg-large-repeat,0,/m);
		expect(r.status).toBe(0);
	} finally {
		rmSync(dir, { force: true, recursive: true });
	}
});
