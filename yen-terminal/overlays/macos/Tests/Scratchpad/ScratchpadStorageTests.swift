import Foundation
import Testing
@testable import YEN

/// `tests/515-scratchpad-notes-safety.test.ts` drives every way to lose the notes.
struct ScratchpadStorageTests {
    private let folder: TemporaryFolder

    init() throws {
        folder = try TemporaryFolder()
    }

    @Test func theFirstNotesAreTheStarterTextAndEmptyNotesStayEmpty() throws {
        let storage = ScratchpadStorage(fileURL: folder.url.appendingPathComponent("new/scratchpad.txt"))
        #expect(try storage.load() == ScratchpadStorage.starterText)

        try storage.save("")
        #expect(try storage.load() == "")
    }

    /// A Debug or verify copy must never open the notes of the installed app.
    @Test func eachCopyOfTheAppHasItsOwnNotes() throws {
        let identifier = try #require(Bundle.main.bundleIdentifier)
        try #require(identifier != "com.yenchat.yen", "the test host is a copy with an identifier of its own")

        let file = ScratchpadStorage.defaultStorage().fileURL
        #expect(file.path.hasSuffix("/Library/Application Support/\(identifier)/scratchpad.txt"))
    }
}
