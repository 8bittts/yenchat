/// The engine's own words, so an error reads the same after the change of engines.
/// The engine gives a path error no place. The reader names the line that set the path.
extension ConfigurationTraversal.Diagnostic: CustomStringConvertible {
    /// False for what the engine only writes to its log: a root file that does not open, and a read that stops.
    var isError: Bool {
        switch issue {
        case .open(let path, _): path != origin.source
        case .readFailure: false
        default: true
        }
    }

    var description: String { "\(origin.source):\(origin.line):\(message)" }

    var message: String {
        switch issue {
        case .cycle(let path): " config-file \(path): cycle detected"
        case .resolve(let path, let failure): " error resolving file path \(path)\(failure.suffix)"
        case .open(let path, .notFile): " config-file \(path): not reading because it is not a file"
        case .open(let path, let failure): " error opening config-file \(path)\(failure.suffix)"
        case .readFailure: " the file stopped before its end"
        case .valueRequired: "config-file: value required"
        case .unsupportedPathBytes: "config-file: the path contains a zero byte"
        case .invalidURL: " the path is not absolute"
        case .homeUnavailable, .homePathTooLong: " error expanding home directory for path"
        case .invalidArgument(let argument): "\(String(decoding: argument, as: UTF8.self)): invalid field"
        case .missingCommand: " missing command after -e"
        case .tooLarge: " the configuration is too large, and the rest of it is not read"
        }
    }
}

extension ConfigurationTheme.Diagnostic: CustomStringConvertible {
    var isError: Bool { issue != .readFailure && issue != .lineTooLong }

    var description: String { "\(origin.source):\(origin.line):\(message)" }

    var message: String {
        let subject = String(decoding: subject, as: UTF8.self)
        switch issue {
        case .valueRequired: return "theme: value required"
        case .invalidValue: return "theme: invalid value \"\(subject)\""
        case .named(let name): return "theme: unknown error error.\(name)"
        case .invalidPath:
            return " theme \"\(subject)\" cannot include path separators unless it is an absolute path"
        case .readFailure: return " the theme stopped before its end"
        case .lineTooLong: return " the line is too long"
        case .tooLarge: return " the theme is too large, and the rest of it is not read"
        case .open(let bytes, let failure):
            let path = String(decoding: bytes, as: UTF8.self)
            let isPath = subject.hasPrefix("/") || subject.hasPrefix("~/")
            if failure == .notFile { return " not reading theme from \"\(isPath ? path : subject)\": it is not a file" }
            if isPath { return " failed to load theme from the path \"\(path)\"\(failure == .missing ? "" : failure.suffix)" }
            if failure == .missing { return " theme \"\(subject)\" not found, tried path \"\(path)\"" }
            return " failed to load theme \"\(subject)\" from the file \"\(path)\"\(failure.suffix)"
        }
    }
}

private extension ConfigurationTraversal.Failure {
    var suffix: String {
        switch self {
        case .missing, .missingDirectory: ": error.FileNotFound"
        case .denied, .inaccessibleDirectory: ": error.AccessDenied"
        case .notFile, .other: ""
        }
    }
}
