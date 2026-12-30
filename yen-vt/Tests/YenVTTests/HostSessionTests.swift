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

        func end() {
            helper.terminate()
            helper.waitUntilExit()
            var mode = termios()
            let limit = ContinuousClock.now + .seconds(10)
            while tcgetattr(child, &mode) == 0, ContinuousClock.now < limit { usleep(10_000) }
        }

        /// The other descriptors of this process on this terminal.
        func opened() throws -> [Int32] {
            var node = stat()
            try #require(stat(path, &node) == 0)
            return (0..<getdtablesize()).filter { fd in
                var info = stat()
                return fd != child && fstat(fd, &info) == 0 && info.st_rdev == node.st_rdev && info.st_mode & S_IFMT == S_IFCHR
            }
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

    /// Without the record nobody can say what the program inside the session reads.
    @Test func theInspectorKeepsAKeyOnlyWhenTheSessionsTerminalAnswers() async throws {
        for record in [false, true] {
            try await prompts(record: record) { host, terminal, _ in
                terminal.echo(true)
                host.pane.recordKeys(true) { false }
                #expect(host.pane.keyRecordingIsPaused != record)
                _ = host.pane.send(.letter("a"))
                #expect(host.pane.recordedKeys.count == (record ? 1 : 0))
            }
        }
    }

    @Test func theInspectorKeepsOutputOnlyWhenTheSessionsTerminalAnswers() async throws {
        for (record, echo) in [(false, true), (true, false), (true, true)] {
            try await prompts(record: record) { host, terminal, _ in
                terminal.echo(echo)
                host.pane.recordOutput(true, text: true) { false }
                #expect(host.pane.outputRecording == (record && echo ? .on : .secret))
                let output = try #require(host.pane.pane?.output)
                for _ in 0..<150 { try Array("~".utf8).withUnsafeBytes { try output.feed($0) { true } } }
                try await Task.sleep(for: .milliseconds(100))
                #expect(host.pane.recordedOutput.contains { $0.text.contains("~") } == (record && echo))
            }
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

    /// The pane asks every 200 ms, so it opens the terminal once for each record and leaves none open.
    @Test func theTerminalStaysOpenUntilItsRecordChangesOrGoes() throws {
        let file = Fixture.scratch.appendingPathComponent("record-\(UUID().uuidString)/one.tty")
        try FileManager.default.createDirectory(at: file.deletingLastPathComponent(), withIntermediateDirectories: true)
        let first = try Terminal(), next = try Terminal()
        let write = { (terminal: Terminal) in try terminal.path.write(to: file, atomically: true, encoding: .utf8) }
        var session: SessionTerminal? = SessionTerminal(record: file.path)

        try write(first)
        #expect(session?.readsPassword() == false)
        let kept = try #require(first.opened().first)
        // A second open would set this flag again.
        try #require(fcntl(kept, F_SETFD, 0) == 0)
        #expect(session?.readsPassword() == false)
        #expect(try first.opened() == [kept] && fcntl(kept, F_GETFD) == 0)

        try write(next)
        #expect(session?.readsPassword() == false)
        #expect(try first.opened().isEmpty && next.opened().count == 1)
        try FileManager.default.removeItem(at: file)
        #expect(session?.readsPassword() == nil)
        #expect(try next.opened().isEmpty)

        try write(next)
        #expect(session?.readsPassword() == false)
        let last = try #require(next.opened().first)
        next.end()
        #expect(session?.readsPassword() == nil)
        #expect(fcntl(last, F_GETFD) == -1)

        try write(first)
        #expect(session?.readsPassword() == false)
        #expect(try first.opened().count == 1)
        session = nil
        #expect(try first.opened().isEmpty)
    }
}

/// `input` is the start of the command, so a session that still runs must not get it again.
@MainActor
struct HostSessionInputTests {
    enum Before: CaseIterable { case none, ended, running }

    @Test(arguments: Before.allCases) func onlyANewSessionGetsTheConfiguredInput(before: Before) async throws {
        try await withSession { session in
            switch before {
            case .none: break
            case .ended: Darwin.close(try listen(session.socket))
            case .running:
                let existing = try await session.pause("existing")
                try await session.attach(existing, "existing", child: "existing")
            }
            let current = try await session.pause("current", input: "typed")
            try await session.attach(current, "current", child: before == .running ? "existing" : "current")
            if before == .running {
                #expect(session.reads == ["existing:startup", "existing:fence-existing", "existing:fence-current"])
                #expect(await !current.until(.seconds(1)) { session.reads.contains("existing:typed") })
            } else {
                #expect(session.reads == ["current:typed", "current:fence-current"])
            }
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

    @Test func reattachingDoesNotRequireTheOriginalStartupFile() async throws {
        try await withSession { session in
            let original = try await session.pause("original")
            try await session.attach(original, "original", child: "original")
            let join = try await session.pause("join", missingFile: true)
            try await session.attach(join, "join", child: "original")
            #expect(session.reads == ["original:startup", "original:fence-original", "original:fence-join"])
        }
    }

    @Test func aMissingFileCannotStartAReplacementWithoutItsInput() async throws {
        try await withSession { session in
            let original = try await session.pause("original")
            try await session.attach(original, "original", child: "original")
            let replacement = try await session.pause("replacement", missingFile: true)
            try await session.end(original)
            try session.release("replacement")
            #expect(await replacement.until(.seconds(5)) { replacement.pane.processExited })
            #expect(!replacement.pane.text(visibleOnly: false).contains("ready-replacement"))
            #expect(session.reads == ["original:startup", "original:fence-original", "original:end"])
        }
    }

    @Test func aStalledHelperNeverReceivesStartupOrQueuedInput() async throws {
        try await withSession { session in
            let original = try await session.pause("original")
            try await session.attach(original, "original", child: "original")
            let stalled = try await session.pause("stalled")
            let blocked = try await session.pause("blocked")
            try #require(await blocked.until { session.helperPID != nil })
            let pid = try #require(session.helperPID)
            let pane = try #require(stalled.pane.pane)
            pane.write(Array("early\n".utf8))
            try #require(await stalled.until(.seconds(26)) { stalled.pane.processExited })
            // Process exit and delivery of the failure event run on different queues.
            #expect(await stalled.until {
                stalled.recorder.events.contains {
                    if case .failed(let message) = $0 { return message.contains("attachment") }
                    return false
                }
            })
            try #require(await blocked.until(.seconds(26)) { blocked.pane.processExited })
            #expect(await blocked.until(.seconds(2)) { kill(pid, 0) != 0 && errno == ESRCH }, "Stalled helper PID \(pid)")
            try await session.fence(original, "after", child: "original")
            #expect(session.reads == ["original:startup", "original:fence-original", "original:fence-after"])
        }
    }

    @Test func simultaneousClientsDeliverOneStartupEvenIfOneMustRetry() async throws {
        try await withSession { session in
            let a = try await session.pause("twinA")
            let b = try await session.pause("twinB")
            try session.release("twins")
            try #require(await a.until(.seconds(20)) { !session.reads.isEmpty })
            let child = try #require(session.reads.first?.split(separator: ":").first.map(String.init))
            try #require(["twinA", "twinB"].contains(child))
            for (host, id) in [(a, "twinA"), (b, "twinB")] {
                try #require(await host.until(.seconds(20)) {
                    host.pane.processExited || host.pane.text(visibleOnly: false).contains("ready-" + child)
                })
                if host.pane.processExited {
                    #expect(id != child)
                    #expect(host.pane.text(visibleOnly: false).contains("AddressInUse"))
                    let retry = try await session.pause("retry")
                    try await session.attach(retry, "retry", child: child)
                } else {
                    try await session.fence(host, id, child: child)
                }
            }
            #expect(session.reads.filter { $0.hasSuffix(":startup") } == [child + ":startup"])
        }
    }

    @Test func aDirectProgramGetsStartupBeforeTheFirstKeystroke() async throws {
        try await withSession { session in
            let host = try await session.pause("direct", direct: true)
            let pane = try #require(host.pane.pane)
            pane.write(Array("early\n".utf8))
            try await session.attach(host, "direct", child: "direct")
            #expect(session.reads == ["direct:startup", "direct:early", "direct:fence-direct"])
        }
    }

    @Test func cancellingAnAttachDoesNotGiveItsInputToTheNextShell() async throws {
        try await withSession { session in
            let cancelled = try await session.pause("cancelled", input: "discard")
            cancelled.pane.close()
            try #require(await cancelled.until(.seconds(20)) { cancelled.closed == [true] })
            try #require(!session.hasSocket)
            let next = try await session.pause("next")
            try await session.attach(next, "next", child: "next")
            #expect(session.reads == ["next:startup", "next:fence-next"])
        }
    }

    @Test func twoFirstAttachesDeliverStartupInputOnlyOnce() async throws {
        try await withSession { session in
            let first = try await session.pause("first")
            let second = try await session.pause("second")
            try #require(!session.hasSocket)
            try await session.attach(first, "first", child: "first")
            try await session.attach(second, "second", child: "first")
            let third = try await session.pause("third")
            try await session.attach(third, "third", child: "first")
            #expect(session.reads == ["first:startup", "first:fence-first", "first:fence-second", "first:fence-third"])
        }
    }

    @Test func replacementAfterPreflightGetsItsOwnStartupInput() async throws {
        try await withSession { session in
            let original = try await session.pause("original")
            try await session.attach(original, "original", child: "original")
            let replacement = try await session.pause("replacement")
            try #require(session.hasSocket)
            // A saved helper may make its terminal raw before it connects.
            try await Task.sleep(for: .milliseconds(250))
            try await session.end(original)
            try await session.attach(replacement, "replacement", child: "replacement")
            let join = try await session.pause("join")
            try await session.attach(join, "join", child: "replacement")
            #expect(session.reads == ["original:startup", "original:fence-original", "original:end",
                                      "replacement:startup", "replacement:fence-replacement", "replacement:fence-join"])
        }
    }

    private func withSession(_ body: (GatedSession) async throws -> Void) async throws {
        let session = try GatedSession()
        defer { session.remove() }
        do {
            try session.prepare()
            try await body(session)
        } catch {
            await session.close()
            throw error
        }
        await session.close()
    }
}

