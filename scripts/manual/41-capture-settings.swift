// swiftc -O scripts/manual/41-capture-settings.swift -o /tmp/settings-capture
// /tmp/settings-capture PID X Y WIDTH HEIGHT >> runs.jsonl
//
// On a quiet Mac alternate five or more fresh pairs of release copies from 18-make-verify-copy.sh.
// Follow _docs/05-infrastructure.md for scratch homes, identical configs, defaults backup and restore,
// and PID-only quit. Start with -com.yenchat.yen.settings.lastPane appearance and Settings unopened.
// In an untimed pass per version locate a tight rectangle of visible controls common to both inspector
// locations in main-display points from top left. Exclude preview, switcher and animated content.
// Keep geometry fixed. Bring the copy forward during the four-second countdown. Leave it untouched.
// The endpoint estimates first usable display by matching those controls to their settled pixels.
// AX checks the final selection separately. Neither title change nor AX response time ends the timer.
// Retain the JSONL and a separate untimed sample profile. Analyze with 41-settings-latency.ts.

import Foundation

func fail(_ message: String) -> Never {
    print("{\"error\":\"\(message)\"}")
    exit(1)
}

struct Frame: Decodable {
    let ticks: UInt64
    let pixels: [UInt8]

    func distance(_ other: Frame) -> Double {
        guard pixels.count == other.pixels.count, !pixels.isEmpty else { fail("Invalid crop") }
        var sum = 0
        for i in pixels.indices { sum += abs(Int(pixels[i]) - Int(other.pixels[i])) }
        return Double(sum) / Double(pixels.count)
    }
}

func evidence(_ samples: [Frame], start: UInt64, pane: String) -> [String: Any] {
    guard let before = samples.last(where: { $0.ticks < start }), let settled = samples.last,
          settled.ticks > start, let high = settled.pixels.max(), let low = settled.pixels.min() else {
        fail("Capture timeout or missing baseline")
    }
    var clock = mach_timebase_info_data_t()
    mach_timebase_info(&clock)
    let frames = samples.filter { $0.ticks > start }.map {
        [Double($0.ticks - start) * Double(clock.numer) / Double(clock.denom) / 1e6, $0.distance(settled)]
    }
    return ["title": pane, "selected": pane, "enabled": true, "baseline": before.distance(settled),
            "contrast": Int(high) - Int(low), "frames": frames]
}

#if SETTINGS_LATENCY_FIXTURE
let samples = try JSONDecoder().decode([Frame].self, from: FileHandle.standardInput.readDataToEndOfFile())
let result = evidence(samples, start: 100, pane: "Appearance")
print(String(decoding: try JSONSerialization.data(withJSONObject: result), as: UTF8.self))
#else
import AppKit
import ScreenCaptureKit
import Security

func verify(_ pid: pid_t) -> NSRunningApplication {
    let rule = """
    anchor apple generic and identifier "com.yenchat.yenverify" and
    certificate leaf[subject.OU] = "GRNGR33Z8A" and certificate leaf[field.1.2.840.113635.100.6.1.13] exists
    """
    var requirement: SecRequirement?
    var code: SecCode?
    guard pid > 0, let app = NSRunningApplication(processIdentifier: pid),
          app.bundleIdentifier == "com.yenchat.yenverify", app.executableURL?.lastPathComponent == "yenverify",
          SecRequirementCreateWithString(rule as CFString, [], &requirement) == errSecSuccess, let requirement,
          SecCodeCopyGuestWithAttributes(nil, [kSecGuestAttributePid: pid] as CFDictionary, [], &code) == errSecSuccess,
          let code, SecCodeCheckValidity(code, [], requirement) == errSecSuccess else {
        fail("Expected a running Developer ID signed YENVerify PID")
    }
    return app
}

func attr(_ element: AXUIElement, _ key: String) -> CFTypeRef? {
    var result: CFTypeRef?
    guard AXUIElementCopyAttributeValue(element, key as CFString, &result) == .success else { return nil }
    return result
}

func radio(_ element: AXUIElement, _ pane: String) -> AXUIElement? {
    if attr(element, "AXRole") as? String == "AXRadioButton",
       attr(element, "AXTitle") as? String == pane || attr(element, "AXDescription") as? String == pane {
        return element
    }
    for child in attr(element, "AXChildren") as? [AXUIElement] ?? [] {
        if let found = radio(child, pane) { return found }
    }
    return nil
}

