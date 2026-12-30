import Foundation
@testable import YEN

/// The app's configuration from these lines alone, read as the app reads its own file.
@MainActor
final class TemporaryConfig: YEN.Config {
    convenience init(_ configText: String) throws {
        let file = FileManager.default.temporaryDirectory
            .appendingPathComponent(UUID().uuidString)
            .appendingPathExtension("yen")
        try configText.write(to: file, atomically: true, encoding: .utf8)
        defer { try? FileManager.default.removeItem(at: file) }
        self.init(at: file.path)
    }

    /// What the app shows in its window of configuration errors.
    var shownErrors: [String] {
        #if YEN_VT_DEBUG
        allErrors
        #else
        errors
        #endif
    }
}
