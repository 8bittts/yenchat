import Foundation

/// The titles, folders, bells and notifications of one pane, after the engine's checks.
@MainActor
struct HostReports {
    private(set) var folder = ""
    private var titled = false
    private var lastBell: ContinuousClock.Instant?
    /// All panes share this limit (src/Surface.zig showDesktopNotification).
    private static var lastNotification: (time: ContinuousClock.Instant, title: String, body: String)?

    /// src/termio/stream_handler.zig windowTitle
    mutating func title(_ text: String) -> [HostEvent] {
        guard text.utf8.count < 256 else { return [] }
        titled = !text.isEmpty
        return [.title(titled || folder.utf8.count >= 256 ? text : folder)]
    }

    /// The engine knows this folder too, but only a report gives a title (src/termio/Exec.zig initTerminal).
    mutating func start(in folder: String) -> [HostEvent] {
        self.folder = folder
        return [.workingDirectory(folder)]
    }

    /// A pane without a title shows its folder (src/termio/stream_handler.zig reportPwd).
    mutating func folder(_ report: String) -> [HostEvent] {
        guard !report.isEmpty else {
            folder = ""
            return (titled ? [] : [.title("")]) + [.workingDirectory("")]
        }
        guard let path = Self.localPath(report) else { return [] }
        folder = path
        return [.workingDirectory(path)] + (titled || path.utf8.count >= 256 ? [] : [.title(path)])
    }

    /// src/Surface.zig ring_bell
    mutating func bell() -> [HostEvent] {
        let now = ContinuousClock.now
        if let lastBell, now - lastBell < .milliseconds(100) { return [] }
        lastBell = now
        return [.bell]
    }

    static func notification(title: String, body: String) -> [HostEvent] {
        let now = ContinuousClock.now
        if let last = lastNotification {
            let least: Duration = last.title == title && last.body == body ? .seconds(5) : .seconds(1)
            if now - last.time < least { return [] }
        }
        lastNotification = (now, title, body)
        return [.notification(title: title, body: body)]
    }

    /// Any program can report a folder, also one on another machine, so the host must be this Mac.
    private static func localPath(_ report: String) -> String? {
        let isRaw = report.hasPrefix("kitty-shell-cwd://")
        guard isRaw || report.hasPrefix("file://"), let start = report.range(of: "://")?.upperBound else { return nil }
        let rest = report[start...].unicodeScalars
        let end = rest.firstIndex { $0 == "/" || $0 == "?" || $0 == "#" } ?? rest.endIndex
        var host = rest[..<end]
        if let user = host.lastIndex(of: "@") { host = host[host.index(after: user)...] }
        if let colon = host.firstIndex(of: ":") {
            guard UInt16(Substring(host[host.index(after: colon)...])) != nil else { return nil }
            host = host[..<colon]
        }
        guard isLocal(decoded(Substring(host))) else { return nil }
        return isRaw ? String(rest[end...]) : decoded(Substring(rest[end...].prefix { $0 != "?" && $0 != "#" }))
    }

    private static func isLocal(_ host: String) -> Bool {
        var name = [CChar](repeating: 0, count: Int(MAXHOSTNAMELEN))
        return host == "localhost" || (gethostname(&name, name.count - 1) == 0 && host == String(cString: name))
    }

    /// A `%` that starts no byte stays as it is.
    private static func decoded(_ text: Substring) -> String {
        var bytes: [UInt8] = [], rest = Array(text.utf8)[...]
        while let byte = rest.popFirst() {
            let digits = rest.prefix(2)
            if byte == UInt8(ascii: "%"), digits.count == 2, digits.allSatisfy({ isxdigit(Int32($0)) != 0 }) {
                bytes.append(UInt8(String(decoding: digits, as: UTF8.self), radix: 16) ?? byte)
                rest = rest.dropFirst(2)
            } else {
                bytes.append(byte)
            }
        }
        return String(decoding: bytes, as: UTF8.self)
    }
}
