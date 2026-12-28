import Darwin
import Foundation

/// The host verifies the branded loaders and their dependencies before declaring them available.
struct ShellResources: Sendable {
    enum Component: Sendable { case bin, zsh, fish, bash, elvish, nushell }
    let directory: String
    let verified: Set<Component>

    /// The host must establish bundle trust before checking local loader availability.
    static func inventory(in selected: Bundle) throws -> Self {
        guard let root = selected.resourceURL else { throw VTError.host("Missing bundle resources") }
        return try inventory(in: root.path)
    }

    static func inventory(in bundleResources: String) throws -> Self {
        guard LaunchSpec.resolved(bundleResources), !bundleResources.utf8.contains(UInt8(ascii: ":")) else {
            throw VTError.host("Invalid bundle resource directory")
        }
        let root = bundleResources + "/yen"
        guard readable(root, directory: true), readable(bundleResources + "/terminfo/78/xterm-yen") else {
            throw VTError.host("Missing YEN resources or terminfo")
        }

        let scripts = root + "/shell-integration/"
        var verified: Set<Component> = []
        let cli = bundleResources + "/bin/yen"
        if readable(cli), access(cli, X_OK) == 0, readable(bundleResources + "/lib/common.sh") {
            verified.insert(.bin)
        }
        if ["zsh/.zshenv", "zsh/yen-integration", "zsh/engine-integration"].allSatisfy({ readable(scripts + $0) }) {
            verified.insert(.zsh)
        }
        if ["bash/yen.bash", "bash/engine.bash", "bash/bash-preexec.sh"].allSatisfy({ readable(scripts + $0) }) {
            verified.insert(.bash)
        }
        if discoverable(scripts + "fish/vendor_conf.d", "yen-shell-integration.fish") { verified.insert(.fish) }
        if readable(scripts + "elvish/lib/yen-integration.elv") { verified.insert(.elvish) }
        if discoverable(scripts + "nushell/vendor/autoload", "yen.nu") { verified.insert(.nushell) }
        return Self(directory: root, verified: verified)
    }

    // These shells enumerate the vendor directory before opening a script.
    private static func discoverable(_ directory: String, _ file: String) -> Bool {
        readable(directory, directory: true) && readable(directory + "/" + file)
    }

    private static func readable(_ path: String, directory: Bool = false) -> Bool {
        let flags = O_RDONLY | O_CLOEXEC | O_NONBLOCK | O_NOCTTY | O_NOFOLLOW_ANY
        var fd: Int32
        repeat { fd = Darwin.open(path, flags | (directory ? O_DIRECTORY : 0)) } while fd < 0 && errno == EINTR
        guard fd >= 0 else { return false }
        defer { Darwin.close(fd) }
        if directory { return access(path, X_OK) == 0 }
        var info = stat()
        return fstat(fd, &info) == 0 && info.st_mode & S_IFMT == S_IFREG && info.st_size > 0
    }
}

typealias ShellIntegration = ConfigurationValues.ShellIntegration

extension ConfigurationValues {
    /// The features in the form the loaders read (src/termio/shell_integration.zig setupFeatures).
    var shellFeatures: String {
        let names = ShellIntegrationFeatures.names.enumerated()
            .filter { shellIntegrationFeatures.rawValue & 1 << UInt32($0.offset) != 0 }.map(\.element).sorted()
        return names.map { $0 == "cursor" ? cursorStyleBlink == false ? "cursor:steady" : "cursor:blink" : $0 }
            .joined(separator: ",")
    }
}

extension LaunchSpec {
    /// Run once on a resolved local executable, before any command wrapping.
    func preparingShell(resources: ShellResources?, integration: ShellIntegration = .detect,
                        home: String? = nil, overrides: [String: String] = [:]) throws -> Self {
        guard shellIdentityOverrides == nil else { throw VTError.host("Repeated shell setup") }
        try validate()
        var result = self
        var words = arguments.map(ShellWord.init(literal:))
        result.environment["YEN_SHELL_FEATURES"] = "path,title"
        if let resources {
            try result.addBundlePaths(resources)
            if Self.resolved(executable) {
                try result.injectShell(resources, integration: integration, home: home, arguments: &words)
            }
        }
        result.arguments = words.map(\.value)
        try result.applyShellOverrides(overrides)
        return result
    }

    private mutating func applyShellOverrides(_ overrides: [String: String]) throws {
        environment.merge(overrides) { _, configured in configured }
        shellIdentityOverrides = Set(overrides.keys).intersection(["TERM", "TERM_PROGRAM", "COLORTERM"])
        try validate()
    }

