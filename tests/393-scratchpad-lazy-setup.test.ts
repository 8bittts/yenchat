import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { swiftBlock } from "./fixtures/swift-block";

// The Scratchpad costs nothing at launch beyond its menu item: the notes file
// is read when the panel is first built, the window and app observers exist
// only while the panel is shown, and a write never happens before the file was
// read, so a quit before the first open cannot replace a user's notes.

const repoRoot = process.cwd();
const scratchpad = join(
	repoRoot,
	"yen-terminal/overlays/macos/Sources/Features/Scratchpad",
);
const read = (name: string) =>
	readFileSync(join(scratchpad, `${name}.swift`), "utf8");
const controller = read("ScratchpadController");
const anchoring = read("ScratchpadAnchoring");
const persistence = read("ScratchpadPersistence");
const storage = read("ScratchpadStorage");

describe("scratchpad setup on first use", () => {
	test("setup installs the menu item and nothing else of the panel", () => {
		const setup = swiftBlock(controller, "func setup()");
		expect(setup).toContain("installScratchpadMenuItem()");
		expect(setup).not.toContain("loadPersistedText");
		expect(setup).not.toContain("registerScratchpadObservers");
		expect(setup).not.toContain("addObserver");
	});

	test("the text loads before the panel view is built", () => {
		const ensure = swiftBlock(controller, "func ensurePanel()");
		const load = ensure.indexOf("loadPersistedTextIfNeeded()");
		expect(load).toBeGreaterThan(-1);
		expect(load).toBeLessThan(ensure.indexOf("ScratchpadView("));
	});

	test("observers follow the shown state", () => {
		expect(swiftBlock(controller, "func present()")).toContain(
			"registerScratchpadObservers()",
		);
		expect(swiftBlock(controller, "func dismiss(")).toContain(
			"removeScratchpadObservers()",
		);
		const remove = swiftBlock(anchoring, "func removeScratchpadObservers()");
		expect(remove).not.toContain("willTerminateNotification");
	});

	test("the quit flush is installed at the first show and kept", () => {
		expect(swiftBlock(controller, "func present()")).toContain(
			"registerTerminationObserver()",
		);
		expect(swiftBlock(controller, "func dismiss(")).not.toContain(
			"registerTerminationObserver",
		);
		const register = swiftBlock(
			anchoring,
			"func registerTerminationObserver()",
		);
		expect(register).toContain("NSApplication.willTerminateNotification");
		const observers = swiftBlock(
			anchoring,
			"func registerScratchpadObservers()",
		);
		expect(observers).not.toContain("willTerminateNotification");
	});

	test("nothing is written before the file was read", () => {
		const flush = swiftBlock(persistence, "func flushPendingSave(");
		expect(flush).toMatch(
			/guard hasLoadedPersistedText, !preserveExistingFileUntilEdit/,
		);
		const schedule = swiftBlock(persistence, "func scheduleSave()");
		expect(schedule).toContain("guard hasLoadedPersistedText");
	});

	test("loading never writes, moves or deletes the notes file", () => {
		const load = swiftBlock(storage, "func load()");
		for (const call of [
			"write(",
			"removeItem",
			"moveItem",
			"createDirectory",
		]) {
			expect(load).not.toContain(call);
		}
	});
});
