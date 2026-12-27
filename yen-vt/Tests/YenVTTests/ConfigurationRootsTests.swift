import Darwin
import Foundation
import Testing
@testable import YenVT

struct ConfigurationRootsTests {
    private let release = "com.yenchat.yen"
    private let verify = "com.yenchat.yenverify"

    private func withHome(_ body: (String) throws -> Void) throws {
        let scratch = try #require(getenv("YEN_VT_SCRATCH"))
        let path = try #require(String(validatingCString: scratch))
        try #require(path.hasPrefix("/") && path != "/")
        let home = URL(filePath: path, directoryHint: .isDirectory).resolvingSymlinksInPath()
            .appending(path: "roots-\(UUID().uuidString)", directoryHint: .isDirectory)
        try FileManager.default.createDirectory(at: home, withIntermediateDirectories: false)
        defer {
            do { try FileManager.default.removeItem(at: home) }
            catch { Issue.record("Cannot remove the configuration fixture") }
        }
        try body(home.path)
    }

    private func write(_ text: String, to path: String) throws {
        let file = URL(filePath: path, directoryHint: .notDirectory)
        try FileManager.default.createDirectory(at: file.deletingLastPathComponent(), withIntermediateDirectories: true)
        try Data(text.utf8).write(to: file, options: .atomic)
    }

    private func roots(_ home: String, _ environment: [String: String] = [:],
                       bundle: String? = "com.yenchat.yen", support: String? = nil) -> ConfigurationRoots {
        ConfigurationRoots(environment: environment, homeDirectory: home,
                           applicationSupportDirectory: support ?? home + "/Library/Application Support",
                           bundleIdentifier: bundle)
    }