/// The session's helper answers queries itself only while no terminal is attached, and passes them on otherwise.
@MainActor
struct HostSessionReplyTests {
    @Test(arguments: [false, true]) func aProgramGetsEachReplyOnce(inSession: Bool) async throws {
        let zmx = try TestHelper.path(), folder = try TestHelper.folder(), name = "replies"
        defer { try? FileManager.default.removeItem(atPath: folder) }
        let queries = ReferenceReplies.all.map(\.query).filter { $0 != "\u{1b}[5n" }.joined()
        let host = try HostFixture("""
        printf waits; until [ "$(stty size)" = "\(ReferenceReplies.rows) \(ReferenceReplies.columns)" ]; do /bin/sleep 0.05; done
        stty raw -echo; printf '%s' '\u{1b}[H\u{1b}[2J\(queries)\u{1b}[5n'; exec /bin/cat -vu
        """, settings: HostFixture.settings { $0.theme = ReferenceReplies.theme }) {
            $0.command = #"/bin/bash --noprofile --norc -c "$SCRIPT""#
            if inSession {
                $0.overrides = ["YEN_PERSISTENT_SESSION": name, "YEN_PERSISTENT_SESSION_ZMX": zmx, "ZMX_DIR": folder]
            }
        }
        _ = host.pane.resize(to: CGSize(width: 1604, height: 344), scale: 2)
        host.pane.start()
        func text() -> String { host.pane.text(visibleOnly: true).filter { !$0.isWhitespace } }
        // Output of the program shows that the terminal is attached. Only then may the program see its size and ask.
        try #require(await host.until(.seconds(30)) { text().hasSuffix("waits") }, "\(text())")
        try #require(host.pane.pane).resize(cols: ReferenceReplies.columns, rows: ReferenceReplies.rows)
        #expect(await host.until(.seconds(30)) { text().hasSuffix("^[[0n") }, "\(text())")
        #expect((access(folder + "/" + name, F_OK) == 0) == inSession)
        // A second answer to any query would arrive after the first.
        try await Task.sleep(for: .milliseconds(300))
        #expect(text() == ReferenceReplies.all.map(\.reply).joined() + "^[[0n")
        if inSession { try TestHelper.end(name, in: folder) }
        host.pane.close()
        #expect(await host.until(.seconds(20)) { host.closed == [true] && access(folder + "/" + name, F_OK) != 0 })
    }
}

