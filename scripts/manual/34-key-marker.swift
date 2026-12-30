import Darwin
import Foundation

enum KeyMarker {
    enum Failure: String, LocalizedError {
        case trial = "Use a unique decimal trial ID from 1 through 16777215."
        case terminal = "Run target in a terminal with at least 52 columns and 6 rows."
        case input = "Check the delay, sample count, posting permission, output path and keyboard layout."
        case capture = "No initial marker. Start a fresh target with the same delay and trial ID in the selected window."
        case focus = "The selected window lost focus."
        case hold = "The requested marker delay did not complete."
        case timeout = "The expected key response did not arrive within one second."
        case sequence = "The marker disappeared, moved, was ambiguous or did not match the trial and sequence."
        case restore = "Could not restore the terminal settings."
        case completion = "The observer did not confirm the last marker."
        case event = "Could not create a key event."
        var errorDescription: String? { rawValue }
    }

    struct Trial {
        let delay: UInt16
        let id: UInt32
    }

    static func trial(for args: [String]) throws -> Trial? {
        let count: Int
        switch args.dropFirst().first {
        case "target": count = 4
        case "screen": count = 8
        default: return nil
        }
        guard args.count == count else { throw Failure.trial }
        guard let delay = UInt16(args[count - 2]) else { throw Failure.input }
        return Trial(delay: delay, id: try parseTrial(args[count - 1]))
    }

    static func parseTrial(_ text: String) throws -> UInt32 {
        guard let id = UInt32(text), (1...0xffffff).contains(id), String(id) == text else {
            throw Failure.trial
        }
        return id
    }

    // Reserve all-blue separators for replay of the original untagged format.
    static func frame(delay: UInt16, index: Int, trialID: UInt32?) -> String {
        let payload = Int(delay) << 8 | index
        let blue = "\u{1B}[48;2;0;0;255m "
        let yellow = "\u{1B}[48;2;255;255;0m "
        var frame = "\u{1B}[6;4H" + blue
        for bit in (0..<24).reversed() {
            frame += payload & (1 << bit) == 0 ? "\u{1B}[48;2;255;0;0m " : "\u{1B}[48;2;0;255;0m "
            frame += (trialID ?? 0) & (1 << bit) == 0 ? blue : yellow
        }
        return frame
    }

    // The engine starts its PTY before the window supplies its final grid.
    private static func waitForGrid() throws {
        let start = ProcessInfo.processInfo.systemUptime
        var size = winsize()
        repeat {
            guard ioctl(STDOUT_FILENO, TIOCGWINSZ, &size) == 0 else { throw Failure.terminal }
            if size.ws_col >= 52 && size.ws_row >= 6 { return }
            usleep(10_000)
        } while ProcessInfo.processInfo.systemUptime - start < 1
        throw Failure.terminal
    }

    private struct Completion {
        let keys: Int
        let path: String

        init?(trial: UInt32) throws {
            let env = ProcessInfo.processInfo.environment
            let count = env["YEN_MARKER_COUNT"]
            let file = env["YEN_MARKER_DONE"]
            if count == nil && file == nil { return nil }
            guard let count, let keys = Int(count), (1...255).contains(keys),
                  let file, file.hasSuffix("/observed-\(trial)"),
                  !FileManager.default.fileExists(atPath: file) else { throw Failure.input }
            self.keys = keys
            path = file
        }

        func waitForObserver() throws {
            let start = ProcessInfo.processInfo.systemUptime
            while !FileManager.default.fileExists(atPath: path) {
                guard ProcessInfo.processInfo.systemUptime - start < 10 else { throw Failure.completion }
                usleep(20_000)
            }
        }
    }

    static func target(delay: UInt16, trialID: UInt32) throws {
        var original = termios()
        guard isatty(STDOUT_FILENO) == 1, tcgetattr(STDIN_FILENO, &original) == 0 else {
            throw Failure.terminal
        }
        let completion = try Completion(trial: trialID)
        try waitForGrid()
        var raw = original
        cfmakeraw(&raw)
        guard tcsetattr(STDIN_FILENO, TCSAFLUSH, &raw) == 0 else { throw Failure.terminal }
        let out = FileHandle.standardOutput
        let result = Result {
            try showMarkers(delay: delay, trialID: trialID, completion: completion, out: out)
        }
        let restored = tcsetattr(STDIN_FILENO, TCSAFLUSH, &original)
        try out.write(contentsOf: Data("\u{1B}[0m\u{1B}[?25h\u{1B}[?1049l".utf8))
        guard restored == 0 else { throw Failure.restore }
        try result.get()
    }

    private static func showMarkers(delay: UInt16, trialID: UInt32, completion: Completion?, out: FileHandle) throws {
        try out.write(contentsOf: Data("\u{1B}[?1049h\u{1B}[?25l\u{1B}[2J".utf8))
        for index in 0...255 {
            if index > 0 {
                var byte: UInt8 = 0
                guard read(STDIN_FILENO, &byte, 1) == 1 else { throw Failure.input }
                if completion == nil && (byte == 113 || byte == 3) { return }
                guard byte == 97 else { throw Failure.input }
            }
            let frame = Self.frame(delay: delay, index: index, trialID: trialID)
            if index > 0 && delay > 0 {
                guard usleep(useconds_t(delay)) == 0 else { throw Failure.hold }
            }
            try out.write(contentsOf: Data((frame + "\u{1B}[0m").utf8))
            if let completion, index == completion.keys {
                try completion.waitForObserver()
                return
            }
        }
        // Keep the last response visible until the operator finishes the run.
        var quit: UInt8 = 0
        _ = read(STDIN_FILENO, &quit, 1)
    }