    @Test func vtRootsExplicitSelectionPreservesBytesAndSourceLines() throws {
        try withHome { home in
            let path = home + "/café #1%.yen"
            let child = home + "/shell/child"
            try write("font-size=11", to: home + "/Library/Application Support/\(release)/config.yen")
            try write("\nfont-feature=+calt", to: child)
            var data = Data("\u{feff}# settings\r\nfont-size=".utf8)
            data.append(0xff)
            data.append(contentsOf: "\nfont-variation=".utf8)
            data.append(contentsOf: [0xff, 0x61, 0x62, 0x63])
            data.append(contentsOf: "=10\nfont-family=Fu\u{308}nf\nconfig-file=~/child".utf8)
            try data.write(to: URL(filePath: path), options: .atomic)
            for bundle in [release, verify] {
                let load = roots(home, ["YEN_CONFIG_PATH": "\u{2003}\(path)\t\n", "HOME": home + "/shell"],
                                 bundle: bundle).read()
                #expect(load.diagnostics.isEmpty)
                #expect(load.file.entries.map(\.origin) == [
                    .init(source: path, line: 4), .init(source: path, line: 5), .init(source: child, line: 2)
                ])
                let family = try #require(load.file.entries.first)
                #expect(family.origin.source.utf8.elementsEqual(path.utf8))
                #expect(family.value?.utf8.elementsEqual("Fu\u{308}nf".utf8) == true)
                #expect(load.file.fontVariations[.regular].map(\.tag) == [[0xff, 0x61, 0x62, 0x63]])
                #expect(load.file.errors == [.init(origin: .init(source: path, line: 2),
                                                   issue: .invalidUTF8(key: "font-size"))])
            }
        }
    }

    @Test func vtRootsReleaseLoadsAllDefaultsBeforeSharedIncludes() throws {
        try withHome { home in
            let xdg = home + "/custom/yen"
            let app = home + "/support/" + release
            try write("font-size=99", to: home + "/.config/yen/config")
            try write("font-size=98", to: home + "/custom/ghostty/config")
            try write("font-feature=+liga\nconfig-file=extra", to: xdg + "/config")
            try write("# XDG\nfont-size=14\nconfig-file=extra", to: xdg + "/config.yen")
            try write("font-feature=", to: app + "/config")
            try write("font-feature=+dlig\nconfig-file=extra", to: app + "/config.yen")
            try write("\nfont-feature=-calt", to: xdg + "/extra")
            try write("font-feature=+kern", to: app + "/extra")
            let load = roots(home, ["YEN_CONFIG_PATH": " \r\n", "XDG_CONFIG_HOME": home + "/custom/"],
                             support: home + "/support").read()
            let values = load.file.entries.filter { $0.key != "config-file" }
            #expect(values.map(\.value) == ["+liga", "14", "", "+dlig", "-calt", "+kern"])
            #expect(values.map(\.origin.source) == [xdg + "/config", xdg + "/config.yen", app + "/config",
                                                    app + "/config.yen", xdg + "/extra", app + "/extra"])
            #expect(values.map(\.origin.line) == [1, 2, 1, 1, 2, 1])
            #expect(load.file.fontFeatures.resolved(includingDefaults: false).map(\.value) == [1, 0, 1])
            #expect(load.diagnostics == [.init(origin: .init(source: xdg + "/config.yen", line: 3),
                                                  issue: .cycle(xdg + "/extra"))])
        }
    }

    @Test func vtRootsLaterDefaultCancelsEarlierIncludesAcrossReload() throws {
        try withHome { home in
            let xdg = home + "/shell/.config/yen/config"
            let app = home + "/Library/Application Support/\(release)/config.yen"
            try write("font-size=14\nconfig-file=extra", to: xdg)
            try write("font-size=30", to: home + "/shell/.config/yen/extra")
            try write("config-file=\nfont-size=18", to: app)
            let selection = roots(home, ["HOME": home + "/shell", "XDG_CONFIG_HOME": ""])
            let initial = selection.read()
            #expect(initial.file.entries.map(\.value) == ["14", "extra", "", "18"])
            #expect(initial.diagnostics.isEmpty)
            try FileManager.default.removeItem(atPath: app)
            let refreshed = selection.read()
            #expect(refreshed.file.entries.map(\.value) == ["14", "extra", "30"])
            #expect(refreshed.diagnostics.isEmpty)
            #expect(initial.file.entries.last?.value == "18")
        }
    }

    @Test func vtRootsNonreleaseNeverLoadsTheReleaseOrXDGFiles() throws {
        try withHome { home in
            let support = home + "/Library/Application Support"
            let own = support + "/" + verify
            try write("font-size=10", to: support + "/" + release + "/config.yen")
            try write("font-size=20", to: home + "/.config/yen/config.yen")
            try write("font-size=30", to: own + "/config")
            try write("font-size=40", to: own + "/config.yen")
            let load = roots(home, ["YEN_CONFIG_PATH": "  \n", "HOME": home + "/shell"],
                             bundle: verify, support: home + "/support").read()
            #expect(load.file.entries.map(\.value) == ["40"])
            #expect(load.diagnostics.isEmpty)
            #expect(roots(home, bundle: nil).read().file.entries.map(\.value) == ["10"])
        }
    }

    @Test func vtRootsMissingDefaultsStayAbsentAndNewFilesAreDiscovered() throws {
        try withHome { home in
            let selection = roots(home)
            let initial = selection.read()
            #expect(initial.file.entries.isEmpty)
            #expect(initial.diagnostics.isEmpty)
            #expect(try FileManager.default.contentsOfDirectory(atPath: home) == [])
            try write("font-size=17", to: home + "/.config/yen/config.yen")
            #expect(selection.read().file.entries.map(\.value) == ["17"])
        }
    }

    @Test func vtRootsExplicitFailuresNeverFallBackToDefaults() throws {
        try withHome { home in
            try write("font-size=99", to: home + "/Library/Application Support/\(release)/config.yen")
            let missing = home + "/missing"
            let prefix = home + "/prefix"
            try write("font-size=77", to: prefix)
            let failures: [(String, ConfigurationTraversal.Diagnostic.Issue)] = [
                (missing, .open(missing, .missing)), (home, .open(home, .notFile)),
                (prefix + "\0tail", .invalidURL), ("relative", .invalidURL)
            ]
            for (path, issue) in failures {
                let load = roots(home, ["YEN_CONFIG_PATH": path]).read()
                #expect(load.file.entries.isEmpty && load.file.errors.isEmpty)
                #expect(load.diagnostics == [.init(origin: .init(source: path, line: 1), issue: issue)])
            }
        }
    }

    @Test func vtRootsReloadReopensReplacedFilesAndClearsPriorFailures() throws {
        try withHome { home in
            let directory = home + "/Library/Application Support/" + release
            let path = directory + "/config.yen"
            let child = directory + "/child"
            try write("font-feature=+liga\nconfig-file=child\nmacos-option-as-alt=bad", to: path)
            let selection = roots(home)
            let first = selection.read()
            #expect(first.diagnostics == [.init(origin: .init(source: path, line: 2), issue: .open(child, .missing))])
            #expect(first.file.errors.map(\.origin) == [.init(source: path, line: 3)])
            try write("\nconfig-file=child", to: path)
            try write("font-feature=-calt", to: child)
            let next = selection.read()
            #expect(next.diagnostics.isEmpty && next.file.errors.isEmpty)
            #expect(next.file.entries.map(\.origin) == [.init(source: path, line: 2), .init(source: child, line: 1)])
            #expect(next.file.fontFeatures.resolved(includingDefaults: false).map(\.value) == [0])
            try write("\n\nfont-feature=+kern", to: child)
            #expect(selection.read().file.entries.last?.origin == .init(source: child, line: 3))
            #expect(first.file.fontFeatures.resolved(includingDefaults: false).map(\.value) == [1])
        }
    }

    @Test func vtRootsBrokenDefaultReportsItsSourceAndKeepsLaterRoots() throws {
        try withHome { home in
            let broken = home + "/.config/yen/config"
            try FileManager.default.createDirectory(atPath: broken, withIntermediateDirectories: true)
            try write("font-size=22", to: home + "/Library/Application Support/\(release)/config")
            let load = roots(home).read()
            #expect(load.diagnostics == [.init(origin: .init(source: broken, line: 1), issue: .open(broken, .notFile))])
            #expect(load.file.entries.map(\.value) == ["22"])
            #expect(load.file.errors.isEmpty)
        }
    }
}

