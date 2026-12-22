import { afterAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { spawnSync } from "node:child_process";
import {
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

// The scan of every source takes seconds on a busy Mac.
setDefaultTimeout(30_000);

const repoRoot = join(import.meta.dir, "..");
const GATE = join(repoRoot, "scripts/42-lint-overlay-recurrence-gates.sh");
const dir = mkdtempSync(join(tmpdir(), "yen-overlay-recurrence-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

function put(path: string, text: string) {
	mkdirSync(dirname(join(dir, path)), { recursive: true });
	writeFileSync(join(dir, path), text);
}

function gate(...args: string[]) {
	const r = spawnSync("/bin/bash", [GATE, ...args], { encoding: "utf8" });
	const [report = "", failures = ""] = r.stdout.split(
		"X Overlay recurrence gate failure\n",
	);
	return {
		report,
		// Each failure starts a line; an indented line explains the one before it.
		failures: failures.split("\n").filter((l) => /^\S/.test(l)),
		status: r.status,
	};
}

const TIMER = (name: string, every = 5) =>
	`${name} = Timer.scheduledTimer(withTimeInterval: ${every}, repeats: true) { _ in }`;

describe("overlay recurrence gates", () => {
	test("the app's sources pass, and the scan reaches them", () => {
		const { failures, report, status } = gate();
		expect(failures).toEqual([]);
		expect(status).toBe(0);
		const receipt = /^RECEIPT .*swift_sources=(\d+) .*result=PASS$/m.exec(
			report,
		);
		expect(Number(receipt?.[1])).toBeGreaterThan(250);
	});

	test("a source folder that does not exist fails", () => {
		const { report, status } = gate("--sources-dir", join(dir, "absent"));
		expect(report).toContain("over an empty scan set");
		expect(report).not.toContain("result=PASS");
		expect(status).toBe(1);
	});

	test("each fault is named, and nothing beside it", () => {
		put(
			"Sources/Print.swift",
			`func example() {
    let message = "print(a string)"
    // print("a comment")
    /* outer
       /* nested */
       print("a nested comment")
    */
    logger.print("a method")
    let block = """
    print("a multiline string")
    """
    let raw = #"print("a raw string")"#
    let rawBlock = #"""
    print("a raw multiline string")
    """#
    #if DEBUG
    print("debug only")
    #endif
    Swift.print("in a release")
}
`,
		);
		put(
			"Sources/Timers.swift",
			`${TIMER("bare")}
${"// far from the next line\n".repeat(12)}
self.kept = Timer.scheduledTimer(withTimeInterval: 5, repeats: true) { _ in
    _ = Date()
}
self.kept!.tolerance = 0.5
let local: Timer = Timer.scheduledTimer(withTimeInterval: 10, repeats: true) { _ in }
local.tolerance = 1.0
`,
		);
		// The window of a pane is nil or the old one while AppKit moves its tab.
		put(
			"Sources/Owner.swift",
			`let a = surface.window?.windowController as? BaseTerminalController
let b = self.focusedSurface.window!.windowController as! BaseTerminalController
let c = BaseTerminalController.controller(owning: surface)
let d = window.windowController as? BaseTerminalController
let e = NSApp.keyWindow?.windowController as? BaseTerminalController
surface.window?.makeKeyAndOrderFront(nil)
`,
		);
		put("Sources/Large.swift", "let value = 1\n".repeat(60));
		put(
			"prepare-engine.sh",
			`${"# line\n".repeat(60)}python3 - "$NEW_PATCH" << 'PATCHPY'\nprint('x')\nPATCHPY\n`,
		);
		const { failures, report, status } = gate(
			"--sources-dir",
			join(dir, "Sources"),
			"--engine-driver",
			join(dir, "prepare-engine.sh"),
			"--god-file-threshold",
			"50",
		);
		const lookup = "surface-derived controller lookup: Owner.swift: ";
		expect(failures).toEqual([
			'unallowlisted non-DEBUG print: Print.swift | Swift.print("in a release") count 1 baseline 0',
			"scheduled timers without tolerance: Timers.swift | bare | Timer.scheduledTimer(withTimeInterval: 5, repeats: true) count 1 baseline 0",
			`${lookup}1: surface.window?.windowController as? BaseTerminalController`,
			`${lookup}2: focusedSurface.window!.windowController as! BaseTerminalController`,
			"prepare-engine Python heredoc inventory drift: NEW_PATCH count 1 baseline 0",
		]);
		expect(status).toBe(1);
		// Length is a warning only.
		expect(report.match(/^WARN .*$/gm)).toEqual([
			expect.stringContaining("Large.swift has 60 lines"),
			expect.stringContaining("prepare-engine.sh has 63 lines"),
		]);
	});

	test("an allowed site covers that call alone, and must still exist", () => {
		put(
			"listed/Site.swift",
			`print("kept | with a pipe")\nprint("new")\n${TIMER("newTimer", 10)}\n`,
		);
		put(
			"lists/non-debug-print-sites.txt",
			'# path|call|note\nSite.swift|print("kept | with a pipe")|note\nSite.swift|print("old")|note\n',
		);
		put(
			"lists/timer-without-tolerance-sites.txt",
			"Site.swift|oldTimer|Timer.scheduledTimer(withTimeInterval: 5, repeats: true)|note\n",
		);
		put(
			"lists/surface-owner-lookup-sites.txt",
			"Site.swift|pane.surface.window?.windowController as? BaseTerminalController|note\n",
		);
		const { failures } = gate(
			"--sources-dir",
			join(dir, "listed"),
			"--allowlist-dir",
			join(dir, "lists"),
		);
		expect(failures).toEqual([
			'unallowlisted non-DEBUG print: Site.swift | print("new") count 1 baseline 0',
			'unallowlisted non-DEBUG print: stale allowlist site Site.swift | print("old") count 1 current 0',
			"scheduled timers without tolerance: Site.swift | newTimer | Timer.scheduledTimer(withTimeInterval: 10, repeats: true) count 1 baseline 0",
			"scheduled timers without tolerance: stale allowlist site Site.swift | oldTimer | Timer.scheduledTimer(withTimeInterval: 5, repeats: true) count 1 current 0",
			"surface-derived controller lookup: stale allowlist site Site.swift | pane.surface.window?.windowController as? BaseTerminalController",
		]);
	});
});

test("overlay views use the current onChange forms", () => {
	// The one-parameter closure runs with the view's values from before the
	// change; the forms with 2 and with no parameters run with the new ones.
	const old =
		/\.onChange\(of:[^\n]*?(?:,\s*perform:|\)\s*\{\s*[A-Za-z_][A-Za-z0-9_]*\s+in\b)/;
	for (const [call, isOld] of [
		[".onChange(of: query) { newValue in", true],
		[".onChange(of: query) { _ in", true],
		[".onChange(of: query, perform: sync)", true],
		[".onChange(of: query) { _, newValue in", false],
		[".onChange(of: query) {", false],
	] as const)
		expect(old.test(call), call).toBe(isOld);

	const root = join(repoRoot, "yen-terminal/overlays/macos/Sources");
	const calls = (readdirSync(root, { recursive: true }) as string[])
		.filter((path) => path.endsWith(".swift"))
		.flatMap((path) =>
			readFileSync(join(root, path), "utf8")
				.split("\n")
				.map((line, i) => ({ at: `${path}:${i + 1}`, line })),
		)
		.filter(({ line }) => line.includes(".onChange(of:"));
	expect(calls.length).toBeGreaterThan(10);
	expect(calls.filter(({ line }) => old.test(line))).toEqual([]);
});
