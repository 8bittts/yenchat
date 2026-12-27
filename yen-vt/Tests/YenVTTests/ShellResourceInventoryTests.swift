import Darwin
import Foundation
import Testing
@testable import YenVT

struct ShellResourceInventoryTests {
    private typealias Component = ShellResources.Component
    private let files = FileManager.default
    private let term = "terminfo/78/xterm-yen"
    private let components: [Component: [String]] = [
        .bin: ["bin/yen", "lib/common.sh"],
        .zsh: ["zsh/.zshenv", "zsh/yen-integration", "zsh/engine-integration"],
        .bash: ["bash/yen.bash", "bash/engine.bash", "bash/bash-preexec.sh"],
        .fish: ["fish/vendor_conf.d/yen-shell-integration.fish"],
        .elvish: ["elvish/lib/yen-integration.elv"],
        .nushell: ["nushell/vendor/autoload/yen.nu"]
    ]

    private func path(_ name: String, in root: URL) -> URL {
        let file = name.hasPrefix("bin/") || name.hasPrefix("lib/") || name == term
        return root.appendingPathComponent(file ? name : "yen/shell-integration/" + name)
    }

    private func bundle() throws -> (Bundle, URL) {
        let id = UUID().uuidString
        let dir = Fixture.scratch.resolvingSymlinksInPath().appendingPathComponent("Child \(id).bundle")
        let contents = dir.appendingPathComponent("Contents")
        let root = contents.appendingPathComponent("Resources")
        for name in [term] + components.values.flatMap({ $0 }) {
            let target = path(name, in: root)
            try files.createDirectory(at: target.deletingLastPathComponent(), withIntermediateDirectories: true)
            try Data([1]).write(to: target, options: .withoutOverwriting)
            try #require(chmod(target.path, name == "bin/yen" ? 0o700 : 0o600) == 0)
        }
        let info = try PropertyListSerialization.data(fromPropertyList: [
            "CFBundleIdentifier": "test.fixture.\(id)", "CFBundlePackageType": "BNDL"
        ], format: .xml, options: 0)
        try info.write(to: contents.appendingPathComponent("Info.plist"), options: .withoutOverwriting)
        return (try #require(Bundle(url: dir)), root)
    }

    @Test func onlyTheSelectedBundleSuppliesLoaderDependencies() throws {
        let (selected, root) = try bundle()
        let (other, _) = try bundle()
        let expected = Set(components.keys)
        let complete = try ShellResources.inventory(in: selected)
        #expect(complete.verified == expected)
        #expect(complete.directory == root.path + "/yen")
        for (component, names) in components {
            for name in names {
                let src = path(name, in: root)
                let hidden = src.appendingPathExtension("aside")
                try files.moveItem(at: src, to: hidden)
                let partial = try ShellResources.inventory(in: selected)
                #expect(partial.verified == expected.subtracting([component]))
                #expect(try ShellResources.inventory(in: other).verified == expected)
                try files.moveItem(at: hidden, to: src)
            }
        }
        #expect(try ShellResources.inventory(in: selected).verified == expected)
    }

    @Test func missingTerminfoCannotFallBackToAnAmbientEntry() throws {
        let (selected, root) = try bundle()
        let current = path(term, in: root)
        try Data().write(to: current)
        #expect(throws: VTError.self) { try ShellResources.inventory(in: selected) }
        try files.removeItem(at: current)
        #expect(throws: VTError.self) { try ShellResources.inventory(in: root.path) }
        try files.createDirectory(at: current, withIntermediateDirectories: false)
        #expect(throws: VTError.self) { try ShellResources.inventory(in: selected) }
    }

    @Test func brokenLoadersAndNonExecutableCliStayUnavailable() throws {
        let (selected, root) = try bundle()
        try #require(chmod(path("bin/yen", in: root).path, 0o600) == 0)
        try Data().write(to: path("zsh/.zshenv", in: root))
        let script = path("bash/bash-preexec.sh", in: root)
        try files.removeItem(at: script)
        try files.createSymbolicLink(at: script, withDestinationURL: path("bash/yen.bash", in: root))
        let fish = path("fish/vendor_conf.d/yen-shell-integration.fish", in: root)
        try files.removeItem(at: fish)
        try #require(mkfifo(fish.path, 0o600) == 0)
        let resources = try ShellResources.inventory(in: selected)
        #expect(resources.verified == [.elvish, .nushell])
        let launch = LaunchSpec(executable: "/bin/zsh", arguments: ["-i"],
                                environment: ["PATH": "/bin", "ZDOTDIR": "/explicit"], workingDirectory: nil)
        let result = try launch.preparingShell(resources: resources, integration: .zsh)
        #expect(result.environment["ZDOTDIR"] == "/explicit")
        #expect(result.environment["YEN_BIN_DIR"] == nil)
        #expect(result.environment["PATH"] == "/bin")
    }

    @Test func onlyDiscoverableVendorDirectoriesEnableAutomaticLoaders() throws {
        let (selected, root) = try bundle()
        let cases: [(Component, String, ShellIntegration, String)] = [
            (.fish, "fish/vendor_conf.d", .fish, "fish"),
            (.nushell, "nushell/vendor/autoload", .nushell, "nu")
        ]
        for (component, name, mode, command) in cases {
            let directory = path(name, in: root).path
            let file = path(try #require(components[component]?.first), in: root)
            try #require(chmod(directory, 0o100) == 0)
            defer { if chmod(directory, 0o700) != 0 { Issue.record("Cannot restore fixture permissions") } }
            let bytes = try Data(contentsOf: file)
            try #require(!bytes.isEmpty)
            try #require(access(directory, R_OK) != 0)
            let resources = try ShellResources.inventory(in: selected)
            #expect(resources.verified == Set(components.keys).subtracting([component]))
            let launch = LaunchSpec(executable: "/bin/" + command, arguments: [],
                                    environment: ["XDG_DATA_DIRS": "/original"], workingDirectory: nil)
            for choice in [mode, .detect] {
                let child = try launch.preparingShell(resources: resources, integration: choice)
                #expect(child.environment["XDG_DATA_DIRS"] == "/original" + ":" + root.path + "/yen/..")
                #expect(child.environment["YEN_SHELL_INTEGRATION_XDG_DIR"] == nil)
                #expect(child.arguments.isEmpty)
            }
        }
        let restored = try ShellResources.inventory(in: selected)
        #expect(restored.verified == Set(components.keys))
    }

    @Test func inventoryRequiresASearchableRootAndResolvedResourcePaths() throws {
        let (selected, root) = try bundle()
        for bad in ["", "Resources", root.path + "/yen", root.path + "/.", root.path + "/../Resources", root.path + "\0"] {
            #expect(throws: VTError.self) { try ShellResources.inventory(in: bad) }
        }
        let directory = root.appendingPathComponent("yen").path
        try #require(chmod(directory, 0o400) == 0)
        defer { if chmod(directory, 0o700) != 0 { Issue.record("Cannot restore fixture permissions") } }
        #expect(throws: VTError.self) { try ShellResources.inventory(in: selected) }
    }
}
