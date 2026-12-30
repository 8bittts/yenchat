import AppKit
import CoreGraphics
import CoreMedia
import Foundation
import ScreenCaptureKit

// The screen mode requires a numbered response from a dedicated terminal target.
// The original run mode accepts any changed frame and remains diagnostic only.
//
// Build:  swiftc -O -parse-as-library -o key-latency scripts/manual/34-*.swift
// Use the same fresh decimal trial ID (1 through 16777215) on both ends.
// Usage:  key-latency target <delay-us> <trial-id>
//         key-latency screen <pid> <window-id> <count> <new-output.json> <delay-us> <trial-id>
//         key-latency access
//         key-latency quit <pid>
//         key-latency probe
//         key-latency list <pid>
//         key-latency run <pid> <window-id> <count> <out-file> [prelude]
//
// - `access` says whether screen capture and event posting are allowed, and never asks for them.
// - `quit` types `q` in the process, which ends a target after its run.
// - `probe` reports whether screen capture and event posting are allowed for the calling terminal.
// - `list` prints the process's capturable windows; use the visible layer-0 terminal window.
// - `run` types `a` `count` times and writes one latency in milliseconds per line. `prelude` is
//   typed first and followed by Return; `cat` gives a pane that echoes every key at once.
// - LAT_QUIET, LAT_GAP_MIN and LAT_GAP_MAX (milliseconds) set the quiet time before a key and the
//   pause after it; the defaults are 150, 90 and 210.
//
// Events go to the PID. The frontmost-window check cannot identify a pane or a text field.
// Keep the complete marker inside the text-area crop, clear of all four edges.
//
// Method and results: _docs/09-quality.md -> Native Test Suite.

final class Frames: NSObject, SCStreamOutput, SCStreamDelegate, @unchecked Sendable {
    private let lock = NSLock()
    private var times: [UInt64] = []
    private var previous = Data()
    private(set) var delivered = 0
    private var failure: Error?
    private var sequence: KeySequence?
    private let numbered: Bool

    init(trial: KeyMarker.Trial?) {
        numbered = trial != nil
        sequence = trial.map { KeySequence(delay: $0.delay, trialID: $0.id) }
        super.init()
    }

    var stopped: Error? { lock.lock(); defer { lock.unlock() }; return failure }

    func snapshot() throws -> KeySequence {
        lock.lock(); defer { lock.unlock() }
        if let failure { throw failure }
        guard let sequence, !sequence.invalid else { throw KeyMarker.Failure.sequence }
        return sequence
    }

    private func unreadableFrame() {
        guard numbered else { return }
        lock.lock()
        if failure == nil { failure = KeyMarker.Failure.sequence }
        lock.unlock()
    }

    func stream(_ stream: SCStream, didOutputSampleBuffer buffer: CMSampleBuffer, of type: SCStreamOutputType) {
        guard type == .screen else { return }
        guard let all = CMSampleBufferGetSampleAttachmentsArray(buffer, createIfNecessary: false) as? [[SCStreamFrameInfo: Any]],
              let info = all.first,
              let raw = info[.status] as? Int else { return unreadableFrame() }
        switch SCFrameStatus(rawValue: raw) {
        case .complete: break
        case .idle, .blank, .suspended, .started, .stopped: return
        default: return unreadableFrame()
        }
        guard let shown = info[.displayTime] as? UInt64,
              let pixels = CMSampleBufferGetImageBuffer(buffer),
              CVPixelBufferLockBaseAddress(pixels, .readOnly) == kCVReturnSuccess else { return unreadableFrame() }
        defer { CVPixelBufferUnlockBaseAddress(pixels, .readOnly) }
        guard let base = CVPixelBufferGetBaseAddress(pixels) else { return unreadableFrame() }
        let rowBytes = CVPixelBufferGetBytesPerRow(pixels), height = CVPixelBufferGetHeight(pixels)
        let width = CVPixelBufferGetWidth(pixels)
        if numbered {
            let bytes = UnsafeRawBufferPointer(start: base, count: rowBytes * height)
            let frame = KeyMarker.scan(bytes, width: width, height: height, rowBytes: rowBytes)
            lock.lock()
            sequence?.observe(frame: frame, at: shown)
            lock.unlock()
            return
        }
        let used = width * 4
        var current = Data(capacity: used * height)
        for row in 0..<height { current.append(base.advanced(by: row * rowBytes).assumingMemoryBound(to: UInt8.self), count: used) }
        lock.lock()
        delivered += 1
        if current != previous {
            if !previous.isEmpty { times.append(shown) }
            previous = current
        }
        lock.unlock()
    }

    func stream(_ stream: SCStream, didStopWithError error: Error) { lock.lock(); failure = error; lock.unlock() }

