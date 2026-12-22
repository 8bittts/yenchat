import Foundation
import Testing
@testable import YEN

/// Gives Settings a config file of its own. With no window, Settings writes a change to
/// its file at once, so a test that changes a setting must not use the file of the test run.
@MainActor
func withSettingsConfigFile(_ contents: String = "", _ body: (_ file: URL) throws -> Void) throws {
    // The image store compares standardized paths, and `/var` is a link.
    let folder = FileManager.default.temporaryDirectory.resolvingSymlinksInPath()
        .appendingPathComponent("yen-settings-\(UUID().uuidString)", isDirectory: true)
    let file = folder.appendingPathComponent("config.yen", isDirectory: false)
    try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
    try contents.write(to: file, atomically: true, encoding: .utf8)

    func load(_ path: String?) {
        let controller = SettingsController.shared
        controller.hide()
        SettingsController._testSetConfigPathOverride(path)
        controller._testResetWindowState()
        controller._testResetStatusState()
        controller.loadConfigForTesting()
    }
    load(file.path)
    defer {
        load(nil)
        try? FileManager.default.removeItem(at: folder)
    }
    try body(file)
}

struct SettingsConfigPathTests {
    @Test(arguments: [
        (["YEN_CONFIG_PATH": "/tmp/yen-tests/config.yen"], "com.yenchat.yen", "/tmp/yen-tests/config.yen"),
        (["YEN_CONFIG_PATH": "  \n"], "com.yenchat.yen", "/Users/dev/Library/Application Support/com.yenchat.yen/config.yen"),
        // A verify copy has its own identifier, and so its own config.
        ([:], "com.yenchat.yenverify", "/Users/dev/Library/Application Support/com.yenchat.yenverify/config.yen"),
    ])
    func theConfigIsTheNamedFileOrTheOneOfThisApp(environment: [String: String], bundle: String, expected: String) {
        #expect(SettingsController.resolveConfigPath(
            environment: environment, homeDirectory: "/Users/dev", bundleIdentifier: bundle
        ) == expected)
    }

    // The test host must never resolve to the operator's real config.yen: with no
    // visible Settings window every managed-property mutation persists synchronously,
    // and running this suite on a release build once reset the operator's padding.
    @Test func testHostNeverTargetsRealUserConfig() {
        let environment = ProcessInfo.processInfo.environment
        let home = FileManager.default.homeDirectoryForCurrentUser.path
        let realUserConfig = "\(home)/Library/Application Support/com.yenchat.yen/config.yen"

        #expect(environment["YEN_CONFIG_PATH"]?.isEmpty == false)
        #expect(
            SettingsController.resolveConfigPath(environment: environment, homeDirectory: home)
                != realUserConfig
        )
    }
}
