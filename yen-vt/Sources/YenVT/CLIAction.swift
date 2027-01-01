import GhosttyVt

/// The `+actions` of the app's executable, such as `yen +list-colors`.
public enum CLIAction: String, CaseIterable, Sendable {
    case version, help
    case listFonts = "list-fonts", listKeybinds = "list-keybinds", listThemes = "list-themes"
    case listColors = "list-colors", listActions = "list-actions"
    case ssh, sshCache = "ssh-cache"
    case editConfig = "edit-config", showConfig = "show-config"
    case explainConfig = "explain-config", validateConfig = "validate-config"
    case showFace = "show-face", crashReport = "crash-report", boo
    case newWindow = "new-window", newTab = "new-tab", toggleQuickTerminal = "toggle-quick-terminal"

    /// The exit status, or nil when the arguments name no action and the app must start.
    public static func run(_ system: CLISystem) -> Int32? {
        do {
            guard let action = try detect(system.arguments) else { return nil }
            return system.checkingOutput(action.run)
        } catch {
            system.errorOutput("""
                YEN failed to initialize! If you're executing YEN from the command line
                then this is usually because an invalid action or multiple actions were specified.
                Actions start with the `+` character.

                View all available actions by running `yen +help`.

                """)
            return 1
        }
    }

    private struct Unknown: Error {}

    static func detect(_ arguments: [String]) throws -> Self? {
        var fallback: Self?
        var found: Self?
        for argument in arguments {
            if found == .ssh, argument == "--" || !argument.hasPrefix("--") { return .ssh }
            switch argument {
            case "-e" where found == nil: return nil
            case "--version": return .version
            case "--help", "-h": fallback = .help
            case _ where argument.hasPrefix("+"):
                guard found == nil, let action = Self(rawValue: String(argument.dropFirst())) else { throw Unknown() }
                found = action
            default: break
            }
        }
        return found ?? fallback
    }

    /// The variable that allows a hidden action, and what the action is for.
    private var restriction: (variable: String, reason: String)? {
        switch self {
        case .showConfig, .crashReport: ("YEN_CLI_SUPPORT_ACTIONS", "support-only and hidden by default")
        case .boo: ("YEN_CLI_INTERNAL_ACTIONS", "internal-only and blocked in release builds")
        default: nil
        }
    }

    private func run(_ system: CLISystem) -> Int32 {
        if let restriction, !system.isSet(restriction.variable) {
            system.errorOutput(
                "Error: +\(rawValue) is \(restriction.reason). Re-run with \(restriction.variable)=1.\n"
            )
            return 2
        }
        do {
            return try perform(system)
        } catch .help {
            system.output(CLIHelp.actions[rawValue] + "\n")
            return 0
        } catch {
            return 1
        }
    }

    private func perform(_ system: CLISystem) throws(CLIArguments.Failure) -> Int32 {
        let arguments = self == .ssh ? CLIArguments(ssh: system.arguments) : CLIArguments(system.arguments)
        switch self {
        case .version: return Self.showVersion(system)
        case .help: return try Self.showHelp(arguments, system)
        case .listActions: return try Self.listActions(arguments, system)
        case .listColors: return try Self.listColors(arguments, system)
        case .ssh: return try Self.ssh(arguments, system)
        case .sshCache: return try Self.sshCache(arguments, system)
        case .crashReport: return try Self.crashReport(arguments, system)
        case .listFonts: return try Self.listFonts(arguments, system)
        case .listThemes: return try Self.listThemes(arguments, system)
        case .newWindow, .newTab, .toggleQuickTerminal: return try refuse(arguments, system)
        case .listKeybinds: return try Self.listKeybinds(arguments, system)
        case .showConfig: return try Self.showConfig(arguments, system)
        case .explainConfig: return try Self.explainConfig(arguments, system)
        case .validateConfig: return try Self.validateConfig(arguments, system)
        case .editConfig: return try Self.editConfig(arguments, system)
        case .showFace: return try Self.showFace(system)
        default:
            try arguments.parse([:])
            return 1
        }
    }
}

private extension CLIArguments {
    // A remote command can contain a literal +ssh even without a separator.
    init(ssh arguments: [String]) {
        var words = arguments
        if let action = words.firstIndex(of: "+ssh") { words.remove(at: action) }
        values = words
    }
}