struct Target {
    let app: NSRunningApplication
    let ax: AXUIElement
    let region: CGRect

    func check(_ pane: String?) -> AXUIElement {
        let windows = CGWindowListCopyWindowInfo([.optionOnScreenOnly, .excludeDesktopElements], 0) as? [[String: Any]]
        let front = windows?.first { $0[kCGWindowLayer as String] as? Int == 0 }
        guard !app.isTerminated, front?[kCGWindowOwnerPID as String] as? pid_t == app.processIdentifier,
              let all = attr(ax, "AXWindows") as? [AXUIElement],
              let focus = attr(ax, "AXFocusedWindow"), CFGetTypeID(focus) == AXUIElementGetTypeID() else {
            fail("Lost verify focus or AX access")
        }
        let window = focus as! AXUIElement
        let titles = ["Appearance", "General", "Dictation", "Notifications", "Shortcuts", "YEN Settings"]
        let settings = all.filter { titles.contains(attr($0, "AXTitle") as? String ?? "") }
        guard let pane else {
            guard settings.isEmpty, all.count == 1 else { fail("Start from one terminal with Settings closed") }
            return window
        }
        guard settings.count == 1, CFEqual(settings[0], window), attr(window, "AXTitle") as? String == pane,
              let button = radio(window, pane), attr(button, "AXValue") as? Int == 1,
              attr(button, "AXEnabled") as? Bool == true,
              let bounds = front?[kCGWindowBounds as String] as? NSDictionary,
              CGRect(dictionaryRepresentation: bounds)?.contains(region) == true else {
            fail("Expected selected enabled pane and inspector within focused Settings")
        }
        return window
    }

    func command(_ key: CGKeyCode) {
        for down in [true, false] {
            guard let event = CGEvent(keyboardEventSource: nil, virtualKey: key, keyDown: down) else { fail("Key creation failed") }
            event.flags = .maskCommand
            event.postToPid(app.processIdentifier)
            usleep(1500)
        }
    }
}

final class Frames: NSObject, SCStreamOutput, SCStreamDelegate, @unchecked Sendable {
    let queue = DispatchQueue(label: "settings.frames", qos: .userInteractive)
    var samples = [Frame]()

    func stream(_ stream: SCStream, didStopWithError error: Error) { fail("Stream stopped") }

    func stream(_ stream: SCStream, didOutputSampleBuffer buffer: CMSampleBuffer, of type: SCStreamOutputType) {
        guard type == .screen,
              let all = CMSampleBufferGetSampleAttachmentsArray(buffer, createIfNecessary: false) as? [[SCStreamFrameInfo: Any]],
              let info = all.first, let status = info[.status] as? Int, SCFrameStatus(rawValue: status) == .complete,
              let ticks = info[.displayTime] as? UInt64, let image = CMSampleBufferGetImageBuffer(buffer) else { return }
        guard samples.count < 1024, CVPixelBufferLockBaseAddress(image, .readOnly) == kCVReturnSuccess else { fail("Capture overflow") }
        defer { CVPixelBufferUnlockBaseAddress(image, .readOnly) }
        guard let base = CVPixelBufferGetBaseAddress(image) else { fail("No pixels") }
        let width = CVPixelBufferGetWidth(image), height = CVPixelBufferGetHeight(image)
        var pixels = [UInt8]()
        pixels.reserveCapacity(width * height)
        for y in 0..<height {
            let row = base.advanced(by: y * CVPixelBufferGetBytesPerRow(image)).assumingMemoryBound(to: UInt8.self)
            for x in 0..<width { pixels.append(row[4 * x + 1]) }
        }
        samples.append(Frame(ticks: ticks, pixels: pixels))
    }
}

