extension ConfigurationTraversal {
    /// The folder of a file from its label, or nil for a label that is not a path.
    static func folder(of label: String) -> [UInt8]? {
        var path = Array(label.utf8)
        if label.hasPrefix("bytes:") {
            let digits = Array(label.dropFirst(6))
            path = stride(from: 0, to: digits.count, by: 2).compactMap {
                UInt8(String(digits[$0...($0 + 1)]), radix: 16)
            }
        }
        guard path.first == UInt8(ascii: "/"), let slash = path.lastIndex(of: UInt8(ascii: "/")) else { return nil }
        return Array(path[..<max(slash, 1)])
    }
}

extension ConfigurationValues {
    public struct Path: Equatable, Sendable {
        /// Absolute after the file that names it ends. Empty when the path does not resolve.
        public private(set) var bytes: [UInt8]
        public let optional: Bool

        /// Nil for an empty name, which leaves the setting as it is.
        init?(_ token: [UInt8]) {
            optional = token.first == UInt8(ascii: "?")
            var name = token[...].dropFirst(optional ? 1 : 0)
            if name.count >= 2, name.first == UInt8(ascii: "\""), name.last == UInt8(ascii: "\"") {
                name = name.dropFirst().dropLast()
            }
            guard !name.isEmpty else { return nil }
            bytes = Array(name)
        }

        mutating func resolve(from base: PathBase) -> ConfigurationIssue? {
            guard let first = bytes.first, first != UInt8(ascii: "/") else { return nil }
            switch base.resolve(bytes) {
            case .success(let path): bytes = path
            case .failure(let issue):
                self = Self(failed: ())
                return issue
            }
            return nil
        }

        private init(failed: Void) {
            bytes = []
            optional = false
        }
    }

    public struct Paths: Equatable, Sendable, ConfigurationList {
        public private(set) var items: [Path] = []

        mutating func update(_ token: [UInt8]) {
            if let path = Path(token) { items.append(path) }
        }

        mutating func resolve(from base: PathBase) -> [ConfigurationIssue] {
            items.indices.compactMap { items[$0].resolve(from: base) }
        }
    }

    static func set(_ value: inout Path?, _ token: [UInt8]?, _ unset: Path?) throws(ConfigurationIssue) {
        let token = try required(token)
        if token.isEmpty { value = unset } else if let path = Path(token) { value = path }
    }

    /// The folder of the file that just ended.
    struct PathBase {
        let folder: [UInt8]
        let home: [UInt8]
        let open: ConfigurationTraversal.ByteResolver

        fileprivate func resolve(_ path: [UInt8]) -> Result<[UInt8], ConfigurationIssue> {
            if path.starts(with: "~/".utf8) {
                guard home.count + path.count - 1 <= ConfigurationTraversal.homeExpansionCapacity else {
                    return .failure(.path(path, "BufferTooSmall"))
                }
                return .success(home + path.dropFirst())
            }
            switch open(folder, path) {
            case .success(let found): return .success(found)
            case .failure(.missing): return .success(Self.lexical(folder + Array("/".utf8) + path))
            case .failure(.denied): return .failure(.path(path, "AccessDenied"))
            case .failure: return .failure(.path(path, nil))
            }
        }

        private static func lexical(_ path: [UInt8]) -> [UInt8] {
            var parts: [ArraySlice<UInt8>] = []
            for part in path.split(separator: UInt8(ascii: "/")) where !part.elementsEqual(".".utf8) {
                if part.elementsEqual("..".utf8) { _ = parts.popLast() } else { parts.append(part) }
            }
            return Array("/".utf8) + parts.joined(separator: "/".utf8)
        }
    }

    /// The engine resolves every relative path when a file ends. A path from a theme waits for the first file.
    mutating func resolvePaths(from base: PathBase) -> [(Key, ConfigurationIssue)] {
        // The include queue already reports the paths of config-file.
        _ = configFile.resolve(from: base)
        var issues: [(Key, ConfigurationIssue)] = []
        if let issue = backgroundImage?.resolve(from: base) { issues.append((.backgroundImage, issue)) }
        issues += customShader.resolve(from: base).map { (.customShader, $0) }
        if let issue = bellAudioPath?.resolve(from: base) { issues.append((.bellAudioPath, issue)) }
        issues += gtkCustomCss.resolve(from: base).map { (.gtkCustomCss, $0) }
        return issues
    }
}