extension ConfigurationRootsTests {
    @Test func vtRootsSupportPreferenceRechecksAvailabilityAfterReplacement() throws {
        try withHome { home in
            let plain = home + "/Library/Application Support/\(release)/config"
            let current = plain + ".yen"
            try write("font-feature=ss03", to: plain)
            try write("font-feature=ss04", to: current)
            try #require(Darwin.chmod(current, 0) == 0)
            defer { _ = Darwin.chmod(current, 0o600) }
            let selection = roots(home)
            let denied = ConfigurationTraversal.Diagnostic(origin: .init(source: current, line: 1),
                                                           issue: .open(current, .denied))
            #expect(roots(home, ["YEN_CONFIG_PATH": current]).read().diagnostics == [denied])
            let initial = selection.read()
            #expect(initial.diagnostics.isEmpty)
            #expect(initial.file.entries.map(\.value) == ["ss03"])

            try write("", to: plain)
            #expect(selection.read().diagnostics == [denied])
            try write("# no assignments", to: plain)
            #expect(selection.read().diagnostics.isEmpty)

            try write("font-feature=ss03", to: plain)
            let replacement = home + "/replacement"
            try write("\nfont-feature=ss04\nmacos-option-as-alt=invalid", to: replacement)
            try #require(Darwin.rename(replacement, current) == 0)
            let updated = selection.read()
            #expect(updated.diagnostics.isEmpty)
            #expect(updated.file.entries.map(\.value) == ["ss03", "ss04", "invalid"])
            #expect(updated.file.errors.map(\.origin) == [.init(source: current, line: 3)])
            #expect(initial.file.entries.map(\.value) == ["ss03"])
        }
    }