func measure(_ target: Target, filter: SCContentFilter, switching: Bool) async throws -> [String: Any] {
    let config = SCStreamConfiguration()
    config.sourceRect = target.region
    config.width = Int(target.region.width)
    config.height = Int(target.region.height)
    config.pixelFormat = kCVPixelFormatType_32BGRA
    config.minimumFrameInterval = CMTime(value: 1, timescale: 240)
    config.queueDepth = 8
    config.showsCursor = false
    let frames = Frames()
    let stream = SCStream(filter: filter, configuration: config, delegate: frames)
    try stream.addStreamOutput(frames, type: .screen, sampleHandlerQueue: frames.queue)
    try await stream.startCapture()
    try await Task.sleep(for: .milliseconds(600))
    let window = target.check(switching ? "Appearance" : nil)
    let button = switching ? radio(window, "General") : nil
    guard frames.queue.sync(execute: { !frames.samples.isEmpty }) else { fail("Baseline timeout") }
    let start = mach_absolute_time()
    if switching {
        guard let button, AXUIElementPerformAction(button, kAXPressAction as CFString) == .success else {
            fail("General press failed")
        }
    } else {
        target.command(43)
    }
    try await Task.sleep(for: .milliseconds(2200))
    try await stream.stopCapture()
    let pane = switching ? "General" : "Appearance"
    _ = target.check(pane)
    return evidence(frames.queue.sync { frames.samples }, start: start, pane: pane)
}

func host(_ path: String, _ args: [String]) throws -> String {
    let command = Process(), pipe = Pipe()
    command.executableURL = URL(fileURLWithPath: path)
    command.arguments = args
    command.standardOutput = pipe
    try command.run()
    command.waitUntilExit()
    let result = String(decoding: pipe.fileHandleForReading.readDataToEndOfFile(), as: UTF8.self)
    guard command.terminationStatus == 0, !result.isEmpty else { fail("Missing host evidence") }
    return result.trimmingCharacters(in: .whitespacesAndNewlines)
}

struct Capture {
    static func main() async {
        do {
            let result = try await run()
            print(String(decoding: try JSONSerialization.data(withJSONObject: result), as: UTF8.self))
        } catch {
            FileHandle.standardError.write(Data("\(error)\n".utf8))
            fail("Capture failed")
        }
    }

    static func run() async throws -> [String: Any] {
        let args = CommandLine.arguments.dropFirst()
        let numbers = args.compactMap { Int($0) }
        guard args.count == 5, numbers.count == 5, let pid = pid_t(exactly: numbers[0]),
              (32...400).contains(numbers[3]), (24...200).contains(numbers[4]) else {
            fail("Pass PID X Y WIDTH HEIGHT with a 32-400 by 24-200 point inspector crop")
        }
        let app = verify(pid)
        let region = CGRect(x: numbers[1], y: numbers[2], width: numbers[3], height: numbers[4])
        guard let url = app.bundleURL, let bundle = Bundle(url: url),
              let version = bundle.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String,
              ["1.313","2.000"].contains(version), let launch = app.launchDate,
              AXIsProcessTrusted(), CGPreflightPostEventAccess(), CGPreflightScreenCaptureAccess(),
              let cores = Int(try host("/usr/sbin/sysctl", ["-n","hw.ncpu"])) else {
            fail("Check version, permissions and host")
        }
        let content = try await SCShareableContent.excludingDesktopWindows(true, onScreenWindowsOnly: true)
        guard let display = content.displays.first(where: { $0.displayID == CGMainDisplayID() }),
              display.frame.contains(region), let owner = content.applications.first(where: { $0.processID == pid }) else {
            fail("Expected verify copy on main display")
        }
        let filter = SCContentFilter(display: display, including: [owner], exceptingWindows: [])
        let target = Target(app: app, ax: AXUIElementCreateApplication(pid), region: region)
        FileHandle.standardError.write(Data("Bring YENVerify forward within four seconds.\n".utf8))
        try await Task.sleep(for: .seconds(4))
        let load = try host("/usr/bin/uptime", [])
        let open = try await measure(target, filter: filter, switching: false)
        _ = target.check("Appearance")
        target.command(13)
        try await Task.sleep(for: .seconds(2))
        _ = target.check(nil)
        let reopen = try await measure(target, filter: filter, switching: false)
        let switched = try await measure(target, filter: filter, switching: true)
        return ["pid": pid, "version": version, "launch": launch.timeIntervalSince1970, "load": load,
                "cores": cores, "region": numbers.dropFirst().map(String.init).joined(separator: ","),
                "open": open, "reopen": reopen, "switchPane": switched]
    }
}

await Capture.main()
#endif
