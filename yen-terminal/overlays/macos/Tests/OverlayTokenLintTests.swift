import XCTest

/// `tests/414-selection-system-accent.test.ts` holds the brand color and the system accent.
final class OverlayTokenLintTests: XCTestCase {
    /// The lines of code that match, as `file:line`. The native lane copies the
    /// sources of this build and names the copy in the environment.
    private func offenders(in folder: String, matching pattern: String, except allowed: String? = nil) throws -> [String] {
        let root = try XCTUnwrap(
            ProcessInfo.processInfo.environment["YEN_NATIVE_TEST_SOURCE_ROOT"], "run this suite through scripts/native/01-macos-smoke.sh"
        ) + "/yen-terminal/\(folder)/macos/Sources/"
        let files = try FileManager.default.subpathsOfDirectory(atPath: root).filter { $0.hasSuffix(".swift") }
        XCTAssertGreaterThan(files.count, 100, "too few sources in \(root)")

        return try files.filter { $0 != allowed }.flatMap { file in
            try String(contentsOfFile: root + file, encoding: .utf8)
                .split(separator: "\n", omittingEmptySubsequences: false).enumerated()
                .filter { _, line in
                    let code = line.drop { $0.isWhitespace }
                    return !["//", "*", "/*"].contains { code.hasPrefix($0) } && code.range(of: pattern, options: .regularExpression) != nil
                }
                .map { index, _ in "\(file):\(index + 1)" }
        }
    }

    /// The gradient and Aura presets are data that the user picks from.
    func test_no_hardcoded_hex_colors_in_overlays() throws {
        let found = try offenders(in: "ghostty", matching: "#[0-9A-Fa-f]{6}", except: "Features/Settings/SettingsPreferenceTypes.swift")
        XCTAssertEqual(found, [], "use a color token, not a hex color")
    }

    /// Only YEN's own sources: upstream views change through patches.
    func test_swiftui_text_uses_the_shared_type_scale() throws {
        let found = try offenders(in: "overlays", matching: #"\.font\(\.system\(size:|ScaledSystemFont\(size:"#)
        XCTAssertEqual(found, [], "use a YENTypography role, not a point size")
    }
}
