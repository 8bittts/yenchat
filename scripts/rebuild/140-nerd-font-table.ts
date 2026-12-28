// Writes, or checks, the icon rules of the pane from the engine's table.
import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { REPO_ROOT } from "./lib/host";
import { nerdFontSwift } from "./lib/nerd-font-table";

const [mode = "--check", ...rest] = process.argv.slice(2);
assert(
	rest.length === 0 && ["--check", "--write"].includes(mode),
	"Usage: 140-nerd-font-table.ts [--check|--write]",
);
const target = join(REPO_ROOT, "yen-vt/Sources/YenVT/IconRules.swift");
const swift = nerdFontSwift(
	readFileSync(
		join(REPO_ROOT, "yen-terminal/ghostty/src/font/nerd_font_tables.zig"),
		"utf8",
	),
);
if (mode === "--write") writeFileSync(target, swift);
assert.equal(readFileSync(target, "utf8"), swift, "IconRules.swift is stale");
console.log(`IconRules.swift matches the engine: ${swift.length} bytes`);