/// The bundled session helper, and a folder for its sockets.
@MainActor
private enum TestHelper {
    static func path() throws -> String {
        let binary = try #require(ProcessInfo.processInfo.environment["YEN_VT_TEST_ZMX"])
        try #require(binary.hasPrefix("/") && access(binary, X_OK) == 0)
        return binary
    }

    static func folder() throws -> String {
        // A Darwin socket path holds 103 bytes. The native runner's scratch path can be longer.
        let parent = Fixture.scratch.deletingLastPathComponent().deletingLastPathComponent().path
        let base = parent.utf8.count <= 85 ? parent : "/tmp"
        var template = Array((base + "/zXXXXXX").utf8CString)
        return String(cString: try #require(mkdtemp(&template)))
    }

    static func end(_ name: String, in folder: String) throws {
        let kill = Process()
        kill.executableURL = URL(fileURLWithPath: try path())
        kill.arguments = ["kill", name]
        kill.environment = ["ZMX_DIR": folder, "HOME": folder, "PATH": "/usr/bin:/bin"]
        kill.standardOutput = FileHandle.nullDevice
        try kill.run()
        kill.waitUntilExit()
        #expect(kill.terminationStatus == 0)
    }
}

@MainActor
private final class GatedSession {
    private let zmx: String
    private let folder: String
    private let name = "s" + String(UUID().uuidString.prefix(7))
    private var hosts: [HostFixture] = []
    private var home: String { folder + "/home" }
    var socket: String { folder + "/" + name }
    var helperPID: Int32? {
        (try? String(contentsOfFile: home + "/client", encoding: .utf8)).flatMap { Int32($0) }
    }