    /// The first frame shown at or after `start`, if one has arrived.
    func first(after start: UInt64) -> UInt64? {
        lock.lock(); defer { lock.unlock() }
        return times.first { $0 >= start }
    }

    var latest: UInt64 { lock.lock(); defer { lock.unlock() }; return times.last ?? 0 }
    var count: Int { lock.lock(); defer { lock.unlock() }; return times.count }
}

let timebase: mach_timebase_info_data_t = {
    var value = mach_timebase_info_data_t()
    mach_timebase_info(&value)
    return value
}()
func milliseconds(_ ticks: UInt64) -> Double { Double(ticks) * Double(timebase.numer) / Double(timebase.denom) / 1e6 }
func sleepMs(_ ms: Double) { usleep(useconds_t(ms * 1000)) }

func key(_ code: CGKeyCode, to pid: pid_t, flags: CGEventFlags = []) {
    let source = CGEventSource(stateID: .hidSystemState)
    for down in [true, false] {
        guard let event = CGEvent(keyboardEventSource: source, virtualKey: code, keyDown: down) else { continue }
        event.flags = flags
        event.postToPid(pid)
        usleep(1500)
    }
}

struct ScreenRun: Encodable {
    struct Sample: Encodable {
        let index: Int
        let posted: UInt64
        let displayed: UInt64
    }
    let delayMicroseconds: UInt16
    let trialID: UInt32
    let numer = timebase.numer
    let denom = timebase.denom
    var samples: [Sample] = []

    func checkInterval(from start: UInt64, to end: UInt64, minimumMicroseconds: UInt16 = 0) throws {
        guard numer > 0, denom > 0, end >= start else { throw KeyMarker.Failure.sequence }
        // One second scaled by any UInt32 denominator fits UInt64, so overflow always exceeds the limit.
        let (scaled, overflow) = (end - start).multipliedReportingOverflow(by: UInt64(numer))
        guard !overflow, scaled <= 1_000_000_000 * UInt64(denom) else { throw KeyMarker.Failure.timeout }
        guard scaled >= UInt64(minimumMicroseconds) * 1_000 * UInt64(denom) else { throw KeyMarker.Failure.hold }
    }
}

func measureScreen(pid: pid_t, count: Int, frames: Frames, frontmost: () -> Bool) throws -> ScreenRun {
    let waiting = mach_absolute_time()
    while try !frames.snapshot().ready || !frontmost() {
        if milliseconds(mach_absolute_time() - waiting) > 10_000 {
            throw frontmost() ? KeyMarker.Failure.capture : KeyMarker.Failure.focus
        }
        sleepMs(20)
    }
    guard let source = CGEventSource(stateID: .hidSystemState) else { throw KeyMarker.Failure.event }
    let sequence = try frames.snapshot()
    guard let trialID = sequence.trialID else { throw KeyMarker.Failure.trial }
    var result = ScreenRun(delayMicroseconds: sequence.delay, trialID: trialID)
    for index in 1...count {
        sleepMs(Double.random(in: 90...210))
        guard let down = CGEvent(keyboardEventSource: source, virtualKey: 0, keyDown: true),
              let up = CGEvent(keyboardEventSource: source, virtualKey: 0, keyDown: false)
        else { throw KeyMarker.Failure.event }
        down.flags = []
        up.flags = []
        guard frontmost() else { throw KeyMarker.Failure.focus }
        let prior = try frames.snapshot()
        guard prior.canPost(index) else { throw KeyMarker.Failure.sequence }
        let start = mach_absolute_time()
        guard start > prior.latestDisplayTime else { throw KeyMarker.Failure.sequence }
        down.postToPid(pid)
        up.postToPid(pid)
        while true {
            if let shown = try frames.snapshot().response(to: index, since: start) {
                // The JSON reader requires exact JavaScript integers for both timestamps.
                guard shown > start, shown < 1 << 53 else { throw KeyMarker.Failure.sequence }
                try result.checkInterval(from: start, to: shown, minimumMicroseconds: result.delayMicroseconds)
                guard frontmost() else { throw KeyMarker.Failure.focus }
                result.samples.append(.init(index: index, posted: start, displayed: shown))
                break
            }
            try result.checkInterval(from: start, to: mach_absolute_time())
            sleepMs(1)
        }
    }
    return result
}

private func visibleWindows() -> [[String: Any]] {
    CGWindowListCopyWindowInfo([.optionOnScreenOnly, .excludeDesktopElements], kCGNullWindowID) as? [[String: Any]] ?? []
}

