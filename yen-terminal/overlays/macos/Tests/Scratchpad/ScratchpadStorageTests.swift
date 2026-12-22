import Foundation
import Testing
@testable import YEN

struct ScratchpadStorageTests {
    @Test func directoryNameIsTheRunningBundleIdentifier() {
        #expect(ScratchpadStorage.directoryName == Bundle.main.bundleIdentifier)
    }

    @Test func loadMissingFileReturnsStarterText() throws {
        let url = FileManager.default.temporaryDirectory
            .appendingPathComponent(UUID().uuidString, isDirectory: true)
            .appendingPathComponent("scratchpad.txt", isDirectory: false)
        let storage = ScratchpadStorage(fileURL: url)

        #expect(try storage.load() == ScratchpadStorage.starterText)
    }

    @Test func loadExistingEmptyFileReturnsEmptyString() throws {
        let root = FileManager.default.temporaryDirectory
            .appendingPathComponent(UUID().uuidString, isDirectory: true)
        defer { try? FileManager.default.removeItem(at: root) }

        let url = root.appendingPathComponent("scratchpad.txt", isDirectory: false)
        let storage = ScratchpadStorage(fileURL: url)

        try storage.save("")

        #expect(try storage.load() == "")
    }

    @Test func saveOverwritesExistingContent() throws {
        let root = FileManager.default.temporaryDirectory
            .appendingPathComponent(UUID().uuidString, isDirectory: true)
        defer { try? FileManager.default.removeItem(at: root) }

        let url = root.appendingPathComponent("scratchpad.txt", isDirectory: false)
        let storage = ScratchpadStorage(fileURL: url)

        try storage.save("old")
        try storage.save("new\nsecond line")

        #expect(try storage.load() == "new\nsecond line")
    }

    @Test func loadUnreadableExistingFileThrowsInsteadOfReturningStarterText() throws {
        let root = FileManager.default.temporaryDirectory
            .appendingPathComponent(UUID().uuidString, isDirectory: true)
        defer { try? FileManager.default.removeItem(at: root) }

        try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
        let url = root.appendingPathComponent("scratchpad.txt", isDirectory: false)
        try Data([0xFF, 0xFE]).write(to: url)

        let storage = ScratchpadStorage(fileURL: url)
        #expect(throws: ScratchpadStorageError.self) {
            try storage.load()
        }
    }
}
