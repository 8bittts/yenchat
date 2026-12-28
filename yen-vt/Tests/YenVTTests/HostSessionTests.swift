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
    private final class Terminal {
        var main: Int32 = -1, child: Int32 = -1
        let path: String

        init() throws {
            var name = [CChar](repeating: 0, count: 128)
            try #require(openpty(&main, &child, &name, nil, nil) == 0)
            path = String(cString: name)
        }

        func echo(_ on: Bool) {
            var mode = termios()
            tcgetattr(child, &mode)
            if on { mode.c_lflag |= tcflag_t(ECHO) } else { mode.c_lflag &= ~tcflag_t(ECHO) }
            tcsetattr(child, TCSANOW, &mode)
        }

        deinit {
            Darwin.close(main)
            Darwin.close(child)
        }
    }

    private func prompts(record: Bool, _ body: (HostFixture, Terminal, URL) async throws -> Void) async throws {
        let bundle = try HostBundle(), terminal = try Terminal()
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
            // The terminal has no foreground process until login starts.
            #expect(await host.until { host.pane.foregroundPID != nil })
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

    @Test func withoutTheRecordNoPromptIsSeen() async throws {
        try await prompts(record: false) { host, terminal, _ in
            terminal.echo(false)
            #expect(await !host.until(.seconds(1)) { !answers(host).isEmpty })
        }
    }

    @Test func aRecordCanNameOnlyATerminal() throws {
        let file = Fixture.scratch.appendingPathComponent("record-\(UUID().uuidString)")
        for text in ["", "/dev/null", "/dev/tty/../null", "/dev/tty-1", "/etc/passwd", "/dev/tty\nx"] {
            try text.write(to: file, atomically: false, encoding: .utf8)
            #expect(SessionTerminal(record: file.path).readsPassword() == nil)
        }
        let terminal = try Terminal()
        try terminal.path.write(to: file, atomically: false, encoding: .utf8)
        #expect(SessionTerminal(record: file.path).readsPassword() == false)
    }
}
