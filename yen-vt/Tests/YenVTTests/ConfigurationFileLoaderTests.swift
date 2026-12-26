import Darwin
import Foundation
import Testing
@testable import YenVT

@Suite(.serialized)
struct ConfigurationFileLoaderTests {
    private func withScratch(_ body: (String) throws -> Void) throws {
        let value = try #require(getenv("YEN_VT_SCRATCH"))
        let scratch = try #require(String(validatingCString: value))
        try #require(scratch.hasPrefix("/") && scratch != "/")
        let folder = URL(filePath: scratch, directoryHint: .isDirectory)
            .appending(path: "loader-\(UUID().uuidString)", directoryHint: .isDirectory)
        let fm = FileManager.default
        try fm.createDirectory(at: folder, withIntermediateDirectories: false)
        defer {
            do { try fm.removeItem(at: folder) }
            catch { Issue.record("Cannot remove the temporary loader fixture") }
        }
        var base = folder.resolvingSymlinksInPath().path(percentEncoded: false)
        while base.hasSuffix("/") { base.removeLast() }
        try body(base)
    }

    private func write(_ text: String, to path: String) throws {
        try Data(text.utf8).write(to: URL(filePath: path, directoryHint: .notDirectory))
    }

    @Test func relativeAliasesShareCanonicalSourceAndNestedIncludesUseItsParent() throws {
        try withScratch { base in
            let fm = FileManager.default
            let root = base + "/root"
            let dir = base + "/actual"
            try fm.createDirectory(atPath: dir, withIntermediateDirectories: false)
            try write("config-file=alias\nconfig-file=actual/theme\nk=root", to: root)
            try fm.createSymbolicLink(atPath: base + "/alias", withDestinationPath: dir + "/theme")
            try write("config-file=../sibling\nk=theme", to: dir + "/theme")
            try write("k=child", to: base + "/sibling")
            let load = ConfigurationTraversal.load(rootBytes: Array(root.utf8))
            let entries = load.file.entries.filter { $0.key == "k" }
            #expect(entries.map(\.value) == ["root", "theme", "child"])
            #expect(entries.map(\.origin.source) == [root, dir + "/theme", base + "/sibling"])
            #expect(load.diagnostics.map(\.issue) == [.cycle(dir + "/theme")])
        }
    }

