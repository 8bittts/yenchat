import Foundation
import Testing
@testable import YenVT

struct ShellIdentityTests {
    @Test func explicitEnvironmentDoesNotChangeCapabilityReply() throws {
        for available in [true, false] {
            let directory = Fixture.home + "/Resources/yen"
            let resources = available ? ShellResources(directory: directory, verified: []) : nil
            let configured = ["TERM": "explicit", "TERM_PROGRAM": "host", "COLORTERM": ""]
            let spec = LaunchSpec(executable: "/usr/bin/env", arguments: [],
                                  environment: ["TERM": "inherited", "VTE_VERSION": "old"],
                                  workingDirectory: Fixture.home)
            let original = PaneConfiguration(launch: spec, cols: 512, rows: 36, identity: Fixture.identity)
            let ready = try original.preparingShellChild(resources: resources, terminalProgramVersion: "2.0.7",
                                                         surfaceID: 10, overrides: configured)
            let env = try Pane(configuration: ready, sink: EventRecorder().sink)
            defer { env.close() }
            try #require(env.waitForExit(timeout: 10))
            try #require(env.waitForOutputEnd(timeout: 10))
            try #require(env.exitStatus?.code == 0)
            let lines = try env.screenText().split(separator: "\n").map(String.init)
            for (name, value) in configured {
                #expect(lines.filter { $0.hasPrefix(name + "=") } == [name + "=" + value])
            }
            #expect(lines.contains("YEN_SURFACE_ID=0x000000000000000a"))
            #expect(!lines.contains { $0.hasPrefix("VTE_VERSION=") })

            let probe = Fixture.hexEcho(query: "\\eP+q544e\\e\\\\")
            let request = PaneConfiguration(launch: probe, identity: Fixture.identity)
            let query = try request.preparingShellChild(resources: resources, terminalProgramVersion: "2.0.7",
                                                        surfaceID: 11, overrides: configured)
            let pane = try Pane(configuration: query, sink: EventRecorder().sink)
            defer { pane.close() }
            let name = available ? "xterm-yen" : "xterm-256color"
            let expected = hex("\u{1b}P1+r544E=\(hex(name).uppercased())\u{1b}\\")
            try #require(try waitUntil { try pane.hexScreen().hasSuffix(hex("\u{1b}\\")) })
            #expect(try pane.hexScreen() == expected)
        }
    }
}
