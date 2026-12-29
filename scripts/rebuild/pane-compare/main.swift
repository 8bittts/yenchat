// One pane, or many, in a window that is never shown. The runner (`142-pane-compare.ts`) builds this
// program twice, with `Direct.swift` and with `Engine.swift`, and runs one case in each process.
//
// Usage: pane-host <case> <argument>...      prints one line: RESULT <json>
//        pane-host program <kind> <report> <argument>...    (what a pane runs)
//
// The current folder holds `config`, `fonts` and the reports, and lies outside the operator's documents:
// macOS asks before a program reads those.

import AppKit

struct Result: Encodable {
    var values: [String: Double] = [:]
    var cores: [String: [String: Double]] = [:]
    var grid = ""
    var frames = 0
    /// CPU seconds of the programs in the panes.
    var programs = 0.0
    /// The lines that the pane kept of the numbered input.
    var history: Int?
    /// The changes or scrolls that the pane was given.
    var events: Int?
    /// What this process used for all of `events`.
    var cost: Cost?
}

struct Cost: Encodable {
    let name: String
    let cpuMs, minstr: Double

    /// The use since `before`.
    init(_ name: String, since before: Usage) {
        let after = cpuTime(getpid())
        self.name = name
        cpuMs = Double(after.cpu - before.cpu) / 1e6
        minstr = Double(after.instructions - before.instructions) / 1e6
    }
}

let area = CGSize(width: 1000, height: 640)
let folder = FileManager.default.currentDirectoryPath

@MainActor
final class Host {
    let window: UnshownWindow
    var made = 0

    init() throws {
        window = UnshownWindow(contentRect: CGRect(origin: .zero, size: area), styleMask: [.titled],
                               backing: .buffered, defer: true)
        window.isReleasedWhenClosed = false
        try SidePane.setUp(config: folder + "/config", fonts: URL(fileURLWithPath: folder + "/fonts"))
    }

    func open(_ kind: String, _ arguments: String..., focused: Bool = true) -> (pane: SidePane, report: String) {
        made += 1
        let report = "\(folder)/report-\(made)"
        try? FileManager.default.removeItem(atPath: report)
        let command = ([CommandLine.arguments[0], "program", kind, report] + arguments).joined(separator: " ")
        let pane = SidePane(command: command, size: area, in: window.contentView!)
        pane.focus(focused)
        return (pane, report)
    }

    func wait(_ what: String, seconds: Double = 60, _ done: () -> Bool) async throws {
        let end = now() + UInt64(seconds * 1e9)
        while !done() {
            guard now() < end else { throw Failure("no \(what) in \(Int(seconds)) s") }
            try await Task.sleep(for: .milliseconds(5))
        }
    }

    func ready(_ pane: SidePane) async throws { try await wait("READY") { pane.text.contains("READY") } }

    func report(_ path: String, seconds: Double = 60) async throws -> Report {
        try await wait("report", seconds: seconds) { access(path, F_OK) == 0 }
        return try JSONDecoder().decode(Report.self, from: Data(contentsOf: URL(fileURLWithPath: path)))
    }

    func settle(_ seconds: Double) async throws { try await Task.sleep(for: .seconds(seconds)) }

    func close(_ pane: SidePane) async throws {
        pane.close()
        try await wait("end of a pane") { pane.closed }
    }
}

nonisolated func median(_ values: [Double]) -> Double {
    let sorted = values.sorted()
    guard !sorted.isEmpty else { stop("no value for a median") }
    return (sorted[(sorted.count - 1) / 2] + sorted[sorted.count / 2]) / 2
}
nonisolated func milliseconds(_ from: UInt64, _ to: UInt64) -> Double { (Double(to) - Double(from)) / 1e6 }

/// output <metric> <file> <repeat>
@MainActor func output(_ host: Host, _ arguments: [String]) async throws -> Result {
    let (pane, path) = host.open("output", arguments[1], arguments[2])
    try await host.ready(pane)
    try await host.settle(0.5)
    let before = cpuTime(getpid()).cpu, started = now()
    pane.send("g")
    let report = try await host.report(path, seconds: 600)
    let used = cpuTime(getpid()).cpu - before
    try await host.wait("last line") { pane.text.contains("END OF INPUT") }
    let size = try FileManager.default.attributesOfItem(atPath: arguments[1])[.size] as! Int
    let seconds = milliseconds(report.start, report.end) / 1000
    var result = Result(grid: report.grid, frames: Frames.since(started).count)
    result.values[arguments[0]] = Double(size * Int(arguments[2])!) / 1_048_576 / seconds
    result.programs = Double(report.cpu) / 1e9
    result.cores[arguments[0]] = ["pane": Double(used) / 1e9 / seconds, "program": Double(report.cpu) / 1e9 / seconds]
    return result
}

