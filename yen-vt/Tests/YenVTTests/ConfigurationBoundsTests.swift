import Darwin
import Foundation
import Synchronization
import Testing
@testable import YenVT

/// No file of the user can keep the reader busy without end.
struct ConfigurationBoundsTests {
    private static let support = "Library/Application Support/com.yenchat.yen/config.yen"
    private static let main = ".config/yen/config.yen"
    private static let themes = ".config/yen/themes/"

    private final class Box<Value>: @unchecked Sendable { var value: Value? }

    /// Reads on its own thread, because the pane runner refuses a `.timeLimit` trait. The time is only an alarm.
    private func bounded<Value: Sendable>(
        _ location: SourceLocation = #_sourceLocation, _ body: @escaping @Sendable () -> Value
    ) throws -> Value {
        let value = Self.read(cpu: 60, clock: 300, body)
        return try #require(value, "The reader did not end", sourceLocation: location)
    }

    /// Nil when the reader has not ended after `cpu` seconds of its own work, or after `clock` seconds.
    private static func read<Value: Sendable>(
        cpu: Double, clock: Double, _ body: @escaping @Sendable () -> Value
    ) -> Value? {
        let box = Box<Value>(), reader = Box<mach_port_t>()
        let started = DispatchSemaphore(value: 0), ended = DispatchSemaphore(value: 0)
        let last = DispatchTime.now() + clock
        Thread.detachNewThread {
            reader.value = pthread_mach_thread_np(pthread_self())
            started.signal()
            box.value = body()
            ended.signal()
        }
        guard started.wait(timeout: last) == .success, let thread = reader.value else { return nil }
        while ended.wait(timeout: min(last, .now() + 0.1)) != .success {
            guard DispatchTime.now() < last, work(of: thread) < cpu else {
                return ended.wait(timeout: .now()) == .success ? box.value : nil
            }
        }
        return box.value
    }

    /// The seconds that a thread had a processor, and 0 for a thread that is gone.
    private static func work(of thread: mach_port_t) -> Double {
        var info = thread_basic_info()
        var count = mach_msg_type_number_t(MemoryLayout<thread_basic_info>.size / MemoryLayout<integer_t>.size)
        let result = withUnsafeMutablePointer(to: &info) {
            $0.withMemoryRebound(to: integer_t.self, capacity: Int(count)) {
                thread_info(thread, thread_flavor_t(THREAD_BASIC_INFO), $0, &count)
            }
        }
        guard result == KERN_SUCCESS else { return 0 }
        return [info.user_time, info.system_time].reduce(0) { $0 + Double($1.seconds) + Double($1.microseconds) / 1e6 }
    }

    // MARK: The alarm

    @Test func vtAlarmStopsAReaderThatWorksWithoutEnd() {
        let stop = Mutex(false), start = ContinuousClock.now
        let ended = Self.read(cpu: 0.5, clock: 60) { while !stop.withLock({ $0 }) {}; return true }
        #expect(ended == nil)
        #expect(ContinuousClock.now - start < .seconds(60))
        stop.withLock { $0 = true }
    }

    @Test func vtAlarmStopsAReaderThatWaitsWithoutEnd() {
        let never = DispatchSemaphore(value: 0), start = ContinuousClock.now
        let ended = Self.read(cpu: 60, clock: 0.5) { never.wait(); return true }
        #expect(ended == nil)
        #expect(ContinuousClock.now - start < .seconds(60))
        never.signal()
    }

    /// On a busy Mac the reader waits for a processor most of the time.
    @Test func vtAlarmDoesNotCountTheTimeWithoutAProcessor() {
        let ended = Self.read(cpu: 0.5, clock: 60) { Thread.sleep(forTimeInterval: 1.5); return true }
        #expect(ended == true)
    }

    private func withHome(_ files: [String: String] = [:], _ body: (String) throws -> Void) throws {
        let home = Fixture.scratch.resolvingSymlinksInPath().appending(path: "bounds-\(UUID().uuidString)")
        defer { try? FileManager.default.removeItem(at: home) }
        for (name, text) in files {
            let file = home.appending(path: name)
            try FileManager.default.createDirectory(at: file.deletingLastPathComponent(), withIntermediateDirectories: true)
            try Data(text.utf8).write(to: file)
        }
        try body(home.path)
    }

