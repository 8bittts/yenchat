import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { Row } from "../scripts/lib/rebuild-data";
import { staleFindings } from "../scripts/rebuild/20-baseline-capture";
import { GAPS_SET } from "../scripts/rebuild/22-baseline-compare";

// Ghostty is YEN's feature baseline, so the comparison must read the app that
// ships. A list taken from 1.313 hides a feature that 2.000 dropped.

const root = join(import.meta.dir, "..");
const gaps = readFileSync(join(root, GAPS_SET), "utf8")
	.trim()
	.split("\n")
	.map((line) => JSON.parse(line) as Row);
const gap = (id: string) => gaps.some((r) => String(r.id).startsWith(id));

describe("the Ghostty baseline is compared with this version of YEN", () => {
	test("the committed YEN list is the one this checkout gives", () => {
		expect(staleFindings(root)).toEqual([]);
	});

	test("every difference has an answer, and none waits for a record", () => {
		expect(gaps.length).toBeGreaterThan(0);
		expect(
			gaps.filter((r) => r.status !== "pass" && r.decision !== "open"),
		).toEqual([]);
	});

	test("a feature 2.000 dropped is a difference, and one it took over is not", () => {
		// 2.000 reads no custom icon key and labels its pane menus itself.
		expect(gap("GFB-config-value.macos-icon-read-by-the-app")).toBe(true);
		expect(gap("GFB-menu.Window-Zoom-Split")).toBe(true);
		// 2.000 takes no screenshot, bundles Ghostty's themes and has its bell.
		expect(gap("GFB-default-keybind.super-shift-s")).toBe(false);
		expect(gap("GFB-theme.")).toBe(false);
		expect(gap("GFB-config-value.bell-features-")).toBe(false);
		// Dictation still takes Option + Space while it is on.
		expect(gap("GFB-default-keybind.alt-space")).toBe(true);
	});
});
