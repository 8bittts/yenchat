import Darwin
import Foundation

struct Failure: Error, CustomStringConvertible {
    let description: String
    init(_ description: String) { self.description = description }
}

nonisolated func stop(_ why: String) -> Never {
    FileHandle.standardError.write(Data("pane-host: \(why)\n".utf8))
    exit(1)
}

/// What a program in a pane tells the host. The rename makes the file appear whole.
struct Report: Codable {
    var pid = getpid()
    var grid = ""
    var start: UInt64 = 0
    var end: UInt64 = 0
    /// When each answer to a key was written.
    var echoes: [UInt64] = []
    /// How often the program changed the screen.
    var updates = 0
    var cpu: UInt64 = 0

    func write(_ path: String) throws {
        try JSONEncoder().encode(self).write(to: URL(fileURLWithPath: path + ".part"))
        guard rename(path + ".part", path) == 0 else { throw Failure("no report") }
    }
}

struct Usage {
    let cpu, wakeups, footprint, instructions: UInt64
}

nonisolated func cpuTime(_ pid: pid_t) -> Usage {
    var usage = rusage_info_current()
    let status = withUnsafeMutablePointer(to: &usage) {
        $0.withMemoryRebound(to: rusage_info_t?.self, capacity: 1) { proc_pid_rusage(pid, RUSAGE_INFO_CURRENT, $0) }
    }
    guard status == 0 else { stop("no usage of \(pid)") }
    var base = mach_timebase_info_data_t()
    mach_timebase_info(&base)
    let ticks = usage.ri_user_time + usage.ri_system_time
    return Usage(cpu: ticks * UInt64(base.numer) / UInt64(base.denom), wakeups: usage.ri_interrupt_wkups,
                 footprint: usage.ri_phys_footprint, instructions: usage.ri_instructions)
}

private func put(_ bytes: UnsafeRawBufferPointer) {
    var rest = bytes
    while !rest.isEmpty {
        let count = write(1, rest.baseAddress, min(rest.count, 65536))
        guard count > 0 else { exit(0) }
        rest = UnsafeRawBufferPointer(rebasing: rest[count...])
    }
}
private func put(_ text: String) { Array(text.utf8).withUnsafeBytes(put) }

/// The next byte the pane sends. The end of the pane ends the program.
private func take() -> UInt8 {
    var byte: UInt8 = 0
    guard read(0, &byte, 1) == 1 else { exit(0) }
    return byte
}

/// The program that runs in a pane: `program <kind> <report> <argument>...`.
func program(_ arguments: [String]) throws -> Never {
    var mode = termios()
    tcgetattr(0, &mode)
    cfmakeraw(&mode)
    tcsetattr(0, TCSANOW, &mode)
    var size = winsize()
    _ = ioctl(0, TIOCGWINSZ, &size)
    var report = Report()
    report.grid = "\(size.ws_col)x\(size.ws_row)"
    report.start = now()
    let path = arguments[1], rest = Array(arguments.dropFirst(2))
    // One row, so a frame of this program alone never scrolls.
    put("\u{1B}[H\u{1B}[2JREADY")
    switch arguments[0] {
    case "still": try report.write(path)
    case "output": try output(rest, &report, path)
    case "echo": try echo(rest, &report, path)
    case "paint": try paint(rest, &report, path)
    case "last": try last(rest, &report, path)
    case "small": try small(rest, &report, path)
    default: throw Failure("no program \(arguments[0])")
    }
    while true { _ = take() }
}

/// Print a file `repeat` times. The terminal answers the last query only after it has read all of it.
private func output(_ rest: [String], _ report: inout Report, _ path: String) throws {
    let data = try Data(contentsOf: URL(fileURLWithPath: rest[0]), options: .alwaysMapped)
    _ = take()
    report.start = now()
    for _ in 0..<Int(rest[1])! { data.withUnsafeBytes(put) }
    put("\r\nEND OF INPUT\u{1B}[6n")
    while take() != UInt8(ascii: "R") {}
    report.end = now()
    report.cpu = cpuTime(getpid()).cpu
    try report.write(path)
}

/// Print a file and then another color in the first cell, `count` times, each after a key.
private func last(_ rest: [String], _ report: inout Report, _ path: String) throws {
    let data = try Data(contentsOf: URL(fileURLWithPath: rest[0]), options: .alwaysMapped)
    for index in 0..<Int(rest[1])! {
        _ = take()
        data.withUnsafeBytes { put(UnsafeRawBufferPointer(rebasing: $0.prefix(1 << 20))) }
        report.echoes.append(now())
        put("\u{1B}[H\u{1B}[48;2;\(index % 2 == 0 ? "255;0;0" : "0;255;0")m \u{1B}[m")
        guard FileManager.default.createFile(atPath: "\(path).\(index)", contents: nil) else { throw Failure("no mark") }
    }
    report.cpu = cpuTime(getpid()).cpu
    try report.write(path)
}