    /// Prepare a command in the engine's order (src/termio/Exec.zig Subprocess.init):
    /// bundle paths, shell setup, the app's overrides, the session, then login.
    static func hosted(command: LocalCommand, resources: ShellResources?, integration: ShellIntegration = .detect,
                       features: String = "path,title", account: (name: String, home: String)?, hushLogin: Bool,
                       environment: [String: String], overrides: [String: String],
                       workingDirectory: String?) throws -> (launch: Self, ttyFile: String?) {
        let words: [ShellWord], plain: (String, [String], CommandForm)
        switch command {
        case .shell(let text):
            words = ShellWord.split(text ?? "sh")
            plain = ("/bin/sh", ["-c", text ?? "sh"], .shellText)
        case .direct(let executable, let arguments):
            words = ([executable] + arguments).map(ShellWord.init(literal:))
            plain = (executable, arguments, .direct)
        }
        var inner = Self(executable: words.first?.value ?? "", arguments: [], environment: environment,
                         workingDirectory: workingDirectory)
        // An inherited request names the session of the pane that started the app.
        for key in ["YEN_LOG", "YEN_MAC_LAUNCH_SOURCE", "YEN_PERSISTENT_SESSION", "YEN_PERSISTENT_SESSION_ZMX"] {
            inner.environment.removeValue(forKey: key)
        }
        inner.environment["YEN_SHELL_FEATURES"] = features.isEmpty ? nil : features
        var arguments = Array(words.dropFirst())
        if let resources {
            try inner.addBundlePaths(resources)
            try inner.injectShell(resources, integration: integration, home: account?.home, arguments: &arguments)
        }
        try inner.applyShellOverrides(overrides)
        // Shell setup that adds arguments turns either form into shell text.
        (inner.executable, inner.arguments, inner.commandForm) = arguments == Array(words.dropFirst()) ? plain
            : ("/bin/sh", ["-c", (words.prefix(1) + arguments).map(\.source).joined(separator: " ")], .shellText)
        return try inner.preparingLocalSession(resources: resources, loginName: account?.name, hushLogin: hushLogin)
    }

    fileprivate static func resolved(_ path: String) -> Bool {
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
                                      home: String?, arguments: inout [ShellWord]) throws {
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
            if Self.canLoadNushell(arguments) {
                arguments.insert(contentsOf: [ShellWord(value: "--execute", source: "--execute"),
                                              ShellWord(literal: "use yen *")], at: 0)
                commandForm = .injectedArguments
            }
        case .bash where resources.verified.contains(.bash):
            try injectBash(script: base + "/bash/yen.bash", home: home, arguments: &arguments)
        default: break
        }
    }

    private mutating func addIntegrationDirectory(_ base: String) {
        environment["YEN_SHELL_INTEGRATION_XDG_DIR"] = base
        environment["XDG_DATA_DIRS"] = base + ":" + (environment["XDG_DATA_DIRS"] ?? "")
    }

    // Noninteractive nu still discovers the module for explicit use.
    private static func canLoadNushell(_ arguments: [ShellWord]) -> Bool {
        for arg in arguments.map(\.value) {
            if arg == "-" || arg == "--" { break }
            if arg == "--command" || arg == "--lsp" { return false }
            if hasCommandFlag(arg) { return false }
        }
        return true
    }

    private static func hasCommandFlag(_ argument: String) -> Bool {
        let bytes = argument.utf8
        return bytes.first == UInt8(ascii: "-") && !bytes.starts(with: "--".utf8)
            && bytes.contains(UInt8(ascii: "c"))
    }

    private mutating func injectBash(script: String, home: String?, arguments: inout [ShellWord]) throws {
        var args = arguments.makeIterator()
        var rewritten = [ShellWord(value: "--posix", source: "--posix")]
        var flags = "1"
        var rcfile: String?
        options: while let arg = args.next() {
            switch arg.value {
            case "--posix": return
            case "--norc", "--noprofile":
                flags += " " + arg.value
                guard flags.utf8.count <= 32 else { throw VTError.host("Too many Bash integration flags") }
            case "--rcfile", "--init-file": rcfile = args.next()?.value
            case "-", "--":
                rewritten.append(arg)
                rewritten.append(contentsOf: args)
                break options
            default:
                if Self.hasCommandFlag(arg.value) { return }
                rewritten.append(arg)
            }
        }
        arguments = rewritten
        commandForm = .injectedArguments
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
        result.launch.environment.removeValue(forKey: "YEN_MAC_LAUNCH_SOURCE")
        result.launch.environment.removeValue(forKey: "YEN_PERSISTENT_SESSION")
        result.launch.environment.removeValue(forKey: "YEN_PERSISTENT_SESSION_ZMX")
        let digits = String(surfaceID, radix: 16)
        result.launch.environment["YEN_SURFACE_ID"] = "0x" + String(repeating: "0", count: 16 - digits.count) + digits
        result.launch = try result.launch.preparingShell(resources: resources, integration: integration,
                                                         home: home, overrides: overrides)
        if let cwd = result.launch.workingDirectory { result.launch.environment["PWD"] = cwd }
        return result
    }
}
