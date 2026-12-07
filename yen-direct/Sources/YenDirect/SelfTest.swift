// The self-test the guest run starts with `--self-test <report file>`
// (scripts/rebuild/79-direct-guest.ts). It shows the window, drives the pane
// in-process the way AppKit would, and writes one JSON report. Keys and mouse
// clicks are NSEvents handed to this app's own NSApplication.sendEvent or
// NSWindow.sendEvent; nothing is posted to the system. The paste reads a
// private named pasteboard, never the general one. The report holds counts,
// booleans, sizes and one digest: no path, user name, host name or screen text.
import AppKit
import CryptoKit
import Darwin
import YenVT

@MainActor
final class SelfTest {
    static let pasteboardName = NSPasteboard.Name("com.yenchat.yendirect.selftest")
    /// The step names, in order; scripts/rebuild/lib/direct-app.ts requires each.
    static let stepNames = ["window", "resize", "typed-command", "selection", "marked-text", "paste", "bitmap",
                            "window-list", "shell-exit", "teardown"]
    static let pasteText = "pasted-one\npasted-two\n"

    private let controller: PaneWindowController
    private let reportPath: String
    private var steps: [[String: Any]] = []
    private var ttyDescriptorsWithPane = 0

    init(controller: PaneWindowController, reportPath: String) {
        self.controller = controller
        self.reportPath = reportPath
    }

    private var view: PaneView { controller.view }
    private var window: NSWindow { controller.window }
    private var pane: Pane { controller.pane }

    func run() {
        // Launched through open while another app is in front, the app may
        // not be active yet: ask once more and wait for the window to be key.
        if !wait(5, { NSApp.isActive && self.window.isKeyWindow }) {
            NSApp.activate(ignoringOtherApps: true)
            window.makeKeyAndOrderFront(nil)
            _ = wait(5) { NSApp.isActive && self.window.isKeyWindow }
        }
        // The shell's first prompt, with bracketed paste on, is the ready signal.
        let ready = wait(20) { (try? self.pane.mode(2004)) == true }
        windowStep(shellReady: ready)
        resizeStep()
        typedCommandStep()
        selectionStep()
        markedTextStep()
        pasteStep()
        bitmapStep()
        windowListStep()
        shellExitStep()
        teardownStep()
        writeReport()
    }

    // MARK: Steps

    private func windowStep(shellReady: Bool) {
        ttyDescriptorsWithPane = Self.ttyDescriptors()
        let visible = window.isVisible
        let key = window.isKeyWindow
        let responder = window.firstResponder === view
        // Key and active are facts, not the pass rule: a guest whose session
        // has another app in front may not let the app activate. The record's
        // routing row reads them.
        record("window", visible && responder && shellReady, [
            "visible": visible,
            "key": key,
            "app_active": NSApp.isActive,
            "first_responder_is_pane": responder,
            "shell_prompt_seen": shellReady,
            "tty_descriptors": ttyDescriptorsWithPane,
        ])
    }

    private func resizeStep() {
        let before = pane.geometry
        let sttyBefore = runAndFind("stty size\r", line: "\(before.rows) \(before.cols)")
        let cell = NSSize(width: Int(before.cellWidth), height: Int(before.cellHeight))
        let target = NSSize(width: CGFloat(before.cols + 10) * cell.width, height: CGFloat(before.rows + 4) * cell.height)
        window.setContentSize(target)
        let resized = wait(5) { self.pane.geometry.cols == before.cols + 10 && self.pane.geometry.rows == before.rows + 4 }
        let after = pane.geometry
        let sttyAfter = runAndFind("stty size\r", line: "\(after.rows) \(after.cols)")
        record("resize", sttyBefore && resized && sttyAfter, [
            "cell_width": Int(before.cellWidth),
            "cell_height": Int(before.cellHeight),
            "cols_before": Int(before.cols),
            "rows_before": Int(before.rows),
            "stty_before_matches": sttyBefore,
            "cols_after": Int(after.cols),
            "rows_after": Int(after.rows),
            "stty_after_matches": sttyAfter,
            "view_width_after": Int(view.bounds.width),
            "view_height_after": Int(view.bounds.height),
        ])
    }

