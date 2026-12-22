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

    func save(_ text: String) throws {
        let directoryURL = fileURL.deletingLastPathComponent()
        try FileManager.default.createDirectory(at: directoryURL, withIntermediateDirectories: true, attributes: nil)
        if (try? load()) == nil { try setAsideUnreadableFile() }
        // An atomic write replaces a link with a plain file.
        try Data(text.utf8).write(to: fileURL.resolvingSymlinksInPath(), options: .atomic)
    }

    /// Keeps the bytes of a notes file the Scratchpad cannot show. A failure
    /// throws, so the save that would replace the file does not run.
    private func setAsideUnreadableFile() throws {
        let base = fileURL.deletingPathExtension().lastPathComponent + "-unreadable"
        let directoryURL = fileURL.deletingLastPathComponent()
        var number = 1
        var target = directoryURL.appendingPathComponent("\(base).txt", isDirectory: false)
        while FileManager.default.fileExists(atPath: target.path) {
            number += 1
            target = directoryURL.appendingPathComponent("\(base)-\(number).txt", isDirectory: false)
        }
        try FileManager.default.moveItem(at: fileURL, to: target)
    }
}