func targetInFront(_ list: [[String: Any]], pid: pid_t, id: UInt32, titleHeight: CGFloat, sameFocus: () -> Bool) -> Bool {
    func bounds(_ row: [String: Any]) -> CGRect? {
        guard let values = row[kCGWindowBounds as String] as? [String: Any] else { return nil }
        return CGRect(dictionaryRepresentation: values as CFDictionary)
    }
    var normal = list.lazy.filter { ($0[kCGWindowLayer as String] as? Int) == 0 }.makeIterator()
    guard let first = normal.next(), first[kCGWindowOwnerPID as String] as? pid_t == pid,
          let number = first[kCGWindowNumber as String] as? UInt32 else { return false }
    if number == id { return true }

    // Screen capture can add a normal-level window over the title bar while the terminal keeps focus.
    guard titleHeight > 0, let target = normal.next(),
          target[kCGWindowOwnerPID as String] as? pid_t == pid,
          target[kCGWindowNumber as String] as? UInt32 == id,
          let frame = bounds(target), let overlay = bounds(first),
          !overlay.isEmpty, frame.height > titleHeight else { return false }
    let title = CGRect(x: frame.minX, y: frame.minY, width: frame.width, height: titleHeight)
    return title.contains(overlay) && sameFocus()
}

private func focusedWindow(_ app: AXUIElement) -> AXUIElement? {
    var front: CFTypeRef?
    var window: CFTypeRef?
    guard AXUIElementCopyAttributeValue(app, kAXFrontmostAttribute as CFString, &front) == .success,
          front as? Bool == true,
          AXUIElementCopyAttributeValue(app, kAXFocusedWindowAttribute as CFString, &window) == .success,
          let window, CFGetTypeID(window) == AXUIElementGetTypeID() else { return nil }
    return (window as! AXUIElement)
}

func captureConfig(_ size: CGSize, scale: Float, numbered: Bool) -> SCStreamConfiguration {
    let config = SCStreamConfiguration()
    let area = CGRect(x: 14, y: 44, width: size.width - 28, height: size.height - 60)
    config.sourceRect = area
    // Downsampling blends adjacent marker colors into gaps the decoder must reject.
    let pixels = numbered ? CGFloat(scale) : 1
    config.width = Int((area.width * pixels).rounded())
    config.height = Int((area.height * pixels).rounded())
    if numbered { config.captureResolution = .best }
    config.pixelFormat = kCVPixelFormatType_32BGRA
    config.minimumFrameInterval = CMTime(value: 1, timescale: 240)
    config.queueDepth = 8
    config.showsCursor = false
    return config
}

