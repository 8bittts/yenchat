import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

// The host builds for macOS only, so a platform test in an overlay is always
// true and hides nothing.

const repoRoot = process.cwd();
const files = ["yen-terminal/overlays/macos", "yen-app/inherited/macos"]
	.flatMap((dir) =>
		readdirSync(join(repoRoot, dir), { recursive: true, withFileTypes: true }),
	)
	.filter((entry) => entry.isFile() && entry.name.endsWith(".swift"))
	.map((entry) => join(entry.parentPath, entry.name));

describe("the app sources carry no platform test", () => {
	test("the scan sees the host and overlay sources", () => {
		expect(files.length).toBeGreaterThan(400);
	});

	test("no os() condition and no closing comment of one", () => {
		const hits = files.flatMap((path) =>
			readFileSync(path, "utf8")
				.split("\n")
				.flatMap((line, index) =>
					/^\s*#(if|elseif)\s.*\bos\(|#endif.*os\(macOS\)/.test(line)
						? [
								`${path.slice(repoRoot.length + 1)}:${index + 1}: ${line.trim()}`,
							]
						: [],
				),
		);
		expect(hits).toEqual([]);
	});
});
