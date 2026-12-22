import { afterAll, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

// Settings waits a moment before it writes an edit or plays a sound, so a burst
// of changes makes one action. An action that ran or was replaced must leave
// nothing in memory.

const settings = join(
	process.cwd(),
	"yen-terminal/overlays/macos/Sources/Features/Settings",
);
const root = mkdtempSync(join(tmpdir(), "yen-delayed-work-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));

const driver = `
import Foundation

@MainActor
final class NotificationSoundManager {
    static let shared = NotificationSoundManager()
    var played = 0
    func playPreview(soundName: String) { played += 1 }
    func stopPreview() {}
}

MainActor.assumeIsolated {
    let coordinator = NotificationSoundPreviewCoordinator()
    for _ in 0..<5 { coordinator.preview("Pop") }
    let end = Date().addingTimeInterval(10)
    while coordinator.hasPendingPreview, Date() < end {
        RunLoop.main.run(until: Date().addingTimeInterval(0.02))
    }
    print("played \\(NotificationSoundManager.shared.played)")
}
`;

test("a burst of sound previews plays once and leaks no work item", () => {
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
			join(settings, "NotificationSoundPreviewCoordinator.swift"),
			main,
		],
		{ encoding: "utf8" },
	);
	expect(built.status, built.stderr).toBe(0);

	const ran = spawnSync("/usr/bin/leaks", ["--atExit", "--", binary], {
		encoding: "utf8",
	});
	expect(ran.stdout).toContain("played 1\n");
	expect(ran.stdout).toContain("leaks for");
	expect(ran.stdout).not.toContain("DispatchWorkItem");
}, 300_000);
