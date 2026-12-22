import { afterAll, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

// Settings waits a moment before it writes an edit or plays a sound, so a burst
// of changes makes one action. An action that ran, was replaced or was canceled
// must leave nothing in memory.

const root = mkdtempSync(join(tmpdir(), "yen-delayed-work-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));

const driver = `
import Foundation

final class Token {}

@MainActor func wait(until done: () -> Bool) {
    let end = Date().addingTimeInterval(10)
    while !done(), Date() < end { RunLoop.main.run(until: Date().addingTimeInterval(0.02)) }
}

@MainActor final class Driver {
    let action = DebouncedAction()
    var ran: [Int] = []
    weak var replaced: Token?
    weak var fired: Token?
    weak var canceled: Token?

    func burst() {
        for step in 1...5 {
            let token = Token()
            if step == 5 { fired = token } else { replaced = token }
            action.schedule(after: 0.06) {
                withExtendedLifetime(token) { self.ran.append(step) }
                print("pending while it runs \\(self.action.isPending)")
            }
        }
    }

    func cancelOne() {
        let token = Token()
        canceled = token
        action.schedule(after: 0.01) { withExtendedLifetime(token) { self.ran.append(6) } }
        action.cancel()
    }
}

MainActor.assumeIsolated {
    let driver = Driver()
    driver.burst()
    print("pending \\(driver.action.isPending)")
    wait { !driver.ran.isEmpty }
    print("ran \\(driver.ran) pending \\(driver.action.isPending)")
    driver.cancelOne()
    print("pending \\(driver.action.isPending)")
    // An action can schedule the next one.
    driver.action.schedule(after: 0.01) { driver.action.schedule(after: 0.01) { driver.ran.append(7) } }
    wait { driver.ran.contains(7) }
    print("ran \\(driver.ran)")
    wait { driver.replaced == nil && driver.fired == nil && driver.canceled == nil }
    print("kept \\(driver.replaced != nil) \\(driver.fired != nil) \\(driver.canceled != nil)")
}
`;

test("a burst makes one action, and no action stays in memory", () => {
	const main = join(root, "main.swift");
	const binary = join(root, "delayed");
	writeFileSync(main, driver);
	const built = spawnSync(
		"/usr/bin/xcrun",
		[
			"swiftc",
			"-swift-version",
			"5",
			"-module-cache-path",
			join(root, "modules"),
			"-o",
			binary,
			join(
				process.cwd(),
				"yen-terminal/overlays/macos/Sources/Features/Settings/DebouncedAction.swift",
			),
			main,
		],
		{ encoding: "utf8" },
	);
	expect(built.status, built.stderr).toBe(0);

	const ran = spawnSync(binary, { encoding: "utf8" });
	expect(ran.stdout.trim().split("\n"), ran.stderr).toEqual([
		"pending true",
		"pending while it runs false",
		"ran [5] pending false",
		"pending false",
		"ran [5, 7]",
		"kept false false false",
	]);
}, 300_000);