extension CLIAction {
    private static func showVersion(_ system: CLISystem) -> Int32 {
        var mode = GHOSTTY_OPTIMIZE_DEBUG
        ghostty_build_info(GHOSTTY_BUILD_INFO_OPTIMIZE, &mode)
        let modes = [GHOSTTY_OPTIMIZE_DEBUG: "debug", GHOSTTY_OPTIMIZE_RELEASE_SAFE: "safe",
                     GHOSTTY_OPTIMIZE_RELEASE_SMALL: "small", GHOSTTY_OPTIMIZE_RELEASE_FAST: "fast"]
        system.output("""
            YEN \(system.version)

            Version
              - version: \(system.version)
              - channel: \(system.host.channel.rawValue)
            Build Config
              - VT library    : \(VTLibrary.linkedVersion)
              - build mode    : .\(modes[mode] ?? "unknown")
              - app runtime   : .none
              - font engine   : .coretext
              - renderer      : .metal

            """)
        return 0
    }

    private static func showHelp(
        _ arguments: CLIArguments, _ system: CLISystem
    ) throws(CLIArguments.Failure) -> Int32 {
        // `--help` is a flag of this action, and `-h` alone is an error, as in the engine.
        try arguments.parse(["help": .flag { _ in }], showsHelp: false)
        let visible = allCases.filter { action in
            action != .boo && action.restriction.map { system.isSet($0.variable) } ?? true
        }
        system.output("""
            Usage: yen [+action] [options]

            Run the YEN terminal emulator or a specific helper action.

            If no `+action` is specified, run the YEN terminal emulator.
            All configuration keys are available as command line options.
            To specify a configuration key, use the `--<key>=<value>` syntax
            where key and value are the same format you'd put into a configuration
            file. For example, `--font-size=12` or `--font-family="Fira Code"`.

            To see a list of all available configuration options, please see
            the `src/config/Config.zig` file. A future update will allow seeing
            the list of configuration options from the command line.

            A special command line argument `-e <command>` can be used to run
            the specific command inside the terminal emulator. For example,
            `yen -e top` will run the `top` command inside the terminal.

            On macOS, launching the terminal emulator from the CLI is not
            supported and only actions are supported. Use `open -na YEN.app`
            instead, or `open -na yen.app --args --foo=bar --baz=quz` to pass
            arguments.

            Available actions:

            \(visible.map { "  +\($0.rawValue)" }.joined(separator: "\n"))

            Support-only actions are hidden by default. Set
            `YEN_CLI_SUPPORT_ACTIONS=1` to reveal and run them.
            Internal debug actions remain hidden unless explicitly enabled with
            `YEN_CLI_INTERNAL_ACTIONS=1`.

            Specify `+<action> --help` to see the help for a specific action,
            where `<action>` is one of actions listed above.

            """)
        return 0
    }

    private static func listActions(
        _ arguments: CLIArguments, _ system: CLISystem
    ) throws(CLIArguments.Failure) -> Int32 {
        var docs = false
        try arguments.parse(["docs": .flag { docs = $0 }])
        guard docs else {
            system.output(CLIHelp.bindings.names.map { $0 + "\n" }.joined())
            return 0
        }
        // Actions that share a text stand above it.
        var pending = ""
        for name in CLIHelp.bindings.names {
            if let text = CLIHelp.bindings.text(name) {
                system.output(pending + "\n")
                var lines = text.split(separator: "\n", omittingEmptySubsequences: false)
                if lines.last == "" { lines.removeLast() }
                pending = lines.map { "  \($0)\n" }.joined()
            }
            system.output(name + ":\n")
        }
        system.output(pending)
        return 0
    }

    private static func listColors(
        _ arguments: CLIArguments, _ system: CLISystem
    ) throws(CLIArguments.Failure) -> Int32 {
        var plain = false
        try arguments.parse(["plain": .flag { plain = $0 }])
        guard let entries = ghostty_color_x11_names() else { return 1 }
        let colors = (0..<ghostty_color_x11_name_count()).compactMap { index -> (name: String, color: RGBColor)? in
            let entry = entries[index]
            guard let name = entry.name else { return nil }
            return (String(cString: name), RGBColor(red: entry.color.r, green: entry.color.g, blue: entry.color.b))
        }.sorted { ($0.name.lowercased(), $0.name) < ($1.name.lowercased(), $1.name) }
        if !plain, let columns = system.columns {
            system.list(colors, columns: columns)
            return 0
        }
        system.output(colors.map { "\($0.name) = \(Shown.color($0.color))\n" }.joined())
        return 0
    }
}
