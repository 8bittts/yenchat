import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";

// YEN 2.000 requires macOS 27 and builds only with a macOS 27 SDK, so an
// availability test for an earlier system, or for a compiler older than the
// SDK's, has a branch that can never run. tests/460 holds the same contract for
// the tracked host.

const macos = join(process.cwd(), "yen-terminal/overlays/macos");

function swiftFiles(dir: string): string[] {
	const out: string[] = [];
	for (const name of readdirSync(dir)) {
		const path = join(dir, name);
		if (statSync(path).isDirectory()) out.push(...swiftFiles(path));
		else if (name.endsWith(".swift")) out.push(path);
	}
	return out;
}

const files = ["Sources", "Tests"].flatMap((root) =>
	swiftFiles(join(macos, root)),
);

describe("overlays carry no code for a macOS below 27", () => {
	test("the scan sees the overlay sources", () => {
		expect(files.length).toBeGreaterThan(300);
	});

	test("no availability check and no compiler gate", () => {
		const hits: string[] = [];
		for (const path of files) {
			readFileSync(path, "utf8")
				.split("\n")
				.forEach((line, index) => {
					if (
						/#available\(|#unavailable\(|@available\(macOS|#if (compiler|canImport)\(/.test(
							line,
						)
					) {
						hits.push(`${relative(macos, path)}:${index + 1}: ${line.trim()}`);
					}
				});
		}
		expect(hits).toEqual([]);
	});
});