    var hasSocket: Bool { access(socket, F_OK) == 0 }
    var reads: [String] {
        let log = try? String(contentsOfFile: home + "/reads", encoding: .utf8)
        return log?.split(separator: "\n").map(String.init) ?? []
    }

    init() throws {
        zmx = try TestHelper.path()
        folder = try TestHelper.folder()
    }

    func prepare() throws {
        try FileManager.default.createDirectory(atPath: home, withIntermediateDirectories: false)
        let helper = #"""
        #!/bin/bash
        set -eu
        export HOME="$RACE_HOME" TMPDIR="$RACE_HOME"
        if [[ "$1" == attach ]]; then
            stty raw -echo
            : > "$HOME/$RACE_ID.waiting"
            gate=$RACE_ID
            if [[ "$gate" == twin* ]]; then gate=twins; fi
            if [[ "$gate" == blocked ]]; then
                trap '' HUP
                printf '%s' "$$" > "$HOME/client"
                until [[ -e "$HOME/stop" || $SECONDS -ge 40 ]]; do /bin/sleep 0.2; done
                exit 82
            fi
            if [[ "$gate" == stalled ]]; then
                trap '' HUP
                if IFS= read -r -t 28 line; then printf '%s\n' "$line" >> "$HOME/reads"; fi
                exit 81
            fi
            until [[ -e "$HOME/$gate.go" ]]; do
                [[ ! -e "$HOME/stop" && $SECONDS -lt 60 ]] || exit 80
                /bin/sleep 0.02
            done
        fi
        exec "$RACE_ZMX" "$@"

        """#
        try helper.write(toFile: home + "/saved", atomically: false, encoding: .utf8)
        try #require(chmod(home + "/saved", 0o700) == 0)
    }

    // Only the program inside zmx can append a read. PTY echo and the replay screen cannot satisfy the fence.
    private static let reader = #"""
    stty -echo
    printf 'ready-%s\n' "$RACE_ID"
    while [[ ! -e "$RACE_HOME/stop" && $SECONDS -lt 90 ]]; do
        if IFS= read -r -t 1 line; then
            printf '%s:%s\n' "$RACE_ID" "$line" >> "$RACE_HOME/reads"
            [[ "$line" != end ]] || exit 0
        fi
    done
    """#

    func pause(_ id: String, input: String = "startup", direct: Bool = false, missingFile: Bool = false) async throws -> HostFixture {
        let source = missingFile ? "path:\(home)/missing" : "raw:\(input)\\n"
        var config = "input = \(source)\n"
        if direct {
            try Self.reader.write(toFile: home + "/reader", atomically: false, encoding: .utf8)
            config += "command = direct:/bin/bash --noprofile --norc \(home)/reader\n"
        }
        let settings = try SettingsFixture().load(config)
        let host = try HostFixture(Self.reader, settings: settings) {
            $0.command = direct ? nil : #"/bin/bash --noprofile --norc -c "$SCRIPT""#
            $0.overrides = ["YEN_PERSISTENT_SESSION": name, "YEN_PERSISTENT_SESSION_ZMX": home + "/saved",
                            "ZMX_DIR": folder, "RACE_HOME": home, "RACE_ID": id, "RACE_ZMX": zmx]
        }
        hosts.append(host)
        try #require(host.pane.start() != nil)
        try #require(await host.until(.seconds(20)) { access(self.home + "/" + id + ".waiting", F_OK) == 0 },
                     "No gate for \(id): \(host.pane.text(visibleOnly: false))")
        return host
    }

    func release(_ id: String) throws {
        try Data().write(to: URL(fileURLWithPath: home + "/" + id + ".go"))
    }

    func attach(_ host: HostFixture, _ id: String, child: String) async throws {
        try release(id)
        try await fence(host, id, child: child)
    }

    func fence(_ host: HostFixture, _ id: String, child: String) async throws {
        try #require(await host.until(.seconds(20)) { host.pane.text(visibleOnly: false).contains("ready-" + child) },
                     "No attachment for \(id): \(host.pane.text(visibleOnly: false))")
        let pane = try #require(host.pane.pane)
        pane.write(Array("fence-\(id)\n".utf8))
        try #require(await host.until(.seconds(20)) { self.reads.contains(child + ":fence-" + id) },
                     "No fence from \(id): \(reads)")
    }

    func end(_ host: HostFixture) async throws {
        let pane = try #require(host.pane.pane)
        pane.write(Array("end\n".utf8))
        try #require(await host.until(.seconds(20)) { host.pane.processExited && !self.hasSocket })
    }

    func close() async {
        guard let first = hosts.first else { return }
        do { try Data().write(to: URL(fileURLWithPath: home + "/stop")) }
        catch { Issue.record(error) }
        for host in hosts { host.pane.close() }
        #expect(await first.until(.seconds(20)) {
            self.hosts.allSatisfy { $0.closed == [true] } && !self.hasSocket && access(self.socket + ".tty", F_OK) != 0
        })
    }

    func remove() {
        do { try FileManager.default.removeItem(atPath: folder) }
        catch { Issue.record(error) }
    }
}
