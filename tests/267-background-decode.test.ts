import { describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const helper = join(process.cwd(), "scripts/lib/background-image-decode.py");

const fatal = `const image_data = switch (file_type) {
    .png => try wuffs.png.decode(self.alloc, contents),
    .jpeg => try wuffs.jpeg.decode(self.alloc, contents),
};
`;

describe("background image decode", () => {
	test("a decode error warns and is skipped, and a second run changes nothing", () => {
		const dir = mkdtempSync(join(tmpdir(), "yen-bg-"));
		const path = join(dir, "generic.zig");
		writeFileSync(path, fatal);
		const first = spawnSync("python3", [helper, path], { encoding: "utf8" });
		expect(first.status, first.stderr).toBe(0);
		const text = readFileSync(path, "utf8");
		expect(text).not.toContain("try wuffs.png.decode");
		expect(text).not.toContain("try wuffs.jpeg.decode");
		expect(text).toContain("error decoding background image file");
		expect(text).toContain("break :load_background;");
		const before = readFileSync(path);
		const second = spawnSync("python3", [helper, path], { encoding: "utf8" });
		expect(second.status, second.stderr).toBe(0);
		expect(second.stdout).toContain("idempotent skip");
		expect(readFileSync(path).equals(before)).toBe(true);
		rmSync(dir, { recursive: true, force: true });
	});
});