    @Test func vtRootsSupportLinksKeepBothNamesAndRecheckTheirTargets() throws {
        try withHome { home in
            let directory = home + "/Library/Application Support/" + release
            let plain = directory + "/config"
            let current = plain + ".yen"
            let target = home + "/target"
            let fm = FileManager.default
            try fm.createDirectory(atPath: directory, withIntermediateDirectories: true)
            try write("\nfont-feature=ss03", to: target)
            try fm.createSymbolicLink(atPath: plain, withDestinationPath: target)
            try fm.createSymbolicLink(atPath: current, withDestinationPath: directory)
            let selection = roots(home)
            let first = selection.read()
            #expect(first.diagnostics.isEmpty)
            #expect(first.file.entries.map(\.origin) == [.init(source: plain, line: 2)])

            try fm.createSymbolicLink(atPath: home + "/link", withDestinationPath: target)
            try #require(Darwin.rename(home + "/link", current) == 0)
            let both = selection.read()
            #expect(both.diagnostics.isEmpty)
            #expect(both.file.entries.map(\.origin) == [.init(source: plain, line: 2), .init(source: current, line: 2)])
            try fm.removeItem(atPath: target)
            let dangling = selection.read()
            #expect(dangling.file.entries.isEmpty && dangling.diagnostics.isEmpty)
        }
    }

    @Test func vtRootsSupportPreferenceDoesNotHideXDGOrIncludeFailures() throws {
        try withHome { home in
            let xdg = home + "/.config/yen/config"
            let plain = home + "/Library/Application Support/\(release)/config"
            let current = plain + ".yen"
            try write("font-feature=ss01", to: xdg)
            try FileManager.default.createDirectory(atPath: xdg + ".yen", withIntermediateDirectories: false)
            try write("font-feature=ss03\nconfig-file=config.yen", to: plain)
            try write("font-feature=ss04", to: current)
            try #require(Darwin.chmod(current, 0) == 0)
            defer { _ = Darwin.chmod(current, 0o600) }
            let load = roots(home).read()
            #expect(load.diagnostics == [
                .init(origin: .init(source: xdg + ".yen", line: 1), issue: .open(xdg + ".yen", .notFile)),
                .init(origin: .init(source: plain, line: 2), issue: .resolve("config.yen", .denied))
            ])
            #expect(load.file.entries.map(\.value) == ["ss01", "ss03", "config.yen"])
        }
    }
}

extension ConfigurationRootsTests {
    private func writeLines(to path: String, _ lines: String...) throws {
        try write(lines.joined(separator: "\n"), to: path)
    }

    private func expectFeatures(_ file: ConfigurationFile, _ expected: [(String, UInt32)],
                                at location: SourceLocation = #_sourceLocation) {
        let features = expected.map { FontFeatureSetting.Feature(tag: Array($0.0.utf8), value: $0.1) }
        let liga = FontFeatureSetting.Feature(tag: Array("liga".utf8), value: 1)
        #expect(file.fontFeatures.resolved(includingDefaults: false) == features, sourceLocation: location)
        #expect(file.fontFeatures.resolved() == [liga] + features, sourceLocation: location)
    }

    private func expectAxes(_ file: ConfigurationFile, _ face: FontVariationSetting.Face,
                            _ expected: [(String, Double)], at location: SourceLocation = #_sourceLocation) {
        let axes = file.fontVariations[face]
        #expect(axes.map(\.tag) == expected.map { Array($0.0.utf8) }, sourceLocation: location)
        #expect(axes.map(\.value) == expected.map(\.1), sourceLocation: location)
    }

