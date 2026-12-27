import Foundation

/// The hosts that have YEN's terminfo entry, one `host|time|version` line for each.
struct SSHCache {
    struct Entry {
        var host: String
        var time: Int64
        var version: String

        init(host: String, time: Int64, version: String) { (self.host, self.time, self.version) = (host, time, version) }

        init?(line: Substring) {
            let parts = line.trimmingCharacters(in: CharacterSet(charactersIn: " \t\r")).split(separator: "|")
            guard parts.count > 1, let time = Int64(parts[1]) else { return nil }
            self.init(host: String(parts[0]), time: time, version: parts.count > 2 ? String(parts[2]) : "xterm-yen")
        }
    }

    static let limit = 512 * 1024
    let path: String

    init(_ system: CLISystem) {
        let state = system.variable("XDG_STATE_HOME") ?? system.home + "/.local/state"
        path = state + "/yen/ssh_cache"
    }

    func entries() throws(CLISystemFailure) -> [String: Entry] {
        let file = open(path, O_RDONLY | O_CLOEXEC)
        guard file >= 0 else {
            if errno == ENOENT { return [:] }
            throw CLISystemFailure(errno)
        }
        return try Self.read(file)
    }

    /// Changes the entries in place. The file must exist unless `creates` is set.
    func update<Result>(
        creates: Bool = false, missing: Result, _ change: (inout [String: Entry]) -> Result
    ) throws(CLISystemFailure) -> Result {
        if creates {
            let folder = URL(filePath: path).deletingLastPathComponent()
            try? FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        }
        let file = open(path, O_RDWR | O_CLOEXEC | (creates ? O_CREAT : 0), 0o600)
        guard file >= 0 else {
            if errno == ENOENT && !creates { return missing }
            throw CLISystemFailure(errno)
        }
        fchmod(file, 0o600)
        var entries = try Self.read(file)
        let result = change(&entries)
        try write(entries)
        return result
    }

    func clear() throws(CLISystemFailure) {
        guard unlink(path) != 0, errno != ENOENT else { return }
        let code = errno
        var info = stat()
        let isFolder = lstat(path, &info) == 0 && info.st_mode & S_IFMT == S_IFDIR
        throw CLISystemFailure(isFolder ? EISDIR : code)
    }

    func add(_ host: String, now: Int64) throws(CLISystemFailure) {
        guard Self.isValid(host) else { throw CLISystemFailure("InvalidCacheKey") }
        try update(creates: true, missing: ()) {
            $0[host] = Entry(host: host, time: now, version: CLITerminfo.version)
        }
    }

    private static func read(_ file: Int32) throws(CLISystemFailure) -> [String: Entry] {
        let handle = FileHandle(fileDescriptor: file, closeOnDealloc: true)
        guard let data = try? handle.read(upToCount: limit) ?? Data() else { throw CLISystemFailure("ReadFailed") }
        guard data.count < limit else { throw CLISystemFailure("StreamTooLong") }
        let entries = String(decoding: data, as: UTF8.self).split(separator: "\n").compactMap(Entry.init)
        return Dictionary(entries.map { ($0.host, $0) }) { $1.time > $0.time ? $1 : $0 }
    }

    /// Another copy of YEN can read the file at any time, so the new one replaces it in 1 step.
    private func write(_ entries: [String: Entry]) throws(CLISystemFailure) {
        var temporary = Array("\(path).XXXXXX".utf8CString)
        let file = mkstemp(&temporary)
        guard file >= 0 else { throw CLISystemFailure(errno) }
        let lines = entries.values.sorted { $0.host < $1.host }.map { "\($0.host)|\($0.time)|\($0.version)\n" }
        let isWritten = CLISystem.write(Array(lines.joined().utf8), to: file)
        close(file)
        guard isWritten, rename(temporary, path) == 0 else {
            let code = errno
            unlink(temporary)
            throw CLISystemFailure(code)
        }
    }
}

extension SSHCache {
    /// `host`, `host:port` or `[address]:port`.
    struct Place {
        var host: Substring
        var port: Substring?

        init(_ text: Substring) {
            host = text
            if text.first == "[" {
                guard let end = text.range(of: "]:") else { return }
                (host, port) = (text[text.index(after: text.startIndex)..<end.lowerBound], text[end.upperBound...])
            } else if let colon = text.firstIndex(of: ":"), text.lastIndex(of: ":") == colon {
                (host, port) = (text[..<colon], text[text.index(after: colon)...])
            }
        }
    }

    private static func split(_ text: String) -> (user: Substring?, place: Substring) {
        guard let at = text.firstIndex(of: "@") else { return (nil, text[...]) }
        return (text[..<at], text[text.index(after: at)...])
    }

    static func isValid(_ destination: String) -> Bool {
        let (user, text) = split(destination)
        if let user {
            guard (1...64).contains(user.utf8.count), user.utf8.allSatisfy({ isAlphanumeric($0) || "_-.".utf8.contains($0) })
            else { return false }
        }
        let place = Place(text)
        guard isHost(place.host) else { return false }
        guard let port = place.port else { return true }
        // Only an address with colons needs the brackets.
        guard (text.first == "[") == place.host.contains(":") else { return false }
        return port.first != "0" && port.utf8.allSatisfy { (0x30...0x39).contains($0) } && UInt16(port) != nil
    }

    private static func isAlphanumeric(_ byte: UInt8) -> Bool {
        (0x30...0x39).contains(byte) || (0x41...0x5a).contains(byte) || (0x61...0x7a).contains(byte)
    }

    private static func isHost(_ host: Substring) -> Bool {
        var address = in6_addr()
        // An address with the name of an interface fits this Mac only.
        if !host.contains("%") && inet_pton(AF_INET6, String(host), &address) == 1 { return true }
        let name = host.last == "." ? host.dropLast() : host
        return name.utf8.count <= 253 && name.split(separator: ".", omittingEmptySubsequences: false).allSatisfy { label in
            let bytes = label.utf8
            guard (1...63).contains(bytes.count), let first = bytes.first, let last = bytes.last else { return false }
            return isAlphanumeric(first) && isAlphanumeric(last) && bytes.allSatisfy { isAlphanumeric($0) || $0 == 0x2d }
        }
    }

    /// A host alone matches each user and port. A missing port is port 22.
    static func matches(_ host: String, _ query: String) -> Bool {
        let (user, text) = split(host), (wantedUser, wantedText) = split(query)
        if wantedUser != nil && wantedUser != user { return false }
        let place = Place(text), wanted = Place(wantedText)
        guard place.host == wanted.host else { return false }
        if wantedUser == nil && wanted.port == nil { return true }
        return (place.port ?? "22") == (wanted.port ?? "22")
    }
}
