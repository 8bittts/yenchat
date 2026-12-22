import { describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import {
	chmodSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	realpathSync,
	rmSync,
	statSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

// A crash record holds part of the app's memory, so it can hold terminal text.
// The engine writes it as 0644 in a 0755 folder under ~/.local/state/yen, and
// its pending copy under ~/.cache/yen. macOS puts every account in the `staff`
// group and many home folders are open to it, so YEN's own two folders must
// keep other accounts out (_docs/04-security.md -> Crash records).

const SOURCES = join(process.cwd(), "yen-terminal/overlays/macos/Sources");
const read = (path: string) => readFileSync(join(SOURCES, path), "utf8");

/** One member of a Swift type, from its signature to its closing brace. */
function member(source: string, signature: string): string {
	const start = source.indexOf(signature);
	expect(start, `${signature} is missing`).toBeGreaterThanOrEqual(0);
	const end = source.indexOf("\n    }\n", start);
	expect(end).toBeGreaterThan(start);
	return source.slice(start, end + 7);
}

const mode = (path: string) => statSync(path).mode & 0o777;

function build(root: string): string {
	const source = read("Features/Sessions/PersistentSessions.swift");
	const file = join(root, "main.swift");
	const binary = join(root, "secure");
	writeFileSync(
		file,
		`import Foundation
enum PersistentSessions {
    ${member(source, "nonisolated static func secureUserFolders(")}
    ${member(source, "nonisolated private static func makePrivate(")}
}
let state = CommandLine.arguments.dropFirst(2).first
PersistentSessions.secureUserFolders(
    home: CommandLine.arguments[1],
    environment: state.map { ["XDG_STATE_HOME": $0] } ?? [:]
)
`,
	);
	const built = spawnSync("/usr/bin/xcrun", ["swiftc", "-o", binary, file], {
		encoding: "utf8",
	});
	expect(built.status, built.stderr).toBe(0);
	return binary;
}

describe("YEN's state and cache folders", () => {
	test("keep other accounts away from the crash records", () => {
		const root = realpathSync(mkdtempSync(join(tmpdir(), "yen-private-")));
		try {
			const binary = build(root);
			const secure = (...args: string[]) =>
				expect(spawnSync(binary, args).status).toBe(0);

			// A Mac that already holds a record an earlier crash left open.
			const used = join(root, "used");
			const crash = join(used, ".local/state/yen/crash");
			const pending = join(used, ".cache/yen/sentry");
			for (const folder of [crash, pending])
				mkdirSync(folder, { recursive: true });
			writeFileSync(join(crash, "a.yencrash"), "memory");
			for (const folder of [".local/state/yen", ".cache/yen"])
				chmodSync(join(used, folder), 0o755);
			secure(used);
			expect(mode(join(used, ".local/state/yen"))).toBe(0o700);
			expect(mode(join(used, ".cache/yen"))).toBe(0o700);
			expect(readFileSync(join(crash, "a.yencrash"), "utf8")).toBe("memory");
			// Folders YEN shares with other software keep their modes.
			expect(mode(join(used, ".local/state"))).toBe(0o755);
			expect(mode(join(used, ".cache"))).toBe(0o755);

			// A fresh account: the folders are private before the first crash.
			const fresh = join(root, "fresh");
			mkdirSync(fresh);
			secure(fresh);
			expect(mode(join(fresh, ".local/state/yen"))).toBe(0o700);
			expect(mode(join(fresh, ".cache/yen"))).toBe(0o700);

			// The engine follows XDG_STATE_HOME, so the repair does too.
			const moved = join(root, "moved");
			mkdirSync(join(moved, "yen/crash"), { recursive: true });
			chmodSync(join(moved, "yen"), 0o755);
			secure(fresh, moved);
			expect(mode(join(moved, "yen"))).toBe(0o700);

			// A folder the user linked elsewhere is not YEN's to change.
			const linked = join(root, "linked");
			const target = join(root, "target");
			mkdirSync(join(linked, ".local/state"), { recursive: true });
			mkdirSync(target);
			chmodSync(target, 0o755);
			symlinkSync(target, join(linked, ".local/state/yen"));
			secure(linked);
			expect(mode(target)).toBe(0o755);
		} finally {
			rmSync(root, { recursive: true, force: true });
		}
	}, 120_000);

	test("are repaired at every launch", () => {
		const launch = member(
			read("App/AppDelegate.swift"),
			"func applicationDidFinishLaunching(",
		);
		expect(launch).toContain("PersistentSessions.secureUserFolders()");
	});
});
