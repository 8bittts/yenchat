import Foundation
import Testing
@testable import YenVT

struct LaunchEnvironmentTests {
    private let resources = "/Test Bundle/Contents/Resources/yen"
    private let terminfo = "/Test Bundle/Contents/Resources/terminfo"

    private func configuration(term: String? = nil) -> PaneConfiguration {
        let spec = LaunchSpec(executable: "/usr/bin/env", arguments: [],
                              environment: ["ONLY": "this", "TERM": "stale", "TERM_PROGRAM": "other",
                                            "COLORTERM": "old"], workingDirectory: Fixture.home)
        var identity = Fixture.identity
        if let term { identity.terminfoName = term }
        return PaneConfiguration(launch: spec, identity: identity)
    }

    private func prepared(_ input: PaneConfiguration, resources: String?) -> PaneConfiguration {
        input.withTerminalEnvironment(resourcesDirectory: resources, terminalProgramVersion: "2.0.7")
    }

    private func childLines(_ configuration: PaneConfiguration) throws -> [String] {
        let pane = try Pane(configuration: configuration, sink: EventRecorder().sink)
        defer { pane.close() }
        try #require(pane.waitForExit(timeout: 10))
        try #require(pane.waitForOutputEnd(timeout: 10))
        try #require(pane.exitStatus?.code == 0)
        return try pane.screenText().split(separator: "\n").map(String.init).sorted()
    }

    private func checkTN(_ configuration: PaneConfiguration, term: String) throws {
        var query = configuration
        query.launch = Fixture.hexEcho(query: "\\eP+q544e\\e\\\\")
        query.launch.environment.merge(configuration.launch.environment) { _, value in value }
        let pane = try Pane(configuration: query, sink: EventRecorder().sink)
        defer { pane.close() }
        let expected = hex("\u{1b}P1+r544E=\(hex(term).uppercased())\u{1b}\\")
        try #require(try waitUntil { try pane.hexScreen().hasSuffix(hex("\u{1b}\\")) })
        #expect(try pane.hexScreen() == expected)
    }