    private func typedCommandStep() {
        let sent = keysSent
        let sentThroughWindow = keysThroughWindow
        let seen = runAndFind("echo direct | tr a-z A-Z\r", line: "DIRECT")
        let total = keysSent - sent
        let throughWindow = keysThroughWindow - sentThroughWindow
        record("typed-command", seen && unmappedCharacters == 0, [
            "key_events": total,
            "output_line_seen": seen,
            "unmapped_characters": unmappedCharacters,
            "key_events_through_application": total - throughWindow,
            "key_events_through_window": throughWindow,
        ])
    }

    private func selectionStep() {
        guard let frame = controller.refresh(),
              let row = frame.text.lastIndex(where: { trimmed($0) == "DIRECT" }) else {
            record("selection", false, ["word_found_on_screen": false])
            return
        }
        let g = pane.geometry
        let point = NSPoint(x: (2.5) * CGFloat(g.cellWidth), y: (CGFloat(row) + 0.5) * CGFloat(g.cellHeight))
        let inWindow = view.convert(point, to: nil)
        let events = doubleClick(at: inWindow)
        for event in events { window.sendEvent(event) }
        let selected = (try? pane.selectionText()) ?? nil
        let clicks = (try? pane.gestureClickCount()) ?? 0
        var facts: [String: Any] = [
            "word_found_on_screen": true,
            "mouse_events": events.count,
            "through": "NSWindow.sendEvent",
            "click_count": clicks,
            "selected_expected_word": selected == "DIRECT",
            "selected_length": selected?.count ?? 0,
        ]
        // A window that is not key takes a click as an activation click and
        // keeps it from the view (acceptsFirstMouse). Then the same events go
        // to the view's own handlers, recorded apart, so the record shows the
        // gesture and the activation gap separately.
        let windowRoute = selected == "DIRECT" && clicks == 2
        var viewRoute = false
        if !windowRoute && !window.isKeyWindow {
            let later = doubleClick(at: inWindow)
            for event in later {
                if event.type == .leftMouseDown { view.mouseDown(with: event) } else { view.mouseUp(with: event) }
            }
            let viewSelected = (try? pane.selectionText()) ?? nil
            let viewClicks = (try? pane.gestureClickCount()) ?? 0
            facts["view_route_click_count"] = viewClicks
            facts["view_route_selected_expected_word"] = viewSelected == "DIRECT"
            viewRoute = viewSelected == "DIRECT" && viewClicks == 2
        }
        facts["route"] = windowRoute ? "window" : viewRoute ? "view" : "none"
        record("selection", windowRoute || viewRoute, facts)
    }

    /// Press, release, press, release at one window point, the second pair a double click.
    private func doubleClick(at point: NSPoint) -> [NSEvent] {
        let t = ProcessInfo.processInfo.systemUptime
        let types: [NSEvent.EventType] = [.leftMouseDown, .leftMouseUp, .leftMouseDown, .leftMouseUp]
        return types.enumerated().compactMap { i, type in
            NSEvent.mouseEvent(with: type, location: point, modifierFlags: [], timestamp: t + Double(i) * 0.02,
                               windowNumber: window.windowNumber, context: nil, eventNumber: i,
                               clickCount: i < 2 ? 1 : 2, pressure: 1)
        }
    }

    private func markedTextStep() {
        type("echo mark")
        let composed = "\u{00E9}"
        view.setMarkedText(composed, selectedRange: NSRange(location: 1, length: 0),
                           replacementRange: NSRange(location: NSNotFound, length: 0))
        let marked = view.hasMarkedText()
        let drawn = controller.refresh()?.preedit == composed
        let notSent = !screenHas("echo mark\(composed)", anywhere: true)
        view.insertText(composed, replacementRange: NSRange(location: NSNotFound, length: 0))
        let cleared = !view.hasMarkedText()
        let seen = runAndFind("\r", line: "mark\(composed)")
        record("marked-text", marked && drawn && notSent && cleared && seen, [
            "marked_while_composing": marked,
            "preedit_in_frame": drawn,
            "marked_text_not_sent": notSent,
            "committed_cleared_marked": cleared,
            "output_line_seen": seen,
            "through": "NSTextInputClient",
        ])
    }

