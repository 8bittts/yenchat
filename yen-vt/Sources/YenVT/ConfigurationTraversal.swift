import Foundation

struct ConfigurationTraversal {
    enum Failure: Error, Equatable { case missing, missingDirectory, inaccessibleDirectory, denied, notFile, other }
    typealias Reader = () throws -> [UInt8]?
    /// Receives the declaring directory and the unnormalized relative path. Return an absolute path.
    typealias Resolver = (_ directory: String, _ relative: String) -> Result<String, Failure>

    typealias ByteResolver = (_ directory: [UInt8], _ relative: [UInt8]) -> Result<[UInt8], Failure>

    struct Diagnostic: Equatable {
        enum Issue: Equatable {
            case cycle(String), resolve(String, Failure), open(String, Failure), readFailure, valueRequired
            case unsupportedPathBytes, invalidURL, homeUnavailable, homePathTooLong
        }
        let origin: ConfigurationFile.Origin
        let issue: Issue
    }
    // Zig expands ~/ into a macOS std.Io.Dir.max_path_bytes buffer before opening.
    static let homeExpansionCapacity = 1024
    private(set) var theme = ConfigurationTheme()
    let file: ConfigurationFile
    let diagnostics: [Diagnostic]
    /// For each diagnostic, the number of files that ended before it.
    private(set) var diagnosticPlaces: [Int] = []

    private struct Include {
        var path: [UInt8]
        let optional: Bool
        let origin: ConfigurationFile.Origin
    }

    init(
        root: URL, home: URL? = nil,
        resolveRelative: Resolver,
        open: (URL) -> Result<Reader, Failure>
    ) {
        guard let path = Self.absolutePath(root) else {
            file = ConfigurationFile()
            diagnostics = [.init(origin: .init(source: root.absoluteString, line: 1), issue: .invalidURL)]
            return
        }
        self = Self(paths: [Array(path.utf8)], home: home.flatMap(Self.absolutePath).map { Array($0.utf8) },
                    allowOpaque: false, resolve: { base, name in
            guard let directory = String(validating: base, as: UTF8.self),
                  let relative = String(validating: name, as: UTF8.self) else { return .failure(.other) }
            return resolveRelative(directory, relative).map { Array($0.utf8) }
        }) { bytes in
            guard let path = String(validating: bytes, as: UTF8.self) else { return nil }
            // URL(filePath:) can decompose Unicode on macOS. Zig compares exact path bytes.
            var label = URLComponents()
            label.scheme = "file"
            label.host = ""
            label.path = path
            guard let url = label.url, url.path(percentEncoded: false).utf8.elementsEqual(bytes) else {
                return nil
            }
            return open(url)
        }
    }

    init(
        rootBytes: [UInt8], homeBytes: [UInt8]? = nil,
        resolveRelative: ByteResolver,
        open: ([UInt8]) -> Result<Reader, Failure>
    ) {
        self.init(paths: [rootBytes], home: homeBytes, allowOpaque: true, resolve: resolveRelative,
                  open: { open($0) })
    }

    // Valid absolute labels start with a slash. Opaque labels cannot collide with them.
    static func label(_ path: [UInt8]) -> String {
        String(validating: path, as: UTF8.self) ?? "bytes:" + path.map { String(format: "%02X", $0) }.joined()
    }

    static func absolute(_ path: [UInt8]) -> Bool {
        path.first == UInt8(ascii: "/") && !path.contains(0)
    }

    init(
        paths: [[UInt8]], optional: Bool = false, home: [UInt8]?, allowOpaque: Bool,
        resolve: ByteResolver, open: ([UInt8]) -> Result<Reader, Failure>?
    ) {
        var result = ConfigurationFile()
        var selected = ConfigurationTheme()
        var places: [Int] = []
        var queue = Queue(home: home.flatMap { Self.absolute($0) ? $0 : nil }, allowOpaque: allowOpaque)
        func place() {
            places += Array(repeating: result.loadedFiles.count, count: queue.diagnostics.count - places.count)
        }
        func load(_ item: Include) {
            defer { place() }
            let label = Self.label(item.path)
            guard let opened = open(item.path) else {
                queue.diagnostics.append(.init(origin: item.origin, issue: .unsupportedPathBytes))
                return
            }
            switch opened {
            case .failure(let failure):
                if item.optional && failure == .missing { return }
                queue.diagnostics.append(.init(origin: item.origin, issue: .open(label, failure)))
            case .success(let read):
                let status = result.append(source: label, read: read) { token in
                    queue.observe(token)
                    selected.observe(token)
                }
                queue.expand(from: item.path, using: resolve)
                if case .readFailure(let origin) = status {
                    queue.diagnostics.append(.init(origin: origin, issue: .readFailure))
                }
            }
        }

        // All roots can reset the same include list before recursive loading begins.
        for path in paths {
            let origin = ConfigurationFile.Origin(source: Self.label(path), line: 1)
            guard Self.absolute(path) else {
                queue.diagnostics.append(.init(origin: origin, issue: .invalidURL))
                place()
                continue
            }
            load(.init(path: path, optional: optional, origin: origin))
        }
        queue.phase = .recursive
        var seen: Set<[UInt8]> = []
        var index = 0
        while queue.phase == .recursive && index < queue.items.count {
            let item = queue.items[index]
            // A child reset replaces the list without rewinding the pinned loader's index.
            index += 1
            guard !item.path.isEmpty else { continue }
            if seen.insert(item.path).inserted {
                load(item)
            } else {
                queue.diagnostics.append(.init(origin: item.origin, issue: .cycle(Self.label(item.path))))
                place()
            }
        }
        theme = selected
        file = result
        diagnostics = queue.diagnostics
        diagnosticPlaces = places
    }

