import Foundation
import Testing
@testable import YenVT

/// What the configuration says about a new pane, seen by the child it starts.
/// Expected values: src/Surface.zig init, src/apprt/embedded.zig Surface.init, src/termio/Exec.zig and Termio.zig.
@MainActor
struct HostLaunchSettingsTests {
    private let files: SettingsFixture

    init() throws { files = try SettingsFixture() }

    /// A pane that runs what the files say; the account's shell never starts.
    private func host(_ text: String, script: String = "", change: (inout HostLaunch) -> Void = { _ in }) throws -> HostFixture {
        try files.write("script", script)
        return try HostFixture("", settings: files.load(text)) {
            $0.command = nil
            $0.workingDirectory = nil
            change(&$0)
        }
    }

    private func output(_ host: HostFixture) async -> String {
        host.pane.start()
        #expect(await host.until { host.closed == [true] })
        return host.pane.text(visibleOnly: false)
    }

    @Test func aNewPaneStartsAsConfigured() async throws {
        // Without a bundle the engine ignores `term` and uses xterm-256color.
        let bundle = try HostBundle()
        try FileManager.default.createDirectory(at: files.root.appendingPathComponent("folder"), withIntermediateDirectories: true)
        try files.write("typed", "second\n")
        let host = try host("""
            command = /bin/sh \(files.root.path)/script
            term = vt220
            env = GREETING=hello
            env = OWNER=file
            working-directory = \(files.root.path)/folder
            input = raw:first\\n
            input = path:\(files.root.path)/typed
            """, script: """
            printf '[%s][%s][%s][%s]' "$TERM" "$GREETING" "$OWNER" "${PWD##*/}"
            read a; read b; printf '[%s-%s]' "$a" "$b"
            """) {
            $0.resources = bundle.resources
            $0.overrides = ["OWNER": "app"]
        }
        defer { host.pane.close() }
        let text = await output(host).filter { !$0.isNewline }
        #expect(text.contains("[vt220][hello][app][folder]"))
        #expect(text.contains("[first-second]"))
    }

    @Test func aShellCommandExpandsWordsAndADirectOneDoesNot() async throws {
        for (form, expected) in [("shell", "<file>"), ("direct", "<$OWNER>")] {
            // Quotes would keep the shell from reading `<` as a redirection; a direct word has none to remove.
            let word = form == "shell" ? "'<'$OWNER'>'" : "<$OWNER>"
            let host = try host("command = \(form):/bin/echo \(word)\nenv = OWNER=file\n")
            defer { host.pane.close() }
            #expect(await output(host).contains(expected))
        }
    }

    @Test func theInitialCommandRunsInTheFirstPaneOnly() async throws {
        let before = HostPane.isFirst
        defer { HostPane.isFirst = before }
        HostPane.isFirst = true
        let text = "command = /bin/echo later\ninitial-command = /bin/echo opening\n"
        for expected in ["opening", "later"] {
            let host = try host(text)
            defer { host.pane.close() }
            #expect(await output(host).contains(expected))
        }
    }

    @Test func whatTheAppAsksForThisPaneWins() async throws {
        let host = try host("""
            command = /bin/echo file
            working-directory = /usr
            input = raw:file\\n
            """) {
            $0.command = #"/bin/sh -c 'read a; echo "[$PWD-$a]"'"#
            $0.workingDirectory = "/private"
            $0.initialInput = "app\n"
        }
        defer { host.pane.close() }
        host.pane.start()
        #expect(await host.until { host.pane.text(visibleOnly: false).contains("[/private-app]") })
    }

    @Test func aMissingFolderDoesNotStopThePaneButAMissingInputDoes() async throws {
        let folder = try host("command = /bin/echo ran\nworking-directory = \(files.root.path)/none\n")
        defer { folder.pane.close() }
        #expect(await output(folder).contains("ran"))
        let input = try host("command = /bin/echo ran\ninput = path:none\n")
        defer { input.pane.close() }
        #expect(input.pane.start() == nil)
        #expect(input.recorder.events.contains { if case .launchFailed(let text) = $0 { text.contains("input") } else { false } })
    }

    @Test func aReloadChangesTheAnswerThatAProgramShows() async throws {
        let text = "command = /bin/sh \(files.root.path)/script\n"
        let host = try host(text + "enquiry-response = one\n", script: #"stty -echo raw; printf '\005'; cat -v"#)
        defer { host.pane.close() }
        host.pane.start()
        #expect(await host.until { host.pane.text(visibleOnly: false).contains("one") })
        host.pane.apply(try files.load(text + "enquiry-response = two\n"))
        host.pane.pane?.writeOutput("\u{5}")
        #expect(await host.until { host.pane.text(visibleOnly: false).contains("onetwo") })
    }
}
