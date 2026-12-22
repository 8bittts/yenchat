import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { join } from "node:path";

// What a preview plugin does with a hostile or awkward file: an archive with
// more entries than the listing shows is not read to its end, macOS metadata
// stays out of the listing, a file shown as plain text loses no character at
// the pane's edge, and a failed SVG render gives Yazi the error type it reads.

setDefaultTimeout(30_000);

const PLUGINS = join(
	import.meta.dir,
	"../yen-terminal/customizations/yazi-config/plugins",
);
const plugin = (name: string) =>
	JSON.stringify(join(PLUGINS, `${name}.yazi/main.lua`));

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
local Path_mt = {}
Path_mt.__index = Path_mt
Path_mt.__tostring = function(p) return p.raw end
Path_mt.__eq = function(a, b) return a.raw == b.raw end
function Path_mt:starts_with() return false end
Path = { os = function(raw) return setmetatable({ raw = raw }, Path_mt) end }
local M = dofile(${plugin("archive-native")})
local files, err = M.list_archive("/x.zip")
assert(not err, tostring(err))
`;

describe("an archive listing", () => {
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
});

describe("the plain preview of a minified file", () => {
	/** The body lines the preview shows for \`text\` in a pane \`width\` columns wide. */
	const shown = (text: string, width: number) =>
		lua(`
local source = ${JSON.stringify(text)}
io = { open = function()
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
fs = { cha = function() return nil end }
Url = function(u) return u end
ya = { emit = function() end, preview_widget = function(_, w) widget = w end }
ui = { Text = function(items) return { items = items, area = function(self) return self end } end }
dofile(${plugin("code-guard")}):peek({
  skip = 0, area = { w = ${width}, h = 4000 }, file = { path = "/x.js", url = "/x.js" },
})
for i = 4, #widget.items do print(widget.items[i]) end`)
			.replace(/\n$/, "")
			.split("\n");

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
});

test("a failed SVG render returns the error type that Yazi reads from preload", () => {
	const out = lua(`
Err = function(fmt, ...) return { err = string.format(fmt, ...) } end
ui = { Text = function() return { area = function() return "a widget" end } end }
ya = { file_cache = function() return "/cache" end, err = function(m) logged = m end }
fs = { cha = function() return nil end }
Url = function(u) return u end
Command = setmetatable({ PIPED = 1 }, { __call = function()
  local c = {}
  function c:arg() return self end
  function c:stderr() return self end
  function c:output() return { status = { success = false }, stderr = "bad file\\n" } end
  return c
end })
local ok, err = dofile(${plugin("svg-native")}):preload({ file = { path = "/x.svg" } })
print(ok, type(err), type(err) == "table" and err.err or err)
print(logged)`);
	expect(out).toBe(
		"false\ttable\tSVG preview unavailable: bad file\nSVG preview unavailable: bad file\n",
	);
});
