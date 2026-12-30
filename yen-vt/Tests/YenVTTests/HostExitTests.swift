import Foundation
import Testing
@testable import YenVT

/// What a pane does when its command ends (src/Surface.zig childExited and encodeKey).
@MainActor
struct HostExitTests {
    private func closes(_ host: HostFixture) -> Int { host.recorder.actions.filter { $0 == .closePane }.count }

    private func exits(_ host: HostFixture) async -> Bool {
        await host.until {
            host.recorder.events.contains { if case .childExited = $0 { true } else { false } }
        }
    }

    private static let slow = "sleep 0.6"

    /// Run the fixture's command as the shell of a pane without a command of its own. A pane started from another
    /// terminal takes that terminal's SHELL (config/Config.zig finalize).
    private static func asShell(_ launch: inout HostLaunch) {
        launch.inherited["SHELL"] = launch.command
        launch.inherited["TERM_PROGRAM"] = "other"
        launch.command = nil
    }

    @Test func aPaneClosesAfterItsShellEnds() async throws {
        let host = try HostFixture(Self.slow) { Self.asShell(&$0) }
        defer { host.pane.close() }
        host.pane.start()
        #expect(await exits(host))
        #expect(await host.until { self.closes(host) == 1 })
    }

    @Test(arguments: ["true", "exit 3"])
    func aShellThatEndsAtOnceStaysUntilAKeyThatTypes(_ script: String) async throws {
        // login(1) alone can outlast the engine's 250 ms on a busy Mac.
        let settings = try HostFixture.settings { $0.abnormalExit = .seconds(60) }
        let host = try HostFixture(script, settings: settings) { Self.asShell(&$0) }
        defer { host.pane.close() }
        host.pane.start()
        #expect(await exits(host))
        #expect(await host.until { host.closed == [true] })
        #expect(closes(host) == 0)
        // Left Shift encodes nothing; Return does.
        _ = host.pane.send(HostKey(keyCode: 56, action: .press, mods: 1))
        #expect(closes(host) == 0)
        #expect(host.pane.send(HostKey(keyCode: 36, action: .press, text: "\r")))
        #expect(closes(host) == 1)
    }

    /// embedded.zig Surface.init turns on wait-after-command for a pane's own command.
    @Test func anOwnCommandWaitsForAKey() async throws {
        let host = try HostFixture(Self.slow)
        defer { host.pane.close() }
        host.pane.start()
        #expect(await exits(host))
        #expect(await host.until { host.closed == [true] })
        #expect(closes(host) == 0)
        _ = host.pane.send(HostKey(keyCode: 0, action: .press, text: "a", unshifted: 97))
        #expect(closes(host) == 1)
    }

    @Test func waitAfterCommandKeepsAShellThatEnded() async throws {
        let host = try HostFixture(Self.slow) { Self.asShell(&$0); $0.waitAfterCommand = true }
        defer { host.pane.close() }
        host.pane.start()
        #expect(await exits(host))
        #expect(await host.until { host.closed == [true] })
        #expect(closes(host) == 0)
    }