    private func pasteStep() {
        let pasteboard = NSPasteboard(name: Self.pasteboardName)
        pasteboard.clearContents()
        pasteboard.setString(Self.pasteText, forType: .string)
        type("cat\r")
        let unbracketed = wait(5) { (try? self.pane.mode(2004)) == false }
        let action = #selector(PaneWindowController.paste(_:))
        let viaApp = NSApp.sendAction(action, to: nil, from: nil)
        // With no key window the application's chain does not reach the pane;
        // the view's own responder chain is the one Edit > Paste uses then.
        let viaChain = !viaApp && (window.firstResponder?.tryToPerform(action, with: nil) ?? false)
        let handled = viaApp || viaChain
        let sheet = wait(5) { self.controller.pasteAlert != nil && self.window.attachedSheet != nil }
        let beforeConfirm = countLines("pasted-two")
        if sheet, let alert = controller.pasteAlert { alert.buttons.first?.performClick(nil) }
        let sheetGone = wait(5) { self.window.attachedSheet == nil }
        let echoed = wait(5) { self.countLines("pasted-two") >= 2 }
        let lines = countLines("pasted-two")
        key(code: 2, characters: "\u{04}", ignoring: "d", flags: .control)
        let back = wait(5) { (try? self.pane.mode(2004)) == true }
        pasteboard.releaseGlobally()
        record("paste", handled && unbracketed && sheet && beforeConfirm == 0 && sheetGone && echoed && back, [
            "pasteboard": "private",
            "edit_paste_action_handled": handled,
            "edit_paste_through_application": viaApp,
            "bracketed_paste_off_at_paste": unbracketed,
            "confirm_sheet_shown": sheet,
            "nothing_written_before_confirm": beforeConfirm == 0,
            "sheet_closed_after_confirm": sheetGone,
            "pasted_line_count": lines,
            "prompt_back_after_eof": back,
            "through": "ghostty_terminal_paste",
        ])
    }

    private func bitmapStep() {
        controller.refresh()
        var facts: [String: Any] = ["view_width": Int(view.bounds.width), "view_height": Int(view.bounds.height)]
        var cached: PixelFacts?
        if let rep = view.bitmapImageRepForCachingDisplay(in: view.bounds) {
            view.cacheDisplay(in: view.bounds, to: rep)
            cached = PixelFacts(rep)
        }
        let layered = layerPixels()
        facts["cache_display"] = cached?.json ?? ["available": false]
        facts["layer_render"] = layered?.json ?? ["available": false]
        record("bitmap", (layered?.nonBackground ?? 0) > 0, facts)
    }

    /// The window list is sampled from outside the app (the guest run reads
    /// owner names and counts); the app waits for the sample while its window
    /// is up, so the list has a window to show.
    private func windowListStep() {
        let marker = reportPath + ".window"
        let ack = reportPath + ".ack"
        FileManager.default.createFile(atPath: marker, contents: Data("window\n".utf8))
        let acknowledged = wait(120) { FileManager.default.fileExists(atPath: ack) }
        record("window-list", acknowledged, ["sample_acknowledged": acknowledged, "visible_at_sample": window.isVisible])
    }

    private func shellExitStep() {
        type("exit\r")
        let exited = wait(10) { self.controller.childExit != nil }
        let closed = wait(5) { !self.window.isVisible }
        let status = controller.childExit
        record("shell-exit", exited && closed && status?.code == 0, [
            "child_exited": exited,
            "exit_code": status?.code.map { Int($0) } ?? -1,
            "ended_by_signal": status?.signal != nil,
            "window_closed": closed,
        ])
    }

