// A small YEN.app as the host build leaves it: the main executable with its
// debug map, and its dSYM beside the app.

import { spawnSync } from "node:child_process";
import {
	mkdirSync,
	mkdtempSync,
	renameSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

function must(cmd: string, args: string[], cwd: string): void {
	const r = spawnSync(cmd, args, { cwd, encoding: "utf8" });
	if (r.status !== 0) throw new Error(`${cmd}: ${r.stderr}`);
}

/** Write `<products>/YEN.app` and `<products>/YEN.app.dSYM`; another `text` gives another UUID. */
export function appWithSymbols(products: string, text = "YEN"): string {
	const app = join(products, "YEN.app");
	const work = mkdtempSync(join(tmpdir(), "yen-app-symbols-"));
	try {
		writeFileSync(
			join(work, "yen.c"),
			`#include <stdio.h>\nint main(void) { return puts(${JSON.stringify(text)}); }\n`,
		);
		const flags = ["-arch", "arm64", "-g"];
		must("clang", [...flags, "-c", "yen.c", "-o", "yen.o"], work);
		must("clang", [...flags, "yen.o", "-o", "yen"], work);
		must("dsymutil", ["yen", "-o", "yen.dSYM"], work);
		mkdirSync(join(app, "Contents/MacOS"), { recursive: true });
		renameSync(join(work, "yen"), join(app, "Contents/MacOS/yen"));
		renameSync(join(work, "yen.dSYM"), join(products, "YEN.app.dSYM"));
		writeFileSync(join(app, "Contents/Info.plist"), "x");
	} finally {
		rmSync(work, { recursive: true, force: true });
	}
	return app;
}