    @Test func vtStyleDefaultsCollectFeaturesAndFourFacesBeforeRelativeIncludes() throws {
        try withHome { home in
            let xdg = home + "/.config/yen"
            let app = home + "/Library/Application Support/" + release
            try writeLines(to: xdg + "/config", "font-feature=-liga, cv01=2", "font-variation=wght=340",
                           "font-variation-bold=wght=620", "font-variation-italic=slnt=-10.5",
                           "font-variation-bold-italic=wght=680", "config-file=styles/face")
            try writeLines(to: xdg + "/config.yen", "font-feature=kern off", "font-variation=wdth=91.25",
                           "font-variation-italic=opsz=12")
            try writeLines(to: app + "/config", "font-feature=+calt", "font-variation-bold=GRAD=35",
                           "font-variation-bold-italic=wdth=105")
            try writeLines(to: app + "/config.yen", "font-feature=cv01=4", "font-variation=wght=410",
                           "font-variation-italic=slnt=-9", "config-file=styles/face")
            try writeLines(to: xdg + "/styles/face", "font-feature=+liga", "font-variation=opsz=14.5",
                           "font-variation-bold-italic=opsz=19", "config-file=next")
            try writeLines(to: app + "/styles/face", "font-feature=-kern", "font-variation-bold=wght=700",
                           "font-variation-bold-italic=slnt=-8")
            try writeLines(to: xdg + "/styles/next", "font-feature=ss02", "font-variation=wdth=92.5",
                           "font-variation-italic=ital=1", "font-variation-bold-italic=wght=720.5")

            let load = roots(home).read()
            #expect(load.diagnostics.isEmpty && load.file.diagnostics.isEmpty)
            let features = load.file.entries.filter { $0.key == "font-feature" }
            #expect(features.map(\.origin.source) == [
                xdg + "/config", xdg + "/config.yen", app + "/config", app + "/config.yen",
                xdg + "/styles/face", app + "/styles/face", xdg + "/styles/next"
            ])
            expectFeatures(load.file, [("liga", 0), ("cv01", 2), ("kern", 0), ("calt", 1),
                                       ("cv01", 4), ("liga", 1), ("kern", 0), ("ss02", 1)])
            expectAxes(load.file, .regular, [("wght", 340), ("wdth", 91.25), ("wght", 410),
                                             ("opsz", 14.5), ("wdth", 92.5)])
            expectAxes(load.file, .bold, [("wght", 620), ("GRAD", 35), ("wght", 700)])
            expectAxes(load.file, .italic, [("slnt", -10.5), ("opsz", 12), ("slnt", -9), ("ital", 1)])
            expectAxes(load.file, .boldItalic, [("wght", 680), ("wdth", 105), ("opsz", 19),
                                                ("slnt", -8), ("wght", 720.5)])
        }
    }

    @Test func vtStyleReloadReplaysResetsPerFaceAndReplacesDiagnostics() throws {
        try withHome { home in
            let app = home + "/Library/Application Support/" + release
            let path = app + "/config.yen"
            let child = app + "/parts/face"
            try writeLines(to: home + "/.config/yen/config", "font-feature=+kern", "font-variation=wght=300",
                           "font-variation-bold=wght=610", "font-variation-italic=slnt=-12",
                           "font-variation-bold-italic=wght=640")
            try writeLines(to: path, "# settings", "font-feature=", "font-feature=-liga, ss03=2", "font-variation=",
                           "font-variation=wdth=88.25", "font-variation-bold-italic=\"\"",
                           "font-variation-bold-italic=opsz=17", "font-variation-italic=oops=bad",
                           "config-file=parts/face")
            try writeLines(to: child, "# imported", "font-variation-bold=", "font-variation-bold=wght=710",
                           "font-variation-bold", "font-feature", "font-variation=bad=4", "font-feature=+calt",
                           "font-variation-bold-italic=slnt=-11.75")

            let selection = roots(home)
            let first = selection.read()
            #expect(first.diagnostics.isEmpty)
            #expect(first.file.diagnostics == [
                .init(origin: .init(source: path, line: 8), issue: .fontVariation(.italic, .invalidValue)),
                .init(origin: .init(source: child, line: 4), issue: .fontVariation(.bold, .valueRequired)),
                .init(origin: .init(source: child, line: 5), issue: .fontFeatureValueRequired),
                .init(origin: .init(source: child, line: 6), issue: .fontVariation(.regular, .invalidValue))
            ])
            expectFeatures(first.file, [("liga", 0), ("ss03", 2), ("calt", 1)])
            expectAxes(first.file, .regular, [("wdth", 88.25)])
            expectAxes(first.file, .bold, [("wght", 710)])
            expectAxes(first.file, .italic, [("slnt", -12)])
            expectAxes(first.file, .boldItalic, [("opsz", 17), ("slnt", -11.75)])

            try writeLines(to: path, "font-feature=+liga", "font-variation=opsz=15.5",
                           "font-variation-bold=wght=720", "config-file=parts/face")
            try writeLines(to: child, "font-feature=-kern, cv20=3", "font-variation-italic=",
                           "font-variation-italic=ital=1", "font-variation-bold-italic=",
                           "font-variation-bold-italic=wght=730.5")
            let replaced = selection.read()
            #expect(replaced.diagnostics.isEmpty && replaced.file.diagnostics.isEmpty)
            expectFeatures(replaced.file, [("kern", 1), ("liga", 1), ("kern", 0), ("cv20", 3)])
            expectAxes(replaced.file, .regular, [("wght", 300), ("opsz", 15.5)])
            expectAxes(replaced.file, .bold, [("wght", 610), ("wght", 720)])
            expectAxes(replaced.file, .italic, [("ital", 1)])
            expectAxes(replaced.file, .boldItalic, [("wght", 730.5)])

            try writeLines(to: child, "font-feature=", "font-variation=", "font-variation-bold=",
                           "font-variation-italic=", "font-variation-bold-italic=")
            let cleared = selection.read()
            #expect(cleared.diagnostics.isEmpty && cleared.file.diagnostics.isEmpty)
            expectFeatures(cleared.file, [])
            for face in FontVariationSetting.Face.allCases {
                #expect(cleared.file.fontVariations[face].isEmpty)
            }
            expectAxes(first.file, .italic, [("slnt", -12)])
            expectAxes(replaced.file, .italic, [("ital", 1)])
        }
    }

    @Test func vtStyleRelativeIncludeKeepsRawAxisBytesAndMalformedSourceLines() throws {
        try withHome { home in
            let app = home + "/Library/Application Support/" + release
            let child = app + "/child"
            try write("font-feature=-calt\nfont-variation=wght=420", to: home + "/.config/yen/config")
            try write("config-file=child", to: app + "/config.yen")
            let chunks = ["# opaque\r\nfont-variation-italic=ab", "c=-2.5\r\nfont-feature=li",
                          "g\r\nfont-variation-bold=wght=7", "0\r\nfont-variation=wght=465.5\r\nfont-feature=+kern"]
            let bytes = Data(chunks.map(\.utf8).joined(separator: [0xff]))
            try bytes.write(to: URL(filePath: child), options: .atomic)

            let load = roots(home).read()
            #expect(load.diagnostics.isEmpty)
            #expect(load.file.diagnostics == [
                .init(origin: .init(source: child, line: 3), issue: .invalidUTF8(key: "font-feature")),
                .init(origin: .init(source: child, line: 4), issue: .fontVariation(.bold, .invalidValue))
            ])
            let entries = load.file.entries.filter { $0.origin.source == child }
            #expect(entries.map(\.origin.line) == [5, 6])
            expectFeatures(load.file, [("calt", 0), ("kern", 1)])
            expectAxes(load.file, .regular, [("wght", 420), ("wght", 465.5)])
            expectAxes(load.file, .bold, [])
            #expect(load.file.fontVariations[.italic].map(\.tag) == [[0x61, 0x62, 0xff, 0x63]])
            #expect(load.file.fontVariations[.italic].map(\.value) == [-2.5])
            expectAxes(load.file, .boldItalic, [])
        }
    }
}
