import CoreGraphics
import CoreMedia
import CoreVideo
import Foundation
import ScreenCaptureKit

struct MarkerReplay {
    struct Band {
        var index: UInt32 = 0
        var x = 6
        var y = 3
        var height = 6
        var cell = 2
        var delay: UInt32 = 8333
        var trial: UInt32 = 0
    }

    var sequence = KeySequence(delay: 8333)

    static func pixels(_ bands: [Band], width: Int) -> [UInt8] {
        let height = 21, stride = width * 4 + 24
        var bytes = [UInt8](repeating: 0, count: height * stride)
        for band in bands {
            let payload = band.delay << 8 | band.index
            for y in band.y..<(band.y + band.height) where (0..<height).contains(y) {
                for x in band.x..<(band.x + 49 * band.cell) where (0..<width).contains(x) {
                    let column = (x - band.x) / band.cell
                    let offset = y * stride + x * 4
                    let bit = column / 2
                    if column % 2 == 1 {
                        bytes[offset + (payload & (1 << (23 - bit)) == 0 ? 2 : 1)] = 255
                    } else if column > 0 && band.trial & (1 << (24 - bit)) != 0 {
                        bytes[offset + 1] = 255
                        bytes[offset + 2] = 255
                    } else {
                        bytes[offset] = 255
                    }
                    bytes[offset + 3] = 255
                }
            }
        }
        return bytes
    }

    mutating func show(_ bands: [Band], at time: UInt64, width: Int = 212) {
        let height = 21, stride = width * 4 + 24
        Self.pixels(bands, width: width).withUnsafeBytes {
            sequence.observe(frame: KeyMarker.scan($0, width: width, height: height, rowBytes: stride), at: time)
        }
    }

