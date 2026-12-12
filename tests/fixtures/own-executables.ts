// The five executables YEN links or compiles, as small Mach-O files without a
// build path. `13-scan-artifact-fingerprints.sh` reads the symbol table of
// each, so a fixture app without them fails the scan.

import { spawnSync } from "node:child_process";
import {
	mkdirSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

const OWN_EXECUTABLES = [
	"Contents/MacOS/yen",
	"Contents/PlugIns/DockTilePlugin.plugin/Contents/MacOS/DockTilePlugin",
	"Contents/Resources/bin/yen-pdfthumb",
	"Contents/Resources/bin/yen-svgthumb",
	"Contents/Resources/bin/yen-vidthumb",
];

const compiled = new Map<string, Buffer>();

/** A program whose string section holds `text`. */
function executable(text: string): Buffer {
	const known = compiled.get(text);
	if (known) return known;
	const dir = mkdtempSync(join(tmpdir(), "yen-own-executable-"));
	try {
		const out = join(dir, "program");
		const r = spawnSync(
			"clang",
			["-arch", "arm64", "-x", "c", "-", "-o", out],
			{
				input: `#include <stdio.h>\nint main(void) { return puts(${JSON.stringify(text)}); }\n`,
				encoding: "utf8",
			},
		);
		if (r.status !== 0) throw new Error(`clang: ${r.stderr}`);
		const data = readFileSync(out);
		compiled.set(text, data);
		return data;
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
}

/** Put every own executable in `app`; `text` is the string the app's holds. */
export function addOwnExecutables(app: string, text = "YEN"): void {
	for (const [i, rel] of OWN_EXECUTABLES.entries()) {
		mkdirSync(dirname(join(app, rel)), { recursive: true });
		writeFileSync(join(app, rel), executable(i === 0 ? text : "YEN"));
	}
}
