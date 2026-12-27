// Draws `text-cases.json` with the engine's font code in a clone of the mirror
// and compares the result with the fixture that the pane tests read.
// The fixture stays when the mirror goes; only this script needs the mirror.
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import {
	appendFileSync,
	copyFileSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	realpathSync,
	writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { deflateRawSync, inflateRawSync } from "node:zlib";
import { sha256 } from "../lib/rebuild-data";
import { REPO_ROOT } from "./lib/host";
import {
	referenceLines,
	renamedFont,
	type TextGroup,
} from "./lib/text-reference";
import { fontDigest, fontName } from "./lib/vt-debug";

const [parent, mode = "--check", ...rest] = process.argv.slice(2);
assert(
	parent && rest.length === 0 && ["--check", "--write"].includes(mode),
	"Usage: 136-text-reference.ts <ignored-audit-dir> [--check|--write]",
);
execFileSync("git", ["check-ignore", "-q", parent], { cwd: REPO_ROOT });
const fixtures = join(REPO_ROOT, "yen-vt/Tests/Reference");
const fixture = join(fixtures, "text-reference.deflate");
const mirror = join(REPO_ROOT, "yen-terminal/ghostty");
mkdirSync(parent, { recursive: true });
const work = mkdtempSync(join(realpathSync(parent), "text-reference-"));
const clone = join(work, "ghostty");
execFileSync("/bin/cp", ["-cRp", mirror, clone]);

const packages = join(mirror, "zig-pkg");
const fontPaths = readdirSync(packages)
	.map((name) => join(packages, name, "fonts/ttf", fontName))
	.filter((path) => sha256Matches(path));
assert.equal(fontPaths.length, 1, `Expected one pinned ${fontName}`);

function sha256Matches(path: string) {
	try {
		return sha256(readFileSync(path)) === fontDigest;
	} catch {
		return false;
	}
}

const groups: TextGroup[] = JSON.parse(
	readFileSync(join(fixtures, "text-cases.json"), "utf8"),
);
const fonts = new Map(
	[...new Set(groups.map((group) => group.font))].map((name) => {
		const source =
			name === fontName ? (fontPaths[0] ?? "") : join(fixtures, name);
		const copy = renamedFont(name, readFileSync(source));
		const path = join(work, name);
		writeFileSync(path, copy.bytes);
		return [name, { family: copy.family, path }];
	}),
);
writeFileSync(
	join(clone, "src/font/cases.json"),
	JSON.stringify(
		groups.map(({ font, config, ...group }) => ({
			...group,
			file: fonts.get(font)?.path,
			config: [`--font-family=${fonts.get(font)?.family}`, ...config],
		})),
	),
);
copyFileSync(
	join(REPO_ROOT, "scripts/rebuild/text-reference/reference.zig"),
	join(clone, "src/font/yen_reference.zig"),
);
appendFileSync(
	join(clone, "src/font/main.zig"),
	'\ntest {\n    _ = @import("yen_reference.zig");\n}\n',
);

const component = execFileSync(
	"xcodebuild",
	["-showComponent", "MetalToolchain"],
	{ encoding: "utf8" },
);
const toolchain = /com\.apple\.dt\.toolchain\.Metal[\w.]*/.exec(component)?.[0];
assert(toolchain, "The Metal toolchain is not installed");
const build = spawnSync(
	"nice",
	[
		"zig",
		"build",
		"test",
		"-Dtest-filter=yen text reference",
		"--system",
		"zig-pkg",
	],
	{
		cwd: clone,
		encoding: "utf8",
		maxBuffer: 1 << 28,
		env: {
			...process.env,
			TOOLCHAINS: toolchain,
			ZIG_GLOBAL_CACHE_DIR: join(clone, ".yen-zig-global-cache"),
		},
	},
);
writeFileSync(join(work, "build.log"), build.stderr ?? "");
assert.equal(build.status, 0, `Engine build failed: ${work}/build.log`);
// Fallback faces come with macOS, so the fixture names the system that drew it.
const system = execFileSync("sw_vers", ["-buildVersion"], { encoding: "utf8" });
const lines = `SYSTEM ${system}${referenceLines(build.stderr, groups)}`;
const glyphs = lines.match(/^G /gm)?.length ?? 0;
assert(glyphs > groups.length, "The engine drew too few glyphs");
if (mode === "--write")
	writeFileSync(fixture, deflateRawSync(lines, { level: 9 }));
else {
	const saved = inflateRawSync(readFileSync(fixture)).toString();
	writeFileSync(join(work, "engine.txt"), lines);
	writeFileSync(join(work, "fixture.txt"), saved);
	assert(saved === lines, `The fixture differs: compare the files in ${work}`);
}
console.log(
	`${mode === "--write" ? "Wrote" : "Matched"} ${groups.length} groups and ${glyphs} glyphs in ${work}`,
);
