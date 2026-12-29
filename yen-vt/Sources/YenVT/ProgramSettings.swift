import Foundation
import GhosttyVt

/// Settings that decide what a program gets back from the terminal, and how its history is stored.
struct ProgramSettings: Sendable {
    var clipboardWritable: Bool
    var clipboardWriteLimit: Int
    var colorFormat: ConfigurationValues.OSCColorReportFormat
    var reportsTitle: Bool
    var reportsChecksum: Bool
    /// The bits of XTCHECKSUM. The first 3 switch off what the setting switches on.
    var checksum: UInt8
    var compressesHistory: Bool

    init(_ values: ConfigurationValues = ConfigurationValues()) {
        clipboardWritable = values.clipboardWrite != .deny
        clipboardWriteLimit = values.clipboardWriteLimitBytes.value.map(Int.init(clamping:)) ?? .max
        colorFormat = values.oscColorReportFormat
        reportsTitle = values.titleReport
        reportsChecksum = values.vtXtChecksumReport
        checksum = UInt8(values.vtXtChecksumExtension.rawValue) ^ 0b111
        compressesHistory = values.scrollbackCompression
    }
}

extension TerminalCore {
    func apply(_ settings: ProgramSettings) throws {
        try perform { t in
            func set<T>(_ option: GhosttyTerminalOption, _ value: T) throws {
                var value = value
                try vt(ghostty_terminal_set(t, option, &value), "terminal_set(\(option.rawValue))")
            }
            try set(GHOSTTY_TERMINAL_OPT_CLIPBOARD_WRITE_MAX_BYTES, settings.clipboardWriteLimit)
            try set(GHOSTTY_TERMINAL_OPT_TITLE_REPORT, settings.reportsTitle)
            try set(GHOSTTY_TERMINAL_OPT_XT_CHECKSUM_REPORT, settings.reportsChecksum)
            try set(GHOSTTY_TERMINAL_OPT_XT_CHECKSUM_EXTENSION, settings.checksum)
            compression.isEnabled = settings.compressesHistory
        }
    }
}

extension EffectContext {
    func apply(_ settings: ProgramSettings, to core: TerminalCore) throws {
        try core.perform { _ in
            try core.apply(settings)
            clipboardWritable = settings.clipboardWritable
            colorFormat = settings.colorFormat
        }
    }
}

extension ConfigurationValues.OSCColorReportFormat {
    private static let replies = ["4;", "10;", "11;", "12;"].map { "\u{1b}]\($0)" }

    /// The library writes 16-bit colors only, and the whole answer to one request in one call.
    func rewrite(_ reply: [UInt8]) -> [UInt8] {
        guard self != .bit16, Self.replies.contains(where: { reply.starts(with: $0.utf8) }) else { return reply }
        if self == .none { return [] }
        // A 16-bit part repeats its 8 bits.
        return Array(String(decoding: reply, as: UTF8.self)
            .replacing(/rgb:(..)..\/(..)..\/(..)../) { "rgb:\($0.1)/\($0.2)/\($0.3)" }.utf8)
    }
}

/// Compresses the history of an idle terminal in small steps (src/renderer/Thread.zig Compression).
/// It belongs to the terminal queue.
final class HistoryCompression {
    private static let idle = 250, pause = 1
    private unowned let core: TerminalCore
    private var activity: UInt64?
    private var scheduled = false

    /// History from before it was switched on counts too.
    var isEnabled = false {
        didSet {
            if !oldValue { activity = nil }
            wake()
        }
    }

    init(core: TerminalCore) { self.core = core }

    /// Call it after each change of the terminal.
    func wake() {
        guard isEnabled, !scheduled, let now = core.compressionActivity(), now != activity else { return }
        activity = now
        schedule(Self.idle)
    }

    private func schedule(_ milliseconds: Int) {
        scheduled = true
        core.queue.asyncAfter(deadline: .now() + .milliseconds(milliseconds)) { [weak core] in
            guard let core else { return }
            // A pane that closes meanwhile would free the terminal in the middle of the step.
            withExtendedLifetime(core) { core.compression.step() }
        }
    }

    private func step() {
        scheduled = false
        guard isEnabled, let now = core.compressionActivity() else { return }
        if now != activity { return wake() }
        if core.compressStep() == GHOSTTY_TERMINAL_COMPRESSION_RESULT_PENDING { schedule(Self.pause) }
    }
}

extension TerminalCore {
    /// It changes with the pages of the main screen: with a new page, a resize or a scroll, but not with each cell.
    func compressionActivity() -> UInt64? {
        perform { t in
            var activity: UInt64 = 0
            return ghostty_terminal_compression_activity(t, &activity) == GHOSTTY_SUCCESS ? activity : nil
        }
    }

    fileprivate func compressStep() -> GhosttyTerminalCompressionResult? {
        perform { t in
            var result = GHOSTTY_TERMINAL_COMPRESSION_RESULT_COMPLETE
            return ghostty_terminal_compress(t, GHOSTTY_TERMINAL_COMPRESSION_MODE_INCREMENTAL, &result) == GHOSTTY_SUCCESS
                ? result : nil
        }
    }
}