    @Test func initialInputReachesTheCommandUnchanged() async throws {
        let host = try HostFixture(#"IFS= read -r line; printf '<%s>' "$line""#) { $0.initialInput = "a\\n 'b'\t$c\n" }
        defer { host.pane.close() }
        host.pane.start()
        #expect(await host.until { host.closed == [true] })
        #expect(host.pane.text(visibleOnly: false).contains("<a\\n 'b'"))
        #expect(host.pane.text(visibleOnly: false).contains("$c>"))
    }

    // Swift Testing truncates the result line when an argument contains a null byte.
    @Test func aFolderWithANullByteFallsBackToHome() async throws {
        try await anUnusableFolderFallsBackToHome("/tmp\0x")
    }

    @Test(arguments: ["/nonexistent-folder", "/etc/hosts", "relative"])
    func anUnusableFolderFallsBackToHome(_ folder: String) async throws {
        let host = try HostFixture("printf '<%s>' \"$PWD\"") {
            $0.workingDirectory = folder
            $0.inherited["YEN_MAC_LAUNCH_SOURCE"] = "app"
        }
        defer { host.pane.close() }
        host.pane.start()
        #expect(await host.until { host.closed == [true] })
        let home = String(cString: getpwuid(getuid()).pointee.pw_dir)
        #expect(host.pane.text(visibleOnly: false).replacingOccurrences(of: "\n", with: "").contains("<\(home)>"))
    }

    @Test func theAppStartsTheAccountShellAndAnotherTerminalItsOwn() throws {
        let account = getpwuid(getuid()).pointee
        func pane(_ environment: [String: String]) throws -> LaunchSpec {
            let launch = HostLaunch(inherited: environment, resources: nil, version: "2.0.0", scale: 2)
            let settings = try HostFixture.settings().dark
            return try launch.configuration(settings, scheme: .dark).launch
                .starting(in: launch.folder(settings.values, home: HostLaunch.accountHome))
        }
        let app = try pane(["SHELL": "/bin/other", "TERM_PROGRAM": "other", "LANGUAGE": "xx",
                            "YEN_MAC_LAUNCH_SOURCE": "app"])
        #expect(app.arguments.last == "exec -l " + String(cString: account.pw_shell))
        #expect(app.workingDirectory == String(cString: account.pw_dir))
        #expect(app.environment["LANGUAGE"] == nil)
        #expect(app.environment["YEN_MAC_LAUNCH_SOURCE"] == nil)
        let terminal = try pane(["SHELL": "/bin/other", "TERM_PROGRAM": "other", "LANGUAGE": "xx"])
        #expect(terminal.arguments.last == "exec -l /bin/other")
        #expect(terminal.workingDirectory == FileManager.default.currentDirectoryPath)
        #expect(terminal.environment["LANGUAGE"] == "xx")
    }

    /// src/termio/Termio.zig gives each pane every image medium, with the folder of src/os/file.zig allocTmpDir.
    @Test(arguments: [
        (["TMPDIR": "/private/one//", "TMP": "/two"], "/private/one"), (["TMP": "/two"], "/two"), ([:], "/tmp"),
    ] as [([String: String], String)])
    func imagesMayComeFromTheTemporaryFolder(_ environment: [String: String], _ folder: String) throws {
        let pane = try HostLaunch(inherited: environment, resources: nil, version: "2.0.0", scale: 2)
            .configuration(HostFixture.settings().dark, scheme: .dark)
        #expect(pane.kittyTempDirectory == folder)
    }

    /// src/termio/Exec.zig puts env_override last, so a pane's own variables replace the terminal's.
    @Test func aPanesOwnVariablesWin() async throws {
        let names = ["TERM", "TERM_PROGRAM", "COLORTERM", "TERM_PROGRAM_VERSION", "YEN_RESOURCES_DIR", "TERMINFO",
                     "VTE_VERSION", "OWN"]
        let host = try HostFixture(names.map { "echo \($0)=$\($0)" }.joined(separator: "; ")) {
            $0.resources = Fixture.home
            $0.overrides = Dictionary(uniqueKeysWithValues: names.map { ($0, "own") })
        }
        defer { host.pane.close() }
        host.pane.start()
        #expect(await host.until { host.closed == [true] })
        let lines = host.pane.text(visibleOnly: false).split(separator: "\n").map(String.init)
        #expect(lines.filter { line in names.contains { line.hasPrefix($0 + "=") } } == names.map { $0 + "=own" })
    }

    /// apprt/embedded.zig defaultTermioEnv.
    @Test func xcodeVariablesStayOutOfAPane() throws {
        let own = ["__XPC_DYLD_LIBRARY_PATH", "DYLD_FRAMEWORK_PATH", "DYLD_INSERT_LIBRARIES", "DYLD_LIBRARY_PATH",
                   "LD_LIBRARY_PATH", "SECURITYSESSIONID", "XPC_SERVICE_NAME"]
        func kept(_ extra: [String: String]) throws -> [String] {
            let environment = Dictionary(uniqueKeysWithValues: own.map { ($0, "x") }).merging(extra) { $1 }
            let pane = try HostLaunch(inherited: environment, resources: nil, version: "2.0.0", scale: 2)
                .configuration(HostFixture.settings().dark, scheme: .dark)
            return (own + ["__XCODE_BUILT_PRODUCTS_DIR_PATHS"]).filter { pane.launch.environment[$0] != nil }
        }
        #expect(try kept(["__XCODE_BUILT_PRODUCTS_DIR_PATHS": "x"]).isEmpty)
        #expect(try kept([:]) == own)
    }
}
