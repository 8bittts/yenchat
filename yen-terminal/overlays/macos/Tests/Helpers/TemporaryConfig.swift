import Foundation
@testable import YEN
@testable import YENKit

class TemporaryConfig: YEN.Config {
    let temporaryFile: URL

    init(_ configText: String) throws {
        let temporaryFile = FileManager.default.temporaryDirectory
            .appendingPathComponent(UUID().uuidString)
            .appendingPathExtension("yen")
        try configText.write(to: temporaryFile, atomically: true, encoding: .utf8)
        self.temporaryFile = temporaryFile
        super.init(config: Self.loadConfig(at: temporaryFile.path(), finalize: true))
    }

    deinit {
        try? FileManager.default.removeItem(at: temporaryFile)
    }
}