/// key <metric> <keys> <delay us>. The frame that answers a key is the first one with another color in the first cell.
/// A direct pane's frames cannot be read, so there a key without an answer must cause no frame.
@MainActor func key(_ host: Host, _ arguments: [String]) async throws -> Result {
    let silent = 5, metric = arguments[0], keys = Int(arguments[1])!
    let (pane, path) = host.open("echo", "\(silent)", "\(silent + keys)", arguments[2])
    try await host.ready(pane)
    try await host.settle(1)
    let before = cpuTime(getpid()).cpu, started = now()
    var sent: [UInt64] = []
    for _ in 0..<silent + keys {
        sent.append(now())
        pane.key(0, "a")
        try await Task.sleep(for: .milliseconds(100))
    }
    let report = try await host.report(path)
    let elapsed = milliseconds(started, now()) / 1000, used = cpuTime(getpid()).cpu - before
    let frames = Frames.since(started)
    guard report.echoes.count == keys else { throw Failure("\(report.echoes.count) answers to \(keys) keys") }
    var last = frames.last { $0.time < sent[silent] }?.corner
    var times: [Double] = []
    for (key, echo) in zip(sent.dropFirst(silent), report.echoes) {
        guard let frame = frames.first(where: { $0.time > key && ($0.corner == nil || $0.corner != last) }) else {
            throw Failure("a key without a frame")
        }
        guard echo > key, frame.time > echo else { throw Failure("a frame before the answer") }
        guard frame.corner != nil || !frames.contains(where: { $0.time < sent[silent] }) else {
            throw Failure("a frame without an answer to a key")
        }
        last = frame.corner
        times.append(milliseconds(key, frame.time))
    }
    var result = Result(grid: report.grid, frames: frames.count)
    result.values["\(metric)-ms"] = median(times)
    result.values["\(metric)-slowest-ms"] = times.max()
    for name in result.values.keys { result.cores[name] = ["pane": Double(used) / 1e9 / elapsed] }
    return result
}

/// paint <one|all|mixed|pictures> <seconds>
@MainActor func paint(_ host: Host, _ arguments: [String]) async throws -> Result {
    let (pane, path) = host.open("paint", arguments[0], arguments[1])
    try await host.ready(pane)
    try await host.settle(1)
    let clock = arguments[0] == "one" ? try await Ticks.perSecond() : nil
    let before = cpuTime(getpid())
    pane.send("g")
    let report = try await host.report(path)
    let cost = Cost("update-\(arguments[0])", since: before)
    let frames = Frames.since(report.start).count
    guard frames > 0 else { throw Failure("no frame") }
    let seconds = milliseconds(report.start, report.end) / 1000
    var result = Result(grid: report.grid, frames: frames, programs: Double(report.cpu) / 1e9, events: report.updates,
                        cost: cost)
    result.cores[cost.name + "-cpu-ms"] = ["pane": cost.cpuMs / 1000 / seconds,
                                           "program": Double(report.cpu) / 1e9 / seconds]
    result.values["screen-clock-per-s"] = clock
    return result
}

/// Fill a pane from a file of numbered lines and return what it kept of them.
@MainActor func fill(_ host: Host, _ file: String) async throws -> (pane: SidePane, report: Report, history: Int) {
    let (pane, path) = host.open("output", file, "1")
    try await host.ready(pane)
    pane.send("g")
    let report = try await host.report(path, seconds: 600)
    func number(_ action: String, _ pick: ([Int]) -> Int?) async throws -> Int {
        pane.perform(action)
        try await host.settle(0.2)
        let numbers = pane.text.split(separator: "\n").compactMap { Int($0.prefix { $0.isNumber }) }
        guard let number = pick(numbers) else { throw Failure("no numbered line after \(action)") }
        return number
    }
    let first = try await number("scroll_to_top") { $0.first }
    return (pane, report, try await number("scroll_to_bottom") { $0.last } - first + 1)
}

/// scroll <numbered file> <events>
@MainActor func scroll(_ host: Host, _ arguments: [String]) async throws -> Result {
    let (pane, report, history) = try await fill(host, arguments[0])
    try await host.settle(1)
    let bottom = pane.text
    let before = cpuTime(getpid()), started = now(), events = Int(arguments[1])!
    var main = 0.0
    for _ in 0..<events {
        let call = now()
        pane.scroll(120)
        main += milliseconds(call, now())
        try await Task.sleep(for: .milliseconds(8))
    }
    let elapsed = milliseconds(started, now()) / 1000, cost = Cost("scroll-event", since: before)
    let frames = Frames.since(started).count
    guard frames > 0, pane.text != bottom else { throw Failure("the view did not scroll") }
    var result = Result(grid: report.grid, frames: frames, programs: Double(report.cpu) / 1e9, history: history,
                        events: events, cost: cost)
    result.values["scroll-call-ms"] = main / Double(events)
    for name in ["scroll-event-cpu-ms", "scroll-call-ms"] { result.cores[name] = ["pane": cost.cpuMs / 1000 / elapsed] }
    return result
}

