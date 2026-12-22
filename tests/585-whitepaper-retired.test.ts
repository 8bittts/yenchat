import { describe, expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { NextRequest } from "next/server";
import { proxy } from "../proxy";

// The whitepaper described version 1.000. Its file is gone, its address leads
// to the homepage for good, and nothing in the repository still depends on it.

const root = join(import.meta.dir, "..");
const PAPER = "/whitepaper.pdf";

describe("the retired whitepaper", () => {
	test("its address redirects permanently to the homepage in any letter case", () => {
		for (const path of [PAPER, "/Whitepaper.pdf", "/whitepaper%2Epdf"]) {
			const response = proxy(new NextRequest(`https://yen.chat${path}`));
			expect(response.status, path).toBe(308);
			expect(response.headers.get("location"), path).toBe("https://yen.chat/");
		}
	});

	test("the file is not served and no discovery file names it", () => {
		expect(existsSync(join(root, "public", PAPER))).toBe(false);
		expect(readFileSync(join(root, "public/llms.txt"), "utf8")).not.toMatch(
			/whitepaper/i,
		);
	});

	test("the preview benchmark's PDF is a tracked file with a middle page", () => {
		const script = readFileSync(
			join(root, "scripts/manual/28-run-file-browser-preview-benchmark.sh"),
			"utf8",
		);
		const fixture = script.match(
			/^PDF_FIXTURE="\$\{PDF_FIXTURE:-\$REPO_ROOT\/([^}]+)\}"$/m,
		)?.[1];
		expect(fixture).toBeString();
		expect(fixture).not.toContain("whitepaper");
		expect(
			execFileSync("git", ["ls-files", "--", fixture ?? ""], {
				cwd: root,
				encoding: "utf8",
			}).trim(),
		).toBe(fixture ?? "");
		const pdf = readFileSync(join(root, fixture ?? ""));
		expect(pdf.subarray(0, 5).toString("latin1")).toBe("%PDF-");
		// The "scroll" case renders page N/2, so a one-page file would time page 0 twice.
		const pages = Math.max(
			...[...pdf.toString("latin1").matchAll(/\/Count (\d+)/g)].map((m) =>
				Number(m[1]),
			),
		);
		expect(pages).toBeGreaterThan(1);
	});
});
