import AppKit
import CoreTransferable
import Testing
import UniformTypeIdentifiers
@testable import YEN

@MainActor
struct TransferablePasteboardTests {
    private struct Dragged: Transferable {
        static var transferRepresentation: some TransferRepresentation {
            DataRepresentation(exportedContentType: .utf8PlainText) { _ in Data("a pane".utf8) }
            DataRepresentation(exportedContentType: .plainText) { _ in Data("its text".utf8) }
        }
    }

    /// A drop target reads one of the types, and the data comes only then.
    @Test func aDraggedItemServesEachOfItsTypes() throws {
        let item = try #require(Dragged().pasteboardItem())
        let pasteboard = NSPasteboard(name: .init("com.yenchat.yen.tests.transferable"))
        defer { pasteboard.releaseGlobally() }
        pasteboard.clearContents()
        pasteboard.writeObjects([item])

        for (type, text) in [(UTType.utf8PlainText, "a pane"), (.plainText, "its text")] {
            #expect(pasteboard.data(forType: .init(type.identifier)) == Data(text.utf8), "\(type)")
        }
    }
}
