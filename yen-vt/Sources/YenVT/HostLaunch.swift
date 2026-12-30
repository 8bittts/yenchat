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

    @MainActor static var accountHome: String? { getpwuid(getuid()).map { String(cString: $0.pointee.pw_dir) } }

    /// Everything but the folder, which `folder` finds on the start queue.
    @MainActor func configuration(_ settings: HostSettings.Resolved, scheme: ColorScheme,
                                  isFirst: Bool = false, reattachOnly: Bool = false) throws -> PaneConfiguration {
        let account = getpwuid(getuid())?.pointee
        let home = account.map { String(cString: $0.pw_dir) }
        let terminal = startedInTerminal
        let shell = (terminal ? inherited["SHELL"] : nil) ?? account.map { String(cString: $0.pw_shell) }
        let bundle = resources.flatMap(Self.realPath).flatMap { try? ShellResources.inventory(in: $0) }
        let spec = LaunchSpec(executable: "", arguments: [], environment: childEnvironment, workingDirectory: nil)
        var identity = Identity.yen(version: version)
        identity.terminfoName = settings.values.term.string
        var pane = PaneConfiguration(launch: spec, scrollback: settings.scrollback,
                                     identity: identity, optionAsAlt: settings.optionAsAlt,
                                     colorScheme: scheme, enquiryResponse: settings.values.enquiryResponse.string,
                                     kittyTempDirectory: temporaryFolder, theme: settings.theme,
                                     cursorBlink: settings.cursorBlink)
            .withTerminalEnvironment(resourcesDirectory: bundle?.directory, terminalProgramVersion: version)
        pane.vsync = settings.values.windowVsync
        pane.cursorStyle = settings.values.cursorStyle
        pane.imageStorageLimit = UInt64(settings.values.imageStorageLimit)
        pane.graphemeClustering = settings.values.graphemeWidthMethod == .unicode
        pane.program = ProgramSettings(settings.values)
        (pane.launch, pane.sessionRecord) = try LaunchSpec.hosted(
            command: reattachOnly ? .direct(executable: "/usr/bin/false", arguments: [])
                : configuredCommand(settings.values, isFirst: isFirst) ?? .shell(shell),
            resources: bundle,
            integration: settings.values.shellIntegration, features: settings.values.shellFeatures,
            account: account.map { (String(cString: $0.pw_name), String(cString: $0.pw_dir)) },
            hushLogin: home.map { access($0 + "/.hushlogin", F_OK) == 0 } ?? false,
            environment: pane.launch.environment, overrides: configuredOverrides(settings.values),
            workingDirectory: nil)
        return pane
    }

    /// The bundle check refuses links, and the engine also reads its bundle at the real path.
    private static func realPath(_ path: String) -> String? {
        guard let real = realpath(path, nil) else { return nil }
        defer { free(real) }
        return String(cString: real)
    }

    /// The first pane's own command wins even over one the app asks for (src/Surface.zig init).
    func configuredCommand(_ values: ConfigurationValues, isFirst: Bool) -> LaunchSpec.LocalCommand? {
        if isFirst, let initial = values.initialCommand { return .init(initial) }
        return command.map { .shell($0) } ?? values.command.map(LaunchSpec.LocalCommand.init)
    }

    /// Where the pane starts. A folder on a dead network volume can hold this call for ever.
    func folder(_ values: ConfigurationValues, home: String?) -> String? {
        workingDirectory.flatMap(Self.usableFolder) ?? configuredFolder(
            values, unset: startedInTerminal ? FileManager.default.currentDirectoryPath : home)
    }

    /// A folder that is gone must not stop a new pane (src/termio/Exec.zig start).
    private func configuredFolder(_ values: ConfigurationValues, unset: String?) -> String? {
        switch values.workingDirectory {
        case .path(let path): access(path.string, F_OK) == 0 ? path.string : nil
        case .inherit: nil
        case .home, nil: unset
        }
    }

    /// The app's variables for this pane win over those of the files.
    func configuredOverrides(_ values: ConfigurationValues) throws -> [String: String] {
        // The configuration compares bytes, but Swift considers canonically equivalent names equal.
        var result = [String: String]()
        for item in values.env.items {
            guard result.updateValue(item.value.string, forKey: item.name.string) == nil else {
                throw VTError.host("Two configured `env` names resolve to the same variable")
            }
        }
        result.merge(overrides) { _, app in app }
        return result
    }

    /// Whether `input` has anything to read, which can be slow or fail.
    func readsFiles(_ values: ConfigurationValues) -> Bool {
        initialInput == nil && values.input.items.contains { if case .path = $0 { true } else { false } }
    }

    /// What the pane types first. A file that cannot be read stops the start (src/termio/Termio.zig threadEnter).
    func input(_ values: ConfigurationValues, isCancelled: () -> Bool = { false }) throws -> [UInt8] {
        if let initialInput { return Array(initialInput.utf8) }
        return try values.input.items.flatMap { source -> [UInt8] in
            guard case .path = source else { return source.decoded }
            guard let bytes = try? ConfigurationInput.contents(source.decoded, limit: 10 << 20, isCancelled: isCancelled) else {
                guard !isCancelled() else { throw CancellationError() }
                throw VTError.host("A configured `input` path must be a readable regular file of at most 10 MiB")
            }
            return bytes
        }
    }

    private var temporaryFolder: String {
        guard var folder = inherited["TMPDIR"] ?? inherited["TMP"] else { return "/tmp" }
        while folder.hasSuffix("/") { folder.removeLast() }
        return folder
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
        guard path.hasPrefix("/"), !path.utf8.contains(0), let folder = opendir(path) else { return nil }
        closedir(folder)
        return path
    }
}

extension LaunchSpec.LocalCommand {
    init(_ command: ConfigurationValues.Command) {
        switch command {
        case .shell(let line): self = .shell(line.string)
        case .direct(let words): self = .direct(executable: words[0].string, arguments: words.dropFirst().map(\.string))
        }
    }
}
