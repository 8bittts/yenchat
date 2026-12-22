import { describe, expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

// The two memory benchmarks stay out of the Release build. The Settings hitch
// benchmark is gone: no script runs it.

const repoRoot = process.cwd();
const macos = join(repoRoot, "yen-terminal/overlays/macos");

describe("benchmarks stay out of the Release build", () => {
	const app = join(macos, "Sources/App");

	test("the benchmark source compiles only in Debug", () => {
		for (const name of ["SettingsMemoryBenchmark", "MemoryFixesBenchmark"]) {
			const lines = readFileSync(join(app, `${name}.swift`), "utf8")
				.trimEnd()
				.split("\n");
			expect(lines[0], name).toBe("#if DEBUG");
			expect(lines.at(-1), name).toBe("#endif");
		}
	});

	test("launch starts every benchmark inside one DEBUG block", () => {
		const delegate = readFileSync(join(app, "AppDelegate.swift"), "utf8");
		const block = delegate.match(
			/#if DEBUG\n((?:\s+[A-Za-z]+Benchmark\.maybeStart\(\)\n)+)#endif/,
		)?.[1];
		expect(block?.match(/maybeStart\(\)/g)?.length).toBe(2);
		expect(block).not.toContain("SettingsHitchBenchmark");
		expect(delegate.match(/Benchmark\.maybeStart\(\)/g)?.length).toBe(2);
		expect(existsSync(join(app, "SettingsHitchBenchmark.swift"))).toBe(false);
	});
});
