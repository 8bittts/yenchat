import Foundation

/// What an action reads and writes, so a test can run one without its own process.
public struct CLISystem {
    enum Replacement { case status(Int32), failed(errno: Int32) }

    /// The arguments after the program's name.
    var arguments: [String]
    var environment: [String: String]
    var version: String
    var host: ConfigurationValues.Host
    /// The folder for relative paths.
    var directory = FileManager.default.currentDirectoryPath
    /// The user's Application Support folder.
    var support: String
    /// The app that runs the action. A Debug or verify copy has another name, and a folder of its own in `support`.
    var bundle: String?
    /// The folder with the themes and the shell integration.
    var resources: String?
    /// The folder with the fonts of `FallbackFonts`.
    var fonts = Bundle.main.resourceURL?.appending(path: "fonts")
    var input = STDIN_FILENO
    var output = STDOUT_FILENO
    var error = STDERR_FILENO
    private var outputFailed: (() -> Void)?
    /// Runs a program in place of this one.
    var replaceProcess: ([String]) -> Replacement

    @MainActor public init(arguments: [String], version: String, channel: ConfigurationValues.ReleaseChannel) {
        let environment = ProcessInfo.processInfo.environment
        let bundled = Bundle.main.resourceURL?.appending(path: "yen").path
        let support = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask).first
        self.init(
            arguments: arguments, environment: environment, version: version,
            host: .current(environment: environment, channel: channel), support: support?.path ?? "",
            resources: environment["YEN_RESOURCES_DIR"].flatMap { $0.isEmpty ? nil : $0 } ?? bundled
        )
        bundle = Bundle.main.bundleIdentifier
    }

    init(
        arguments: [String], environment: [String: String], version: String,
        host: ConfigurationValues.Host, support: String, resources: String?
    ) {
        self.arguments = arguments
        self.environment = environment
        self.version = version
        self.host = host
        self.support = support
        self.resources = resources
        replaceProcess = { Self.replaceProcess($0, environment) }
    }

    func checkingOutput(_ action: (CLISystem) -> Int32) -> Int32 {
        var invocation = self
        var failed = false
        invocation.outputFailed = { failed = true }
        let status = action(invocation)
        return status == 0 && failed ? 1 : status
    }

    func output(_ text: String) { write(Array(text.utf8)) }
    func errorOutput(_ text: String) { Self.write(Array(text.utf8), to: error) }
    func write(_ bytes: [UInt8]) {
        if !Self.write(bytes, to: output) { outputFailed?() }
    }

    func isTerminal(_ descriptor: Int32) -> Bool { isatty(descriptor) == 1 }

    /// The first of these variables that has a value.
    func variable(_ names: String...) -> String? {
        names.lazy.compactMap { environment[$0] }.first { !$0.isEmpty }
    }

    func isSet(_ name: String) -> Bool {
        let value = environment[name] ?? ""
        return value == "1" || ["true", "yes"].contains(value.lowercased())
    }

    @discardableResult static func write(_ bytes: [UInt8], to descriptor: Int32) -> Bool {
        var rest = bytes[...]
        while !rest.isEmpty {
            let count = rest.withUnsafeBytes { Darwin.write(descriptor, $0.baseAddress, $0.count) }
            if count < 0 && errno == EINTR { continue }
            guard count > 0 else { return false }
            rest = rest.dropFirst(count)
        }
        return true
    }

    private static func replaceProcess(_ command: [String], _ environment: [String: String]) -> Replacement {
        var arguments = command.map { strdup($0) } + [nil]
        var variables = environment.map { strdup("\($0.key)=\($0.value)") } + [nil]
        execve(command[0], &arguments, &variables)
        let code = errno
        (arguments + variables).forEach { free($0) }
        return .failed(errno: code)
    }
}
