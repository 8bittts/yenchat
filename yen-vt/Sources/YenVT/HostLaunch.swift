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

    @MainActor func configuration(_ settings: HostSettings.Resolved, scheme: ColorScheme) throws -> PaneConfiguration {
        let account = getpwuid(getuid())?.pointee
        let home = account.map { String(cString: $0.pw_dir) }
        let terminal = startedInTerminal
        let shell = command ?? (terminal ? inherited["SHELL"] : nil) ?? account.map { String(cString: $0.pw_shell) }
        let folder = workingDirectory.flatMap(Self.usableFolder)
            ?? (terminal ? FileManager.default.currentDirectoryPath : home)
        let bundle = resources.flatMap(Self.realPath).flatMap { try? ShellResources.inventory(in: $0) }
        let spec = LaunchSpec(executable: "", arguments: [], environment: childEnvironment, workingDirectory: folder)
        var pane = PaneConfiguration(launch: spec, scrollback: settings.scrollback,
                                     identity: .yen(version: version), optionAsAlt: settings.optionAsAlt,
                                     colorScheme: scheme, kittyTempDirectory: temporaryFolder, theme: settings.theme,
                                     cursorBlink: settings.cursorBlink)
            .withTerminalEnvironment(resourcesDirectory: bundle?.directory, terminalProgramVersion: version)
        pane.cursorStyle = settings.values.cursorStyle
        pane.imageStorageLimit = UInt64(settings.values.imageStorageLimit)
        (pane.launch, pane.sessionRecord) = try LaunchSpec.hosted(
            line: shell, resources: bundle, integration: settings.values.shellIntegration,
            features: settings.values.shellFeatures,
            account: account.map { (String(cString: $0.pw_name), String(cString: $0.pw_dir)) },
            hushLogin: home.map { access($0 + "/.hushlogin", F_OK) == 0 } ?? false,
            environment: pane.launch.environment, overrides: overrides, workingDirectory: folder)
        return pane
    }

    /// The bundle check refuses links, and the engine also reads its bundle at the real path.
    private static func realPath(_ path: String) -> String? {
        guard let real = realpath(path, nil) else { return nil }
        defer { free(real) }
        return String(cString: real)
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
        guard path.hasPrefix("/"), let folder = opendir(path) else { return nil }
        closedir(folder)
        return path
    }
}
