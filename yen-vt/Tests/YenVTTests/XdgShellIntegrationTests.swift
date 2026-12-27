import Foundation
import Testing
@testable import YenVT

struct XdgShellIntegrationTests {
    private let root = Fixture.scratch.path

    private func prepare(_ name: String, _ arguments: [String],
                         mode: ShellIntegration = .detect,
                         verified: Set<ShellResources.Component> = [.nushell, .elvish],
                         overrides: [String: String] = [:]) throws -> LaunchSpec {
        let launch = LaunchSpec(executable: root + "/" + name, arguments: arguments,
                                environment: ["XDG_DATA_DIRS": "/before"], workingDirectory: root)
        let resources = ShellResources(directory: root, verified: verified)
        return try PaneConfiguration(launch: launch, identity: Fixture.identity)
            .preparingShellChild(resources: resources, integration: mode, terminalProgramVersion: "2.0.0",
                                 surfaceID: 1, overrides: overrides).launch
    }

    private func checkDirectories(_ result: LaunchSpec) {
        let directory = root + "/shell-integration"
        #expect(result.environment["YEN_SHELL_INTEGRATION_XDG_DIR"] == directory)
        #expect(result.environment["XDG_DATA_DIRS"] == directory + ":/before:" + root + "/..")
    }

    @Test func selectedLoaderMustBeVerifiedBeforePrependingTheIntegrationDirectory() throws {
        let args = ["--interactive", "two words", "", "*"]
        let elvish = try prepare("elvish", args)
        checkDirectories(elvish)
        #expect(elvish.arguments == args)
        let nu = try prepare("nu", args)
        checkDirectories(nu)
        #expect(nu.arguments == ["--execute", "use yen *"] + args)
        let forced = try prepare("nu", args, mode: .elvish, verified: [.elvish])
        checkDirectories(forced)
        #expect(forced.arguments == args)
        let injected = try prepare("elvish", args, mode: .nushell, verified: [.nushell])
        checkDirectories(injected)
        #expect(injected.arguments == nu.arguments)
        #expect(try prepare("nu", args, mode: .elvish, verified: [.nushell])
                == prepare("nu", args, mode: .none))
        #expect(try prepare("elvish", args, mode: .nushell, verified: [.elvish])
                == prepare("elvish", args, mode: .none))
        for name in ["nu", "elvish"] {
            let disabled = try prepare(name, args, mode: .none)
            let other: Set<ShellResources.Component> = name == "nu" ? [.elvish] : [.nushell]
            #expect(try prepare(name, args, verified: other) == disabled)
            #expect(disabled.environment["YEN_SHELL_INTEGRATION_XDG_DIR"] == nil)
            #expect(disabled.environment["XDG_DATA_DIRS"] == "/before:" + root + "/..")
            #expect(disabled.arguments == args)
        }
        #expect(try prepare("nushell", args) == prepare("nushell", args, mode: .none))
    }

    @Test func noninteractiveNushellRetainsTheModuleWithoutExecutingIt() throws {
        for option in ["-c", "-ic", "--command", "--lsp"] {
            let args = ["-i", option, "echo data"]
            let result = try prepare("nu", args)
            checkDirectories(result)
            #expect(result.arguments == args)
        }
    }

    @Test func nushellStopsOptionScanningAtEitherSeparator() throws {
        for separator in ["-", "--"] {
            let args = ["--config", "my settings.nu", separator, "-c", "--lsp", "--command"]
            let result = try prepare("nu", args)
            #expect(result.arguments == ["--execute", "use yen *"] + args)
        }
        let overrides = ["XDG_DATA_DIRS": "/manual", "YEN_SHELL_INTEGRATION_XDG_DIR": "/alternate"]
        let result = try prepare("nu", [], overrides: overrides)
        #expect(result.arguments == ["--execute", "use yen *"])
        for (key, value) in overrides { #expect(result.environment[key] == value) }
    }
}
