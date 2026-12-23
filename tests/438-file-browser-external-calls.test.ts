import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

// The file browser bundles `yazi` and its own helpers, not `ya`, `fd`, `rg`,
// `fzf`, `zoxide`, ImageMagick, mediainfo or exiftool. Yazi merges YEN's
// config over its preset: an opener key YEN sets replaces the preset rules of
// that name, and a `prepend_` rule wins over every preset rule after it. The
// preset facts below come from Yazi v26.9.1 (`yen-terminal/.yazi-baseline`):
// `yazi-config/preset/yazi-default.toml`, `keymap-default.toml` and the Lua
// plugins in `yazi-plugin/preset/plugins/`. The /update-yen Yazi audit step
// re-reads them for each new release.

setDefaultTimeout(30_000);

const ROOT = join(import.meta.dir, "..");
const CONFIG = join(ROOT, "yen-terminal/customizations/yazi-config");
const PLUGINS = join(CONFIG, "plugins");

type Rule = Record<string, unknown>;
type Toml = Record<string, unknown>;

const parse = (file: string) =>
	Bun.TOML.parse(readFileSync(join(CONFIG, file), "utf8")) as Toml;
const yazi = parse("yazi.toml");
const keymap = parse("keymap.toml");
const openers = yazi.opener as Record<string, Rule[]>;
const pluginSection = yazi.plugin as Record<string, Rule[]>;
const keys = (keymap.mgr as Record<string, Rule[]>).prepend_keymap ?? [];

/** Plugins built into Yazi v26.9.1 (`yazi-plugin/preset/plugins/*.lua`). */
const PRESET_PLUGINS = new Set([
	"archive",
	"clipboard",
	"code",
	"dds",
	"dnd",
	"empty",
	"extract",
	"file",
	"folder",
	"font",
	"fzf",
	"image",
	"json",
	"magick",
	"mime",
	"multi",
	"noop",
	"null",
	"pdf",
	"session",
	"svg",
	"trash",
	"vfs",
	"video",
	"zoxide",
]);
/** Opener names the preset defines; `[open]` rules may use them unset. */
const PRESET_OPENERS = new Set([
	"edit",
	"play",
	"open",
	"reveal",
	"extract",
	"download",
	"trash",
]);
/** Programs an opener or key may start: macOS base system or YEN's bundle. */
const ALLOWED_PROGRAMS = new Set([
	"open",
	"less",
	"yen-quicklook",
	"yen-yazi-edit",
	"yen-yazi-extract",
]);

const bundledPlugins = new Set(
	readdirSync(PLUGINS)
		.filter((d) => d.endsWith(".yazi"))
		.map((d) => d.slice(0, -".yazi".length)),
);

function firstProgram(command: string): string {
	const words = command.trim().split(/\s+/);
	return words[0] ?? "";
}

/** `run` strings of a keymap entry, as a list. */
const runs = (entry: Rule) =>
	(Array.isArray(entry.run) ? entry.run : [entry.run]) as string[];

describe("every name the config refers to exists", () => {
	test("the config files parse", () => {
		for (const file of ["yazi.toml", "keymap.toml", "theme.toml"]) {
			expect(() => parse(file)).not.toThrow();
		}
		for (const flavor of readdirSync(join(CONFIG, "flavors"))) {
			const file = join(CONFIG, "flavors", flavor, "flavor.toml");
			expect(() => Bun.TOML.parse(readFileSync(file, "utf8"))).not.toThrow();
		}
	});

	test("each plugin a key, previewer or preloader runs is bundled or built in", () => {
		const named: string[] = [];
		for (const entry of keys) {
			for (const run of runs(entry)) {
				const m = /^plugin\s+(\S+)/.exec(run);
				if (m?.[1]) named.push(m[1]);
			}
		}
		for (const list of ["prepend_previewers", "prepend_preloaders"]) {
			for (const rule of pluginSection[list] ?? [])
				named.push(String(rule.run));
		}
		expect(named.length).toBeGreaterThan(0);
		const unknown = named.filter(
			(n) => !bundledPlugins.has(n) && !PRESET_PLUGINS.has(n),
		);
		expect(unknown).toEqual([]);
	});

	test("each bundled plugin folder has a main.lua", () => {
		expect(bundledPlugins.size).toBeGreaterThan(0);
		for (const name of bundledPlugins) {
			expect(existsSync(join(PLUGINS, `${name}.yazi`, "main.lua"))).toBe(true);
		}
	});

	test("each opener an open rule uses is defined", () => {
		const open = yazi.open as Record<string, Rule[]>;
		const used = (open.prepend_rules ?? []).flatMap((r) =>
			Array.isArray(r.use) ? (r.use as string[]) : [String(r.use)],
		);
		expect(used.length).toBeGreaterThan(0);
		expect(
			used.filter((u) => !(u in openers) && !PRESET_OPENERS.has(u)),
		).toEqual([]);
	});
});

