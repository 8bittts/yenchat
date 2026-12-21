import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

// Version 2.000 removes the watch for the retired standalone MovingPaper app
// (the 2.000 trim list). The Moving Wallpaper switch alone decides whether
// YEN's engine runs: no overlay source looks for that app, observes app
// launches for it, or suspends the engine and shows a "quit MovingPaper" line.

const repoRoot = process.cwd();
const macos = join(repoRoot, "yen-terminal/overlays/macos");

function swiftSources(dir: string): Record<string, string> {
	const out: Record<string, string> = {};
	for (const entry of readdirSync(dir, { withFileTypes: true })) {
		const full = join(dir, entry.name);
		if (entry.isDirectory()) Object.assign(out, swiftSources(full));
		else if (entry.name.endsWith(".swift"))
			out[full.slice(macos.length + 1)] = readFileSync(full, "utf8");
	}
	return out;
}

describe("Moving wallpaper: no watch for the retired MovingPaper app", () => {
	const sources = swiftSources(macos);
	const extras = sources["Sources/Features/Settings/DesktopExtras.swift"] ?? "";

	test("the scan has a file set and the Settings owner", () => {
		expect(Object.keys(sources).length).toBeGreaterThan(300);
		expect(extras).toContain("final class DesktopExtras");
	});

	test("no overlay Swift source names the retired app's bundle identifier", () => {
		const hits = Object.entries(sources)
			.filter(([, text]) => /com\.8bittts\.movingpaper/i.test(text))
			.map(([path]) => path);
		expect(hits).toEqual([]);
	});

	test("the wallpaper switch neither observes app launches nor suspends the engine", () => {
		expect(extras).not.toMatch(
			/didLaunchApplicationNotification|didTerminateApplicationNotification/,
		);
		expect(extras).not.toMatch(/\bwallpaperSuspended\b|\bappChanged\b/);
		expect(extras).not.toMatch(/MovingPaper/);
	});
});
