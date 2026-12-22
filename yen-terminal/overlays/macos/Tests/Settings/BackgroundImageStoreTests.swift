import AppKit
import Foundation
import Testing
@testable import YEN

/// Writes a small image for the tests of the terminal background.
enum TestImage {
    @discardableResult
    static func write(_ format: NSBitmapImageRep.FileType = .png, to url: URL) throws -> URL {
        let bitmap = try #require(NSBitmapImageRep(
            bitmapDataPlanes: nil, pixelsWide: 12, pixelsHigh: 12, bitsPerSample: 8, samplesPerPixel: 4,
            hasAlpha: true, isPlanar: false, colorSpaceName: .deviceRGB, bytesPerRow: 0, bitsPerPixel: 0
        ))
        try #require(bitmap.representation(using: format, properties: [:])).write(to: url)
        return url
    }
}

struct BackgroundImageStoreTests {
    private let files = FileManager.default

    /// Runs with an empty folder, and with a folder in it that takes the place of Application Support.
    private func withFolders(_ operation: (_ folder: URL, _ support: URL) throws -> Void) throws {
        let folder = files.temporaryDirectory
            .appendingPathComponent("yen-background-test-\(UUID().uuidString)", isDirectory: true)
        try files.createDirectory(at: folder, withIntermediateDirectories: true)
        defer { try? files.removeItem(at: folder) }
        try operation(folder, folder.appendingPathComponent("app-support", isDirectory: true))
    }

    @Test func anImportCopiesTheImageForTheOwnerOnly() throws {
        try withFolders { folder, support in
            let source = try TestImage.write(to: folder.appendingPathComponent("source.png"))

            let imported = try TerminalBackgroundImageStore.importImage(from: source, appSupportRootOverride: support)

            #expect(TerminalBackgroundImageStore.isManagedBackgroundImagePath(imported.path, appSupportRootOverride: support))
            #expect(files.contentsEqual(atPath: source.path, andPath: imported.path))
            #expect(try files.attributesOfItem(atPath: imported.path)[.posixPermissions] as? Int == 0o600)
            // The user can choose the copy itself in the open panel.
            #expect(try TerminalBackgroundImageStore.importImage(from: imported, appSupportRootOverride: support) == imported)
        }
    }

    @Test func anImportRejectsWhatTheEngineCannotDraw() throws {
        try withFolders { folder, support in
            let image = try TestImage.write(to: folder.appendingPathComponent("image.png"))
            let link = folder.appendingPathComponent("link.png")
            try files.createSymbolicLink(at: link, withDestinationURL: image)
            let text = folder.appendingPathComponent("text.png")
            try Data("no image".utf8).write(to: text)
            let large = try TestImage.write(to: folder.appendingPathComponent("large.png"))
            let handle = try FileHandle(forWritingTo: large)
            // A sparse file: it takes no space on the disk.
            try handle.truncate(atOffset: 32 * 1024 * 1024 + 1)
            try handle.close()

            for (source, error) in [
                (link, BackgroundImageImportError.symlinkNotAllowed),
                (try TestImage.write(.tiff, to: folder.appendingPathComponent("image.tiff")), .unsupportedFileType),
                (text, .unreadableImage),
                (large, .fileTooLarge(maxBytes: 32 * 1024 * 1024)),
            ] {
                #expect(throws: error, "\(source.lastPathComponent)") {
                    try TerminalBackgroundImageStore.importImage(from: source, appSupportRootOverride: support)
                }
            }
            #expect(!files.fileExists(atPath: support.path))
        }
    }

    @Test func aCleanupRemovesOnlyTheImagesOfYENThatAreNotInUse() throws {
        try withFolders { folder, support in
            let directory = TerminalBackgroundImageStore.backgroundsDirectoryURL(appSupportRootOverride: support)
            try files.createDirectory(at: directory, withIntermediateDirectories: true)
            for name in ["terminal-background-used.png", "terminal-background-old.png", "notes.txt"] {
                try Data(name.utf8).write(to: directory.appendingPathComponent(name))
            }

            try TerminalBackgroundImageStore.cleanupManagedImages(
                appSupportRootOverride: support,
                retaining: [directory.appendingPathComponent("terminal-background-used.png").path]
            )

            #expect(try files.contentsOfDirectory(atPath: directory.path).sorted() == ["notes.txt", "terminal-background-used.png"])
        }
    }
}