    mutating func replay(_ name: String) -> String {
        if name.hasPrefix("pixels ") {
            let config = captureConfig(CGSize(width: 964, height: 656),
                                       scale: name == "pixels standard" ? 1 : 2, numbered: name != "pixels legacy")
            guard config.sourceRect == CGRect(x: 14, y: 44, width: 936, height: 596) else { return "wrong crop" }
            return "\(config.width)x\(config.height)"
        }
        if name.hasPrefix("focus ") { return focusReplay(name) }
        if CommandLine.arguments.count == 7 { return ObserverReplay.run(name) }
        let first = Band(), next = Band(index: 1)
        let id: UInt32 = 0x800001
        let tagged = Band(trial: id)
        if name.hasPrefix("trial ") { sequence = KeySequence(delay: 8333, trialID: id) }
        switch name {
        case "wire colors":
            let blue = "\u{1B}[48;2;0;0;255m ", yellow = "\u{1B}[48;2;255;255;0m "
            for tag: UInt32? in [nil, 1, 0x800001, 0xffffff] {
                for index in [0, 1, 150, 255] {
                    var expected = "\u{1B}[6;4H" + blue
                    for bit in (0..<24).reversed() {
                        let green = ((8333 * 256 + index) >> bit) & 1 != 0
                        expected += green ? "\u{1B}[48;2;0;255;0m " : "\u{1B}[48;2;255;0;0m "
                        expected += ((tag ?? 0) >> bit) & 1 == 0 ? blue : yellow
                    }
                    guard KeyMarker.frame(delay: 8333, index: index, trialID: tag) == expected else {
                        return tag == nil ? "legacy mismatch" : "tag mismatch"
                    }
                }
            }
            return "exact"
        case "target arguments", "screen arguments":
            let prefix = name == "target arguments"
                ? ["tool", "target"] : ["tool", "screen", "1", "2", "150", "out"]
            for tail in [["0"], ["0", "0"], ["8333", "01"], ["1", "16777216"],
                         ["1", "1", "2"], ["65536", "1"]] {
                do {
                    _ = try KeyMarker.trial(for: prefix + tail)
                    return "accepted " + tail.joined(separator: " ")
                } catch KeyMarker.Failure.trial, KeyMarker.Failure.input { continue }
                catch { return "wrong error" }
            }
            for (delay, id) in [(0, 1), (8333, 42), (65535, 0xffffff)] {
                guard let trial = try? KeyMarker.trial(for: prefix + [String(delay), String(id)]),
                      trial.delay == UInt16(delay), trial.id == UInt32(id) else { return "bad trial" }
            }
            return "valid"
        case "trial full sequence":
            for i in 0...150 {
                show([Band(index: UInt32(i), trial: id)], at: UInt64(2 * i + 10))
                guard sequence.canPost(i + 1) else { return "lost" }
            }
            return "complete"
        case "trial initial": show([tagged], at: 10)
        case "trial wrong first": show([Band(trial: id ^ 1)], at: 10)
        case "trial untagged first": show([first], at: 10)
        case "trial wrong response":
            show([tagged], at: 10)
            show([Band(index: 1, trial: id ^ 0x800000)], at: 30)
        case "trial untagged response":
            show([tagged], at: 10)
            show([next], at: 30)
        case "trial second session nearby":
            show([tagged], at: 10)
            show([Band(index: 1, trial: id), Band(index: 1, x: 110, trial: id ^ 1)], at: 30)
        case "trial old then new":
            show([tagged], at: 10)
            show([tagged], at: 21)
            show([Band(index: 1, trial: id)], at: 30)
        case "trial every ID bit":
            for bit in 0..<24 {
                sequence = KeySequence(delay: 8333, trialID: id)
                show([tagged], at: 10)
                guard sequence.ready else { return "lost" }
                show([Band(index: 1, trial: id ^ (1 << bit))], at: 30)
                guard sequence.invalid else { return "collision" }
            }
        case "legacy sees tagged": show([tagged], at: 10)
        case "trial maximum":
            sequence = KeySequence(delay: 8333, trialID: 0xffffff)
            show([Band(trial: 0xffffff)], at: 10)
        case "trial argument range":
            for bad in ["", "0", "-1", "16777216", "42x", "0042"] {
                if (try? KeyMarker.parseTrial(bad)) != nil { return "accepted invalid ID" }
            }
            for valid in [1, 42, 0xffffff] as [UInt32] {
                guard (try? KeyMarker.parseTrial(String(valid))) == valid else { return "rejected ID" }
            }
            return "valid"
        case "blank then complete": show([], at: 9); show([first], at: 10)
        case "left clip": show([Band(x: -1)], at: 10)
        case "right clip": show([Band(x: 115)], at: 10)
        case "top clip": show([Band(y: -1)], at: 10)
        case "bottom clip": show([Band(y: 16)], at: 10)
        case "two identical markers": show([first, Band(x: 110)], at: 10)
        case "two payloads": show([first, Band(index: 1, x: 110)], at: 10)
        case "two vertical bands": show([first, Band(y: 13)], at: 10)
        case "thin band between scan rows": show([Band(y: 5, height: 2)], at: 10)
        case "full sequence":
            for i in 0...150 {
                show([Band(index: UInt32(i))], at: UInt64(2 * i + 10))
                guard sequence.canPost(i + 1) else { return "lost" }
            }
            return "complete"
        default:
            show([first], at: 10)
            guard sequence.ready else { return "no calibration" }
            switch name {
            case "horizontal shift": show([Band(index: 1, x: 7)], at: 30)
            case "vertical shift": show([Band(index: 1, y: 4)], at: 30)
            case "same origin shorter band": show([Band(index: 1, height: 5)], at: 30)
            case "different width": show([Band(index: 1, cell: 3)], at: 30)
            case "changed frame size": show([next], at: 30, width: 213)
            case "duplicate on response row": show([next, Band(index: 1, x: 110)], at: 30)
            case "duplicate on other row": show([next, Band(index: 1, y: 13)], at: 30)
            case "duplicate between scan rows": show([next, Band(index: 1, y: 13, height: 2)], at: 30)
            case "old frame": show([first], at: 30)
            case "old then new": show([first], at: 21); show([next], at: 30); show([next], at: 40)
            case "predates post": show([next], at: 19); show([next], at: 30)
            case "same tick as post": show([next], at: 20)
            case "old after new": show([next], at: 30); show([first], at: 40)
            case "loss then recovery": show([], at: 25); show([next], at: 30)
            case "different delay": show([Band(index: 1, delay: 0)], at: 30)
            default: return "unknown"
            }
        }
        if sequence.invalid { return "invalid" }
        if let reply = sequence.response(to: 1, since: 20) { return "response \(reply)" }
        return sequence.ready ? "ready" : "waiting"
    }
}

