import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

// The engine polls termios every 200 ms for the focused pane, to detect a
// password prompt. For a persistent pane it reads the session's inner pty,
// whose path the zmx daemon records in `<ZMX_DIR>/<name>.tty`. Reading that
// record and opening the pty on every tick cost 6 system calls per tick; the
// poll now keeps the descriptor between ticks and checks the record with one
// stat. It reopens when the record changes (a re-created session has another
// pty), when a read fails, and closes when the timer stops or the thread data
// is torn down. Nothing compiles here, so these are source contracts; the
// Zig tests in yen_session.zig prove the reopen and close paths.

const repoRoot = process.cwd();
const patchesDir = join(repoRoot, "scripts/lib/engine-prep/patches");
const sessionZig = join(
	repoRoot,
	"yen-terminal/overlays/src/termio/yen_session.zig",
);

function read(path: string): string {
	return readFileSync(path, "utf8");
}

describe("persistent session termios poll", () => {
	test("the poll uses the kept descriptor and never reads the record per tick", () => {
		const poll = read(join(patchesDir, "persistent-session-termios-poll.new"));
		expect(poll).not.toContain("openInnerTty(");
		expect(poll).not.toContain("posix.system.close(");
		expect(poll).toContain("exec.yen_inner_tty.descriptor(tty_file)");
		expect(poll).toContain(
			".master = yen_inner_fd orelse exec.read_thread_fd,",
		);
		expect(poll).toContain(
			"defer if (!exec.termios_timer_running) exec.yen_inner_tty.close();",
		);
		const afterCatch = poll.slice(
			poll.indexOf("}).getMode() catch |err| err: {"),
		);
		expect(afterCatch).toContain("exec.yen_inner_tty.close();");
	});

	test("the thread data owns the descriptor and closes it at teardown", () => {
		const field = read(
			join(patchesDir, "persistent-session-threaddata-field.new"),
		);
		expect(field).toContain(
			'yen_inner_tty: @import("yen_session.zig").InnerTty = .{},',
		);
		const deinit = field.slice(
			field.indexOf("pub fn deinit(self: *ThreadData"),
		);
		expect(deinit).toContain("self.yen_inner_tty.close();");
		const old = read(
			join(patchesDir, "persistent-session-threaddata-field.old"),
		);
		expect(old).toContain(
			"pub fn deinit(self: *ThreadData, alloc: Allocator) void {",
		);
	});

	test("the session module keeps one descriptor keyed by the record's stat", () => {
		const source = read(sessionZig);
		const start = source.indexOf("pub const InnerTty = struct");
		expect(start).toBeGreaterThanOrEqual(0);
		const innerTty = source.slice(start, source.indexOf("\n};\n", start));
		expect(innerTty).toContain("pub fn descriptor(");
		expect(innerTty).toContain("pub fn close(");
		expect(source).toContain("pub fn recordStamp(");
		expect(source).toContain("std.c.stat(");
		expect(source).toMatch(
			/test "InnerTty keeps its descriptor until the record changes"/,
		);
		expect(source).toMatch(
			/test "InnerTty closes on a missing record and reopens after close"/,
		);
		expect(source).toMatch(
			/test "recordStamp changes when zmx rewrites the record"/,
		);
	});
});
