import Foundation

struct ConfigurationTraversal {
    enum Failure: Error, Equatable { case missing, missingDirectory, inaccessibleDirectory, denied, notFile, other }
    typealias Reader = () throws -> [UInt8]?
    /// Receives the declaring directory and the unnormalized relative path. Return an absolute path.
    typealias ByteResolver = (_ directory: [UInt8], _ relative: [UInt8]) -> Result<[UInt8], Failure>

    struct Diagnostic: Equatable {
        enum Issue: Equatable {
            case cycle(String), resolve(String, Failure), open(String, Failure), readFailure, valueRequired
            case unsupportedPathBytes, invalidURL, homeUnavailable, homePathTooLong
            case invalidArgument([UInt8]), missingCommand, tooLarge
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
    var errors: [Diagnostic] { diagnostics.filter(\.isError) }

    /// The engine has no limit. Links can give one folder endless names, and a file can grow while it is read.
    final class Budget {
        private var left = 4 << 20
        var isSpent: Bool { left <= 0 }

        /// Each file costs a page more than its bytes, so many small files end too.
        func limiting(_ read: @escaping Reader) -> Reader {
            left -= 4096
            return { [self] in
                guard !isSpent else { throw Failure.other }
                let chunk = try read()
                left -= chunk?.count ?? 0
                return chunk
            }
        }
    }

    private struct Include {
        var path: [UInt8]
        let optional: Bool
        let origin: ConfigurationFile.Origin
    }

    init(
        rootBytes: [UInt8], homeBytes: [UInt8]? = nil,
        resolveRelative: ByteResolver,
        open: ([UInt8]) -> Result<Reader, Failure>
    ) {
        self.init(paths: [rootBytes], home: homeBytes, resolve: resolveRelative, open: open)
    }

    // Valid absolute labels start with a slash. Opaque labels cannot collide with them.
    static func label(_ path: [UInt8]) -> String {
        String(validating: path, as: UTF8.self) ?? "bytes:" + path.map { String(format: "%02X", $0) }.joined()
    }

    static func absolute(_ path: [UInt8]) -> Bool {
        path.first == UInt8(ascii: "/") && !path.contains(0)
    }

    init(
        paths: [[UInt8]], optional: Bool = false, home: [UInt8]?,
        arguments: (list: ConfigurationArguments, folder: [UInt8])? = nil,
        resolve: ByteResolver, open: ([UInt8]) -> Result<Reader, Failure>
    ) {
        var result = ConfigurationFile()
        var selected = ConfigurationTheme()
        var places: [Int] = []
        var queue = Queue(home: home.flatMap { Self.absolute($0) ? $0 : nil })
        func place() {
            places += Array(repeating: result.loadedFiles.count, count: queue.diagnostics.count - places.count)
        }
        func observe(_ token: ConfigurationScanner.Token) {
            queue.observe(token)
            selected.observe(token)
        }
        let budget = Budget()
        func load(_ item: Include) {
            defer { place() }
            guard !budget.isSpent else { return }
            let label = Self.label(item.path)
            switch open(item.path) {
            case .failure(let failure):
                if item.optional && failure == .missing { return }
                queue.diagnostics.append(.init(origin: item.origin, issue: .open(label, failure)))
            case .success(let read):
                let folder = Self.folder(of: item.path)
                let status = result.append(source: label, folder: folder, read: budget.limiting(read), observe: observe)
                queue.expand(in: folder, using: resolve)
                if case .readFailure(let origin) = status {
                    queue.diagnostics.append(.init(origin: origin, issue: budget.isSpent ? .tooLarge : .readFailure))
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
        if let (list, folder) = arguments {
            result.append(list, folder: folder, observe: observe)
            queue.diagnostics += list.diagnostics
            queue.expand(in: folder, using: resolve)
            place()
        }
        queue.phase = .recursive
        var seen: Set<[UInt8]> = []
        var index = 0
        while queue.phase == .recursive && !budget.isSpent && index < queue.items.count {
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

    static func folder(of path: [UInt8]) -> [UInt8] {
        let slash = UInt8(ascii: "/")
        var parent = path[..<(path.lastIndex(of: slash) ?? 0)]
        while parent.last == slash { parent.removeLast() }
        return parent.isEmpty ? [slash] : Array(parent)
    }

    /// The engine's own path when a relative target is missing: it resolves dots without the file system.
    static func lexical(_ path: [UInt8]) -> [UInt8] {
        let slash = UInt8(ascii: "/")
        var parts: [ArraySlice<UInt8>] = []
        for part in path.split(separator: slash) where !part.elementsEqual(".".utf8) {
            if part.elementsEqual("..".utf8) { _ = parts.popLast() } else { parts.append(part) }
        }
        return [slash] + parts.joined(separator: [slash])
    }

    private struct Queue {
        let home: [UInt8]?
        var items: [Include] = []
        var expanded = 0
        enum Phase { case root, recursive, stopped }
        var phase = Phase.root
        var diagnostics: [Diagnostic] = []

        mutating func observe(_ token: ConfigurationScanner.Token) {
            switch token {
            case .malformed(let origin, let key, let value?) where key.elementsEqual("config-file".utf8):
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
            let usable = !bytes.contains(0)
            if !usable { diagnostics.append(.init(origin: origin, issue: .unsupportedPathBytes)) }
            // A rejected nonempty name still occupies its slot after a child resets the list.
            items.append(.init(path: usable ? Array(bytes) : [], optional: optional, origin: origin))
        }

        // Path expansion follows parsing so a later reset can discard earlier includes.
        mutating func expand(in directory: [UInt8], using resolve: ByteResolver) {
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
                return ConfigurationTraversal.lexical(directory + Array("/".utf8) + path)
            case .failure(let error):
                diagnostics.append(.init(origin: item.origin, issue: .resolve(ConfigurationTraversal.label(path), error)))
                // Only recursive loading propagates a failed directory open to queued siblings.
                if phase == .recursive && (error == .missingDirectory || error == .inaccessibleDirectory) {
                    phase = .stopped
                }
                return []
            }
        }
    }
}