// No event source or key dispatch. The observer still executes its real sampling loop.
struct CGEventSource {
    init?(stateID: CGEventSourceStateID) {}
}

final class CGEvent {
    private let down: Bool
    var flags: CGEventFlags = []
    init?(keyboardEventSource: CGEventSource?, virtualKey: CGKeyCode, keyDown: Bool) { down = keyDown }
    func postToPid(_ pid: pid_t) {
        if down { ObserverReplay.onKey() }
    }
}

func mach_absolute_time() -> UInt64 { ObserverReplay.now }
func mach_timebase_info(_ value: inout mach_timebase_info_data_t) {
    value = ObserverReplay.clock
}
@discardableResult func usleep(_ duration: useconds_t) -> Int32 { 0 }

enum ObserverReplay {
    static var now: UInt64 = 0
    static var onKey: () -> Void = { fatalError("unexpected post") }
    static let clock: mach_timebase_info_data_t = {
        let args = CommandLine.arguments
        guard args.count == 7 else { return .init(numer: 125, denom: 3) }
        return .init(numer: UInt32(args[2])!, denom: UInt32(args[3])!)
    }()
    // No display, window, output registration or startCapture.
    static let stream = SCStream(filter: SCContentFilter(), configuration: SCStreamConfiguration(), delegate: nil)

    private static func sample(_ band: MarkerReplay.Band?, at time: UInt64?, status: SCFrameStatus = .complete) -> CMSampleBuffer {
        var buffer: CMSampleBuffer?
        var timing = CMSampleTimingInfo(duration: .invalid, presentationTimeStamp: .zero, decodeTimeStamp: .invalid)
        if let band {
            let width = 212, height = 21, stride = width * 4 + 24
            var pixels: CVPixelBuffer?
            precondition(CVPixelBufferCreate(nil, width, height, kCVPixelFormatType_32BGRA, nil, &pixels) == kCVReturnSuccess)
            let image = pixels!
            precondition(CVPixelBufferLockBaseAddress(image, []) == kCVReturnSuccess)
            let base = CVPixelBufferGetBaseAddress(image)!
            MarkerReplay.pixels([band], width: width).withUnsafeBytes { bytes in
                for row in 0..<height {
                    (base + row * CVPixelBufferGetBytesPerRow(image))
                        .copyMemory(from: bytes.baseAddress! + row * stride, byteCount: width * 4)
                }
            }
            precondition(CVPixelBufferUnlockBaseAddress(image, []) == kCVReturnSuccess)
            var description: CMVideoFormatDescription?
            precondition(CMVideoFormatDescriptionCreateForImageBuffer(
                allocator: nil, imageBuffer: image, formatDescriptionOut: &description
            ) == noErr)
            precondition(CMSampleBufferCreateReadyWithImageBuffer(
                allocator: nil, imageBuffer: image, formatDescription: description!, sampleTiming: &timing, sampleBufferOut: &buffer
            ) == noErr)
        } else {
            precondition(CMSampleBufferCreateReady(
                allocator: nil, dataBuffer: nil, formatDescription: nil, sampleCount: 1, sampleTimingEntryCount: 1,
                sampleTimingArray: &timing, sampleSizeEntryCount: 0, sampleSizeArray: nil, sampleBufferOut: &buffer
            ) == noErr)
        }
        let metadata = CMSampleBufferGetSampleAttachmentsArray(buffer!, createIfNecessary: true)! as! [NSMutableDictionary]
        metadata[0][SCStreamFrameInfo.status] = status.rawValue
        if let time { metadata[0][SCStreamFrameInfo.displayTime] = time }
        return buffer!
    }

