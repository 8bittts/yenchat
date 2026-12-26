import Testing
@testable import YenVT

struct ShellPreparationOrderTests {
    private let root = "/Fixture.app/Contents/Resources/yen"

    @Test func explicitChildOverridesSurviveIdentityDefaults() throws {
        let inherited = ["TERM": "ambient", "TERM_PROGRAM": "ambient", "COLORTERM": "ambient"]
        let input = LaunchSpec(executable: "/bin/zsh", arguments: [], environment: inherited,
                               workingDirectory: "/fixture")
        let resources = ShellResources(directory: root, verified: [.zsh, .bin])
        let plain = try input.preparingShell(resources: resources)
        let defaults = plain.resolvedEnvironment(term: "xterm-yen")
        #expect(defaults.contains("TERM=xterm-yen"))
        #expect(defaults.contains("TERM_PROGRAM=yen"))
        #expect(defaults.contains("COLORTERM=truecolor"))
        let explicit = ["TERM": "xterm-custom", "TERM_PROGRAM": "fixture", "COLORTERM": "explicit"]
        let configured = try input.preparingShell(resources: resources, overrides: explicit)
        let child = configured.resolvedEnvironment(term: "xterm-yen")
        for (name, value) in explicit {
            #expect(child.filter { $0.hasPrefix(name + "=") } == [name + "=" + value])
        }
    }

    @Test func resourceDelimitersAreBytes() throws {
        let input = LaunchSpec(executable: "/bin/zsh", arguments: [], environment: [:],
                               workingDirectory: nil)
        for path in ["/bundle:\u{301}/yen", "/bundle/../\u{301}/yen"] {
            let invalid = ShellResources(directory: path, verified: [.zsh, .bin])
            #expect(throws: VTError.self) { try input.preparingShell(resources: invalid) }
        }
        let valid = ShellResources(directory: "/bundle/\u{301}/yen", verified: [.zsh, .bin])
        let prepared = try input.preparingShell(resources: valid)
        #expect(prepared.environment["YEN_BIN_DIR"] == "/bundle/\u{301}/bin")
    }
}
