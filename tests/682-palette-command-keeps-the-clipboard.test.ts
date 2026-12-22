import { afterAll, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { swiftBlock } from "./fixtures/swift-block";

// The palette and the sidebar's Hosts rows type a command through a paste. The
// user's own copy must come back after it, also when 2 commands follow each
// other faster than the clipboard is given back.

const overlay = "yen-terminal/overlays/macos/Sources";
const root = mkdtempSync(join(tmpdir(), "yen-palette-clipboard-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));

test("the user's clipboard comes back after each typed command", () => {
	const signature =
		"static func insertCommand(_ command: String, into surfaceView: YEN.SurfaceView)";
	const source = readFileSync(
		`${overlay}/Features/Command Palette/TerminalCommandPaletteDispatch.swift`,
		"utf8",
	);
	// A private pasteboard, so the test never touches the user's own.
	const body = swiftBlock(source, signature).replace(
		"NSPasteboard.general",
		"board",
	);
	expect(body).toContain("= board");
	const driver = join(root, "main.swift");
	writeFileSync(
		driver,
		`import AppKit

nonisolated(unsafe) let board = NSPasteboard.withUniqueName()
nonisolated(unsafe) var typed: [String] = []
enum YEN {
    @MainActor final class SurfaceView {
        func paste(_ sender: Any?) { typed.append(board.string(forType: .string) ?? "") }
    }
}
@MainActor enum Palette {
    ${signature} ${body}
}
@MainActor func copy(_ text: String) {
    board.clearContents()
    board.setString(text, forType: .string)
}
@MainActor func say(_ name: String) {
    RunLoop.main.run(until: Date() + 1)
    print(name, typed, board.string(forType: .string) ?? "nothing")
    typed = []
}
@MainActor func run() {
    let surface = YEN.SurfaceView()
    copy("mine")
    Palette.insertCommand("ls", into: surface)
    say("1 command:")
    Palette.insertCommand("cd ..", into: surface)
    Palette.insertCommand("pwd", into: surface)
    say("2 commands:")
    Palette.insertCommand("make", into: surface)
    copy("newer")
    say("a newer copy:")
}
MainActor.assumeIsolated { run() }
board.releaseGlobally()
`,
	);
	const program = join(root, "run");
	const built = spawnSync(
		"/usr/bin/xcrun",
		[
			"swiftc",
			"-swift-version",
			"5",
			"-suppress-warnings",
			"-module-cache-path",
			join(root, "modules"),
			"-o",
			program,
			driver,
			`${overlay}/Helpers/ClipboardRestore.swift`,
		],
		{ encoding: "utf8" },
	);
	expect(built.status, built.stderr).toBe(0);
	const ran = spawnSync(program, [], { encoding: "utf8" });
	expect(ran.status, ran.stderr).toBe(0);
	expect(ran.stdout.trim().split("\n")).toEqual([
		'1 command: ["ls"] mine',
		'2 commands: ["cd ..", "pwd"] mine',
		'a newer copy: ["make"] newer',
	]);
}, 120_000);
