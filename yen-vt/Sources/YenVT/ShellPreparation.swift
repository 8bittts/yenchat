/// The host verifies the branded loaders and their dependencies before declaring them available.
struct ShellResources: Sendable {
    enum Component: Sendable { case bin, zsh, fish, bash, elvish, nushell }
    let directory: String
    let verified: Set<Component>
}

enum ShellIntegration: String, Sendable {
    case none, detect, bash, fish, zsh, elvish, nushell
}

extension LaunchSpec {
    /// Run once on a resolved local executable, before any command wrapping.
    func preparingShell(resources: ShellResources?, integration: ShellIntegration = .detect,
                        home: String? = nil, overrides: [String: String] = [:]) throws -> Self {
        guard shellIdentityOverrides == nil else { throw VTError.host("Repeated shell setup") }
        try validate()
        var result = self
        result.environment["YEN_SHELL_FEATURES"] = "path,title"
        if let resources {
            try result.addBundlePaths(resources)
            try result.injectShell(resources, integration: integration, home: home)
        }
        result.environment.merge(overrides) { _, configured in configured }
        result.shellIdentityOverrides = Set(overrides.keys).intersection(["TERM", "TERM_PROGRAM", "COLORTERM"])
        try result.validate()
        return result
    }

    private static func resolved(_ path: String) -> Bool {
        let bytes = path.utf8
        let slash = UInt8(ascii: "/")
        guard bytes.first == slash, !bytes.contains(0) else { return false }
        return bytes.dropFirst().split(separator: slash, omittingEmptySubsequences: false).allSatisfy {
            !$0.isEmpty && !$0.elementsEqual(".".utf8) && !$0.elementsEqual("..".utf8)
        }
    }

    private mutating func addBundlePaths(_ resources: ShellResources) throws {
        let root = resources.directory
        guard Self.resolved(root), !root.utf8.contains(UInt8(ascii: ":")),
              let slash = root.utf8.lastIndex(of: UInt8(ascii: "/")) else {
            throw VTError.host("Invalid shell resource directory")
        }
        environment["YEN_RESOURCES_DIR"] = root
        if resources.verified.contains(.bin) {
            let bin = String(decoding: root.utf8[..<slash], as: UTF8.self) + "/bin"
            environment["YEN_BIN_DIR"] = bin
            let path = environment["PATH"] ?? ""
            let entries = path.utf8.split(separator: UInt8(ascii: ":"))
            if !entries.contains(where: { $0.elementsEqual(bin.utf8) }) {
                environment["PATH"] = path.isEmpty ? bin : path + ":" + bin
            }
        }
        let data = environment["XDG_DATA_DIRS"] ?? "/usr/local/share:/usr/share"
        environment["XDG_DATA_DIRS"] = (data.isEmpty ? "" : data + ":") + root + "/.."
        // An empty leading MANPATH component retains the system search path.
        environment["MANPATH", default: ""] += ":" + root + "/../man"
    }

    private var detectedShell: ShellIntegration {
        // Apple's Bash ignores POSIX ENV even when Bash integration is forced.
        guard executable != "/bin/bash",
              let name = executable.utf8.split(separator: UInt8(ascii: "/")).last else { return .none }
        switch String(decoding: name, as: UTF8.self) {
        case "nu": return .nushell
        case "bash": return .bash
        case "zsh": return .zsh
        case "elvish": return .elvish
        case "fish": return .fish
        default: return .none
        }
    }

    private mutating func injectShell(_ resources: ShellResources, integration: ShellIntegration,
                                      home: String?) throws {
        guard Self.resolved(executable) else { return }
        let base = resources.directory + "/shell-integration"
        switch integration == .detect ? detectedShell : integration {
        case .zsh where resources.verified.contains(.zsh):
            if let prior = environment["ZDOTDIR"] { environment["YEN_ZSH_ZDOTDIR"] = prior }
            environment["ZDOTDIR"] = base + "/zsh"
        case .elvish where resources.verified.contains(.elvish),
             .fish where resources.verified.contains(.fish):
            addIntegrationDirectory(base)
        case .nushell where resources.verified.contains(.nushell):
            addIntegrationDirectory(base)
            if canLoadNushell { arguments.insert(contentsOf: ["--execute", "use yen *"], at: 0) }
        case .bash where resources.verified.contains(.bash):
            try injectBash(script: base + "/bash/yen.bash", home: home)
        default: break
        }
    }

    private mutating func addIntegrationDirectory(_ base: String) {
        environment["YEN_SHELL_INTEGRATION_XDG_DIR"] = base
        environment["XDG_DATA_DIRS"] = base + ":" + (environment["XDG_DATA_DIRS"] ?? "")
    }

    // Noninteractive nu still discovers the module for explicit use.
    private var canLoadNushell: Bool {
        for arg in arguments {
            if arg == "-" || arg == "--" { break }
            if arg == "--command" || arg == "--lsp" { return false }
            if Self.hasCommandFlag(arg) { return false }
        }
        return true
    }

    private static func hasCommandFlag(_ argument: String) -> Bool {
        let bytes = argument.utf8
        return bytes.first == UInt8(ascii: "-") && !bytes.starts(with: "--".utf8)
            && bytes.contains(UInt8(ascii: "c"))
    }

    private mutating func injectBash(script: String, home: String?) throws {
        var args = arguments.makeIterator()
        var rewritten = ["--posix"]
        var flags = "1"
        var rcfile: String?
        options: while let arg = args.next() {
            switch arg {
            case "--posix": return
            case "--norc", "--noprofile":
                flags += " " + arg
                guard flags.utf8.count <= 32 else { throw VTError.host("Too many Bash integration flags") }
            case "--rcfile", "--init-file": rcfile = args.next()
            case "-", "--":
                rewritten.append(arg)
                rewritten.append(contentsOf: args)
                break options
            default:
                if Self.hasCommandFlag(arg) { return }
                rewritten.append(arg)
            }
        }
        arguments = rewritten
        if let prior = environment["ENV"] { environment["YEN_BASH_ENV"] = prior }
        environment["ENV"] = script
        environment["YEN_BASH_INJECT"] = flags
        if let rcfile { environment["YEN_BASH_RCFILE"] = rcfile }
        if environment["HISTFILE"] == nil, let home, Self.resolved(home) {
            environment["HISTFILE"] = home + "/.bash_history"
            environment["YEN_BASH_UNEXPORT_HISTFILE"] = "1"
        }
    }
}

extension PaneConfiguration {
    /// Opt in once with a resolved local executable and the host's vetted child environment.
    /// Prepare the inner command before session or login wrapping.
    func preparingShellChild(resources: ShellResources?, integration: ShellIntegration = .detect,
                             terminalProgramVersion: String, surfaceID: UInt64,
                             home: String? = nil, overrides: [String: String] = [:]) throws -> Self {
        guard surfaceID != 0, !terminalProgramVersion.isEmpty else {
            throw VTError.host("Invalid shell identity")
        }
        try launch.validate(term: identity.terminfoName)
        var result = withTerminalEnvironment(resourcesDirectory: resources?.directory,
                                             terminalProgramVersion: terminalProgramVersion)
        result.launch.environment.removeValue(forKey: "YEN_LOG")
        let digits = String(surfaceID, radix: 16)
        result.launch.environment["YEN_SURFACE_ID"] = "0x" + String(repeating: "0", count: 16 - digits.count) + digits
        result.launch = try result.launch.preparingShell(resources: resources, integration: integration,
                                                         home: home, overrides: overrides)
        if let cwd = result.launch.workingDirectory { result.launch.environment["PWD"] = cwd }
        return result
    }
}