    private static func resolve(
        _ home: String, _ appearance: ConfigurationTheme.Appearance = .light, _ environment: [String: String] = [:]
    ) -> ConfigurationTheme.Resolution {
        let roots = ConfigurationRoots(
            environment: environment, homeDirectory: home,
            applicationSupportDirectory: home + "/Library/Application Support", bundleIdentifier: "com.yenchat.yen"
        )
        return roots.read().resolvingTheme(appearance, paths: roots.themes)
    }

    // MARK: A first chain

    /// Each of these stops the engine. Where it answers a first `chain=`, it extends the last default binding, which
    /// is Option+Right. `keybind = chain=new_tab` alone gives `alt+arrow_right=esc:f` and `chain=new_tab` there.
    @Test(arguments: [
        ([main: "keybind = chain=new_tab\nkeybind = super+shift+v=unbind"], "new_tab", ["super+shift+v": nil]),
        ([main: "keybind = chain=quit\nkeybind = ctrl+a=quit\nkeybind = ctrl+a=quit"], "quit", ["ctrl+a": "quit"]),
        ([main: "keybind = chain=quit\nkeybind = ctrl+a=quit", support: "keybind = ctrl+a=quit"], "quit", ["ctrl+a": "quit"]),
        ([main: "theme = light:one,dark:two", themes + "one": "keybind = chain=copy_to_clipboard",
          themes + "two": "keybind = chain=copy_to_clipboard"], "copy_to_clipboard", [:]),
        ([main: "theme = one", themes + "one": "keybind = chain=copy_to_clipboard"], "copy_to_clipboard", [:])
    ] as [([String: String], String, [String: String?])])
    func vtFirstChainExtendsTheLastDefaultBinding(
        _ files: [String: String], _ added: String, _ others: [String: String?]
    ) throws {
        try withHome(files) { home in
            for appearance in [ConfigurationTheme.Appearance.light, .dark] {
                let bindings = try bounded { ConfigurationBindings(Self.resolve(home, appearance).file) }
                #expect(bindings.diagnostics.isEmpty)
                #expect(try actions("alt+arrow_right", bindings) == ["esc:f", added])
                for (trigger, action) in others { #expect(try actions(trigger, bindings) == action.map { [$0] }) }
                // Every other default stays.
                let changed = Set(others.keys).union(["alt+arrow_right"])
                let defaults = Set(BindingTable.macOSDefaults.entries.keys), found = Set(bindings.root.entries.keys)
                let touched = try Set(changed.map { try trigger($0) })
                #expect(defaults.symmetricDifference(found).isSubset(of: touched))
                #expect(defaults.count > 50)
            }
        }
    }

    private func trigger(_ name: String) throws -> BindingTrigger {
        guard case .triggers(let triggers) = try BindingDeclaration("\(name)=ignore").target else {
            throw BindingTable.ApplyError.invalidFormat
        }
        return try #require(triggers.first).trigger
    }

    private func actions(_ name: String, _ bindings: ConfigurationBindings) throws -> [String]? {
        guard case .leaf(let leaf) = bindings.root.entries[try trigger(name)] else { return nil }
        return leaf.actions.map { String(decoding: $0.raw, as: UTF8.self) }
    }

    // MARK: Includes and themes

    /// The first file is a root, and the engine then loads it 1 time more as an include.
    @Test func vtIncludesInACircleEnd() throws {
        try withHome([
            Self.main: "config-file = config.yen\nconfig-file = a\nconfig-file = a\nconfig-file = ./b",
            ".config/yen/a": "title = a\nconfig-file = b\nconfig-file = ../yen/config.yen",
            ".config/yen/b": "title = b\nconfig-file = a\nconfig-file = b"
        ]) { home in
            let load = try bounded { Self.resolve(home) }
            #expect(load.entries.filter { $0.key == "title" }.map(\.value) == ["a", "b"])
            #expect(load.file.loadedFiles.count == 5)
            #expect(load.traversalDiagnostics.count == 9)
            #expect(load.traversalDiagnostics.allSatisfy { if case .cycle = $0.issue { true } else { false } })
        }
    }

    /// `gone/..` keeps the name of each link, so every step through a link to its own folder gives a new name.
    @Test func vtIncludesThroughLinksToTheirOwnFolderEnd() throws {
        try withHome([
            Self.main: "title = a\nconfig-file = gone/../x/config.yen\nconfig-file = gone/../y/config.yen"
        ]) { home in
            for link in ["x", "y"] {
                try FileManager.default.createSymbolicLink(atPath: home + "/.config/yen/" + link, withDestinationPath: ".")
            }
            let load = try bounded { Self.resolve(home) }
            #expect(load.traversalDiagnostics.map(\.issue).contains(.tooLarge))
            #expect(load.entries.first { $0.key == "title" }?.value == "a")
        }
    }

    @Test func vtThemeThatNamesItselfLoadsOnce() throws {
        try withHome([
            Self.main: "theme = one",
            Self.themes + "one": "theme = one\nconfig-file = one\nconfig-file = ../config.yen\ntitle = t"
        ]) { home in
            let load = try bounded { Self.resolve(home) }
            #expect(load.entries.filter { $0.key == "title" }.count == 1)
            #expect(load.file.loadedFiles.count == 3)
            #expect(load.errors.isEmpty)
        }
    }

    // MARK: Input without an end

    @Test(arguments: ["pipe", "/dev/zero", "/dev/random", "/dev/null", "folder"])
    func vtPathThatIsNoFileIsNotRead(_ name: String) throws {
        try withHome(["folder/x": ""]) { home in
            try #require(mkfifo(home + "/pipe", 0o600) == 0)
            let path = name.hasPrefix("/") ? name : home + "/" + name
            let refused = ConfigurationTraversal.Diagnostic.Issue.open(path, .notFile)
            let main = home + "/main"
            func write(_ text: String) throws { try Data(text.utf8).write(to: URL(filePath: main)) }

            #expect(try bounded { Self.resolve(home, .light, ["YEN_CONFIG_PATH": path]) }
                .traversalDiagnostics.map(\.issue) == [refused])
            try write("config-file = \(path)")
            #expect(try bounded { Self.resolve(home, .light, ["YEN_CONFIG_PATH": main]) }
                .traversalDiagnostics.map(\.issue) == [refused])
            try write("theme = \(path)")
            #expect(try bounded { Self.resolve(home, .light, ["YEN_CONFIG_PATH": main]) }
                .diagnostics.map(\.issue) == [.open(Array(path.utf8), .notFile)])
        }
    }

    /// A file that grows while the reader reads it, or one that was never a configuration. This one has 12 MB.
    @Test func vtFileAboveTheLimitStopsThere() throws {
        let line = Array("title = x\n".utf8)
        let endless: @Sendable ([UInt8]) -> Result<ConfigurationTraversal.Reader, ConfigurationTraversal.Failure> = { _ in
            var chunks = 3000
            return .success {
                chunks -= 1
                return chunks < 0 ? nil : Array(repeating: line, count: 400).flatMap { $0 }
            }
        }
        let root = try bounded {
            let load = ConfigurationTraversal(rootBytes: Array("/a".utf8), resolveRelative: { _, _ in .failure(.missing) },
                                              open: endless)
            return (load.diagnostics.map(\.issue), load.errors.count, load.file.tokens.count)
        }
        #expect(root.0 == [.tooLarge] && root.1 == 1)
        #expect((100_000...500_000).contains(root.2))

        let theme = try bounded {
            let load = ConfigurationTraversal(
                rootBytes: Array("/a".utf8), resolveRelative: { _, _ in .failure(.missing) },
                open: { _ in
                    var text = Optional(Array("theme = /t".utf8))
                    return .success { defer { text = nil }; return text }
                })
            return load.resolvingTheme(.light, paths: .init(user: "", bundled: nil, home: nil), open: endless)
        }
        #expect(theme.diagnostics.map(\.issue) == [.tooLarge])
        #expect(theme.errors.count == 1)
    }

    // MARK: Long lists

    /// Work for each line must not grow with the number of lines before it.
    @Test(arguments: [
        "env = NAME%d=1", "keybind = a>%d=ignore", "keybind = t%d/a=ignore", "keybind = chain=text:%d",
        "command-palette-entry = title:%d,action:quit", "font-codepoint-map = U+%d=a", "key-remap = ctrl=alt",
        "custom-shader = /%d", "font-feature = a%d", "font-variation = wght=%d", "input = raw:%d", "title = %d"
    ])
    func vtLongListEnds(_ line: String) throws {
        let count = 3_500_000 / line.utf8.count
        let text = (0..<count).map { line.replacing("%d", with: String($0 % 100_000)) + "\n" }.joined()
        let tokens = try bounded {
            let file = ConfigurationFile(text, source: "x")
            let bindings = ConfigurationBindings(file)
            let values = ConfigurationValues.resolve(file, themesDiffer: false, host: ConfigurationValuesTests.host)
            return file.tokens.count + 0 * (bindings.diagnostics.count + values.diagnostics.count)
        }
        #expect(tokens == count)
    }

    /// The thread of `bounded` has 512 KB of stack, and each key of a sequence nests one table.
    @Test(arguments: [(512, true), (513, false), (2000, false)])
    func vtLongSequenceFitsAThread(_ count: Int, _ loads: Bool) throws {
        let keys = Array(repeating: "a", count: count).joined(separator: ">")
        let text = "keybind = \(keys)=quit\nkeybind = \(keys)=unbind\nkeybind = \(keys)=quit"
        let (added, wrong) = try bounded {
            let bindings = ConfigurationBindings(ConfigurationFile(text, source: "x"))
            let added = bindings.root.entries.count - BindingTable.macOSDefaults.entries.count
            return (added, bindings.diagnostics.map(\.origin.line))
        }
        #expect(added == (loads ? 1 : 0))
        #expect(wrong == (loads ? [] : [1, 2, 3]))
    }

    // MARK: Generated files

    private struct Tree: Decodable {
        let `in`: String
        let files: [String: String]
        let support: [String: String]
    }

    private static let records = {
        let folder = URL(filePath: #filePath).deletingLastPathComponent()
        let names = (try? FileManager.default.contentsOfDirectory(atPath: folder.path)) ?? []
        return names.filter { $0.hasPrefix("ConfigurationChains") }.map { folder.appending(path: $0) }
    }()

    @Test func vtGeneratedChainsExist() { #expect(!Self.records.isEmpty) }

    /// The engine has no answer for these: each file and theme starts with `chain=`.
    @Test(arguments: records) func vtGeneratedFilesThatStartWithAChainEnd(_ record: URL) throws {
        let trees = try JSONDecoder().decode([Tree].self, from: Data(contentsOf: record))
        #expect(trees.count >= 60)
        var chains = 0
        for (index, tree) in trees.enumerated() {
            try withHome { home in
                func write(_ text: String, _ path: String) throws {
                    let bytes = { (text: String) in text.unicodeScalars.map { UInt8($0.value) } }
                    let file = home + "/" + String(decoding: bytes(path), as: UTF8.self)
                    try FileManager.default.createDirectory(
                        atPath: (file as NSString).deletingLastPathComponent, withIntermediateDirectories: true)
                    let text = text.replacing("$HOME", with: home).replacing("$CHAIN", with: "keybind = chain=")
                    try Data(bytes(text)).write(to: URL(filePath: file))
                }
                try write(tree.in, Self.main)
                for (name, text) in tree.files {
                    try write(text, name.hasPrefix("../") ? ".config/" + name.dropFirst(3) : ".config/yen/" + name)
                }
                for (name, text) in tree.support {
                    try write(text, "Library/Application Support/com.yenchat.yen/" + name)
                }
                for appearance in [ConfigurationTheme.Appearance.light, .dark] {
                    let environment = ["YEN_RESOURCES_DIR": home + "/.config/resources"]
                    let file = try bounded { Self.resolve(home, appearance, environment).file }
                    let (found, spelled) = try bounded {
                        var spelled = ConfigurationFile("keybind = alt+arrow_right=esc:f", source: "default")
                        spelled.replay(file)
                        _ = ConfigurationValues.resolve(file, themesDiffer: false, host: ConfigurationValuesTests.host)
                        return (ConfigurationBindings(file), ConfigurationBindings(spelled))
                    }
                    #expect(Bound.lines(of: found) == Bound.lines(of: spelled), "tree \(index)")
                    #expect(found.diagnostics == spelled.diagnostics, "tree \(index)")
                    let first = file.tokens.lazy.map(\.text).first { $0.key == "keybind" }
                    if first?.value.hasPrefix("chain=") == true { chains += 1 }
                }
            }
        }
        #expect(chains > trees.count)
    }
}

private extension ConfigurationScanner.Token {
    var text: (key: String, value: String) {
        switch self {
        case .entry(let entry): (entry.key, entry.value ?? "")
        case .malformed(_, let key, let value):
            (String(decoding: key, as: UTF8.self), String(decoding: value ?? [], as: UTF8.self))
        }
    }
}