    enum Match<T> {
        case empty, one(T), invalid
    }

    struct Region: Equatable {
        let width, height: Int
        let columns, rows: Range<Int>
    }

    private struct Stripe: Equatable {
        let value: UInt32
        let trialID: UInt32?
        let columns: Range<Int>
    }

    private static func color(_ row: UnsafeRawBufferPointer, _ x: Int) -> Int {
        let offset = x * 4
        let b = Int(row[offset]), g = Int(row[offset + 1]), r = Int(row[offset + 2])
        if min(g, r) > b + 96 && abs(g - r) < 96 { return 3 }
        if b > max(g, r) + 96 { return 2 }
        if r > max(g, b) + 96 { return 0 }
        if g > max(r, b) + 96 { return 1 }
        return -1
    }

    // Keep scanning past the closing separator so a second marker cannot win by position.
    private static func stripe(_ row: UnsafeRawBufferPointer) -> Match<Stripe> {
        let width = row.count / 4
        var match: Match<Stripe> = .empty
        var start = 0, previous = -1, bits = 0
        var value: UInt32 = 0, trial: UInt32 = 0
        for x in 0...width {
            let next = x == width ? -1 : color(row, x)
            if next == previous { continue }
            if previous >= 2 && bits == 24 {
                guard case .empty = match, next == -1 else { return .invalid }
                match = .one(Stripe(value: value, trialID: trial == 0 ? nil : trial, columns: start..<x))
            }
            if next >= 2 {
                if bits == 0 {
                    guard next == 2 else { previous = -1; continue }
                    start = x
                } else {
                    guard previous < 2 else { return .invalid }
                    trial = (trial << 1) | UInt32(next - 2)
                }
            } else if next >= 0 && previous >= 2 {
                value = (value << 1) | UInt32(next)
                bits += 1
            } else {
                value = 0
                trial = 0
                bits = 0
            }
            previous = next
        }
        return match
    }

    static func decode(_ row: UnsafeBufferPointer<UInt8>) -> UInt32? {
        guard case let .one(hit) = stripe(UnsafeRawBufferPointer(row)), hit.trialID == nil else { return nil }
        return hit.value
    }

    typealias Scan = Match<(UInt32, UInt32?, Region)>

    static func scan(_ bytes: UnsafeRawBufferPointer, width: Int, height: Int, rowBytes: Int) -> Scan {
        guard width > 0, height > 0, rowBytes > 0, width <= rowBytes / 4,
              height <= bytes.count / rowBytes else { return .invalid }
        var band: Stripe?
        var top = 0, bottom = 0
        for y in 0..<height {
            let offset = y * rowBytes
            let row = UnsafeRawBufferPointer(rebasing: bytes[offset..<(offset + width * 4)])
            switch stripe(row) {
            case .empty: continue
            case .invalid: return .invalid
            case .one(let hit):
                if let band {
                    guard y == bottom, hit == band else { return .invalid }
                } else {
                    // A delimiter or band against the crop edge may only be partly visible.
                    guard y > 0, hit.columns.lowerBound > 0, hit.columns.upperBound < width else { return .invalid }
                    top = y
                    band = hit
                }
                bottom = y + 1
            }
        }
        guard let band else { return .empty }
        guard bottom < height else { return .invalid }
        let region = Region(width: width, height: height, columns: band.columns, rows: top..<bottom)
        return .one((band.value, band.trialID, region))
    }
}

struct KeySequence {
    let delay: UInt16
    let trialID: UInt32?
    private(set) var invalid = false
    // Repeats constrain the next transition without changing the first response time.
    private(set) var latestDisplayTime: UInt64 = 0
    private var times: [UInt64] = []
    private var region: KeyMarker.Region?

    init(delay: UInt16, trialID: UInt32? = nil) {
        self.delay = delay
        self.trialID = trialID
    }

    var ready: Bool { canPost(1) }

    func canPost(_ index: Int) -> Bool { !invalid && index > 0 && times.count == index }

    mutating func missing() {
        if !times.isEmpty { invalid = true }
    }

    mutating func observe(frame: KeyMarker.Scan, at time: UInt64) {
        switch frame {
        case .empty: missing()
        case .invalid: invalid = true
        case .one(let (marker, trial, bounds)):
            guard trial == trialID else { invalid = true; return }
            if let region, region != bounds { invalid = true; return }
            region = bounds
            observe(marker, at: time)
        }
    }

    mutating func observe(_ marker: UInt32, at time: UInt64) {
        let index = Int(marker & 255)
        guard marker >> 8 == UInt32(delay), time > 0, time >= latestDisplayTime else { invalid = true; return }
        if index != times.count - 1 {
            guard index == times.count, time > latestDisplayTime else { invalid = true; return }
            times.append(time)
        }
        latestDisplayTime = time
    }

    func response(to index: Int, since start: UInt64) -> UInt64? {
        guard !invalid, index > 0, times.count == index + 1, times[index] > start else { return nil }
        return times[index]
    }
}
