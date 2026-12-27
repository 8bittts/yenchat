import CoreGraphics
import Darwin
import Foundation

/// What one pane starts. The pane adds the terminal identity, the bundle paths and the login wrapper.
public struct HostLaunch: Sendable {
    /// A shell command line for this pane only; nil runs the account's shell.
    public var command: String?
    public var workingDirectory: String?
    /// The app's own environment.
    public var inherited: [String: String]
    /// Variables that replace anything the pane sets itself.
    public var overrides: [String: String]
    public var initialInput: String?
    public var waitAfterCommand = false
    /// Points; nil uses the configured size.
    public var fontSize: CGFloat?
    /// The bundle's `Resources` folder.
    public var resources: String?
    public var version: String
    /// Backing scale of the screen the pane opens on.
    public var scale: Int

    public init(inherited: [String: String], overrides: [String: String] = [:], resources: String?,
                version: String, scale: Int) {
        self.inherited = inherited
        self.overrides = overrides
        self.resources = resources
        self.version = version
        self.scale = scale
    }

    func configuration(_ settings: HostSettings.Resolved, scheme: ColorScheme) throws
        -> (pane: PaneConfiguration, sessionTTY: String?) {
        let account = getpwuid(getuid())?.pointee
        let home = account.map { String(cString: $0.pw_dir) }
        let terminal = startedInTerminal
        let shell = command ?? (terminal ? inherited["SHELL"] : nil) ?? account.map { String(cString: $0.pw_shell) }
        let folder = workingDirectory.flatMap(Self.usableFolder)
            ?? (terminal ? FileManager.default.currentDirectoryPath : home)
        let text = try LaunchSpec.shellText(shell)
        let (command, integration) = try command(text, in: folder)
        // A Debug library outside the app has no resources; its panes run without them.
        let files = resources.flatMap { try? ShellResources.inventory(in: $0) }
        var pane = try PaneConfiguration(
            launch: command, scrollback: settings.scrollback, identity: .yen(version: version),
            optionAsAlt: settings.optionAsAlt, colorScheme: scheme, theme: settings.theme,
            cursorBlink: settings.cursorBlink
        ).preparingShellChild(resources: files, integration: integration, terminalProgramVersion: version,
                              surfaceID: .random(in: 1 ... .max), home: home, overrides: overrides)
        if pane.launch.commandForm == .direct { pane.launch.setShellText(text) }
        let session = try pane.launch.preparingLocalSession(
            resources: files, loginName: account.map { String(cString: $0.pw_name) },
            hushLogin: home.map { access($0 + "/.hushlogin", F_OK) == 0 } ?? false)
        pane.launch = session.launch
        return (pane, session.ttyFile)
    }

    /// Bash and Nushell take their integration as arguments, so only they need the command in parts.
    private func command(_ text: String, in folder: String?) throws -> (LaunchSpec, ShellIntegration) {
        let words = Self.words(text)
        var parts = LaunchSpec(executable: words.first ?? "", arguments: Array(words.dropFirst()),
                               environment: childEnvironment, workingDirectory: folder)
        let shell = parts.detectedShell
        guard shell == .bash || shell == .nushell, let program = program(parts.executable) else {
            parts.setShellText(text)
            return (parts, shell == .bash || shell == .nushell ? .none : shell)
        }
        parts.executable = program
        return (parts, shell)
    }

    private func program(_ name: String) -> String? {
        guard !name.contains("/") else { return name }
        return (inherited["PATH"] ?? "").split(separator: ":").map { $0 + "/" + name }
            .first { access($0, X_OK) == 0 }
    }

    /// Blanks separate words outside double quotes, as in the engine's reading of a shell command
    /// (src/config/command.zig argIterator).
    private static func words(_ text: String) -> [String] {
        var words: [String] = [], word: String?, quoted = false
        for character in text {
            if character == "\"" {
                if word?.last == "\\" {
                    word?.removeLast()
                    word?.append(character)
                } else {
                    quoted.toggle()
                    word = word ?? ""
                }
            } else if !quoted, character.isWhitespace {
                if let done = word { words.append(done) }
                word = nil
            } else {
                word = (word ?? "") + String(character)
            }
        }
        return words + [word].compactMap(\.self)
    }

    /// The engine's desktop test (src/os/desktop.zig launchedFromDesktop).
    private var startedFromDesktop: Bool { inherited["YEN_MAC_LAUNCH_SOURCE"] == "app" || getppid() == 1 }

    /// Another terminal's shell and folder count only here (src/config/Config.zig probableCliEnvironment).
    private var startedInTerminal: Bool {
        !startedFromDesktop && (inherited["TERM_PROGRAM"]?.isEmpty == false || CommandLine.argc > 1)
    }

    /// The app's own environment without what Xcode and the app added for the app itself
    /// (src/apprt/embedded.zig defaultTermioEnv).
    private var childEnvironment: [String: String] {
        var result = inherited
        if result.removeValue(forKey: "__XCODE_BUILT_PRODUCTS_DIR_PATHS") != nil {
            for name in ["__XPC_DYLD_LIBRARY_PATH", "DYLD_FRAMEWORK_PATH", "DYLD_INSERT_LIBRARIES",
                         "DYLD_LIBRARY_PATH", "LD_LIBRARY_PATH", "SECURITYSESSIONID", "XPC_SERVICE_NAME"] {
                result.removeValue(forKey: name)
            }
        }
        if startedFromDesktop { result.removeValue(forKey: "LANGUAGE") }
        result.removeValue(forKey: "YEN_MAC_LAUNCH_SOURCE")
        return result
    }

    private static func usableFolder(_ path: String) -> String? {
        guard path.hasPrefix("/"), let folder = opendir(path) else { return nil }
        closedir(folder)
        return path
    }
}