@main
struct Latency {
    static func main() async {
        let args = CommandLine.arguments
        do {
            let trial = try KeyMarker.trial(for: args)
            if args.dropFirst().first == "target" {
                guard let trial else { throw KeyMarker.Failure.trial }
                try KeyMarker.target(delay: trial.delay, trialID: trial.id)
                return
            }
            if args.count == 2, args[1] == "access" {
                print("screen=\(CGPreflightScreenCaptureAccess()) post=\(CGPreflightPostEventAccess())")
                return
            }
            if args.count >= 2, args[1] == "quit" {
                guard args.count == 3, let pid = pid_t(args[2]), pid > 0, CGPreflightPostEventAccess() else {
                    throw KeyMarker.Failure.input
                }
                key(12, to: pid)
                return
            }
            _ = CGMainDisplayID()
            let content = try await SCShareableContent.excludingDesktopWindows(false, onScreenWindowsOnly: true)
            if args.count >= 2, args[1] == "probe" {
                print("screen capture allowed: windows=\(content.windows.count) trusted=\(AXIsProcessTrusted())")
                return
            }
            if args.count >= 3, args[1] == "list", let pid = pid_t(args[2]) {
                for w in content.windows where w.owningApplication?.processID == pid {
                    print("\(w.windowID)|\(w.title ?? "")|layer=\(w.windowLayer)|onscreen=\(w.isOnScreen)|\(Int(w.frame.width))x\(Int(w.frame.height))")
                }
                return
            }
            let screen = trial != nil
            guard args.count >= 6, screen || args[1] == "run", let pid = pid_t(args[2]), let windowID = UInt32(args[3]), let count = Int(args[4]) else {
                print("usage: key-latency screen <pid> <window-id> <count> <new-output.json> <delay-us> <trial-id> or run <pid> <window-id> <count> <out-file> [prelude]")
                exit(2)
            }
            if screen {
                guard (1...255).contains(count), pid > 0, CGPreflightPostEventAccess(),
                      !FileManager.default.fileExists(atPath: args[5])
                else { throw KeyMarker.Failure.input }
            }
            guard let window = content.windows.first(where: { $0.windowID == windowID && $0.owningApplication?.processID == pid }) else {
                print("ERROR window \(windowID) of pid \(pid) not found"); exit(1)
            }
            let filter = SCContentFilter(desktopIndependentWindow: window)
            let config = captureConfig(window.frame.size, scale: filter.pointPixelScale, numbered: screen)
            let frames = Frames(trial: trial)
            let stream = SCStream(filter: filter, configuration: config, delegate: frames)
            try stream.addStreamOutput(frames, type: .screen, sampleHandlerQueue: DispatchQueue(label: "frames", qos: .userInteractive))
            let app = AXUIElementCreateApplication(pid)
            func exactTarget() -> Bool {
                targetInFront(visibleWindows(), pid: pid, id: windowID, titleHeight: 0, sameFocus: { false })
            }
            // Bind the Accessibility window to the unobstructed window ID before capture adds any chrome.
            var verified: AXUIElement?
            if screen && AXIsProcessTrusted() {
                let start = mach_absolute_time()
                repeat {
                    if exactTarget(), let original = focusedWindow(app), exactTarget() {
                        verified = original
                        break
                    }
                    sleepMs(20)
                } while milliseconds(mach_absolute_time() - start) < 2_000
            }
            try await stream.startCapture()
            if !screen { sleepMs(800) }

            func frontmost() -> Bool {
                targetInFront(visibleWindows(), pid: pid, id: windowID, titleHeight: screen ? config.sourceRect.minY : 0) {
                    guard let verified, let current = focusedWindow(app) else { return false }
                    return CFEqual(verified, current)
                }
            }
            if screen {
                do {
                    let run = try measureScreen(pid: pid, count: count, frames: frames, frontmost: frontmost)
                    try await stream.stopCapture()
                    guard try frames.snapshot().canPost(count + 1) else { throw KeyMarker.Failure.sequence }
                    let bytes = try JSONEncoder().encode(run)
                    try bytes.write(to: URL(fileURLWithPath: args[5]), options: .withoutOverwriting)
                    print("Verified marker responses", run.samples.count)
                } catch {
                    if case KeyMarker.Failure.focus = error {
                        print("Focus at capture start verified by Accessibility:", verified != nil)
                    }
                    try? await stream.stopCapture()
                    throw error
                }
                return
            }
            func quiet(_ ms: Double) {
                // Wait until no frame has been shown for `ms`.
                var waited = 0.0
                while waited < 3000 {
                    let last = frames.latest
                    if last == 0 || milliseconds(mach_absolute_time() &- last) >= ms { return }
                    sleepMs(10); waited += 10
                }
            }
            guard frontmost() else { print("ERROR pid \(pid) is not frontmost"); exit(1) }
            // Optional prelude: type a command and Return, for example "cat".
            if args.count >= 7 {
                let codes: [Character: CGKeyCode] = ["a": 0, "c": 8, "t": 17]
                for ch in args[6] { if let code = codes[ch] { key(code, to: pid); sleepMs(40) } }
                key(36, to: pid); sleepMs(600)
            }
            let env = ProcessInfo.processInfo.environment
            let quietMs = Double(env["LAT_QUIET"] ?? "") ?? 150
            let gapMin = Double(env["LAT_GAP_MIN"] ?? "") ?? 90, gapMax = Double(env["LAT_GAP_MAX"] ?? "") ?? 210
            var samples: [Double] = [], misses = 0, aborted = false
            for i in 0..<count {
                guard frontmost() else { aborted = true; break }
                if frames.stopped != nil { aborted = true; break }
                quiet(quietMs)
                let start = mach_absolute_time()
                key(0, to: pid)
                var shown: UInt64?
                var waited = 0.0
                while waited < 400 {
                    shown = frames.first(after: start)
                    if shown != nil { break }
                    sleepMs(1); waited += 1
                }
                if let shown { samples.append(milliseconds(shown &- start)) } else { misses += 1 }
                // A line longer than the terminal driver's limit stops echoing, so end it now and then.
                if i % 40 == 39 { quiet(150); key(36, to: pid); sleepMs(120) }
                sleepMs(Double.random(in: gapMin...gapMax))
            }
            try? await stream.stopCapture()
            try samples.map { String(format: "%.3f", $0) }.joined(separator: "\n").write(toFile: args[5], atomically: true, encoding: .utf8)
            let sorted = samples.sorted()
            func pct(_ p: Double) -> Double { sorted.isEmpty ? 0 : sorted[min(sorted.count - 1, Int(Double(sorted.count) * p))] }
            let mean = sorted.isEmpty ? 0 : sorted.reduce(0, +) / Double(sorted.count)
            print(String(format: "keys=%d changed_frames=%d delivered=%d misses=%d aborted=%@ mean=%.2f p50=%.2f p90=%.2f p99=%.2f min=%.2f max=%.2f",
                         samples.count, frames.count, frames.delivered, misses, aborted ? "yes" : "no", mean, pct(0.5), pct(0.9), pct(0.99), sorted.first ?? 0, sorted.last ?? 0))
        } catch {
            print("ERROR \(error.localizedDescription)")
            exit(1)
        }
    }
}