/// start <panes>, one after another
@MainActor func start(_ host: Host, _ arguments: [String]) async throws -> Result {
    var programs: [Double] = [], frames: [Double] = [], result = Result()
    let before = cpuTime(getpid()).cpu, started = now()
    // The first pane also starts the library, which the app does once.
    for index in 0...Int(arguments[0])! {
        let begun = now()
        let (pane, path) = host.open("still")
        let report = try await host.report(path)
        try await host.wait("frame") { Frames.since(report.start).count > 0 }
        if index > 0 {
            programs.append(milliseconds(begun, report.start))
            frames.append(milliseconds(begun, Frames.since(report.start)[0].time))
        }
        result.grid = report.grid
        try await host.close(pane)
    }
    let elapsed = milliseconds(started, now()) / 1000, used = cpuTime(getpid()).cpu - before
    result.values = ["pane-start-program-ms": median(programs), "pane-start-frame-ms": median(frames)]
    for name in result.values.keys { result.cores[name] = ["pane": Double(used) / 1e9 / elapsed] }
    return result
}

/// idle <panes> <visible|hidden> <seconds>
@MainActor func idle(_ host: Host, _ arguments: [String]) async throws -> Result {
    let count = Int(arguments[0])!, seconds = Double(arguments[2])!
    var panes: [SidePane] = [], result = Result()
    for index in 0..<count {
        let (pane, path) = host.open("still", focused: index == 0)
        panes.append(pane)
        result.grid = try await host.report(path).grid
    }
    if arguments[1] == "hidden" {
        host.window.shown = false
        for pane in panes { pane.show(false) }
    }
    try await host.settle(min(seconds, 5))
    let before = cpuTime(getpid()), started = now()
    try await host.settle(seconds)
    let after = cpuTime(getpid()), elapsed = milliseconds(started, now()) / 1000
    result.frames = Frames.since(started).count
    let suffix = "\(count)-\(arguments[1])", cpu = Double(after.cpu - before.cpu) / 1e6 / elapsed
    result.values = ["idle-cpu-ms-per-s-\(suffix)": cpu,
                     "idle-wakeups-per-s-\(suffix)": Double(after.wakeups - before.wakeups) / elapsed]
    result.cores["idle-cpu-ms-per-s-\(suffix)"] = ["pane": cpu / 1000]
    for pane in panes { try await host.close(pane) }
    return result
}

/// memory <numbered file> <opened and closed panes> <settle seconds>
@MainActor func memory(_ host: Host, _ arguments: [String]) async throws -> Result {
    let settle = Double(arguments[2])!
    func footprint() async throws -> Double {
        try await host.settle(settle)
        return Double(cpuTime(getpid()).footprint) / 1_048_576
    }
    func cycle(_ count: Int) async throws {
        for _ in 0..<count {
            let (pane, path) = host.open("still")
            _ = try await host.report(path)
            try await host.close(pane)
        }
    }
    var result = Result()
    try await cycle(1)
    let base = try await footprint()
    var panes: [SidePane] = []
    for _ in 0..<10 {
        let (pane, path) = host.open("still")
        result.grid = try await host.report(path).grid
        panes.append(pane)
    }
    result.values["memory-empty-pane-mib"] = (try await footprint() - base) / 10
    for pane in panes { try await host.close(pane) }
    panes = []
    let empty = try await footprint()
    let (full, report, history) = try await fill(host, arguments[0])
    result.history = history
    result.programs = Double(report.cpu) / 1e9
    result.values["memory-full-pane-mib"] = try await footprint() - empty
    try await host.close(full)
    let count = Int(arguments[1])!, half = count / 2
    let first = try await footprint()
    try await cycle(half)
    let middle = try await footprint()
    try await cycle(count - half)
    let last = try await footprint()
    result.values["memory-after-\(count)-panes-mib"] = last - first
    // A cache fills once, but a leak grows in the second half too.
    result.values["memory-growth-per-pane-kib"] = (last - middle) * 1024 / Double(count - half)
    result.frames = Frames.since(0).count
    return result
}

let cases: [String: @MainActor (Host, [String]) async throws -> Result] = [
    "output": output, "key": key, "paint": paint, "scroll": scroll, "start": start, "idle": idle, "memory": memory,
]

let arguments = Array(CommandLine.arguments.dropFirst())
if arguments.first == "program" { try program(Array(arguments.dropFirst())) }
guard let name = arguments.first, let body = cases[name] else { stop("no case \(arguments.first ?? "")") }
let application = NSApplication.shared
application.setActivationPolicy(.prohibited)
installHooks()
let host = try Host()
Task { @MainActor in
    do {
        let result = try await body(host, Array(arguments.dropFirst()))
        guard !host.window.isVisible, !application.isActive else { stop("the window came on the screen") }
        print("RESULT " + String(decoding: try JSONEncoder().encode(result), as: UTF8.self))
        fflush(stdout)
        exit(0)
    } catch { stop("\(name): \(error)") }
}
application.run()
