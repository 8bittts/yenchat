import Foundation

/// What an action reads and writes, so a test can run one without its own process.
public struct CLISystem {
    /// The arguments after the program's name.
    public var arguments: [String]
    public var environment: [String: String]
    public var version: String
    public var channel: ConfigurationValues.ReleaseChannel
    var writeOutput: ([UInt8]) -> Void = { Self.write($0, to: STDOUT_FILENO) }
    var writeError: ([UInt8]) -> Void = { Self.write($0, to: STDERR_FILENO) }

    public init(
        arguments: [String], environment: [String: String] = ProcessInfo.processInfo.environment,
        version: String, channel: ConfigurationValues.ReleaseChannel
    ) {
        self.arguments = arguments
        self.environment = environment
        self.version = version
        self.channel = channel
    }

    func output(_ text: String) { writeOutput(Array(text.utf8)) }
    func errorOutput(_ text: String) { writeError(Array(text.utf8)) }

    private static func write(_ bytes: [UInt8], to descriptor: Int32) {
        var rest = bytes[...]
        while !rest.isEmpty {
            let count = rest.withUnsafeBytes { Darwin.write(descriptor, $0.baseAddress, $0.count) }
            if count < 0 && errno == EINTR { continue }
            guard count > 0 else { return }
            rest = rest.dropFirst(count)
        }
    }

    func isSet(_ name: String) -> Bool {
        let value = environment[name] ?? ""
        return value == "1" || ["true", "yes"].contains(value.lowercased())
    }
}
