import Darwin
import Foundation
import Testing
@testable import YenVT

/// Expected values come from the engine's src/termio/yen_session.zig.
@MainActor
struct HostSessionTests {
    private let name = "7E5C2D1A-0000-4000-9000-ABCDEF012345"

    @Test func aNewNameUsesTheBundledHelper() throws {
        let bundle = try HostBundle()
        // The app itself runs in a session of an older helper.
        let inherited = ["YEN_PERSISTENT_SESSION": "OLD", "YEN_PERSISTENT_SESSION_ZMX": "/bin/echo", "ZMX_SESSION": "OLD"]
        let child = try bundle.child("/opt/bin/nu", inherited: inherited,
                                     overrides: ["YEN_PERSISTENT_SESSION": name, "ZMX_DIR": "/sockets"])
        #expect(child.line == "exec -l '\(bundle.resources)/bin/zmx' attach \(name) /bin/bash --noprofile --norc -c "
            + #"'exec -l /opt/bin/nu --execute '\''use yen *'\'''"#)
        #expect(child.environment["ZMX_DIR"] == "/sockets")
        #expect(child.environment.keys.allSatisfy { !$0.hasPrefix("YEN_PERSISTENT") && $0 != "ZMX_SESSION" })
    }

    @Test func aSavedHelperIsUsedOnlyWhileItExists() throws {
        let bundle = try HostBundle()
        for (saved, used) in [("/bin/echo", "/bin/echo"), ("/missing/zmx", bundle.resources + "/bin/zmx"),
                              ("bin/zmx", bundle.resources + "/bin/zmx")] {
            let child = try bundle.child("/bin/zsh", overrides: ["YEN_PERSISTENT_SESSION": name,
                                                                "YEN_PERSISTENT_SESSION_ZMX": saved])
            #expect(child.line.hasPrefix("exec -l '\(used)' attach \(name) "))
        }
    }

    @Test func thePaneStaysPlainWithoutAUsableRequest() throws {
        let bundle = try HostBundle()
        let requests: [[String: String]] = [
            [:], ["ZMX_SESSION": "outer"], ["YEN_PERSISTENT_SESSION_ZMX": "/bin/echo"],
            ["YEN_PERSISTENT_SESSION": ""], ["YEN_PERSISTENT_SESSION": "a b"], ["YEN_PERSISTENT_SESSION": "é"],
            ["YEN_PERSISTENT_SESSION": String(repeating: "a", count: 65)]
        ]
        for request in requests {
            for (inherited, overrides) in [(request, [:]), ([:], request)] {
                let child = try bundle.child("/bin/zsh", inherited: inherited, overrides: overrides)
                #expect(child.line == "exec -l /bin/zsh")
                #expect(child.environment.keys.allSatisfy { !$0.hasPrefix("YEN_PERSISTENT") && $0 != "ZMX_SESSION" })
            }
        }
        let bare = try HostBundle(without: "bin/zmx")
        #expect(try bare.child("/bin/zsh", overrides: ["YEN_PERSISTENT_SESSION": name]).line == "exec -l /bin/zsh")
    }
}

/// A pane in a session asks the session's own terminal, because the helper keeps the pane's terminal raw.
@MainActor
struct HostSessionPasswordTests {
    /// A program on a terminal of its own, started by a process that has the session's name as an argument, as in zmx.
    private final class Terminal {
        private let helper = Process()
        private let child: Int32
        let path: String

        init(session: String = "one") throws {
            let file = Fixture.scratch.appendingPathComponent("tty-\(UUID().uuidString)")
            helper.executableURL = URL(fileURLWithPath: "/usr/bin/script")
            helper.arguments = ["-q", "/dev/null", "/bin/sh", "-c", #"tty > "$1.new"; mv "$1.new" "$1"; exec sleep 60"#,
                                session, file.path]
            helper.standardInput = FileHandle.nullDevice
            helper.standardOutput = FileHandle.nullDevice
            try helper.run()
            let limit = ContinuousClock.now + .seconds(20)
            while access(file.path, F_OK) != 0, ContinuousClock.now < limit { usleep(10_000) }
            path = try String(contentsOf: file, encoding: .utf8).trimmingCharacters(in: .newlines)
            child = open(path, O_RDWR | O_NOCTTY)
            try #require(child >= 0)
        }

        func echo(_ on: Bool) {
            var mode = termios()
            tcgetattr(child, &mode)
            mode.c_lflag |= tcflag_t(ICANON)
            if on { mode.c_lflag |= tcflag_t(ECHO) } else { mode.c_lflag &= ~tcflag_t(ECHO) }
            tcsetattr(child, TCSANOW, &mode)
        }

        deinit {
            Darwin.close(child)
            helper.terminate()
        }
    }

    private func prompts(record: Bool, session: String = "one",
                         _ body: (HostFixture, Terminal, URL) async throws -> Void) async throws {
        let bundle = try HostBundle(), terminal = try Terminal(session: session)
        let sockets = Fixture.scratch.appendingPathComponent("sockets-\(UUID().uuidString)")
        try FileManager.default.createDirectory(at: sockets, withIntermediateDirectories: true)
        let file = sockets.appendingPathComponent("one.tty")
        if record { try terminal.path.write(to: file, atomically: false, encoding: .utf8) }
        let host = try HostFixture("") {
            $0.resources = bundle.resources
            $0.overrides = ["YEN_PERSISTENT_SESSION": "one", "ZMX_DIR": sockets.path]
        }
        defer { host.pane.close() }
        host.pane.start()
        try await body(host, terminal, file)
    }