    private func teardownStep() {
        controller.tearDown()
        let noChildren = wait(5) { Self.childCount() == 0 }
        _ = wait(5) { Self.ttyDescriptors() == 0 }
        let ttyAfter = Self.ttyDescriptors()
        record("teardown", controller.isTornDown && noChildren && ttyAfter == 0 && ttyDescriptorsWithPane > 0, [
            "torn_down": controller.isTornDown,
            "child_processes_after": Self.childCount(),
            "tty_descriptors_with_pane": ttyDescriptorsWithPane,
            "tty_descriptors_after": ttyAfter,
            "pane_errors": controller.errors.count,
        ])
    }

    // MARK: Report

    private func record(_ name: String, _ pass: Bool, _ facts: [String: Any]) {
        steps.append(["name": name, "pass": pass, "facts": facts])
    }

    private func writeReport() {
        let pass = steps.allSatisfy { $0["pass"] as? Bool == true }
            && steps.map { $0["name"] as? String ?? "" } == Self.stepNames
        let report: [String: Any] = [
            "app": "yen-direct",
            "library": ["header": VTLibrary.headerVersion, "linked": VTLibrary.linkedVersion],
            "pass": pass,
            "steps": steps,
        ]
        if let data = try? JSONSerialization.data(withJSONObject: report, options: [.sortedKeys, .prettyPrinted]) {
            FileManager.default.createFile(atPath: reportPath, contents: data)
        }
        exit(pass ? 0 : 1)
    }

    // MARK: Driving the pane

    private var keysSent = 0
    private var keysThroughWindow = 0
    private var unmappedCharacters = 0

    /// US ANSI key codes, with shift, for the characters the test types.
    private static let keyCodes: [Character: (code: UInt16, shift: Bool, base: String)] = {
        var map: [Character: (UInt16, Bool, String)] = [:]
        let letters: [(Character, UInt16)] = [
            ("a", 0), ("s", 1), ("d", 2), ("f", 3), ("h", 4), ("g", 5), ("z", 6), ("x", 7), ("c", 8), ("v", 9),
            ("b", 11), ("q", 12), ("w", 13), ("e", 14), ("r", 15), ("y", 16), ("t", 17), ("o", 31), ("u", 32),
            ("i", 34), ("p", 35), ("l", 37), ("j", 38), ("k", 40), ("n", 45), ("m", 46),
        ]
        for (c, code) in letters {
            map[c] = (code, false, String(c))
            map[Character(c.uppercased())] = (code, true, String(c))
        }
        map[" "] = (49, false, " ")
        map["-"] = (27, false, "-")
        map["|"] = (42, true, "\\")
        map["\r"] = (36, false, "\r")
        return map
    }()

    private func type(_ text: String) {
        for c in text {
            guard let k = Self.keyCodes[c] else {
                unmappedCharacters += 1
                continue
            }
            key(code: k.code, characters: String(c), ignoring: k.base, flags: k.shift ? .shift : [])
        }
    }

    private func key(code: UInt16, characters: String, ignoring: String, flags: NSEvent.ModifierFlags) {
        for type in [NSEvent.EventType.keyDown, .keyUp] {
            guard let event = NSEvent.keyEvent(with: type, location: .zero, modifierFlags: flags,
                                               timestamp: ProcessInfo.processInfo.systemUptime,
                                               windowNumber: window.windowNumber, context: nil,
                                               characters: characters, charactersIgnoringModifiers: ignoring,
                                               isARepeat: false, keyCode: code) else { continue }
            // NSApplication sends key events to its key window; when the app
            // is not active there is none, so the window gets them directly.
            if window.isKeyWindow {
                NSApp.sendEvent(event)
            } else {
                window.sendEvent(event)
                keysThroughWindow += 1
            }
            keysSent += 1
        }
        pane.flushInput()
    }

    /// Type a command and wait until a screen line equals `line`.
    private func runAndFind(_ command: String, line: String) -> Bool {
        type(command)
        return wait(10) { self.screenHas(line) }
    }

    private func lines() -> [String] {
        (controller.refresh()?.text ?? []).map(trimmed)
    }

    private func screenHas(_ line: String, anywhere: Bool = false) -> Bool {
        lines().contains { anywhere ? $0.contains(line) : $0 == line }
    }