    @Test func missingFallsBackButNotDirectoryIsNotOptional() throws {
        try withScratch { base in
            let root = base + "/root"
            try write("config-file=?./missing\nconfig-file=missing\nconfig-file=required\nconfig-file=?root/sub", to: root)
            let load = ConfigurationTraversal.load(rootBytes: Array(root.utf8))
            #expect(load.diagnostics.map(\.issue) == [
                .resolve("root/sub", .other), .cycle(base + "/missing"), .open(base + "/required", .missing)
            ])
            #expect(load.diagnostics.map(\.origin.line) == [4, 2, 3])
        }
    }

    @Test func explicitHomeAndAbsoluteSymlinkPreserveSpelling() throws {
        try withScratch { base in
            let root = base + "/root"
            let alias = base + "/alias"
            try write("k=ok", to: base + "/target")
            try FileManager.default.createSymbolicLink(atPath: alias, withDestinationPath: base + "/target")
            try write("config-file=\(alias)\nconfig-file=~/target", to: root)
            let load = ConfigurationTraversal.load(rootBytes: Array(root.utf8), homeBytes: Array(base.utf8))
            #expect(load.file.entries.filter { $0.key == "k" }.map(\.origin.source) == [alias, base + "/target"])
            #expect(load.diagnostics.isEmpty)
        }
    }

    @Test func rawNameNeverOpensReplacementTextAndNULNeverOpensPrefix() throws {
        try withScratch { base in
            let root = base + "/root"
            try write("k=wrong", to: base + "/\u{fffd}")
            try write("k=wrong", to: base + "/prefix")
            var bytes = Array("config-file=\(base)/".utf8)
            bytes.append(255)
            bytes += Array("\nconfig-file=\(base)/prefix\0tail\nk=right".utf8)
            try Data(bytes).write(to: URL(filePath: root, directoryHint: .notDirectory))
            let load = ConfigurationTraversal.load(rootBytes: Array(root.utf8))
            #expect(load.file.entries.filter { $0.key == "k" }.map(\.value) == ["right"])
            #expect(load.diagnostics.map(\.origin.line) == [2, 1])
            #expect(load.diagnostics.first?.issue == .unsupportedPathBytes)
        }
    }

    @Test func relativeSymlinkExpandsBeforeDotSegments() throws {
        try withScratch { base in
            let fm = FileManager.default
            let root = base + "/root"
            let actual = base + "/actual"
            try fm.createDirectory(atPath: actual + "/nested", withIntermediateDirectories: true)
            try fm.createSymbolicLink(atPath: base + "/link", withDestinationPath: actual + "/nested")
            try write("config-file=link/../theme", to: root)
            try write("k=wrong", to: base + "/theme")
            try write("k=right", to: actual + "/theme")
            let load = ConfigurationTraversal.load(rootBytes: Array(root.utf8))
            #expect(load.file.entries.filter { $0.key == "k" }.map(\.value) == ["right"])
            #expect(load.diagnostics.isEmpty)
        }
    }

    @Test func deniedRelativeIncludesDoNotEnterTheCycleSet() throws {
        try withScratch { base in
            let root = base + "/root"
            let locked = base + "/locked"
            try write("macos-option-as-alt=true", to: locked)
            try #require(locked.withCString { Darwin.chmod($0, 0) } == 0)
            defer { _ = locked.withCString { Darwin.chmod($0, 0o600) } }
            let sibling = base + "/sibling"
            try write("macos-option-as-alt=left", to: sibling)
            try write("""
                config-file=?locked
                config-file=?locked
                config-file=?\(locked)
                config-file=?\(locked)
                config-file=sibling
                """, to: root)

            let paths = [base, root, locked, sibling]
            let known = sibling.withCString { Darwin.open($0, O_RDONLY | O_CLOEXEC) }
            try #require(known >= 0)
            defer { _ = Darwin.close(known) }
            try #require(try descriptors(for: paths) == [known])
            for _ in 0..<16 {
                let load = ConfigurationTraversal.load(rootBytes: Array(root.utf8))
                #expect(load.diagnostics.map(\.issue) == [
                    .resolve("locked", .denied), .resolve("locked", .denied),
                    .open(locked, .denied), .cycle(locked)
                ])
                #expect(load.diagnostics.map(\.origin.line) == [1, 2, 3, 4])
                #expect(load.file.optionAsAlt.resolved(layoutID: nil) == .left)
            }
            #expect(try descriptors(for: paths) == [known])
        }
    }

    @Test func losingTheDeclaringDirectoryDoesNotPermitAChangedInclude() throws {
        try withScratch { base in
            let dir = base + "/config"
            let root = dir + "/root"
            try FileManager.default.createDirectory(atPath: dir, withIntermediateDirectories: false)
            try write("macos-option-as-alt=left\nconfig-file=?../sibling", to: root)
            try write("macos-option-as-alt=right", to: base + "/sibling")
            let rootBytes = Array(root.utf8)
            var opened: [[UInt8]] = []
            let load = ConfigurationTraversal(rootBytes: rootBytes, resolveRelative: ConfigurationInput.resolve) { path in
                opened.append(path)
                let input = ConfigurationInput.open(path)
                if path == rootBytes {
                    #expect(Darwin.rename(dir, dir + "-moved") == 0)
                }
                return input
            }
            #expect(opened == [rootBytes])
            #expect(load.diagnostics.map(\.issue) == [.resolve("../sibling", .missingDirectory)])
            #expect(load.diagnostics.map(\.origin.line) == [2])
            #expect(load.file.optionAsAlt.resolved(layoutID: nil) == .left)
        }
    }

    @Test func aLostChildDirectoryStopsTheRecursiveLoadBeforeLaterSiblings() throws {
        for replaceWithFile in [false, true] {
            try withScratch { base in
                let dir = base + "/config"
                let child = dir + "/child"
                let root = base + "/root"
                let later = base + "/later"
                try FileManager.default.createDirectory(atPath: dir, withIntermediateDirectories: false)
                try write("config-file=\(child)\nconfig-file=\(later)", to: root)
                try write("macos-option-as-alt=left\nconfig-file=?relative", to: child)
                try write("macos-option-as-alt=right", to: later)
                var opened: [[UInt8]] = []
                let load = ConfigurationTraversal(
                    rootBytes: Array(root.utf8), resolveRelative: ConfigurationInput.resolve
                ) { path in
                    opened.append(path)
                    let input = ConfigurationInput.open(path)
                    if path == Array(child.utf8) {
                        #expect(Darwin.rename(dir, dir + "-moved") == 0)
                        if replaceWithFile {
                            #expect(FileManager.default.createFile(atPath: dir, contents: Data()))
                        }
                    }
                    return input
                }
                #expect(opened == [Array(root.utf8), Array(child.utf8)])
                #expect(load.diagnostics.map(\.origin) == [.init(source: child, line: 2)])
                #expect(load.file.optionAsAlt.resolved(layoutID: nil) == .left)
            }
        }
    }

    @Test func anUnreadableRootDirectoryStillAllowsAbsoluteIncludes() throws {
        try withScratch { base in
            let dir = base + "/config"
            let root = dir + "/root"
            let later = base + "/later"
            try FileManager.default.createDirectory(atPath: dir, withIntermediateDirectories: false)
            try write("macos-option-as-alt=left\nconfig-file=?relative\nconfig-file=\(later)", to: root)
            try write("macos-option-as-alt=right", to: later)
            try #require(Darwin.chmod(dir, 0o100) == 0)
            defer { _ = Darwin.chmod(dir, 0o700) }
            let load = ConfigurationTraversal.load(rootBytes: Array(root.utf8))
            #expect(load.diagnostics.map(\.issue) == [.resolve("relative", .inaccessibleDirectory)])
            #expect(load.file.errors.isEmpty)
            #expect(load.file.optionAsAlt.resolved(layoutID: nil) == .right)
        }
    }

    @Test func directoryDenialStopsAChildButTargetDenialSkipsOnePath() throws {
        try withScratch { base in
            let dir = base + "/config"
            let root = base + "/root"
            let child = dir + "/child"
            let target = dir + "/relative"
            let later = base + "/later"
            try FileManager.default.createDirectory(atPath: dir, withIntermediateDirectories: false)
            try write("config-file=\(child)\nconfig-file=\(later)", to: root)
            try write("macos-option-as-alt=left\nconfig-file=?relative", to: child)
            try write("macos-option-as-alt=right", to: later)
            try write("macos-option-as-alt=false", to: target)
            defer {
                _ = Darwin.chmod(dir, 0o700)
                _ = Darwin.chmod(target, 0o600)
            }
            try #require(Darwin.chmod(dir, 0o100) == 0)
            let blocked = ConfigurationTraversal.load(rootBytes: Array(root.utf8))
            #expect(blocked.diagnostics.map(\.issue) == [.resolve("relative", .inaccessibleDirectory)])
            #expect(blocked.file.optionAsAlt.resolved(layoutID: nil) == .left)
            try #require(Darwin.chmod(dir, 0o700) == 0)
            try #require(Darwin.chmod(target, 0) == 0)
            let skipped = ConfigurationTraversal.load(rootBytes: Array(root.utf8))
            #expect(skipped.diagnostics.map(\.issue) == [.resolve("relative", .denied)])
            #expect(skipped.file.optionAsAlt.resolved(layoutID: nil) == .right)
            try #require(Darwin.chmod(target, 0o600) == 0)
            let restored = ConfigurationTraversal.load(rootBytes: Array(root.utf8))
            #expect(restored.diagnostics.isEmpty)
            #expect(restored.file.optionAsAlt.resolved(layoutID: nil) == .none)
        }
    }

    @Test func overlongInputKeepsTheWarningOutOfSettingErrors() throws {
        try withScratch { base in
            let root = base + "/root"
            let bad = "macos-option-as-alt=neither\n"
            let before = "macos-option-as-alt=left\n"
            let after = "macos-option-as-alt=false"
            let line = "macos-option-as-alt=right".padding(toLength: 4095, withPad: " ", startingAt: 0)
            for suffix in ["", "\n" + after, "\r\n" + after] {
                let padded = suffix.hasPrefix("\r\n") ? String(line.dropLast()) : line
                try write(bad + before + padded + suffix, to: root)
                let load = ConfigurationTraversal.load(rootBytes: Array(root.utf8))
                #expect(load.diagnostics.isEmpty)
                #expect(load.file.errors.map(\.issue) == [.optionAsAlt(.invalidValue("neither"))])
                #expect(load.file.diagnostics.map(\.origin.line) == [1, 3])
                #expect(load.file.diagnostics.last?.issue == .lineTooLong)
                #expect(load.file.optionAsAlt.resolved(layoutID: nil) == .left)
            }
        }
    }

    @Test func emptyExplicitRootsAndEmptyIncludesAddNoSettingErrors() throws {
        try withScratch { base in
            let root = base + "/root"
            try write("", to: root)
            let blank = ConfigurationTraversal.load(rootBytes: Array(root.utf8))
            #expect(blank.diagnostics.isEmpty && blank.file.diagnostics.isEmpty)
            #expect(blank.file.entries.isEmpty)
            try write("", to: base + "/empty")
            try write("macos-option-as-alt=right", to: base + "/last")
            try write("macos-option-as-alt=left\nconfig-file=empty\nconfig-file=last", to: root)
            let load = ConfigurationTraversal.load(rootBytes: Array(root.utf8))
            #expect(load.diagnostics.isEmpty && load.file.diagnostics.isEmpty)
            #expect(load.file.optionAsAlt.resolved(layoutID: nil) == .right)
        }
    }

    private func descriptors(for paths: [String]) throws -> Set<Int32> {
        let targets = try paths.map { path in
            var info = stat()
            try #require(path.withCString { Darwin.lstat($0, &info) } == 0)
            return info
        }
        let open = try FileManager.default.contentsOfDirectory(atPath: "/dev/fd")
        try #require(!open.isEmpty)
        var found = Set<Int32>()
        for fd in open.compactMap(Int32.init) {
            var info = stat()
            guard Darwin.fstat(fd, &info) == 0 else {
                try #require(errno == EBADF)
                continue
            }
            if targets.contains(where: { $0.st_dev == info.st_dev && $0.st_ino == info.st_ino }) {
                found.insert(fd)
            }
        }
        return found
    }

    @Test func repeatedNonFilesAndEarlyScannerStopsReleaseDescriptors() throws {
        try withScratch { base in
            let fifo = base + "/pipe"
            let created = fifo.withCString { Darwin.mkfifo($0, 0o600) }
            try #require(created == 0)
            let root = base + "/root"
            let bad = base + "/long"
            try write("k=kept\n" + String(repeating: "x", count: 8192) + "\nk=lost", to: bad)
            try write("config-file=?\(fifo)\nconfig-file=\(base)\nconfig-file=long\nconfig-file=long", to: root)
            func check() {
                let load = ConfigurationTraversal.load(rootBytes: Array(root.utf8))
                #expect(load.diagnostics.map(\.issue) == [
                    .open(fifo, .notFile), .open(base, .notFile), .cycle(bad)
                ])
                #expect(load.file.diagnostics.map(\.issue) == [.lineTooLong])
                #expect(load.file.entries.filter { $0.key == "k" }.map(\.value) == ["kept"])
            }
            let paths = [root, base, fifo, bad]
            let known = bad.withCString { Darwin.open($0, O_RDONLY | O_CLOEXEC) }
            try #require(known >= 0)
            defer { _ = Darwin.close(known) }
            try #require(try descriptors(for: paths) == [known])
            for _ in 0..<16 { check() }
            #expect(try descriptors(for: paths) == [known])
        }
    }
}

extension ConfigurationFileLoaderTests {
    @Test func variationResetAndErrorInAnIncludePreserveLaterSiblings() throws {
        try withScratch { base in
            let root = base + "/root"
            let child = base + "/child"
            try write("""
                font-variation=wght=100
                font-variation-bold=wght=700
                config-file=child
                config-file=sibling
                """, to: root)
            try write("font-variation=\nfont-variation=wght=oops\nfont-variation=wdth=80", to: child)
            try write("font-variation=wdth=95", to: base + "/sibling")
            let load = ConfigurationTraversal.load(rootBytes: Array(root.utf8))
            #expect(load.diagnostics.isEmpty)
            #expect(load.file.errors == [.init(origin: .init(source: child, line: 2),
                                               issue: .fontVariation(.regular, .invalidValue))])
            #expect(load.file.fontVariations[.regular].map(\.value) == [80, 95])
            #expect(load.file.fontVariations[.bold].map(\.value) == [700])
        }
    }
}
