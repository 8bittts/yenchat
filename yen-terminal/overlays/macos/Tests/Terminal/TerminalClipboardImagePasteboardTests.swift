import AppKit
import Testing
@testable import YEN

struct TerminalClipboardImagePasteboardTests {
    private static let filePrefix = "com.yenchat.yen.clipboard-image-"

    @Test func aCopiedPictureIsPastedAsThePathOfAPrivateFile() throws {
        for (type, data) in [(NSPasteboard.PasteboardType.png, try picture().png), (.tiff, try picture().tiff)] {
            try withPasteboard { pasteboard, folder in
                pasteboard.setData(data, forType: type)
                #expect(pasteboard.hasOpinionatedStringContents())

                let path = try #require(pasteboard.getOpinionatedStringContents(imageFolder: folder))
                let file = URL(fileURLWithPath: path)
                #expect(file.deletingLastPathComponent() == folder)
                #expect(try permissions(of: folder) == 0o700)
                #expect(file.lastPathComponent.hasPrefix(Self.filePrefix))
                #expect(file.pathExtension == "png")
                #expect(NSBitmapImageRep(data: try Data(contentsOf: file))?.pixelsWide == 3)
                #expect(try permissions(of: file) == 0o600)
            }
        }
    }

    @Test func aNewPictureRemovesThoseOlderThanADay() throws {
        try withPasteboard { pasteboard, folder in
            try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: false)
            for (name, hours) in [("stale", 25.0), ("fresh", 23.0)] {
                let picture = folder.appendingPathComponent("\(Self.filePrefix)\(name).png")
                try Data().write(to: picture)
                let date = Date(timeIntervalSinceNow: -hours * 60 * 60)
                try FileManager.default.setAttributes(
                    [.modificationDate: date, .creationDate: date], ofItemAtPath: picture.path
                )
            }

            pasteboard.setData(try picture().png, forType: .png)
            let path = try #require(pasteboard.getOpinionatedStringContents(imageFolder: folder))
            let kept = try FileManager.default.contentsOfDirectory(atPath: folder.path)
            #expect(Set(kept) == ["\(Self.filePrefix)fresh.png", URL(fileURLWithPath: path).lastPathComponent])
        }
    }

    @Test func textIsPastedBeforeAPictureButAMissingFileIsNot() throws {
        try withPasteboard { pasteboard, folder in
            pasteboard.setString("hello world", forType: .string)
            pasteboard.setData(try picture().png, forType: .png)
            #expect(pasteboard.getOpinionatedStringContents(imageFolder: folder) == "hello world")
        }
        try withPasteboard { pasteboard, folder in
            pasteboard.writeObjects([URL(fileURLWithPath: "/no/such/picture.png") as NSURL])
            pasteboard.setData(try picture().png, forType: .png)

            let path = try #require(pasteboard.getOpinionatedStringContents(imageFolder: folder))
            #expect(path.contains(Self.filePrefix))
        }
    }

    /// A test must never use the default folder: the installed app keeps the pictures its user
    /// pastes there, and each write removes the old ones.
    private func withPasteboard(_ body: (NSPasteboard, URL) throws -> Void) throws {
        let folder = FileManager.default.temporaryDirectory
            .appendingPathComponent("yen-clipboard-test-\(UUID().uuidString)", isDirectory: true)
        // Named pasteboards stay in the pasteboard server until they are released.
        let pasteboard = NSPasteboard.withUniqueName()
        defer {
            pasteboard.releaseGlobally()
            try? FileManager.default.removeItem(at: folder)
        }
        pasteboard.clearContents()
        try body(pasteboard, folder)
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
