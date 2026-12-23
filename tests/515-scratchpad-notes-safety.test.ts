import { describe, expect, test } from "bun:test";
import {
	chmodSync,
	lstatSync,
	mkdirSync,
	readdirSync,
	readFileSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { SwiftProgram } from "./fixtures/swift-program";

// Builds the Scratchpad's own storage and persistence sources around the few
// controller members they use, and drives them against real files: the notes
// file is never replaced unless the user edited the text, and a file the
// Scratchpad could not read is kept.

const scratchpad = "yen-terminal/overlays/macos/Sources/Features/Scratchpad";
const program = new SwiftProgram(
	[
		`${scratchpad}/ScratchpadStorage.swift`,
		`${scratchpad}/ScratchpadPersistence.swift`,
	],
	() => `
import Foundation

@MainActor
final class ScratchpadController {
    var text = "" {
        didSet {
            guard !isLoadingPersistedText else { return }
            scheduleSave()
        }
    }
    let storage: ScratchpadStorage
    var saveWorkItem: DispatchWorkItem?
    var isLoadingPersistedText = false
    var hasLoadedPersistedText = false
    nonisolated(unsafe) var savedText: String?
    let persistenceQueue = DispatchQueue(label: "scratchpad-test")
    init(storage: ScratchpadStorage) { self.storage = storage }
}

try MainActor.assumeIsolated {
    let file = URL(fileURLWithPath: CommandLine.arguments[1])
    let pad = ScratchpadController(storage: ScratchpadStorage(fileURL: file))
    for step in CommandLine.arguments.dropFirst(2) {
        let parts = step.split(separator: "=", maxSplits: 1).map(String.init)
        switch parts[0] {
        case "open": pad.loadPersistedTextIfNeeded()
        case "type": pad.text = parts[1]
        case "close":
            pad.flushPendingSave()
            pad.persistenceQueue.sync {}
        case "quit": pad.flushPendingSave(blocking: true)
        case "outside": try Data(parts[1].utf8).write(to: file)
        case "lock": try FileManager.default.setAttributes(
            [.posixPermissions: 0o500], ofItemAtPath: file.deletingLastPathComponent().path)
        case "unlock": try FileManager.default.setAttributes(
            [.posixPermissions: 0o700], ofItemAtPath: file.deletingLastPathComponent().path)
        default: fatalError(step)
        }
    }
}
print("done")
`,
);

let next = 0;
function folder(contents?: string | Uint8Array): string {
	const dir = join(program.root, `case-${next++}`);
	mkdirSync(dir);
	if (contents !== undefined) {
		writeFileSync(join(dir, "scratchpad.txt"), contents);
	}
	return dir;
}

function drive(dir: string, ...steps: string[]): void {
	expect(program.run([join(dir, "scratchpad.txt"), ...steps])).toBe("done\n");
}

const notes = (dir: string) =>
	readFileSync(join(dir, "scratchpad.txt"), "utf8");

describe("scratchpad notes file", () => {
	test.each(["close", "quit"])(
		"an edit is on disk after a %s, with no copy beside it",
		(end) => {
			const dir = folder("old");
			drive(dir, "open", "type=new", end);
			expect(notes(dir)).toBe("new");
			expect(readdirSync(dir)).toEqual(["scratchpad.txt"]);
		},
	);

	test("a close and a quit with no edit leave a change made outside", () => {
		const dir = folder("old");
		drive(dir, "open", "outside=from an editor", "close", "quit");
		expect(notes(dir)).toBe("from an editor");
	});

	test("a saved edit is not written again over a later outside change", () => {
		const dir = folder("old");
		drive(
			dir,
			"open",
			"type=mine",
			"close",
			"outside=from an editor",
			"close",
			"quit",
		);
		expect(notes(dir)).toBe("from an editor");
	});

	test("an edit after an outside change keeps the text it replaces", () => {
		const dir = folder("old");
		drive(
			dir,
			"open",
			"type=mine",
			"close",
			"outside=from a second copy",
			"type=mine again",
			"close",
			"type=mine at last",
			"quit",
		);
		expect(notes(dir)).toBe("mine at last");
		const kept = readdirSync(dir).filter((name) => name !== "scratchpad.txt");
		expect(kept).toEqual(["scratchpad-changed.txt"]);
		expect(readFileSync(join(dir, kept[0] ?? ""), "utf8")).toBe(
			"from a second copy",
		);
	});

	test("a save that fails leaves no copy behind", () => {
		const dir = folder();
		const away = join(dir, "away");
		mkdirSync(away);
		writeFileSync(join(away, "notes.txt"), "old");
		symlinkSync(join(away, "notes.txt"), join(dir, "scratchpad.txt"));
		// The target changes outside, and its folder takes no new file.
		chmodSync(away, 0o500);
		drive(dir, "open", "outside=theirs", "type=a", "close", "type=b", "quit");
		chmodSync(away, 0o700);
		expect(notes(dir)).toBe("theirs");
		expect(readdirSync(dir).sort()).toEqual(["away", "scratchpad.txt"]);
	});

	test("an outside change that cannot be kept is not replaced", () => {
		const dir = folder("old");
		drive(dir, "open", "outside=theirs", "type=mine", "lock", "quit", "unlock");
		expect(notes(dir)).toBe("theirs");
	});

	test("a failed save is tried again", () => {
		const dir = folder("old");
		drive(dir, "open", "type=new", "lock", "close", "unlock", "quit");
		expect(notes(dir)).toBe("new");
	});

	test("notes that are not UTF-8 survive the first edit", () => {
		const bytes = new Uint8Array([0x63, 0x61, 0x66, 0xe9, 0x0a]);
		const dir = folder(bytes);
		drive(dir, "open", "type=new", "close", "type=newer", "quit");
		expect(notes(dir)).toBe("newer");
		const kept = readdirSync(dir).filter((name) => name !== "scratchpad.txt");
		expect(kept).toEqual(["scratchpad-unreadable.txt"]);
		expect(new Uint8Array(readFileSync(join(dir, kept[0] ?? "")))).toEqual(
			bytes,
		);
	});

	test("a second unreadable file does not replace the first kept one", () => {
		const dir = folder(new Uint8Array([0xff]));
		writeFileSync(join(dir, "scratchpad-unreadable.txt"), "first");
		drive(dir, "open", "type=new", "quit");
		expect(notes(dir)).toBe("new");
		expect(readFileSync(join(dir, "scratchpad-unreadable.txt"), "utf8")).toBe(
			"first",
		);
		expect(
			new Uint8Array(readFileSync(join(dir, "scratchpad-unreadable-2.txt"))),
		).toEqual(new Uint8Array([0xff]));
	});

	test("a linked notes file stays a link and its target gets the edit", () => {
		const dir = folder();
		const target = join(dir, "synced.txt");
		writeFileSync(target, "old");
		symlinkSync(target, join(dir, "scratchpad.txt"));
		drive(dir, "open", "type=new", "quit");
		expect(lstatSync(join(dir, "scratchpad.txt")).isSymbolicLink()).toBe(true);
		expect(readFileSync(target, "utf8")).toBe("new");
	});

	test("a quit before the first open writes nothing", () => {
		const dir = folder("old");
		drive(dir, "type=new", "quit");
		expect(notes(dir)).toBe("old");
	});
});
