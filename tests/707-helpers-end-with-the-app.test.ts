import { afterAll, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import {
	mkdtempSync,
	readdirSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

// Starts helpers with the shipped runner, cancels them and exits at once, as
// YEN does when it quits. Nothing is left then to stop a helper later.

const root = mkdtempSync(join(tmpdir(), "yen-helper-quit-"));
const helpers = 20;

const main = `
import Foundation

let folder = URL(filePath: CommandLine.arguments[1])
let tasks = (0..<${helpers}).map { index in
    Task {
        await HelperProcess.run("/bin/sh", ["-c", "echo $$ > new-\\(index); mv new-\\(index) pid-\\(index); exec /bin/sleep 120"],
                                environment: [:], directory: folder, timeout: .seconds(100))
    }
}
func started() -> Int {
    try! FileManager.default.contentsOfDirectory(atPath: folder.path).filter { $0.hasPrefix("pid-") }.count
}
while started() < tasks.count { usleep(10_000) }
tasks.forEach { $0.cancel() }
exit(0)
`;

const processIDs = () =>
	readdirSync(root)
		.filter((name) => name.startsWith("pid-"))
		.map((name) => Number(readFileSync(join(root, name), "utf8")));

const isRunning = (id: number) =>
	spawnSync("/bin/ps", ["-o", "comm=", "-p", String(id)], {
		encoding: "utf8",
	}).stdout.includes("sleep");

afterAll(() => {
	for (const id of processIDs()) if (isRunning(id)) process.kill(id, "SIGKILL");
	rmSync(root, { recursive: true, force: true });
});

test("a helper that is cancelled as YEN quits does not outlive it", async () => {
	const driver = join(root, "main.swift");
	writeFileSync(driver, main);
	const binary = join(root, "run");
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
			"yen-terminal/overlays/macos/Sources/Helpers/HelperProcess.swift",
			driver,
		],
		{ encoding: "utf8" },
	);
	expect(built.status, built.stderr).toBe(0);
	const ran = spawnSync(binary, [root], { encoding: "utf8", timeout: 90_000 });
	expect(ran.status, ran.stderr).toBe(0);

	const ids = processIDs();
	expect(ids).toHaveLength(helpers);
	// A signal that was sent ends `sleep` at once, but the Mac can be busy.
	for (let tries = 0; tries < 20 && ids.some(isRunning); tries += 1) {
		await Bun.sleep(100);
	}
	expect(ids.filter(isRunning)).toEqual([]);
}, 300_000);