    @Test func bundledDefaultReplacesStalePaths() throws {
        var input = configuration()
        input.launch.environment["YEN_RESOURCES_DIR"] = "/old/yen"
        input.launch.environment["TERMINFO"] = "/old/terminfo"
        let bundled = prepared(input, resources: resources)
        #expect(try childLines(bundled) == [
            "COLORTERM=truecolor", "ONLY=this", "TERM=xterm-yen", "TERMINFO=\(terminfo)",
            "TERM_PROGRAM=yen", "TERM_PROGRAM_VERSION=2.0.7", "YEN_RESOURCES_DIR=\(resources)"
        ])
        try checkTN(bundled, term: "xterm-yen")
    }

    @Test func configuredTermAndMissingTerminfoControl() throws {
        let input = configuration(term: "xterm-custom")
        let bundled = prepared(input, resources: resources)
        let expected = ["COLORTERM=truecolor", "ONLY=this", "TERM=xterm-custom", "TERMINFO=\(terminfo)",
                        "TERM_PROGRAM=yen", "TERM_PROGRAM_VERSION=2.0.7", "YEN_RESOURCES_DIR=\(resources)"]
        #expect(try childLines(bundled) == expected)
        try checkTN(bundled, term: "xterm-custom")
        var control = bundled
        control.launch.environment.removeValue(forKey: "TERMINFO")
        #expect(try childLines(control) == expected.filter { !$0.hasPrefix("TERMINFO=") })
    }

    @Test func missingResourcesChangesBothAnswersOnlyWhenRequested() throws {
        let input = configuration(term: "xterm-custom")
        let fallback = prepared(input, resources: nil)
        #expect(try childLines(fallback) == [
            "COLORTERM=truecolor", "ONLY=this", "TERM=xterm-256color", "TERM_PROGRAM=yen",
            "TERM_PROGRAM_VERSION=2.0.7"
        ])
        try checkTN(fallback, term: "xterm-256color")
        #expect(try childLines(input) == [
            "COLORTERM=truecolor", "ONLY=this", "TERM=xterm-custom", "TERM_PROGRAM=yen"
        ])
    }

    @Test func fallbackPreservesExplicitPaths() throws {
        var input = configuration()
        input.launch.environment["TERMINFO"] = "/explicit/db"
        input.launch.environment["YEN_RESOURCES_DIR"] = "/explicit/yen"
        #expect(try childLines(prepared(input, resources: nil)) == [
            "COLORTERM=truecolor", "ONLY=this", "TERM=xterm-256color", "TERMINFO=/explicit/db",
            "TERM_PROGRAM=yen", "TERM_PROGRAM_VERSION=2.0.7", "YEN_RESOURCES_DIR=/explicit/yen"
        ])
    }

    @Test func shellChildDropsOnlyInheritedMacLaunchSource() throws {
        let key = "YEN_MAC_LAUNCH_SOURCE"
        func metadata(_ config: PaneConfiguration) throws -> [String] {
            try childLines(config).filter { $0.hasPrefix(key + "=") || $0.hasPrefix("LANGUAGE=") }
        }

        for source in ["cli", ""] {
            var input = configuration()
            input.launch.environment[key] = source
            input.launch.environment["LANGUAGE"] = "fr"
            #expect(try metadata(input) == ["LANGUAGE=fr", "\(key)=\(source)"])
            let clean = try input.preparingShellChild(resources: nil, terminalProgramVersion: "2.0.7", surfaceID: 1)
            #expect(try metadata(clean) == ["LANGUAGE=fr"])
            for value in ["zig_run", ""] {
                let explicit = try input.preparingShellChild(resources: nil, terminalProgramVersion: "2.0.7",
                                                             surfaceID: 1, overrides: [key: value])
                #expect(try metadata(explicit) == ["LANGUAGE=fr", "\(key)=\(value)"])
            }
        }
    }

    @Test func shellChildUsesOnlyTheSelectedPanesSessionMarkers() throws {
        let session = "YEN_PERSISTENT_SESSION"
        let helper = "YEN_PERSISTENT_SESSION_ZMX"
        var input = configuration()
        input.launch.environment[session] = "old"
        input.launch.environment[helper] = "/old/zmx"
        func markers(_ spec: PaneConfiguration) throws -> [String] {
            try childLines(spec).filter { $0.hasPrefix("YEN_PERSISTENT_SESSION") }
        }
        try #require(try markers(input) == [session + "=old", helper + "=/old/zmx"])
        let settings = [[:], [session: "new"], [helper: "/new/zmx"], [session: "new", helper: "/new/zmx"]]
        for overrides in settings {
            let child = try input.preparingShellChild(resources: nil, terminalProgramVersion: "2.0.7",
                                                       surfaceID: 1, overrides: overrides)
            let expected = overrides.map { "\($0.key)=\($0.value)" }.sorted()
            #expect(try markers(child) == expected)
        }
    }

    @Test func hostVersionReplacesStaleIdentityOnlyOnOptIn() throws {
        var input = configuration()
        input.launch.environment["TERM_PROGRAM_VERSION"] = "old"
        input.launch.environment["VTE_VERSION"] = "7400"
        input.launch.environment["YEN_VERSION"] = "caller"
        let base = "/yen/Preview App.app/Contents/Resources"
        let bundled = input.withTerminalEnvironment(resourcesDirectory: base + "/yen",
                                                    terminalProgramVersion: "3.0.42")
        #expect(try childLines(bundled) == [
            "COLORTERM=truecolor", "ONLY=this", "TERM=xterm-yen", "TERMINFO=\(base)/terminfo",
            "TERM_PROGRAM=yen", "TERM_PROGRAM_VERSION=3.0.42", "YEN_RESOURCES_DIR=\(base)/yen",
            "YEN_VERSION=caller"
        ])
        #expect(try childLines(prepared(input, resources: nil)) == [
            "COLORTERM=truecolor", "ONLY=this", "TERM=xterm-256color", "TERM_PROGRAM=yen",
            "TERM_PROGRAM_VERSION=2.0.7", "YEN_VERSION=caller"
        ])
        #expect(try childLines(input) == [
            "COLORTERM=truecolor", "ONLY=this", "TERM=xterm-yen", "TERM_PROGRAM=yen",
            "TERM_PROGRAM_VERSION=old", "VTE_VERSION=7400", "YEN_VERSION=caller"
        ])
        #expect(bundled.identity == input.identity)
    }
}
