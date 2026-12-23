import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import {
	mkdtempSync,
	readFileSync,
	realpathSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

// Undo can bring a closed pane back until its undo time ends, and the pane can
// be closed again after that. A pane is judged by its last close: its session
// and its remote identity stay while undo can still bring it back, and a new
// pane counts before its session has a socket. The app's own code runs here.

const root = join(import.meta.dir, "..");
const sessions = join(
	root,
	"yen-terminal/overlays/macos/Sources/Features/Sessions",
);
const read = (name: string) => readFileSync(join(sessions, name), "utf8");
const work = realpathSync(mkdtempSync(join(tmpdir(), "yen-650-")));
const binary = join(work, "departures");

function piece(source: string, pattern: RegExp): string {
	const found = pattern.exec(source)?.[0];
	expect(found, String(pattern)).toBeDefined();
	return found ?? "";
}

const driver = () => `
import AppKit
import os

enum YEN {
    struct SurfaceConfiguration {
        var environmentVariables: [String: String] = [:]
        var command: String?
    }
}
func isRunningUnderXCTest() -> Bool { false }
class BaseTerminalController: NSWindowController {
    struct Pane { let id: UUID }
    var surfaceTree: [Pane] = []
}
${piece(read("PaneSessionState.swift"), /^enum PaneSessionRecords \{[\s\S]*?\n\}\n/m)}
enum RemotePanes {
    struct Registry { var identities: [UUID: String] = [:] }
    nonisolated static let registry = OSAllocatedUnfairLock(initialState: Registry())
    static func prepare(_ config: inout YEN.SurfaceConfiguration, paneID: UUID) {}
    nonisolated static func identity(for paneID: UUID) -> String? { registry.withLock { $0.identities[paneID] } }
${piece(read("RemotePanes.swift"), /^ {4}(?:nonisolated )?static func (?:paneLeftTree|forget)\([\s\S]*?\n {4}\}\n/m)}
}

/// Every pane has an undo time of 2 s, and the grace adds 2 s to it.
@main struct Driver {
    static let undo = 2.0
    static let folder = CommandLine.arguments[1]
    static var open: Set<UUID> = []
    static var closed: [UUID: [Date]] = [:]

    static func at(_ seconds: Double, _ action: @escaping @MainActor () -> Void) {
        DispatchQueue.main.asyncAfter(deadline: .now() + seconds, execute: action)
    }
    static func socket(_ pane: UUID) {
        FileManager.default.createFile(atPath: folder + "/" + pane.uuidString, contents: nil)
    }
    static func leave(_ pane: UUID, clientEnded: Bool = false) {
        open.remove(pane)
        PersistentSessions.paneLeftTree(
            pane, clientEnded: clientEnded, undoExpiration: .seconds(undo), socketDirectory: folder,
            isStillPresent: { open.contains($0) }, close: { closed[$0, default: []].append(Date()) })
    }

    static func main() {
        let new = UUID(), again = UUID(), undone = UUID(), died = UUID(), remote = UUID(), gone = UUID()
        for pane in [again, undone, died] { socket(pane) }
        for pane in [new, again, undone, died] { PaneSessionRecords.setLive(pane, true) }
        for pane in [remote, gone] { RemotePanes.registry.withLock { $0.identities[pane] = "Studio" } }

        // Its shell is still starting when the tab closes.
        leave(new)
        at(1) { socket(new) }
        leave(gone)

        // Closed, undone and closed again; the second close is at 3 s.
        var second = Date.distantFuture
        for pane in [again, undone, died, remote] {
            leave(pane)
            at(1) { open.insert(pane) }
            at(3) {
                second = Date()
                leave(pane, clientEnded: pane == died)
            }
        }
        at(4.5) { open.formUnion([undone, remote]) }

        at(9) {
            let result: [String: Any] = [
                "newEnds": closed[new]?.count ?? 0,
                "againEnds": closed[again]?.count ?? 0,
                "againEndedInsideItsUndoTime": (closed[again]?.first ?? .distantFuture) < second + undo,
                "undoneEnds": closed[undone]?.count ?? 0,
                "undoneIsLive": PaneSessionRecords.isLive(undone),
                "diedEnds": closed[died]?.count ?? 0,
                "remoteIdentity": RemotePanes.identity(for: remote) ?? "forgotten",
                "goneIdentity": RemotePanes.identity(for: gone) ?? "forgotten",
            ]
            print(String(decoding: try! JSONSerialization.data(withJSONObject: result), as: UTF8.self))
            exit(0)
        }
        RunLoop.main.run()
    }
}
`;

let result: Record<string, unknown> = {};

beforeAll(() => {
	const source = join(work, "driver.swift");
	writeFileSync(source, driver());
	const built = spawnSync(
		"/usr/bin/xcrun",
		[
			...["swiftc", "-parse-as-library", "-default-isolation", "MainActor"],
			...["-module-cache-path", join(work, "modules"), "-o", binary, source],
			join(sessions, "PersistentSessions.swift"),
		],
		{ encoding: "utf8" },
	);
	expect(built.status, built.stderr).toBe(0);
	const ran = spawnSync(binary, [work], { encoding: "utf8", timeout: 60_000 });
	expect(ran.status, ran.stderr).toBe(0);
	result = JSON.parse(ran.stdout);
}, 300_000);

afterAll(() => rmSync(work, { recursive: true, force: true }));

describe("a pane that leaves its window", () => {
	test("ends its session although the session had no socket yet", () => {
		expect(result).toMatchObject({ newEnds: 1 });
	});

	test("keeps its session for the whole undo time of its last close, then ends it once", () => {
		expect(result).toMatchObject({
			againEnds: 1,
			againEndedInsideItsUndoTime: false,
		});
	});

	test("keeps its session and its state when a second undo brings it back", () => {
		expect(result).toMatchObject({ undoneEnds: 0, undoneIsLive: true });
	});

	test("keeps its session when the last close was its client that ended", () => {
		expect(result).toMatchObject({ diedEnds: 0 });
	});

	test("keeps its remote identity until undo can no longer bring it back", () => {
		expect(result).toMatchObject({
			remoteIdentity: "Studio",
			goneIdentity: "forgotten",
		});
	});
});
