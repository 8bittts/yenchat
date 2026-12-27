import Foundation
import Testing
@testable import YEN

/// The engine draws built-in colors without a `theme` key and reports an error
/// for a theme file it cannot open. A first launch has no key, and a release
/// that drops a bundled theme leaves the old name in every config that used it.
@Suite(.serialized)
struct ThemeConfigRepairTests {
    private let shipped: Set<String> = ["YEN", "Dracula", "Mine.yen"]

    private func repaired(
        _ contents: String,
        shipped: Set<String>? = nil,
        otherConfigFilesExist: Bool = false
    ) -> String? {
        let available = shipped ?? self.shipped
        return ThemeConfigRepair.repairedContents(
            contents,
            themeResolves: { available.contains($0) },
            otherConfigFilesExist: otherConfigFilesExist
        )
    }

    @Test func emptyConfigGetsTheDefaultTheme() {
        #expect(repaired("") == "theme = YEN\n")
    }

    @Test func configWithoutAThemeKeepsItsKeysAndGainsTheDefault() {
        #expect(repaired("font-size = 15\n# note") == "font-size = 15\n# note\ntheme = YEN\n")
    }

    @Test func removedThemeIsReplacedInPlace() {
        #expect(
            repaired("font-size = 15\ntheme = Hot Dog Stand\nwindow-padding-x = 4")
                == "font-size = 15\ntheme = YEN\nwindow-padding-x = 4"
        )
        #expect(repaired("theme = \"Hot Dog Stand\"") == "theme = YEN")
    }

    @Test func userThemeReferencedWithoutItsSuffixIsPointedAtTheFile() {
        // `Mine.yen` exists; `theme = Mine` is the reference Settings wrote before
        // it learned to write file names. Keep the user's theme, not the default.
        #expect(repaired("theme = Mine\nfont-size = 15") == "theme = Mine.yen\nfont-size = 15")
    }

    @Test func resolvableThemesAreLeftAlone() {
        #expect(repaired("theme = Dracula") == nil)
        #expect(repaired("theme = \"Dracula\"") == nil)
        #expect(repaired("theme = Mine.yen") == nil)
        #expect(repaired("theme = YEN") == nil)
    }

    /// `LineIterator.next` in the engine's `cli/args.zig` removes only double quotes,
    /// so the engine looks for a file whose name includes the single quotes.
    @Test func aSingleQuotedThemeIsRepairedBecauseTheEngineKeepsTheQuotes() {
        #expect(repaired("theme = 'Dracula'") == "theme = Dracula")
        #expect(repaired("theme = Dracula\u{a0}") == "theme = Dracula")
        #expect(repaired("theme = \"'Mine'\"") == "theme = Mine.yen")
        #expect(repaired("theme = \t\" Dracula \"\r\nfont-size = 15") == nil)
        #expect(repaired("theme = 'Dracula'", shipped: ["YEN", "Dracula", "'Dracula'"]) == nil)
    }

    @Test func theLastThemeLineDecidesAsInTheEngine() {
        #expect(repaired("theme = Hot Dog Stand\ntheme = Dracula") == nil)
        #expect(repaired("theme = Dracula\ntheme = Hot Dog Stand") == "theme = Dracula\ntheme = YEN")
        #expect(repaired("theme = Hot Dog Stand\ntheme =") == nil)
    }

    @Test func theGhosttyNameOfARenamedThemeIsPointedAtTheShippedFile() {
        let shipped: Set<String> = ["YEN", "Nord", "YEN Default Style Dark"]
        #expect(
            repaired("theme = Ghostty Default Style Dark\ntitle = x", shipped: shipped)
                == "theme = YEN Default Style Dark\ntitle = x"
        )
        #expect(
            repaired("theme = light:Nord,dark:Ghostty Default Style Dark", shipped: shipped)
                == "theme = light:Nord,dark:YEN Default Style Dark"
        )
        // A user theme file with that name is the user's own.
        #expect(
            repaired("theme = Ghostty Default Style Dark", shipped: shipped.union(["Ghostty Default Style Dark"])) == nil
        )
    }

    @Test func themesTheEngineResolvesAnotherWayAreLeftAlone() {
        #expect(repaired("theme = light:Gone Light,dark:Gone Dark") == nil)
        #expect(repaired("theme = /Users/dev/themes/Gone") == nil)
        #expect(repaired("theme = ~/themes/Gone") == nil)
        // An empty value is an explicit reset to the engine default.
        #expect(repaired("theme =") == nil)
    }

    @Test func handAuthoredColorsAreNeverCoveredByTheDefault() {
        #expect(repaired("background = #000000\nforeground = #ffffff") == nil)
        #expect(repaired("palette = 0=#000000") == nil)
        #expect(repaired("font-size = 15", otherConfigFilesExist: true) == nil)
    }

    @Test func buildWithoutTheDefaultThemeWritesNothing() {
        // The Debug and test bundles hold no `YEN` theme file. Writing its name
        // there would create the very error this repair removes.
        #expect(repaired("", shipped: ["Dracula"]) == nil)
        #expect(repaired("theme = Hot Dog Stand", shipped: ["Dracula"]) == nil)
    }

    @Test func repairsTheFileBeforeTheEngineReadsIt() throws {
        let root = FileManager.default.temporaryDirectory
            .appendingPathComponent("yen-theme-repair-\(UUID().uuidString)", isDirectory: true)
        let bundled = root.appendingPathComponent("bundled", isDirectory: true)
        let user = root.appendingPathComponent("user", isDirectory: true)
        let configURL = root.appendingPathComponent("support/config.yen")
        defer { try? FileManager.default.removeItem(at: root) }
        try FileManager.default.createDirectory(at: bundled, withIntermediateDirectories: true)
        try FileManager.default.createDirectory(at: user, withIntermediateDirectories: true)
        try "background = #262b36\n".write(
            to: bundled.appendingPathComponent("YEN"), atomically: true, encoding: .utf8
        )
        try "background = #101010\n".write(
            to: user.appendingPathComponent("Mine.yen"), atomically: true, encoding: .utf8
        )
        let environment = ThemeConfigRepair.Environment(
            configPath: configURL.path,
            userThemesDirectory: user.path,
            bundledThemesDirectory: bundled.path,
            otherConfigPaths: [root.appendingPathComponent("xdg/config.yen").path]
        )

        // First launch: no file yet.
        #expect(ThemeConfigRepair.repairConfigFile(in: environment))
        #expect(try String(contentsOf: configURL, encoding: .utf8) == "theme = YEN\n")
        let permissions = try FileManager.default.attributesOfItem(atPath: configURL.path)[.posixPermissions]
        #expect((permissions as? NSNumber)?.intValue == 0o600)

        // A second launch changes nothing.
        #expect(!ThemeConfigRepair.repairConfigFile(in: environment))

        // A theme removed from the bundle is replaced; a user theme file is kept.
        try "font-size = 15\ntheme = Hot Dog Stand\n".write(to: configURL, atomically: true, encoding: .utf8)
        #expect(ThemeConfigRepair.repairConfigFile(in: environment))
        #expect(try String(contentsOf: configURL, encoding: .utf8) == "font-size = 15\ntheme = YEN\n")

        // A linked config stays a link; its target gets the repair.
        let linkURL = root.appendingPathComponent("linked.yen")
        try FileManager.default.createSymbolicLink(at: linkURL, withDestinationURL: configURL)
        try "theme = Hot Dog Stand\n".write(to: configURL, atomically: true, encoding: .utf8)
        #expect(ThemeConfigRepair.repairConfigFile(in: ThemeConfigRepair.Environment(
            configPath: linkURL.path,
            userThemesDirectory: user.path,
            bundledThemesDirectory: bundled.path,
            otherConfigPaths: []
        )))
        #expect(try FileManager.default.destinationOfSymbolicLink(atPath: linkURL.path) == configURL.path)
        #expect(try String(contentsOf: configURL, encoding: .utf8) == "theme = YEN\n")

        try "theme = Mine.yen\n".write(to: configURL, atomically: true, encoding: .utf8)
        #expect(!ThemeConfigRepair.repairConfigFile(in: environment))
        #expect(try String(contentsOf: configURL, encoding: .utf8) == "theme = Mine.yen\n")
    }

    @Test func liveEnvironmentMirrorsTheFilesTheEngineLoads() {
        let defaults = ThemeConfigRepair.Environment.live(
            processEnvironment: [:],
            homeDirectory: "/Users/dev",
            resourcePath: "/Apps/YEN.app/Contents/Resources",
            bundleIdentifier: "com.yenchat.yen"
        )
        #expect(defaults.configPath == "/Users/dev/Library/Application Support/com.yenchat.yen/config.yen")
        #expect(defaults.userThemesDirectory == "/Users/dev/.config/yen/themes")
        #expect(defaults.bundledThemesDirectory == "/Apps/YEN.app/Contents/Resources/yen/themes")
        #expect(defaults.otherConfigPaths == [
            "/Users/dev/.config/yen/config",
            "/Users/dev/.config/yen/config.yen",
            "/Users/dev/Library/Application Support/com.yenchat.yen/config",
        ])

        let explicit = ThemeConfigRepair.Environment.live(
            processEnvironment: ["YEN_CONFIG_PATH": "/tmp/one.yen", "XDG_CONFIG_HOME": "/xdg"],
            homeDirectory: "/Users/dev",
            resourcePath: "/Apps/YEN.app/Contents/Resources"
        )
        #expect(explicit.configPath == "/tmp/one.yen")
        #expect(explicit.userThemesDirectory == "/xdg/yen/themes")
        #expect(explicit.otherConfigPaths.isEmpty)
    }

    @Test func aBlockedDefaultThemeIsNotWritten() throws {
        let files = FileManager.default
        let root = files.temporaryDirectory
            .appendingPathComponent("yen-theme-repair-\(UUID().uuidString)", isDirectory: true)
        let user = root.appendingPathComponent("user")
        let bundled = root.appendingPathComponent("bundled")
        let userTheme = user.appendingPathComponent("YEN")
        let bundledTheme = bundled.appendingPathComponent("YEN")
        let config = root.appendingPathComponent("config.yen")
        defer { try? files.removeItem(at: root) }
        try files.createDirectory(at: userTheme, withIntermediateDirectories: true)
        try files.createDirectory(at: bundled, withIntermediateDirectories: true)
        try "background = #262b36\n".write(to: bundledTheme, atomically: true, encoding: .utf8)
        let environment = ThemeConfigRepair.Environment(
            configPath: config.path,
            userThemesDirectory: user.path,
            bundledThemesDirectory: bundled.path,
            otherConfigPaths: []
        )

        func check(_ original: String, expected: String) throws {
            try Data(original.utf8).write(to: config)
            let changed = ThemeConfigRepair.repairConfigFile(in: environment)
            #expect(changed == (original != expected))
            #expect(try Data(contentsOf: config) == Data(expected.utf8))
        }

        let original = "font-size = 15\r\n"
        try check("", expected: "")
        try check(original, expected: original)
        let missing = "theme = Removed\n"
        try check(missing, expected: missing)

        let named = user.appendingPathComponent("Mine.yen")
        try files.copyItem(at: bundledTheme, to: named)
        try check("theme = Mine\n", expected: "theme = Mine.yen\n")
        try files.removeItem(at: named)
        let renamed = bundled.appendingPathComponent("YEN Default Style Dark")
        try files.copyItem(at: bundledTheme, to: renamed)
        try check("theme = Ghostty Default Style Dark\n", expected: "theme = YEN Default Style Dark\n")
        try files.removeItem(at: renamed)

        try files.removeItem(at: userTheme)
        try check(missing, expected: "theme = YEN\n")
        try check("", expected: "theme = YEN\n")

        try files.createSymbolicLink(at: userTheme, withDestinationURL: root.appendingPathComponent("gone"))
        try check("", expected: "theme = YEN\n")
        try files.removeItem(at: userTheme)
        try files.createSymbolicLink(at: userTheme, withDestinationURL: bundledTheme)
        try check("", expected: "theme = YEN\n")
        try files.removeItem(at: userTheme)

        try files.setAttributes([.posixPermissions: 0o400], ofItemAtPath: user.path)
        try check(original, expected: original)
        try files.setAttributes([.posixPermissions: 0o700], ofItemAtPath: user.path)
        try files.removeItem(at: user)
        try Data().write(to: user)
        try check(original, expected: original)
        try files.removeItem(at: user)
        try files.createDirectory(at: user, withIntermediateDirectories: false)

        try files.copyItem(at: bundledTheme, to: userTheme)
        try files.setAttributes([.posixPermissions: 0], ofItemAtPath: userTheme.path)
        try check(original, expected: original)
        try files.setAttributes([.posixPermissions: 0o600], ofItemAtPath: userTheme.path)
        try files.removeItem(at: bundledTheme)
        try check("", expected: "theme = YEN\n")

        try files.moveItem(at: userTheme, to: named)
        try check("", expected: "")
        try check(missing, expected: missing)
        try check("theme = Mine\n", expected: "theme = Mine.yen\n")
        try files.copyItem(at: named, to: renamed)
        try check("theme = Ghostty Default Style Dark\n", expected: "theme = YEN Default Style Dark\n")
    }
}