    private static func absolutePath(_ url: URL) -> String? {
        guard url.baseURL == nil, url.isFileURL, (url.host() ?? "").isEmpty,
              url.query == nil, url.fragment == nil,
              let path = url.path(percentEncoded: true).removingPercentEncoding,
              path.utf8.first == UInt8(ascii: "/"), !path.utf8.contains(0) else { return nil }
        return path
    }

    private struct Queue {
        let home: [UInt8]?
        let allowOpaque: Bool
        var items: [Include] = []
        var expanded = 0
        enum Phase { case root, recursive, stopped }
        var phase = Phase.root
        var diagnostics: [Diagnostic] = []

        mutating func observe(_ token: ConfigurationScanner.Token) {
            switch token {
            case .malformed(let origin, let key, let value?) where key.elementsEqual("config-file".utf8):
                guard allowOpaque else {
                    rejectPath(origin)
                    return
                }
                enqueue(value, origin: origin)
            case .entry(let entry) where entry.key == "config-file":
                guard let value = entry.value else {
                    diagnostics.append(.init(origin: entry.origin, issue: .valueRequired))
                    return
                }
                if value.isEmpty {
                    items.removeAll()
                    expanded = 0
                } else {
                    enqueue(Array(value.utf8), origin: entry.origin)
                }
            default: break
            }
        }

        mutating func enqueue(_ value: [UInt8], origin: ConfigurationFile.Origin) {
            var bytes = value[...]
            let optional = bytes.first == UInt8(ascii: "?")
            if optional { bytes = bytes.dropFirst() }
            if bytes.count >= 2, bytes.first == UInt8(ascii: "\""), bytes.last == UInt8(ascii: "\"") {
                bytes = bytes.dropFirst().dropLast()
            }
            guard !bytes.isEmpty else { return }
            guard !bytes.contains(0) else {
                rejectPath(origin)
                return
            }
            items.append(.init(path: Array(bytes), optional: optional, origin: origin))
        }

        private mutating func rejectPath(_ origin: ConfigurationFile.Origin) {
            diagnostics.append(.init(origin: origin, issue: .unsupportedPathBytes))
            // A rejected nonempty name still occupies its slot after a child resets the list.
            items.append(.init(path: [], optional: false, origin: origin))
        }

        // Path expansion follows parsing so a later reset can discard earlier includes.
        mutating func expand(from source: [UInt8], using resolve: ByteResolver) {
            guard expanded < items.count else { return }
            let components = source.split(separator: UInt8(ascii: "/"))
            let end = components.dropLast().last?.endIndex ?? 1
            let directory = Array(source.prefix(end))
            while phase != .stopped && expanded < items.count {
                let item = items[expanded]
                let resolved = target(for: item, directory: directory, using: resolve)
                items[expanded].path = resolved
                expanded += 1
            }
        }

        mutating func target(for item: Include, directory: [UInt8], using resolve: ByteResolver) -> [UInt8] {
            let path = item.path
            guard !path.isEmpty else { return [] }
            if path.first == UInt8(ascii: "/") { return path }
            if path.starts(with: "~/".utf8) {
                guard let home else {
                    diagnostics.append(.init(origin: item.origin, issue: .homeUnavailable))
                    return []
                }
                let suffix = path.dropFirst()
                guard suffix.count <= ConfigurationTraversal.homeExpansionCapacity - home.count else {
                    diagnostics.append(.init(origin: item.origin, issue: .homePathTooLong))
                    return []
                }
                return home + Array(suffix)
            }
            switch resolve(directory, path) {
            case .success(let absolute):
                guard ConfigurationTraversal.absolute(absolute) else {
                    diagnostics.append(.init(origin: item.origin, issue: .invalidURL))
                    return []
                }
                return absolute
            case .failure(.missing):
                return relative(path, from: directory)
            case .failure(let error):
                diagnostics.append(.init(origin: item.origin, issue: .resolve(ConfigurationTraversal.label(path), error)))
                // Only recursive loading propagates a failed directory open to queued siblings.
                if phase == .recursive && (error == .missingDirectory || error == .inaccessibleDirectory) {
                    phase = .stopped
                }
                return []
            }
        }

        func relative(_ path: [UInt8], from directory: [UInt8]) -> [UInt8] {
            let slash = UInt8(ascii: "/")
            let combined = directory + [slash] + path
            var parts: [ArraySlice<UInt8>] = []
            for part in combined.split(separator: slash) {
                if part.elementsEqual("..".utf8) {
                    _ = parts.popLast()
                } else if !part.elementsEqual(".".utf8) {
                    parts.append(part)
                }
            }
            return [slash] + Array(parts.joined(separator: [slash]))
        }
    }
}
