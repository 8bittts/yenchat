import { describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";

// The persistent-session command wrapper (src/termio/yen_session.zig) depends
// only on std, so its Zig unit tests run standalone here instead of waiting for
// a full engine build. Zig is a release prerequisite; a machine without it must
// acknowledge that this check did not run.

const source = join(
	import.meta.dir,
	"..",
	"yen-terminal/overlays/src/termio/yen_session.zig",
);

describe("yen_session.zig", () => {
	test("its Zig unit tests pass", () => {
		const zig = spawnSync("zig", ["version"], { encoding: "utf8" });
		if (zig.status !== 0) {
			expect(
				process.env.YEN_ALLOW_MISSING_ZIG,
				"zig not found — install the pinned toolchain, or set YEN_ALLOW_MISSING_ZIG=1 to acknowledge this check did not run",
			).toBe("1");
			return;
		}

		const result = spawnSync("zig", ["test", "-lc", source], {
			encoding: "utf8",
			timeout: 240_000,
		});
		const out = `${result.stdout}${result.stderr}`;
		expect(result.status, out).toBe(0);
		const passed = out.match(/All (\d+) tests passed/);
		expect(passed, out).not.toBeNull();
		expect(Number(passed?.[1])).toBeGreaterThanOrEqual(14);
	}, 300_000);
});

// The engine polls termios every 200 ms for the focused pane, to detect a
// password prompt. For a persistent pane it reads the session's inner pty,
// whose path the zmx daemon records in `<ZMX_DIR>/<name>.tty`. The poll keeps
// the descriptor between ticks and closes it when a read fails, the timer
// stops or the thread data is torn down. The Zig tests above prove the kept
// descriptor itself; its 2 call sites are patches of the engine that no test
// here compiles, so these read the patch text.
const patch = (name: string) =>
	readFileSync(
		join(import.meta.dir, "../scripts/lib/engine-prep/patches", name),
		"utf8",
	);

describe("persistent session termios poll", () => {
	test("the poll uses the kept descriptor and never reads the record per tick", () => {
		const poll = patch("persistent-session-termios-poll.new");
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
		const field = patch("persistent-session-threaddata-field.new");
		expect(field).toContain(
			'yen_inner_tty: @import("yen_session.zig").InnerTty = .{},',
		);
		const deinit = field.slice(
			field.indexOf("pub fn deinit(self: *ThreadData"),
		);
		expect(deinit).toContain("self.yen_inner_tty.close();");
		const old = patch("persistent-session-threaddata-field.old");
		expect(old).toContain(
			"pub fn deinit(self: *ThreadData, alloc: Allocator) void {",
		);
	});
});
