import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { swiftBlock } from "./fixtures/swift-block";

// In a persistent-session pane the pane's own pty runs the `zmx attach`
// client, so the engine's foreground pid always names zmx. The split header
// names the real program from the session's inner pty instead: the patched
// zmx daemon records that pty's path in `<UUID>.tty`, and the foreground
// process group of the pty is read from a process that has it as its
// controlling terminal. The read runs on the existing signals, off the main
// actor, and needs no poll, no subprocess and no zmx change. These are source
// contracts, read from the overlay because nothing compiles here.

const repoRoot = process.cwd();
const macos = join(repoRoot, "yen-terminal/overlays/macos");
const source = readFileSync(
	join(macos, "Sources/Features/Splits/PaneActivity.swift"),
	"utf8",
);
const activity = swiftBlock(source, "enum PaneActivity: Hashable");
const session = swiftBlock(source, "enum SessionForeground");
const reader = swiftBlock(source, "struct PaneActivityReader");

describe("a session pane names its real foreground program", () => {
	test("the source of the read depends on the pane kind", () => {
		const of = swiftBlock(
			activity,
			"static func of(remote: Bool, session: Bool)",
		);
		expect(of).toMatch(/remote \? \.remote : session \? \.session : \.surface/);
		const current = swiftBlock(activity, "static func current(");
		expect(current).toContain("PaneSessionRecords.isLive(surface.id)");
		expect(current).toContain("SessionForeground.processName(paneID:");
	});

	test("the session read runs off the main actor", () => {
		expect(activity).toContain(
			"@MainActor static func current(_ surface: YEN.SurfaceView) async -> Self {",
		);
		const current = swiftBlock(activity, "static func current(");
		expect(current).toMatch(/await Task\.detached\(priority: \.utility\)/);
		const task = swiftBlock(reader, ".task(id: refreshKey)");
		expect(task).toContain("activity = await PaneActivity.current(surface)");
	});

	test("the read uses the daemon's tty record and never opens the pty", () => {
		const name = swiftBlock(session, "static func processName(");
		expect(name).toContain("PersistentSessions.ttyRecordPath(for: paneID");
		expect(name).toContain("innerTTYPath(fromRecord:");
		expect(name).toContain("stat(");
		expect(name).toContain("S_IFCHR");
		expect(session).not.toMatch(/\bopen\(path/);
		expect(session).not.toContain("tcgetpgrp");
	});

	test("the record is held to the engine's rule: only a /dev/tty path", () => {
		const path = swiftBlock(session, "static func innerTTYPath(fromRecord");
		expect(path).toContain('"/dev/tty"');
		const engine = readFileSync(
			join(repoRoot, "yen-terminal/overlays/src/termio/yen_session.zig"),
			"utf8",
		);
		expect(engine).toContain('std.mem.startsWith(u8, content, "/dev/tty")');
	});

	test("the foreground group comes from the pty's processes", () => {
		const group = swiftBlock(session, "static func foregroundProcessGroup(");
		expect(group).toContain("proc_listpids(UInt32(PROC_TTY_ONLY)");
		expect(group).toContain("PROC_PIDTBSDINFO");
		expect(group).toContain("e_tpgid");
	});

	test("no subprocess, no zmx call and no new timer", () => {
		for (const gone of ["Process(", "zmxPath", '"list"', "Timer"])
			expect(session, gone).not.toContain(gone);
		expect(swiftBlock(source, "enum PaneActivityRefresh")).toContain(
			"static let settleDelays: [Duration] = [.milliseconds(500), .seconds(2)]",
		);
	});

	test("native tests cover the rules", () => {
		const tests = readFileSync(
			join(macos, "Tests/Splits/SplitPaneLabelRulesTests.swift"),
			"utf8",
		);
		for (const name of [
			"PaneActivity.ForegroundSource.of(",
			"SessionForeground.innerTTYPath(fromRecord:",
			"SessionForeground.foregroundProcessGroup(ofTTY:",
			"SessionForeground.processName(paneID:",
		])
			expect(tests, name).toContain(name);
	});
});