    private func answers(_ host: HostFixture) -> [Bool] {
        host.recorder.events.compactMap { if case .secureInput(let on) = $0 { on } else { nil } }
    }

    @Test func theSessionsTerminalAnswersForThePane() async throws {
        try await prompts(record: true) { host, terminal, file in
            terminal.echo(false)
            #expect(await host.until { answers(host) == [true] })
            terminal.echo(true)
            #expect(await host.until { answers(host) == [true, false] })
            // A new session has another terminal and writes the record again.
            let next = try Terminal()
            next.echo(false)
            try (next.path + "\n").write(to: file, atomically: false, encoding: .utf8)
            #expect(await host.until { answers(host) == [true, false, true] })
        }
    }

    @Test func theQuestionEndsWithTheSession() async throws {
        try await prompts(record: true) { host, terminal, _ in
            terminal.echo(false)
            #expect(await host.until { answers(host) == [true] })
            // login(1) is root's until it has started the program.
            #expect(await host.until { host.pane.foregroundPID.map { kill($0, 0) == 0 } == true })
            let child = try #require(host.pane.foregroundPID)
            #expect(kill(child, SIGTERM) == 0)
            // The app holds secure input for a pane until the pane reports its end.
            #expect(await host.until { host.pane.processExited && answers(host) == [true, false] })
            terminal.echo(true)
            terminal.echo(false)
            #expect(await !host.until(.seconds(1)) { answers(host) != [true, false] })
        }
    }

    @Test func aPaneOutOfFocusOrClosedDoesNotAsk() async throws {
        try await prompts(record: true) { host, terminal, _ in
            host.pane.setFocused(false)
            terminal.echo(false)
            #expect(await !host.until(.seconds(1)) { !answers(host).isEmpty })
            host.pane.setFocused(true)
            #expect(await host.until { answers(host) == [true] })
            host.pane.close()
            terminal.echo(true)
            #expect(await !host.until(.seconds(1)) { answers(host) != [true] })
        }
    }

    /// A session that ended leaves its record, and the system gives its terminal to another program.
    @Test func theTerminalOfAnotherProgramDoesNotAnswer() async throws {
        try await prompts(record: true, session: "two") { host, terminal, _ in
            terminal.echo(false)
            #expect(await !host.until(.seconds(1)) { !answers(host).isEmpty })
        }
    }

    @Test func withoutTheRecordNoPromptIsSeen() async throws {
        try await prompts(record: false) { host, terminal, _ in
            terminal.echo(false)
            #expect(await !host.until(.seconds(1)) { !answers(host).isEmpty })
        }
    }

    @Test func aRecordCanNameOnlyATerminal() throws {
        let file = Fixture.scratch.appendingPathComponent("record-\(UUID().uuidString)/one.tty")
        try FileManager.default.createDirectory(at: file.deletingLastPathComponent(), withIntermediateDirectories: true)
        for text in ["", "/dev/null", "/dev/tty/../null", "/dev/tty-1", "/etc/passwd", "/dev/tty\nx"] {
            try text.write(to: file, atomically: false, encoding: .utf8)
            #expect(SessionTerminal(record: file.path).readsPassword() == nil, "\(text)")
        }
        let terminal = try Terminal()
        try terminal.path.write(to: file, atomically: false, encoding: .utf8)
        #expect(SessionTerminal(record: file.path).readsPassword() == false)
    }
}

/// `input` is the start of the command, so a session that still runs must not get it again.
@MainActor
struct HostSessionInputTests {
    enum Before: CaseIterable { case none, ended, running }

    @Test(arguments: Before.allCases) func onlyANewSessionGetsTheConfiguredInput(before: Before) async throws {
        let bundle = try HostBundle()
        try "#!/bin/sh\necho started; read line; echo \"got-$line\"; exec /bin/sleep 60\n".write(toFile: bundle.resources + "/bin/zmx", atomically: false, encoding: .utf8)
        // A socket path holds 103 bytes, which the usual scratch folder is too long for.
        var template = Array("/tmp/yen-input-XXXXXX".utf8CString)
        let folder = String(cString: try #require(mkdtemp(&template)))
        defer { try? FileManager.default.removeItem(atPath: folder) }
        let socket = before == .none ? -1 : try listen(folder + "/one")
        if before == .ended { Darwin.close(socket) }
        defer { if before == .running { Darwin.close(socket) } }
        let files = try SettingsFixture()
        let host = try HostFixture("", settings: files.load("input = raw:typed\\n\n")) {
            $0.resources = bundle.resources
            $0.overrides = ["YEN_PERSISTENT_SESSION": "one", "ZMX_DIR": folder]
        }
        defer { host.pane.close() }
        host.pane.start()
        let text = { host.pane.text(visibleOnly: false) }
        if before == .running {
            #expect(await host.until(.seconds(20)) { text().contains("started") }, "\(text())")
            #expect(await !host.until(.seconds(1)) { text().contains("typed") })
        } else {
            #expect(await host.until(.seconds(20)) { text().contains("got-typed") }, "\(text())")
        }
    }

    private func listen(_ path: String) throws -> Int32 {
        let fd = socket(AF_UNIX, SOCK_STREAM, 0)
        var address = sockaddr_un()
        address.sun_family = sa_family_t(AF_UNIX)
        withUnsafeMutableBytes(of: &address.sun_path) { $0.copyBytes(from: path.utf8) }
        let bound = withUnsafePointer(to: &address) {
            $0.withMemoryRebound(to: sockaddr.self, capacity: 1) { bind(fd, $0, socklen_t(MemoryLayout<sockaddr_un>.size)) }
        }
        try #require(bound == 0 && Darwin.listen(fd, 4) == 0)
        return fd
    }
}