    private func countLines(_ line: String) -> Int {
        lines().filter { $0 == line }.count
    }

    private func trimmed(_ s: String) -> String {
        var t = Substring(s)
        while let last = t.last, last == " " || last == "\u{0}" { t = t.dropLast() }
        return String(t)
    }

    /// Spin the run loop until `condition` holds or the timeout passes.
    private func wait(_ timeout: TimeInterval, _ condition: () -> Bool) -> Bool {
        let end = Date().addingTimeInterval(timeout)
        while Date() < end {
            if condition() { return true }
            RunLoop.current.run(mode: .default, before: Date().addingTimeInterval(0.05))
        }
        return condition()
    }

    // MARK: Pixels and process facts

    private func layerPixels() -> PixelFacts? {
        guard let layer = view.layer else { return nil }
        let scale = window.backingScaleFactor
        let width = Int(view.bounds.width * scale)
        let height = Int(view.bounds.height * scale)
        guard width > 0, height > 0,
              let ctx = CGContext(data: nil, width: width, height: height, bitsPerComponent: 8, bytesPerRow: width * 4,
                                  space: CGColorSpace(name: CGColorSpace.sRGB)!,
                                  bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue) else { return nil }
        ctx.scaleBy(x: scale, y: scale)
        layer.render(in: ctx)
        guard let data = ctx.data else { return nil }
        let bytes = UnsafeRawBufferPointer(start: data, count: height * width * 4)
        return PixelFacts(width: width, height: height, bytesPerRow: width * 4, bytesPerPixel: 4, bytes: bytes)
    }

    /// Child processes of this app that still exist, zombies included.
    static func childCount() -> Int {
        var pids = [pid_t](repeating: 0, count: 256)
        let n = proc_listchildpids(getpid(), &pids, Int32(pids.count * MemoryLayout<pid_t>.size))
        guard n > 0 else { return 0 }
        return pids.prefix(Int(n)).filter { $0 > 0 }.count
    }

    /// Open descriptors that are terminals: the pane's pty master while it lives.
    static func ttyDescriptors() -> Int {
        (0..<getdtablesize()).filter { fcntl($0, F_GETFD) != -1 && isatty($0) == 1 }.count
    }
}

/// Size, the count of pixels that differ from the most common pixel value
/// (the background), and the SHA-256 of the pixel rows. Never the image.
struct PixelFacts {
    let width: Int
    let height: Int
    let nonBackground: Int
    let sha256: String

    init(width: Int, height: Int, bytesPerRow: Int, bytesPerPixel: Int, bytes: UnsafeRawBufferPointer) {
        self.width = width
        self.height = height
        var counts: [Data: Int] = [:]
        var hasher = SHA256()
        for y in 0..<height {
            let row = UnsafeRawBufferPointer(rebasing: bytes[(y * bytesPerRow)..<(y * bytesPerRow + width * bytesPerPixel)])
            hasher.update(bufferPointer: row)
            var x = 0
            while x < width {
                let px = Data(row[(x * bytesPerPixel)..<((x + 1) * bytesPerPixel)])
                counts[px, default: 0] += 1
                x += 1
            }
        }
        let background = counts.max { $0.value < $1.value }?.value ?? 0
        nonBackground = width * height - background
        sha256 = hasher.finalize().map { String(format: "%02x", $0) }.joined()
    }

    init?(_ rep: NSBitmapImageRep) {
        guard let data = rep.bitmapData, rep.pixelsWide > 0, rep.pixelsHigh > 0, rep.bitsPerPixel % 8 == 0 else {
            return nil
        }
        let bytes = UnsafeRawBufferPointer(start: data, count: rep.bytesPerRow * rep.pixelsHigh)
        self.init(width: rep.pixelsWide, height: rep.pixelsHigh, bytesPerRow: rep.bytesPerRow,
                  bytesPerPixel: rep.bitsPerPixel / 8, bytes: bytes)
    }

    var json: [String: Any] {
        ["available": true, "width": width, "height": height, "non_background_pixels": nonBackground, "sha256": sha256]
    }
}