describe("no opener needs a program YEN does not bundle", () => {
	// Preset rules that start a missing program: `play` "Show media info"
	// (mediainfo), `reveal` "Show EXIF" (exiftool), `extract`, `download` and
	// `trash` (`ya`). `edit` is set so the micro flags apply.
	test("YEN sets every preset opener key that names a missing program", () => {
		for (const key of [
			"edit",
			"play",
			"reveal",
			"extract",
			"download",
			"trash",
		]) {
			expect({ key, set: key in openers }).toEqual({ key, set: true });
		}
	});

	test("each opener rule starts a base-system or bundled program", () => {
		const programs = Object.values(openers)
			.flat()
			.map((rule) => firstProgram(String(rule.run)));
		expect(programs.length).toBeGreaterThan(0);
		expect(programs.filter((p) => !ALLOWED_PROGRAMS.has(p))).toEqual([]);
	});

	test("each shell key starts a base-system or bundled program", () => {
		const shells = keys
			.flatMap(runs)
			.map((run) => /^shell\s+(?:--\S+\s+)*--\s+(\S+)/.exec(run)?.[1])
			.filter((p): p is string => p !== undefined);
		expect(shells.length).toBeGreaterThan(0);
		expect(shells.filter((p) => !ALLOWED_PROGRAMS.has(p))).toEqual([]);
	});
});

describe("previews never start ImageMagick", () => {
	// The preset previews AVIF, HEIC and JPEG XL images and fonts with
	// `magick`, which macOS lacks.
	test("AVIF, HEIC, JPEG XL and fonts show the file description and preload nothing", () => {
		for (const mime of [
			"image/{avif,hei?,jxl}",
			"font/*",
			"application/ms-opentype",
		]) {
			const run = (list: string) =>
				pluginSection[list]?.find((rule) => rule.mime === mime)?.run;
			expect([
				mime,
				run("prepend_previewers"),
				run("prepend_preloaders"),
			]).toEqual([mime, "file", "noop"]);
		}
	});
});

// tests/440 holds the exact lines of the 2 keys.
describe("the 2 search keys use the user's own fd and rg", () => {
	const GUARD = join(PLUGINS, "search-guard.yazi/main.lua");

	/**
	 * Runs the guard's entry with `Command` reporting the tool present or not,
	 * and `ya.input` answering with `answer` (event 1 is a submit, 2 a cancel).
	 */
	function guard(
		present: boolean,
		tool: string,
		answer = { value: "note", event: 1 },
	) {
		const script = `
local calls = {}
local function record(kind, a, b, c) calls[#calls + 1] = { kind = kind, a = a, b = b, c = c } end
local spawned = {}
Command = setmetatable({ NULL = "null", PIPED = "piped" }, {
  __call = function(_, name)
    spawned[#spawned + 1] = name
    local c = {}
    function c:arg() return self end
    function c:stdout() return self end
    function c:stderr() return self end
    function c:status()
      if ${present} then return { success = true, code = 0 } end
      return nil, "No such file or directory (os error 2)"
    end
    return c
  end,
})
ya = {
  notify = function(t) record("notify", t.title, t.content) end,
  input = function(t)
    record("input", t.title, t.pos[1] .. " y=" .. tostring(t.pos.y) .. " w=" .. tostring(t.pos.w))
    return ${JSON.stringify(answer.value)}, ${answer.event}
  end,
  emit = function(name, args) record("emit", name, args[1], args.via) end,
}
local M = assert(load(io.open(${JSON.stringify(GUARD)}):read("a"), "@search-guard"))()
M:entry({ args = { ${JSON.stringify(tool)} } })
for _, c in ipairs(calls) do
  local line = c.kind .. "\\t" .. tostring(c.a) .. "\\t" .. tostring(c.b)
  if c.c ~= nil then line = line .. "\\t" .. tostring(c.c) end
  print(line)
end
print("spawned\\t" .. table.concat(spawned, ","))
`;
		const r = spawnSync("lua", ["-"], { input: script, encoding: "utf8" });
		return {
			status: r.status,
			stderr: r.stderr,
			lines: r.stdout.trimEnd().split("\n"),
		};
	}

	// Yazi 26.9.1 drops the query of a `search` that a plugin emits: its prompt
	// opens, but the submitted text never starts the tool. The guard asks for
	// the query itself, at the preset search prompt's title and place, and
	// emits `search_do`, which a live drive showed starting fd with the query.
	test("with the tool on PATH it asks for the query and searches through it, unless the user cancels", () => {
		for (const [tool, value, event] of [
			["fd", "note", 1],
			["rg", "note", 1],
			["rg", "", 1],
			["fd", "note", 2],
		] as const) {
			const search = event === 1 ? [`emit\tsearch_do\t${value}\t${tool}`] : [];
			expect(guard(true, tool, { value, event })).toEqual({
				status: 0,
				stderr: "",
				lines: [
					`input\tSearch via ${tool}:\ttop-center y=2 w=50`,
					...search,
					`spawned\t${tool}`,
				],
			});
		}
	});

	test("without it the user reads one line that names the tool", () => {
		const r = guard(false, "fd");
		expect(r.status).toBe(0);
		expect(r.lines).toHaveLength(2);
		const [kind, title, content] = (r.lines[0] ?? "").split("\t");
		expect({ kind, title }).toEqual({ kind: "notify", title: "Search" });
		expect(content).toContain("`fd`");
		expect(content).not.toContain("\n");
		expect(r.lines[1]).toBe("spawned\tfd");
	});
});
