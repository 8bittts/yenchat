import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

// SwiftUI subscribes again when `.onReceive` is handed a new type-erased
// publisher. The focused-split frame events therefore come from one source
// object that keeps its publisher until the surface, window or enabled state
// changes, instead of a publisher built at each body evaluation.

const terminal = join(
	process.cwd(),
	"yen-terminal/overlays/macos/Sources/Features/Terminal",
);
const read = (name: string) => readFileSync(join(terminal, name), "utf8");

describe("focused-split frame events", () => {
	test("the view does not build the publisher in its body", () => {
		const view = read("TerminalView.swift");
		expect(view).not.toContain("TerminalFrameEvents.publisher(");
		expect(view).toContain(
			"@State private var frameEvents = TerminalFrameEventsSource()",
		);
		expect(view.match(/\.onReceive\(frameEvents\.publisher\(/g)?.length).toBe(
			1,
		);
	});

	test("the source builds a publisher only when its inputs change", () => {
		const source = read("TerminalFrameEvents.swift");
		const start = source.indexOf("final class TerminalFrameEventsSource");
		expect(start).toBeGreaterThan(0);
		const cache = source.slice(start);
		const compare = cache.indexOf("guard inputs != self.inputs else");
		const build = cache.indexOf("TerminalFrameEvents.publisher(");
		expect(compare).toBeGreaterThan(0);
		expect(build).toBeGreaterThan(compare);
		expect(cache.match(/TerminalFrameEvents\.publisher\(/g)?.length).toBe(1);
	});
});