    private static func statusSample(_ band: MarkerReplay.Band, at time: UInt64, status: Any?) -> CMSampleBuffer {
        let buffer = sample(band, at: time)
        let info = CMSampleBufferGetSampleAttachmentsArray(buffer, createIfNecessary: false)! as! [NSMutableDictionary]
        info[0][SCStreamFrameInfo.status] = status
        return buffer
    }

    static func run(_ mode: String) -> String {
        let args = CommandLine.arguments
        let delay = UInt16(args[4])!, elapsed = UInt64(args[5])!, posted = UInt64(args[6])!
        let frames = Frames(trial: mode == "ordinary" ? nil : .init(delay: delay, id: 42))
        now = posted
        let initial = MarkerReplay.Band(delay: UInt32(delay), trial: 42)
        let alien = MarkerReplay.Band(index: 1, delay: UInt32(delay), trial: 43)
        let reply = MarkerReplay.Band(index: 1, delay: UInt32(delay), trial: 42)
        func send(_ buffer: CMSampleBuffer) {
            frames.stream(stream, didOutputSampleBuffer: buffer, of: .screen)
        }
        if mode == "ordinary-status" {
            let diagnostic = Frames(trial: nil)
            for buffer in [sample(initial, at: 1), statusSample(alien, at: 2, status: nil),
                           statusSample(alien, at: 3, status: -1), sample(reply, at: 4)] {
                diagnostic.stream(stream, didOutputSampleBuffer: buffer, of: .screen)
            }
            guard diagnostic.stopped == nil, diagnostic.delivered == 2, diagnostic.count == 1,
                  diagnostic.first(after: 1) == 4 else { return "changed diagnostic behavior" }
            return "accepted"
        }
        if mode == "status-before-ready" {
            send(statusSample(alien, at: 1, status: nil))
            send(sample(initial, at: 2))
            do { _ = try frames.snapshot(); return "accepted" }
            catch KeyMarker.Failure.sequence { return "sequence" }
            catch { return "unexpected error" }
        }
        if mode == "before-initial" { send(sample(alien, at: nil)) }
        switch mode {
        case "ready-future": send(sample(initial, at: posted + 5))
        case "ready-equal": send(sample(initial, at: posted))
        case "ready-prior": send(sample(initial, at: posted - 1))
        default: send(sample(initial, at: 1))
        }
        switch mode {
        case "repeat-future": send(sample(initial, at: posted + 1))
        case "repeat-equal": send(sample(initial, at: posted))
        case "repeat-prior": send(sample(initial, at: posted - 1))
        default: break
        }
        if mode == "ordinary" {
            send(sample(alien, at: nil))
            send(sample(nil, at: 2))
            send(sample(reply, at: 3))
            guard frames.stopped == nil, frames.delivered == 2, frames.count == 1,
                  frames.first(after: 1) == 3 else { return "changed diagnostic behavior" }
            return "accepted"
        }
        if mode == "before-initial" {
            do { _ = try frames.snapshot(); return "accepted" }
            catch KeyMarker.Failure.sequence { return "sequence" }
            catch { return "unexpected error" }
        }
        guard (try? frames.snapshot().ready) == true else { return "calibration failed" }
        var didPost = false
        onKey = {
            didPost = true
            switch mode {
            case "missing-time": send(sample(alien, at: nil))
            case "missing-image": send(sample(nil, at: posted + 1))
            case "wrong-id": send(sample(alien, at: posted + 1))
            case "audio": frames.stream(stream, didOutputSampleBuffer: sample(alien, at: nil), of: .audio)
            case "idle": send(sample(alien, at: nil, status: .idle))
            case "status-missing": send(statusSample(alien, at: posted + 1, status: nil))
            case "status-malformed": send(statusSample(alien, at: posted + 1, status: "complete"))
            case "status-unknown": send(statusSample(alien, at: posted + 1, status: -1))
            case "old-later": send(sample(initial, at: posted + elapsed + 10))
            case "old-same": send(sample(initial, at: posted + elapsed))
            case "old-earlier": send(sample(initial, at: posted + elapsed - 1))
            case "old-regresses":
                send(sample(initial, at: posted + 2))
                send(sample(initial, at: posted + 1))
            case "repeat-tick":
                send(sample(initial, at: posted + 1))
                send(sample(initial, at: posted + 1))
            case "ready-future", "ready-equal", "ready-prior", "repeat-future", "repeat-equal", "repeat-prior",
                 "reply-regresses", "reply-repeats": break
            case "timing", "lost-before-post", "lost-after-post": break
            default: fatalError("unknown replay")
            }
            send(sample(reply, at: posted + elapsed))
            if mode == "reply-regresses" { send(sample(reply, at: posted + elapsed - 1)) }
            if mode == "reply-repeats" {
                send(sample(reply, at: posted + elapsed))
                send(sample(reply, at: posted + elapsed + 1))
            }
            now = posted + elapsed + 2_000_000_000
        }
        defer { onKey = { fatalError("extra post") } }
        do {
            var checks = 0
            let run = try measureScreen(pid: 0, count: 1, frames: frames) {
                checks += 1
                if mode == "lost-before-post" { return checks < 2 }
                if mode == "lost-after-post" { return !didPost }
                return true
            }
            guard try frames.snapshot().canPost(2), run.samples.count == 1, run.trialID == 42,
                  run.delayMicroseconds == delay, run.numer == clock.numer, run.denom == clock.denom,
                  run.samples[0].index == 1, run.samples[0].posted == posted,
                  run.samples[0].displayed == posted + elapsed else { return "bad receipt" }
            return "accepted"
        } catch KeyMarker.Failure.sequence {
            if !didPost && (mode.hasPrefix("ready-") || mode.hasPrefix("repeat-")) { return "pre-post" }
            return "sequence"
        }
        catch KeyMarker.Failure.hold { return "hold" }
        catch KeyMarker.Failure.focus { return didPost ? "focus after" : "focus before" }
        catch KeyMarker.Failure.timeout { return "timeout" }
        catch { return "unexpected error" }
    }
}

