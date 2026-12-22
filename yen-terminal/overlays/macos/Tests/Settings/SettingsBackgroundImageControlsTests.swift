import Foundation
import Testing
@testable import YEN

@MainActor
@Suite(.serialized)
struct SettingsBackgroundImageControlsTests {
    private let controller = SettingsController.shared
    private let files = FileManager.default

    @Test func replacingTheImageRemovesThePreviousCopy() throws {
        try withControls { folder, config, support in
            #expect(importImage("one.png", in: folder, support: support))
            let first = controller.backgroundImagePath
            #expect(importImage("two.png", in: folder, support: support))
            let second = controller.backgroundImagePath

            #expect(first != second)
            #expect(managedImages(in: support) == [second])
            #expect(imageLines(of: config) == lines(for: second))
            #expect(controller.backgroundImagePreview != nil)
            #expect(controller.backgroundImageIssueDescription.isEmpty)
        }
    }

    @Test func removingTheImageDeletesTheCopyAndItsLine() throws {
        try withControls { folder, config, support in
            #expect(importImage("image.png", in: folder, support: support))

            #expect(controller._testRemoveBackgroundImage(appSupportRootOverride: support))

            #expect(controller.backgroundImagePath.isEmpty)
            #expect(managedImages(in: support) == [])
            #expect(imageLines(of: config) == [])
            #expect(controller.backgroundImagePreview == nil)
            #expect(controller.statusMessage == "Removed background image")
            #expect(controller.statusSeverity == .success)
        }
    }

    /// The config cannot be written, so the image that the terminal shows must stay.
    @Test(arguments: ["Import failed:", "Remove failed:"])
    func aFailedChangeKeepsTheImage(message: String) throws {
        try withControls { folder, config, support in
            #expect(importImage("one.png", in: folder, support: support))
            let path = controller.backgroundImagePath

            // A folder is not a file that Settings can write.
            SettingsController._testSetConfigPathOverride(folder.path)
            if message == "Import failed:" {
                #expect(!importImage("two.png", in: folder, support: support))
            } else {
                #expect(!controller._testRemoveBackgroundImage(appSupportRootOverride: support))
            }
            SettingsController._testSetConfigPathOverride(config.path)

            #expect(controller.backgroundImagePath == path)
            #expect(managedImages(in: support) == [path])
            #expect(imageLines(of: config) == lines(for: path))
            #expect(controller.backgroundImagePreview != nil)
            #expect(controller.statusMessage.hasPrefix(message))
            #expect(controller.statusSeverity == .error)
        }
    }

    /// A decoded image can hold tens of megabytes, and only the Settings
    /// preview draws this one.
    @Test func closingSettingsReleasesTheDecodedImageUntilTheNextOpen() throws {
        try withControls { folder, _, support in
            controller.show(pane: .general)
            waitUntil { !controller._testHasShowRefreshTask }
            #expect(importImage("image.png", in: folder, support: support))
            let path = controller.backgroundImagePath
            #expect(controller.backgroundImagePreview != nil)

            controller.hide()
            waitUntil { !controller._testHasWindow }
            #expect(controller.backgroundImagePreview == nil)
            #expect(controller.backgroundImagePath == path)

            controller.show(pane: .general)
            waitUntil { !controller._testHasShowRefreshTask }
            #expect(controller.backgroundImagePreview != nil)
        }
    }

    private func waitUntil(_ condition: () -> Bool) {
        let deadline = Date().addingTimeInterval(10)
        while !condition(), Date() < deadline {
            RunLoop.main.run(until: Date().addingTimeInterval(0.02))
        }
    }

    /// Runs with a config file and an Application Support folder of its own.
    private func withControls(_ operation: (_ folder: URL, _ config: URL, _ support: URL) throws -> Void) throws {
        try withSettingsConfigFile("font-size = 14\n") { config in
            let folder = config.deletingLastPathComponent()
            try operation(folder, config, folder.appendingPathComponent("app-support", isDirectory: true))
        }
    }

    private func importImage(_ name: String, in folder: URL, support: URL) -> Bool {
        guard let source = try? TestImage.write(to: folder.appendingPathComponent(name)) else { return false }
        return controller._testImportBackgroundImage(from: source, appSupportRootOverride: support)
    }

    /// The files the import made; nil when the folder cannot be read.
    private func managedImages(in support: URL) -> [String]? {
        let directory = TerminalBackgroundImageStore.backgroundsDirectoryURL(appSupportRootOverride: support)
        return try? files.contentsOfDirectory(atPath: directory.path).map { directory.appendingPathComponent($0).path }
    }

    /// A new image also fixes how the engine draws it.
    private func lines(for path: String) -> [String] {
        [
            "background-image = \"\(path)\"", "background-image-fit = cover",
            "background-image-opacity = 1.0", "background-image-repeat = false",
        ]
    }

    private func imageLines(of config: URL) -> [String]? {
        try? String(contentsOf: config, encoding: .utf8).components(separatedBy: "\n")
            .filter { $0.hasPrefix("background-image") }
    }
}
