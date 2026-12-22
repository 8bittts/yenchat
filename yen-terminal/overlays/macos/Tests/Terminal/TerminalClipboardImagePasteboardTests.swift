import AppKit
import Testing
@testable import YEN

struct TerminalClipboardImagePasteboardTests {
    private static let filePrefix = "com.yenchat.yen.clipboard-image-"

    @Test func aCopiedPictureIsPastedAsThePathOfAPrivateFile() throws {
        let folder = try NSPasteboard.opinionatedClipboardImageDirectoryURL()
        for (type, data) in [(NSPasteboard.PasteboardType.png, try picture().png), (.tiff, try picture().tiff)] {
            try withPasteboard { pasteboard in
                pasteboard.setData(data, forType: type)
                #expect(pasteboard.hasOpinionatedStringContents())

                let file = URL(fileURLWithPath: try #require(pasteboard.getOpinionatedStringContents()))
                defer { try? FileManager.default.removeItem(at: file) }
                #expect(file.deletingLastPathComponent() == folder)
                #expect(file.lastPathComponent.hasPrefix(Self.filePrefix))
                #expect(file.pathExtension == "png")
                #expect(NSBitmapImageRep(data: try Data(contentsOf: file))?.pixelsWide == 3)
                #expect(try permissions(of: file) == 0o600)
            }
        }
        #expect(try permissions(of: folder) == 0o700)
    }

    @Test func aNewPictureRemovesThoseOlderThanADay() throws {
        let stale = try NSPasteboard.opinionatedClipboardImageDirectoryURL()
            .appendingPathComponent("\(Self.filePrefix)stale.png")
        try Data().write(to: stale)
        let date = Date(timeIntervalSinceNow: -25 * 60 * 60)
        try FileManager.default.setAttributes([.modificationDate: date, .creationDate: date], ofItemAtPath: stale.path)

        try withPasteboard { pasteboard in
            pasteboard.setData(try picture().png, forType: .png)
            let path = try #require(pasteboard.getOpinionatedStringContents())
            try FileManager.default.removeItem(atPath: path)
        }
        #expect(!FileManager.default.fileExists(atPath: stale.path))
    }

    @Test func textIsPastedBeforeAPictureButAMissingFileIsNot() throws {
        try withPasteboard { pasteboard in
            pasteboard.setString("hello world", forType: .string)
            pasteboard.setData(try picture().png, forType: .png)
            #expect(pasteboard.getOpinionatedStringContents() == "hello world")
        }
        try withPasteboard { pasteboard in
            let item = NSPasteboardItem()
            item.setPropertyList("file:///no/such/picture.png", forType: .fileURL)
            pasteboard.writeObjects([item])
            pasteboard.setData(try picture().png, forType: .png)

            let path = try #require(pasteboard.getOpinionatedStringContents())
            defer { try? FileManager.default.removeItem(atPath: path) }
            #expect(path.contains(Self.filePrefix))
        }
    }

    /// Named pasteboards stay in the pasteboard server until they are released.
    private func withPasteboard(_ body: (NSPasteboard) throws -> Void) throws {
        let pasteboard = NSPasteboard.withUniqueName()
        defer { pasteboard.releaseGlobally() }
        pasteboard.clearContents()
        try body(pasteboard)
    }

    private func picture() throws -> (png: Data, tiff: Data) {
        let bitmap = try #require(NSBitmapImageRep(
            bitmapDataPlanes: nil, pixelsWide: 3, pixelsHigh: 3, bitsPerSample: 8, samplesPerPixel: 4,
            hasAlpha: true, isPlanar: false, colorSpaceName: .deviceRGB, bytesPerRow: 0, bitsPerPixel: 0
        ))
        return (
            try #require(bitmap.representation(using: .png, properties: [:])),
            try #require(bitmap.tiffRepresentation)
        )
    }

    private func permissions(of url: URL) throws -> Int? {
        try FileManager.default.attributesOfItem(atPath: url.path)[.posixPermissions] as? Int
    }
}