private func focusReplay(_ name: String) -> String {
    func row(_ pid: pid_t, _ id: UInt32, _ rect: CGRect) -> [String: Any] {
        [kCGWindowLayer as String: 0, kCGWindowOwnerPID as String: pid,
         kCGWindowNumber as String: id, kCGWindowBounds as String: rect.dictionaryRepresentation]
    }
    let terminal = row(42, 7, CGRect(x: 0, y: 394, width: 964, height: 656))
    let inset = CGRect(x: 9, y: 404, width: 66, height: 20)
    let buttons = row(42, 8, inset)
    var list = [buttons, terminal]
    switch name {
    case "focus terminal": list = [terminal, buttons]
    case "focus title", "focus changed", "focus diagnostic": break
    case "focus missing": list = [buttons]
    case "focus another app": list[0] = row(44, 8, inset)
    case "focus another terminal": list[0] = row(42, 8, CGRect(x: 0, y: 394, width: 964, height: 656))
    case "focus extra": list.insert(row(42, 9, inset), at: 0)
    case "focus crop": list[0] = row(42, 8, inset.offsetBy(dx: 0, dy: 15))
    case "focus outside": list[0] = row(42, 8, inset.offsetBy(dx: -10, dy: 0))
    case "focus unknown": list[0].removeValue(forKey: kCGWindowBounds as String)
    default: return "invalid case"
    }
    let height: CGFloat = name == "focus diagnostic" ? 0 : 44
    return targetInFront(list, pid: 42, id: 7, titleHeight: height, sameFocus: { name != "focus changed" }) ? "front" : "blocked"
}
