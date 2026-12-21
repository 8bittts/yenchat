import { describe, expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

// The Updates section in Settings replaces the engine's update popover, its
// pill and its simulator. Their tracked copies and derivations are gone, and
// the inherited TerminalWindow, which still names `UpdatePill`, compiles
// unchanged against a thin wrapper that draws YEN's titlebar capsule.

const repoRoot = process.cwd();
const retired = ["UpdatePopoverView", "UpdateSimulator", "UpdatePill"];

function read(rel: string): string {
	return readFileSync(join(repoRoot, rel), "utf8");
}

describe("the engine's update views are retired", () => {
	for (const name of retired) {
		test(`${name}.swift has no tracked copy and no derivation`, () => {
			const rel = `macos/Sources/Features/Update/${name}.swift`;
			expect(existsSync(join(repoRoot, "yen-app/inherited", rel))).toBe(false);
			expect(
				existsSync(join(repoRoot, "yen-app/derivations", `${rel}.diff`)),
			).toBe(false);
		});
	}

	test("the inherited TerminalWindow still calls UpdatePill, and YEN's wrapper draws the capsule", () => {
		const window = read(
			"yen-app/inherited/macos/Sources/Features/Terminal/Window Styles/TerminalWindow.swift",
		);
		expect(window).toContain("UpdatePill(model: model)");
		const status = read(
			"yen-terminal/overlays/macos/Sources/Features/Update/UpdateTitlebarStatus.swift",
		);
		const start = status.indexOf("struct UpdatePill: View {");
		expect(start).toBeGreaterThanOrEqual(0);
		const wrapper = status.slice(start, status.indexOf("\n}\n", start));
		expect(wrapper).toContain("@ObservedObject var model: UpdateViewModel");
		expect(wrapper).toContain("UpdateTab(model: model, settings: settings)");
		expect(wrapper).not.toContain(".popover(");
	});
});