/// Write `count` lines of 64 bytes, each with its own call and a short wait, so the pane cannot read them as one.
private func small(_ rest: [String], _ report: inout Report, _ path: String) throws {
    let lines = (0..<10).map { Array((String(repeating: "small \($0) ", count: 8).prefix(62) + "\r\n").utf8) }
    _ = take()
    report.start = now()
    for index in 0..<Int(rest[0])! {
        lines[index % 10].withUnsafeBytes(put)
        report.updates += 1
        usleep(20)
    }
    report.end = now()
    report.cpu = cpuTime(getpid()).cpu
    try report.write(path)
}

/// Answer each key by another color of the first cell after `delay` microseconds. The first `silent` keys get no answer.
private func echo(_ rest: [String], _ report: inout Report, _ path: String) throws {
    let silent = Int(rest[0])!, count = Int(rest[1])!, delay = UInt32(rest[2])!
    for index in 0..<count {
        _ = take()
        guard index >= silent else { continue }
        usleep(delay)
        report.echoes.append(now())
        put("\r\u{1B}[48;2;\(index % 2 == 0 ? "255;0;0" : "0;255;0")m \u{1B}[m")
    }
    report.end = now()
    try report.write(path)
}

private let words = "the quick brown fox jumps over a lazy dog while seven wizards mix liquor in -> != quart jugs 漢字 é │ office"
    .split(separator: " ")

private let plainWords = words.filter { $0.allSatisfy { $0.isASCII && $0.isLetter } }

/// A row of words, the same for the same `seed`.
private func line(_ words: [Substring], styled: Bool, _ seed: Int, _ columns: Int) -> String {
    var out = "", width = 0, n = seed
    while width < columns - 12 {
        n = (n &* 1_103_515_245 &+ 12345) & 0x7FFF_FFFF
        let word = words[(n >> 8) % words.count]
        if styled, n >> 4 & 3 == 0 { out += "\u{1B}[\(["0", "1", "38;5;\(n >> 12 & 255)", "3"][n >> 9 & 3])m" }
        out += word + " "
        width += word.count + (word == "漢字" ? 3 : 1)
    }
    return out + "\u{1B}[0m\u{1B}[K"
}

/// Change one row, every row, every row in plain words or in mixed text, or one row beside pictures.
private func paint(_ rest: [String], _ report: inout Report, _ path: String) throws {
    let columns = Int(report.grid.split(separator: "x")[0])!, rows = Int(report.grid.split(separator: "x")[1])!
    if rest[0] == "pictures" { pictures() }
    _ = take()
    report.start = now()
    let changes = Int(rest[1])!, interval = UInt32(rest[2])! * 1000
    for change in 0..<changes {
        let same = String(repeating: String(change % 10), count: columns)
        let text = switch rest[0] {
        case "all": Array(repeating: same, count: rows)
        // Each row is new, as in the output of a program.
        case "words": (0..<rows).map { line(plainWords, styled: false, change * rows + $0, columns) }
        case "mixed": (0..<rows).map { line(words, styled: true, change * 7 + $0 * 13, columns) }
        default: [same]
        }
        // Synchronized output, so no frame holds half a change.
        put("\u{1B}[?2026h\u{1B}[H" + text.joined(separator: "\r\n") + "\u{1B}[?2026l")
        report.updates += 1
        guard usleep(interval) == 0 else { throw Failure("paint interval interrupted") }
    }
    report.end = now()
    report.cpu = cpuTime(getpid()).cpu
    try report.write(path)
}

/// Show 8 opaque pictures of 256 x 256 pixels by the Kitty protocol.
private func pictures() {
    for index in 0..<8 {
        let pixels = Data((0..<256 * 256).flatMap { [UInt8($0 & 255), UInt8($0 >> 8), UInt8(index * 30), 255] })
        let text = Array(pixels.base64EncodedString().utf8)
        put("\u{1B}[\(4 + index / 4 * 14);\(1 + index % 4 * 18)H")
        for start in stride(from: 0, to: text.count, by: 4096) {
            let part = text[start..<min(start + 4096, text.count)]
            let head = start == 0 ? "a=T,f=32,s=256,v=256,q=2,C=1," : ""
            put("\u{1B}_G\(head)m=\(start + 4096 < text.count ? 1 : 0);")
            Array(part).withUnsafeBytes(put)
            put("\u{1B}\\")
        }
    }
}
