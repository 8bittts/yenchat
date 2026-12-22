import Foundation

enum ScratchpadStorageError: Error {
    case invalidUTF8
}

struct ScratchpadStorage: Sendable {
    static var directoryName: String {
        Bundle.main.bundleIdentifier ?? "com.yenchat.yen"
    }
    static let fileName = "scratchpad.txt"
    static let starterText = """
This is my YENpad. There are many like it, but this one is mine.

- ⌘C to copy
- ⌘V to paste
- Highlight text to auto-copy (when enabled in Settings)
- GLHF!
"""

    let fileURL: URL

    static func defaultStorage() -> ScratchpadStorage {
        let fileManager = FileManager.default
        let applicationSupport = fileManager.urls(for: .applicationSupportDirectory, in: .userDomainMask).first
            ?? URL(fileURLWithPath: NSHomeDirectory()).appendingPathComponent("Library/Application Support", isDirectory: true)
        let directoryURL = applicationSupport.appendingPathComponent(directoryName, isDirectory: true)
        return ScratchpadStorage(fileURL: directoryURL.appendingPathComponent(fileName, isDirectory: false))
    }

    func load() throws -> String {
        guard FileManager.default.fileExists(atPath: fileURL.path) else { return Self.starterText }
        let data = try Data(contentsOf: fileURL)
        guard let text = String(data: data, encoding: .utf8) else {
            throw ScratchpadStorageError.invalidUTF8
        }
        return text
    }

    /// `known` is the text this copy of the app last read or wrote. Any other
    /// text in the file is someone else's change, so a copy of it is kept.
    func save(_ text: String, replacing known: String? = nil) throws {
        let directoryURL = fileURL.deletingLastPathComponent()
        try FileManager.default.createDirectory(at: directoryURL, withIntermediateDirectories: true, attributes: nil)
        var kept: URL?
        if let current = try? load() {
            if let known, current != known, current != text, !current.isEmpty,
               FileManager.default.fileExists(atPath: fileURL.path) {
                let copy = unusedURL(suffix: "changed")
                try Data(current.utf8).write(to: copy, options: .atomic)
                kept = copy
            }
        } else {
            // Keeps the bytes the Scratchpad cannot show. A failure throws, so
            // the write that would replace the file does not run.
            try FileManager.default.moveItem(at: fileURL, to: unusedURL(suffix: "unreadable"))
        }
        do {
            // An atomic write replaces a link with a plain file.
            try Data(text.utf8).write(to: fileURL.resolvingSymlinksInPath(), options: .atomic)
        } catch {
            if let kept { try? FileManager.default.removeItem(at: kept) }
            throw error
        }
    }

    /// A file name beside the notes file that nothing uses yet.
    private func unusedURL(suffix: String) -> URL {
        let base = fileURL.deletingPathExtension().lastPathComponent + "-" + suffix
        let directoryURL = fileURL.deletingLastPathComponent()
        var number = 1
        var target = directoryURL.appendingPathComponent("\(base).txt", isDirectory: false)
        while FileManager.default.fileExists(atPath: target.path) {
            number += 1
            target = directoryURL.appendingPathComponent("\(base)-\(number).txt", isDirectory: false)
        }
        return target
    }
}
