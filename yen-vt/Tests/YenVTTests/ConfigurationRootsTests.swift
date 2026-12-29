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
            var data = Data("\u{feff}# settings\r\nfont-style=".utf8)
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
                                                   issue: .invalidUTF8(key: "font-style"))])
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

    @Test func vtRootsFirstReadWritesATemplateAndNewFilesAreDiscovered() throws {
        try withHome { home in
            let selection = roots(home)
            let initial = selection.read()
            #expect(initial.file.entries.isEmpty)
            #expect(initial.diagnostics.isEmpty)
            // Config.loadDefaultFiles writes it only to Application Support, and does not read it back.
            let template = home + "/Library/Application Support/\(release)/config.yen"
            #expect(try FileManager.default.contentsOfDirectory(atPath: home) == ["Library"])
            #expect(try String(contentsOfFile: template, encoding: .utf8).contains("#   \(template)\n"))
            #expect(initial.file.loadedFiles.count == 1)
            try write("title=mine", to: template)
            #expect(selection.read().file.entries.map(\.value) == ["mine"])
            try FileManager.default.removeItem(atPath: template)
            try write("font-size=17", to: home + "/.config/yen/config.yen")
            #expect(selection.read().file.entries.map(\.value) == ["17"])
        }
    }

    // src/config/edit.zig openPath: a file with text, then an empty one, each time Application Support first.
    @Test func vtRootsNameTheFileThatOpenConfigOpens() throws {
        try withHome { home in
            let support = home + "/Library/Application Support/\(release)/", xdg = home + "/.config/yen/"
            let order = [support + "config.yen", support + "config", xdg + "config.yen", xdg + "config"]
            let selection = roots(home)
            #expect(selection.fileToOpen() == order[0])
            #expect(try Data(contentsOf: URL(filePath: order[0])).isEmpty)
            try FileManager.default.removeItem(atPath: order[0])
            for path in order.reversed() {
                try write("", to: path)
                #expect(selection.fileToOpen() == path)
            }
            for path in order.reversed() {
                try write("title=mine", to: path)
                #expect(selection.fileToOpen() == path)
                #expect(try String(contentsOfFile: path, encoding: .utf8) == "title=mine")
            }
        }
    }

    // src/config/edit.zig configPath: a file that cannot be read stops the search, but only before one with text.
    @Test func vtRootsOpenNothingAfterAFileThatTheUserCannotRead() throws {
        try withHome { home in
            let support = home + "/Library/Application Support/\(release)/", xdg = home + "/.config/yen/"
            let selection = roots(home)
            try write("title=mine", to: support + "config")
            try write("title=mine", to: xdg + "config.yen")
            try FileManager.default.setAttributes([.posixPermissions: 0], ofItemAtPath: support + "config")
            #expect(selection.fileToOpen() == "")
            try write("title=mine", to: support + "config.yen")
            #expect(selection.fileToOpen() == support + "config.yen")
            try FileManager.default.removeItem(atPath: support + "config.yen")
            try FileManager.default.createDirectory(atPath: support + "config.yen/more", withIntermediateDirectories: true)
            #expect(selection.fileToOpen() == support + "config.yen")
        }
    }

    @Test func vtRootsOpenALinkWhoseTargetIsMissing() throws {
        try withHome { home in
            let support = home + "/Library/Application Support/\(release)"
            try FileManager.default.createDirectory(atPath: support, withIntermediateDirectories: true)
            let link = support + "/config.yen"
            try FileManager.default.createSymbolicLink(atPath: link, withDestinationPath: home + "/dotfiles/config.yen")
            #expect(roots(home).fileToOpen() == link)
            #expect(try FileManager.default.destinationOfSymbolicLink(atPath: link) == home + "/dotfiles/config.yen")
        }
    }

    @Test func vtRootsOpenANamedFileAsItIs() throws {
        try withHome { home in
            let named = home + "/mine.yen"
            #expect(roots(home, ["YEN_CONFIG_PATH": named]).fileToOpen() == named)
            #expect(roots(home, bundle: verify).fileToOpen() == home + "/Library/Application Support/\(verify)/config.yen")
            let made = try FileManager.default.contentsOfDirectory(atPath: home)
            #expect(made.isEmpty)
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
                (prefix + "\0tail", .invalidURL)
            ]
            for (path, issue) in failures {
                let load = roots(home, ["YEN_CONFIG_PATH": path]).read()
                #expect(load.file.entries.isEmpty && load.file.errors.isEmpty)
                #expect(load.diagnostics == [.init(origin: .init(source: path, line: 1), issue: issue)])
            }
            #expect(try FileManager.default.contentsOfDirectory(atPath: home).sorted() == ["Library", "prefix"])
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

extension ConfigurationRootsTests {
    private func themePaths(_ home: String) -> ConfigurationTheme.Paths {
        .init(user: home + "/.config/yen/themes", bundled: home + "/resources/themes", home: home)
    }

    @Test func vtThemeSelectsAfterIncludesAndReplaysRootOverridesOnce() throws {
        try withHome { home in
            let config = home + "/.config/yen/config"
            let child = home + "/.config/yen/sub/child"
            let theme = home + "/.config/yen/themes/Sea"
            try write("background=#abcdef\ntheme=First\nworking-directory=\(home)\nconfig-file=sub/child", to: config)
            try write("theme=Second", to: home + "/Library/Application Support/\(release)/config.yen")
            try write("# final\ntheme=Sea\npalette=1=#abcd00", to: child)
            try write("theme=Wrong", to: home + "/sub/child")
            try write("theme=Other\nconfig-file=trap\nbackground=#123456\npalette=1=#000000", to: theme)
            try write("background=#ff0000", to: home + "/.config/yen/themes/trap")
            try write("background=#111111", to: home + "/resources/themes/Sea")
            let load = roots(home).read()
            var attempts: [[UInt8]] = []
            let result = load.resolvingTheme(.light, paths: themePaths(home)) {
                attempts.append($0)
                return ConfigurationInput.open($0)
            }
            #expect(load.diagnostics.isEmpty && result.diagnostics.isEmpty)
            #expect(attempts == [Array(theme.utf8)])
            #expect(result.reference?.origin == .init(source: child, line: 2))
            #expect(result.entries.prefix(4).map(\.value) == ["Other", "trap", "#123456", "1=#000000"])
            #expect(result.entries.first?.origin == .init(source: theme, line: 1))
            #expect(Array(result.entries.dropFirst(4)) == load.file.entries)
            #expect(result.entries.filter { $0.key == "background" }.map(\.value) == ["#123456", "#abcdef"])
        }
    }

    @Test func vtThemeSwitchesAppearanceAndRereadsIncludesOnFullReload() throws {
        try withHome { home in
            let selection = roots(home, ["YEN_CONFIG_PATH": home + "/root"])
            let paths = themePaths(home)
            try write("config-file=child", to: home + "/root")
            try write(#"theme=dark:Night: Two, light:Old, light:"Day, One","#, to: home + "/child")
            try write("foreground=#ffffff", to: paths.user + "/Day, One")
            try write("foreground=#111111", to: paths.user + "/Night: Two")
            let saved = selection.read()
            let first = saved.resolvingTheme(.light, paths: paths)
            try write("theme=~/Day, One", to: home + "/child")
            try write("foreground=#bbbbbb", to: paths.user + "/Day, One")
            #expect(saved.resolvingTheme(.dark, paths: paths).entries.first?.value == "#111111")
            #expect(saved.resolvingTheme(.light, paths: paths).entries.first?.value == "#bbbbbb")
            #expect(first.entries.first?.value == "#ffffff")
            #expect(first.reference?.light == Array("Day, One".utf8))
            #expect(first.reference?.dark == Array("Night: Two".utf8))
            #expect(selection.read().resolvingTheme(.light, paths: paths).diagnostics.map(\.issue) == [.invalidValue])
            try write("theme=Night", to: home + "/child")
            try write("foreground=#222222", to: home + "/resources/themes/Night")
            #expect(selection.read().resolvingTheme(.dark, paths: paths).entries.first?.value == "#222222")
            try write("theme=", to: home + "/root")
            #expect(selection.read().resolvingTheme(.light, paths: paths).reference == nil)
        }
    }

    @Test func vtThemeRejectsInvalidPairsWithoutErasingSelectionAndResetsExplicitly() throws {
        try withHome { home in
            let config = home + "/.config/yen/config"
            let paths = themePaths(home)
            try write("", to: paths.user + "/Sea")
            let bad = ["light:X", "light:X,dark:Y,day:Z", "light=X,dark=Y", "A: B",
                       #"light:"\q",dark:Y"#, #"light:"\u{110000}",dark:Y"#, #"light:"X,dark:Y"#]
            let lines = ["theme=Sea", "theme"] + bad.map { "theme=" + $0 }
            try write(lines.joined(separator: "\n"), to: config)
            let result = roots(home).read().resolvingTheme(.dark, paths: paths)
            #expect(result.path == Array((paths.user + "/Sea").utf8))
            #expect(result.diagnostics.map(\.origin.line) == Array(2...lines.count))
            #expect(result.diagnostics.allSatisfy { $0.origin.source == config })
            #expect(result.diagnostics.map(\.issue) == [.valueRequired] + Array(repeating: .invalidValue, count: 4)
                + [.named("IllegalEscape"), .named("IllegalEscape"), .named("UnclosedQuote")])
            for reset in ["", "\"\""] {
                try write("theme=Sea\ntheme=" + reset, to: config)
                let clear = roots(home).read().resolvingTheme(.light, paths: paths) { _ in
                    Issue.record("A reset attempted to open a theme")
                    return .failure(.other)
                }
                #expect(clear.reference == nil && clear.diagnostics.isEmpty)
            }
        }
    }

    @Test func vtThemeOnlyFallsBackOnMissingAndReportsEveryMissingPath() throws {
        try withHome { home in
            let paths = themePaths(home)
            let user = paths.user + "/Sea"
            let bundled = home + "/resources/themes/Sea"
            try write("theme=Sea", to: home + "/.config/yen/config")
            try write("foreground=#123456", to: bundled + ".yen")
            let load = roots(home).read()
            let missing = load.resolvingTheme(.dark, paths: paths)
            #expect(missing.diagnostics.map(\.issue) == [.open(Array(user.utf8), .missing),
                                                          .open(Array(bundled.utf8), .missing)])
            try write("foreground=#aabbcc", to: bundled)
            let fallback = load.resolvingTheme(.dark, paths: paths)
            #expect(fallback.path == Array(bundled.utf8) && fallback.diagnostics.isEmpty)
            try write("", to: user + "/child")
            #expect(load.resolvingTheme(.dark, paths: paths).diagnostics.map(\.issue) == [.open(Array(user.utf8), .notFile)])
            var attempts: [[UInt8]] = []
            let denied = load.resolvingTheme(.dark, paths: paths) {
                attempts.append($0)
                return .failure(.denied)
            }
            #expect(attempts == [Array(user.utf8)])
            #expect(denied.diagnostics.map(\.issue) == [.open(Array(user.utf8), .denied)])
        }
    }

    @Test func vtThemeAbsoluteAndHomePathsKeepLinkSpellingAndRejectRelativeOrNulPaths() throws {
        try withHome { home in
            let paths = themePaths(home)
            let root = home + "/.config/yen/config"
            let link = home + "/café #%.yen"
            try write("\nforeground=#ffcc33", to: home + "/target")
            try FileManager.default.createSymbolicLink(atPath: link, withDestinationPath: "target")
            for value in [link, "~/café #%.yen"] {
                try write("theme=" + value, to: root)
                let result = roots(home).read().resolvingTheme(.light, paths: paths)
                #expect(result.path == Array(link.utf8))
                #expect(result.entries.first?.origin.source.utf8.elementsEqual(link.utf8) == true)
                #expect(result.entries.first?.origin.line == 2)
            }
            for value in ["./Sea", "a/b", "Sea/", link + "\0extra", "Sea\0suffix", "~/" + String(repeating: "x", count: 1024)] {
                try write("theme=" + value, to: root)
                let result = roots(home).read().resolvingTheme(.light, paths: paths) { _ in
                    Issue.record("Invalid theme path reached open")
                    return .failure(.other)
                }
                #expect(result.diagnostics.map(\.issue) == [.invalidPath])
            }
            try write("theme=Sea", to: root)
            let invalid = ConfigurationTheme.Paths(user: "themes", bundled: nil, home: nil)
            #expect(roots(home).read().resolvingTheme(.light, paths: invalid).diagnostics.map(\.issue) == [.invalidPath])
        }
    }

    @Test func vtThemeRetainsOpaqueAndEscapedReferenceBytes() throws {
        try withHome { home in
            let root = home + "/.config/yen/config"
            let paths = themePaths(home)
            let prefix = Array((paths.user + "/").utf8)
            try write(#"theme=light:"\x53\u{65}a",dark:"\xFF""#, to: root)
            let load = roots(home).read()
            #expect(load.resolvingTheme(.light, paths: paths).reference?.light == Array("Sea".utf8))
            try Data(Array("theme=".utf8) + [255]).write(to: URL(filePath: root), options: .atomic)
            for input in [load, roots(home).read()] {
                let result = input.resolvingTheme(.dark, paths: paths) { _ in .success { nil } }
                #expect(result.path == prefix + [255])
            }
        }
    }

    @Test func vtThemePreservesStreamBoundaryAndThemeDiagnosticOrigin() throws {
        try withHome { home in
            let paths = themePaths(home)
            let source = paths.user + "/Sea"
            try write("\u{feff}theme=Sea", to: home + "/.config/yen/config")
            let load = roots(home).read()
            var first = true
            let broken = load.resolvingTheme(.light, paths: paths) { _ in
                .success {
                    guard first else { throw ConfigurationTraversal.Failure.other }
                    first = false
                    return Array("\u{feff}foreground=#ffffff\nunfinished".utf8)
                }
            }
            #expect(broken.entries.first?.key == "\u{feff}foreground")
            #expect(broken.diagnostics == [.init(origin: .init(source: source, line: 2), issue: .readFailure)])
            try write("# header\n" + String(repeating: "x", count: 4095) + "\nbackground=#000000", to: source)
            let long = load.resolvingTheme(.light, paths: paths)
            #expect(long.entries == load.file.entries)
            #expect(long.diagnostics == [.init(origin: .init(source: source, line: 2), issue: .lineTooLong)])
        }
    }

    @Test func vtThemeFileReportsItsOwnInvalidThemeAndBareIncludeLines() throws {
        try withHome { home in
            let paths = themePaths(home)
            let source = paths.user + "/Sea"
            try write("theme=Sea", to: home + "/.config/yen/config")
            try write("background=#123456\ntheme=light:Other\nconfig-file", to: source)
            let result = roots(home).read().resolvingTheme(.light, paths: paths)
            // Config.loadTheme parses the file with the same field parser as a root file.
            let origins = result.diagnostics.map(\.origin) + result.traversalDiagnostics.map(\.origin)
            #expect(origins == [.init(source: source, line: 2), .init(source: source, line: 3)])
            #expect(result.entries.contains { $0.key == "background" && $0.value == "#123456" })
        }
    }
}

// MARK: The place and the words of the launch

extension ConfigurationRootsTests {
    /// The engine opens both from the current folder, as any program does.
    @Test func vtRootsReadRelativeNamesFromTheCurrentFolder() throws {
        try withHome { home in
            try write("title=explicit\nconfig-file=child", to: home + "/work/mine/my.yen")
            try write("class=child", to: home + "/work/mine/child")
            try write("title=xdg", to: home + "/work/xdg/yen/config.yen")
            func read(_ environment: [String: String]) -> ConfigurationTraversal {
                ConfigurationRoots(environment: environment, homeDirectory: home,
                                   applicationSupportDirectory: home + "/Library/Application Support",
                                   bundleIdentifier: release, currentDirectory: home + "/work").read()
            }
            let explicit = read(["YEN_CONFIG_PATH": "mine/my.yen"])
            #expect(explicit.file.entries.map(\.value) == ["explicit", "child", "child"])
            #expect(explicit.diagnostics.isEmpty)
            #expect(read(["XDG_CONFIG_HOME": "xdg"]).file.entries.map(\.value) == ["xdg"])
        }
    }

    @Test func vtRootsNameTheThemeFolders() {
        func themes(_ environment: [String: String], bundle: String? = nil) -> ConfigurationTheme.Paths {
            ConfigurationRoots(environment: environment, homeDirectory: "/account", applicationSupportDirectory: "/s",
                               bundleIdentifier: bundle, resourcesDirectory: "/App/yen", currentDirectory: "/work").themes
        }
        let plain = themes([:])
        #expect(plain.user == "/account/.config/yen/themes" && plain.bundled == "/App/yen/themes" && plain.home == "/account")
        let named = themes(["HOME": "/h", "XDG_CONFIG_HOME": "x", "YEN_RESOURCES_DIR": "/r/"], bundle: release)
        #expect(named.user == "/work/x/yen/themes" && named.bundled == "/r/themes" && named.home == "/h")
        #expect(themes(["YEN_RESOURCES_DIR": "", "XDG_CONFIG_HOME": ""]).user == plain.user)
    }

    private func launched(_ words: [String], in home: String, title: String = "file") throws
        -> (values: ConfigurationValues, traversal: ConfigurationTraversal, errors: [String]) {
        try write("title=\(title)\nbackground-opacity=0.4\nconfig-file=?inc\nshell-integration=fish\nfont-family=File",
                  to: home + "/.config/yen/config.yen")
        try write("background-opacity=0.7", to: home + "/.config/yen/inc")
        try write("title=argument include", to: home + "/work/arg.yen")
        let load = ConfigurationRoots(environment: [:], homeDirectory: home,
                                      applicationSupportDirectory: home + "/Library/Application Support",
                                      bundleIdentifier: release, currentDirectory: home + "/work")
            .read(arguments: words.map { Array($0.utf8) })
        let result = ConfigurationValues.resolve(load.file, themesDiffer: false, host: ConfigurationValuesTests.host)
        return (result.values, load, result.diagnostics.map { "\($0)" } + load.errors.map { "\($0)" })
    }

    /// Each expected value is the engine's answer after yen_config_load_cli_args for the same files and words.
    @Test func vtArgumentsApplyAfterTheFilesAndBeforeTheIncludes() throws {
        try withHome { home in
            let set = try launched(["--title=arg", "+action", "--background-opacity=0.9"], in: home)
            #expect(set.values.title?.bytes == Array("arg".utf8) && set.values.backgroundOpacity == 0.7)
            let include = try launched(["--config-file=arg.yen", "--title=a", "--background-image=pic.png"], in: home)
            #expect(include.values.title?.bytes == Array("argument include".utf8))
            #expect(include.values.backgroundImage?.bytes == Array((home + "/work/pic.png").utf8))
            // Nothing is trimmed, and quotes stay.
            let raw = try launched(["--title = x", "--title=\"q\"", "-foo", "YES", "--title", "--nope=2"], in: home)
            #expect(raw.values.title?.bytes == Array("\"q\"".utf8))
            #expect(raw.errors == [
                "cli:1:title : unknown field", "cli:5:title: value required", "cli:6:nope: unknown field",
                "cli:3:-foo: invalid field", "cli:4:YES: invalid field"
            ])
        }
    }

    @Test func vtArgumentsCanLeaveOutTheDefaultFiles() throws {
        try withHome { home in
            for words in [["--config-default-files=false"], ["--config-default-files=x", "--config-default-files=0"]] {
                let bare = try launched(words + ["--background-opacity=0.9"], in: home)
                #expect(bare.values.title == nil && bare.values.backgroundOpacity == 0.9 && !bare.values.configDefaultFiles)
            }
            for word in ["--config-default-files", "--config-default-files=", "--config-default-files=true"] {
                let all = try launched(["--config-default-files=false", word], in: home)
                #expect(all.values.title?.bytes == Array("file".utf8))
            }
        }
    }

    /// Config.loadCliArgs marks the four lists so that the first family replaces the ones of the files.
    @Test func vtArgumentFamiliesReplaceTheFamiliesOfTheFiles() throws {
        try withHome { home in
            let expected = [
                (["--font-family=A", "--font-family=B"], ["A", "B"]), (["--font-family-bold=A"], ["File"]), (["--font-family="], [])
            ]
            for (words, names) in expected {
                let file = try launched(words, in: home).traversal.file
                #expect(file.fonts[.regular].families.map(\.name) == names)
            }
        }
    }

    @Test func vtArgumentCommandTakesTheRestOfTheLine() throws {
        try withHome { home in
            let run = try launched(["--title=a", "-e", "vim", "+10", "--title=b"], in: home)
            #expect(run.values.title?.bytes == Array("a".utf8) && run.errors.isEmpty)
            #expect(run.values.initialCommand == .direct(["vim", "+10", "--title=b"].map { .init(Array($0.utf8)) }))
            #expect(run.values.quitAfterLastWindowClosed && run.values.quitAfterLastWindowClosedDelay == nil)
            #expect(run.values.shellIntegration == .detect && run.values.gtkSingleInstance == .false)
            let empty = try launched(["-e"], in: home)
            #expect(empty.errors == ["cli:1: missing command after -e"] && empty.values.shellIntegration == .fish)
            // A theme replays the files, and the command still counts.
            try write("title=theme", to: home + "/themes/Sea")
            let theme = try launched(["--theme=Sea", "-e", "ls"], in: home).traversal
                .resolvingTheme(.light, paths: .init(user: home + "/themes", bundled: nil, home: nil))
            #expect(theme.file.loadedFiles.last?.command == [Array("ls".utf8)] && theme.path != nil)
        }
    }

    /// The engine's answers for `-e ls`: a file that config-file names follows the command, unless a theme replays both.
    @Test func vtIncludedFilesFollowTheArgumentCommandWithoutATheme() throws {
        try withHome { home in
            let late = "quit-after-last-window-closed=false\nquit-after-last-window-closed-delay=5s\nshell-integration=fish"
            try write(late + "\ninitial-command=top", to: home + "/work/late")
            try write("title=theme", to: home + "/themes/Sea")
            let load = try launched(["--theme=Sea", "--config-file=late", "-e", "ls"], in: home).traversal
            let paths = ConfigurationTheme.Paths(user: home + "/themes", bundled: nil, home: nil)
            for (file, included) in [(load.file, true), (load.resolvingTheme(.light, paths: paths).file, false)] {
                let values = ConfigurationValues.resolve(file, themesDiffer: false, host: ConfigurationValuesTests.host).values
                #expect(values.quitAfterLastWindowClosed == !included)
                #expect((values.quitAfterLastWindowClosedDelay == nil) == !included)
                #expect(values.shellIntegration == (included ? .fish : .detect))
                #expect((values.initialCommand == .direct([.init(Array("ls".utf8))])) == !included)
            }
        }
    }

    /// loadOptionalFile only logs a root file that does not open. Every other file is an error for the user.
    @Test func vtErrorsLeaveOutWhatTheEngineOnlyLogs() throws {
        try withHome { home in
            let folder = home + "/.config/yen"
            try write("", to: folder + "/config/x")
            try write("config-file=gone\nconfig-file=config\ntheme=None", to: folder + "/config.yen")
            let load = roots(home).read()
            #expect(load.diagnostics.map(\.issue) == [
                .open(folder + "/config", .notFile), .open(folder + "/gone", .missing), .open(folder + "/config", .notFile)
            ])
            let main = folder + "/config.yen"
            let result = load.resolvingTheme(.light, paths: .init(user: "/none", bundled: nil, home: nil))
            #expect(result.errors == [
                "\(main):3: theme \"None\" not found, tried path \"/none/None\"",
                "\(main):1: error opening config-file \(folder)/gone: error.FileNotFound",
                "\(main):2: config-file \(folder)/config: not reading because it is not a file"
            ])
            let interrupted = load.resolvingTheme(.light, paths: .init(user: "/none", bundled: nil, home: nil)) { _ in
                .success { throw ConfigurationTraversal.Failure.other }
            }
            #expect(interrupted.diagnostics.map(\.issue) == [.readFailure] && interrupted.errors == load.errors.map { "\($0)" })
        }
    }
}
