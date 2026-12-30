import Foundation
@testable import YEN

class TemporaryConfig: YEN.Config {
    let temporaryFile: URL

    init(_ configText: String) throws {
        let temporaryFile = FileManager.default.temporaryDirectory
            .appendingPathComponent(UUID().uuidString)
            .appendingPathExtension("yen")
        try configText.write(to: temporaryFile, atomically: true, encoding: .utf8)
        self.temporaryFile = temporaryFile
        super.init(at: temporaryFile.path())
    }

    deinit {
        try? FileManager.default.removeItem(at: temporaryFile)
    }
}
