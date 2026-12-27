import Foundation

extension CLIAction {
    static func showConfig(
        _ arguments: CLIArguments, _ system: CLISystem
    ) throws(CLIArguments.Failure) -> Int32 {
        var defaults = false, changedOnly = true, docs = false, noPager = false
        try arguments.parse([
            "default": .flag { defaults = $0 }, "changes-only": .flag(true) { changedOnly = $0 },
            "docs": .flag { docs = $0 }, "no-pager": .flag { noPager = $0 }
        ])
        let settings = defaults ? CLISettings.defaults : CLISettings(CLIConfiguration(system))
        system.page(Self.bytes(settings.text(changedOnly: changedOnly && !defaults, docs: docs)), paging: !noPager)
        return 0
    }

    static func listKeybinds(
        _ arguments: CLIArguments, _ system: CLISystem
    ) throws(CLIArguments.Failure) -> Int32 {
        var defaults = false, docs = false
        try arguments.parse([
            "default": .flag { defaults = $0 }, "docs": .flag { docs = $0 }, "plain": .flag { _ in }
        ])
        let file = defaults ? ConfigurationFile() : CLIConfiguration(system).theme.file
        let bindings = CLIBindings(ConfigurationBindings(file))
        let entry = { (line: String) in "keybind = \(line)\n" }
        let root = bindings.isEmpty ? entry("")
            : bindings.groups.map { (docs ? "\n" : "") + $0.map(entry).joined() }.joined()
        system.writeOutput(Self.bytes(root + bindings.tableLines.map(entry).joined()))
        return 0
    }

    static func explainConfig(
        _ arguments: CLIArguments, _ system: CLISystem
    ) throws(CLIArguments.Failure) -> Int32 {
        var option: String?, keybind: String?, word: String?
        var paging = true
        for argument in arguments.values {
            if argument.hasPrefix("--option=") { option = String(argument.dropFirst(9))
            } else if argument.hasPrefix("--keybind=") { keybind = String(argument.dropFirst(10))
            } else if argument == "--no-pager" { paging = false
            } else if argument == "--help" || argument == "-h" { throw .help
            } else if !argument.hasPrefix("-") { word = argument }
        }
        guard let name = keybind ?? option ?? word else {
            system.errorOutput("""
                Usage: yen +explain-config <option>
                       yen +explain-config --option=<option>
                       yen +explain-config --keybind=<action>

                """)
            return 1
        }
        let text = keybind != nil ? CLIHelp.bindings.text(name)
            : CLIHelp.options.text(name) ?? (option == nil ? CLIHelp.bindings.text(name) : nil)
        system.page(Array((text ?? "Unknown: '\(name)'.").utf8) + [10], paging: paging)
        return text == nil ? 1 : 0
    }

    static func validateConfig(
        _ arguments: CLIArguments, _ system: CLISystem
    ) throws(CLIArguments.Failure) -> Int32 {
        var file: String?
        try arguments.parse(["config-file": .text { file = $0 }])
        guard let file else { return report(CLIConfiguration(system), system) }
        guard let real = realpath(file.hasPrefix("/") ? file : system.directory + "/" + file, nil) else { return 1 }
        defer { free(real) }
        let path = Array(String(cString: real).utf8)
        guard case .success = ConfigurationInput.open(path) else {
            // The engine passes over a folder, and stops on a file that it cannot open.
            return access(real, R_OK) == 0 ? 0 : 1
        }
        guard ConfigurationInput.isNonemptyRegularFile(path) else { return 1 }
        let files = ConfigurationTraversal.load(rootBytes: path, homeBytes: Array(system.home.utf8))
        return report(CLIConfiguration(files, system, isDefault: false), system)
    }

    private static func report(_ configuration: CLIConfiguration, _ system: CLISystem) -> Int32 {
        let errors = configuration.errors
        system.writeOutput(bytes(errors.map { $0 + "\n" }.joined()))
        return errors.isEmpty ? 0 : 1
    }

    static func editConfig(
        _ arguments: CLIArguments, _ system: CLISystem
    ) throws(CLIArguments.Failure) -> Int32 {
        try arguments.parse([:])
        let paths = CLIConfiguration.Paths(system)
        // Reading the configuration writes the first file.
        _ = CLIConfiguration(system)
        let path = paths.preferred
        let link = "\u{1b}]8;;file://\(path)\u{1b}\\\(path)\u{1b}]8;;\u{1b}\\\n"
        guard let editor = system.variable("VISUAL", "EDITOR") else {
            system.errorOutput("""
                The $EDITOR or $VISUAL environment variable is not set or is empty.
                This environment variable is required to edit the YEN configuration
                via this CLI command.

                Please set the environment variable to your preferred terminal
                text editor and try again.

                If you prefer to edit the configuration file another way,
                you can find the configuration file at the following path:


                """ + link)
            return 1
        }
        let escaped = path.map { "\\\"'$`*? |()".contains($0) ? "\\\($0)" : "\($0)" }.joined()
        let command = "\(editor) \(escaped)"
        switch system.replaceProcess(["/bin/sh", "-c", command]) {
        case .status(let status): return status
        case .failed(let code):
            system.errorOutput("""
                Failed to execute the editor (\(String(cString: strerror(code)))).

                This is usually due to the executable path not existing, invalid
                permissions, or the shell environment not being set up
                correctly.

                Command: \(command)
                Path: \(link)
                """)
            return 1
        }
    }

    /// The bytes of a text in which each character is one byte.
    private static func bytes(_ text: String) -> [UInt8] {
        text.unicodeScalars.map { UInt8(truncatingIfNeeded: $0.value) }
    }
}
