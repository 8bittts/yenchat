import { afterAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

// A scan of every source takes under a second alone, and more on a busy Mac.
setDefaultTimeout(120_000);

const LINTER = join(
	import.meta.dir,
	"../scripts/41-lint-swift-view-modifiers.sh",
);
const dir = mkdtempSync(join(tmpdir(), "yen-view-modifier-lint-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

function lint(...args: string[]) {
	const r = spawnSync("/bin/bash", [LINTER, ...args], { encoding: "utf8" });
	return { out: r.stdout, status: r.status };
}

describe("SwiftUI bare-modifier lint (scripts/41-lint-swift-view-modifiers.sh)", () => {
	test("the app's sources are clean, and the scan reaches them", () => {
		const { out, status } = lint();
		expect(status, out).toBe(0);
		const scanned = /scanned (\d+) SwiftUI of (\d+) Swift/.exec(out);
		expect(Number(scanned?.[1])).toBeGreaterThanOrEqual(70);
		expect(Number(scanned?.[2])).toBeGreaterThan(Number(scanned?.[1]));
	});

	test("a folder with no Swift file is no clean scan", () => {
		const { out, status } = lint(dir);
		expect(out).toContain("empty scan set");
		expect(status).toBe(1);
	});

	test("names each modifier without its dot, and nothing else", () => {
		const view = (imports: string, last: string) => `${imports}
struct Swatch: View {
    var body: some View {
        Circle()
            .fill(.red)
            // A comment does not end the chain.
            ${last}rotationEffect(.degrees(-45))
    }
}
`;
		mkdirSync(join(dir, "sub"));
		for (const [name, text] of Object.entries({
			"Bare.swift": view("import SwiftUI", ""),
			"Nested.swift": view("#if os(macOS)\n    import SwiftUI\n#endif", ""),
			"Attributed.swift": view("@preconcurrency import SwiftUI", ""),
			"Dotted.swift": view("import SwiftUI", "."),
			// Free functions of another file may share a modifier's name.
			"Geometry.swift":
				"import Foundation\nfunc reframe() {\n    layout()\n    frame(of: window)\n}\n",
		}))
			writeFileSync(join(dir, "sub", name), text);
		const { out, status } = lint(dir);
		expect(
			[...out.matchAll(/sub\/(\S+): +(\S+)$/gm)]
				.map((m) => `${m[1]} ${m[2]}`)
				.sort(),
		).toEqual([
			"Attributed.swift:7 rotationEffect(.degrees(-45))",
			"Bare.swift:7 rotationEffect(.degrees(-45))",
			"Nested.swift:9 rotationEffect(.degrees(-45))",
		]);
		expect(status).toBe(1);
	});
});
