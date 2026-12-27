import Foundation

/// What an action reads and writes, so a test can run one without its own process.
public struct CLISystem {
    /// The arguments after the program's name.
    public var arguments: [String]
    public var environment: [String: String]
    public var version: String
    public var channel: String
    public var output: (String) -> Void
    public var errorOutput: (String) -> Void

    public init(
        arguments: [String], environment: [String: String] = ProcessInfo.processInfo.environment,
        version: String, channel: String,
        output: ((String) -> Void)? = nil, errorOutput: ((String) -> Void)? = nil
    ) {
        self.arguments = arguments
        self.environment = environment
        self.version = version
        self.channel = channel
        self.output = output ?? { Self.write($0, to: STDOUT_FILENO) }
        self.errorOutput = errorOutput ?? { Self.write($0, to: STDERR_FILENO) }
    }

    private static func write(_ text: String, to descriptor: Int32) {
        var bytes = Array(text.utf8)[...]
        while !bytes.isEmpty {
            let count = bytes.withUnsafeBytes { Darwin.write(descriptor, $0.baseAddress, $0.count) }
            if count < 0 && errno == EINTR { continue }
            guard count > 0 else { return }
            bytes = bytes.dropFirst(count)
        }
    }

    func isSet(_ name: String) -> Bool {
        let value = environment[name] ?? ""
        return value == "1" || ["true", "yes"].contains(value.lowercased())
    }
}
