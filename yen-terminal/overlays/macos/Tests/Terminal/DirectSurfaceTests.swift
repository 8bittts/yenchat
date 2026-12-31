#if YEN_VT_DEBUG
import AppKit
import SwiftUI
import Testing
import YENKit
import YenVT
@testable import YEN

/// The tests put no window on the screen, so a test says when it can be seen.
private final class CoveredWindow: NSWindow {
    var isSeen = false {
        didSet { NotificationCenter.default.post(name: NSWindow.didChangeOcclusionStateNotification, object: self) }
    }
    override var occlusionState: NSWindow.OcclusionState { isSeen ? .visible : [] }
}

/// Panes on YEN's own engine behind the app's own view, in windows that never reach the screen.
@MainActor
@Suite(.serialized)
struct DirectSurfaceTests: DirectAppTests {
    let app: YEN.App

    init() throws { app = try #require((NSApp.delegate as? AppDelegate)?.yen) }

    /// The app's view with a stand-in for the system's input method.
    private final class TypingView: YEN.SurfaceView {
        var inputMethod: (NSEvent) -> Void = { _ in }
        override func interpretKeyEvents(_ events: [NSEvent]) { events.forEach(inputMethod) }

        func mark(_ text: String) {
            setMarkedText(text, selectedRange: NSRange(), replacementRange: NSRange(location: NSNotFound, length: 0))
        }

        func commit(_ text: NSString) {
            insertText(text, replacementRange: NSRange(location: NSNotFound, length: 0))
        }

        func key(_ code: UInt16, _ characters: String, _ mods: NSEvent.ModifierFlags = [], plain: String? = nil,
                 repeats: Bool = false, type: NSEvent.EventType = .keyDown) throws -> NSEvent {
            try #require(NSEvent.keyEvent(
                with: type, location: .zero, modifierFlags: mods, timestamp: 1, windowNumber: 0, context: nil,
                characters: characters, charactersIgnoringModifiers: plain ?? characters, isARepeat: repeats, keyCode: code))
        }
    }

    @MainActor
    private final class Pane {
        let view: TypingView
        let window = CoveredWindow(contentRect: NSRect(x: 0, y: 0, width: 640, height: 400), styleMask: .titled,
                                   backing: .buffered, defer: true)
        var surface: YEN.DirectSurface? { view.surfaceModel as? YEN.DirectSurface }

        init(_ command: String, direct: Bool = true, folder: String? = nil) throws {
            YEN.DirectSurface.choose(direct)
            defer { YEN.DirectSurface.choose(nil) }
            let app = try #require((NSApp.delegate as? AppDelegate)?.yen)
            var config = YEN.SurfaceConfiguration()
            config.command = command
            config.workingDirectory = folder
            config.environmentVariables["PANE_TEST"] = "from the app"
            view = TypingView(app, baseConfig: config)
            window.isReleasedWhenClosed = false
            window.contentView = NSView()
            window.contentView?.addSubview(view)
            view.frame = NSRect(x: 0, y: 0, width: 600, height: 300)
            view.sizeDidChange(view.frame.size)
        }

        func shows(_ text: String) async -> Bool {
            await until { self.view.surfaceModel?.contents(visibleOnly: false).contains(text) == true }
        }

        // The engine can publish a new grid before the shell sees its resize.
        func shellHasViewSize() -> Bool {
            guard let path = view.surfaceModel?.ttyName, let grid = view.surfaceSize,
                  grid.rows > 0, grid.columns > 0 else { return false }
            let fd = Darwin.open(path, O_RDONLY | O_NOCTTY | O_NONBLOCK | O_CLOEXEC)
            guard fd >= 0 else { return false }
            defer { Darwin.close(fd) }
            var size = winsize()
            return ioctl(fd, TIOCGWINSZ, &size) == 0 && size.ws_col == grid.columns && size.ws_row == grid.rows
        }

        func until(within limit: Duration = .seconds(20), _ condition: () -> Bool) async -> Bool {
            let end = ContinuousClock.now + limit
            while !condition() {
                guard ContinuousClock.now < end else { return false }
                try? await Task.sleep(for: .milliseconds(20))
            }
            return true
        }
    }

    /// The app's configuration holds only `line` while `body` runs.
    private func withSetting(_ line: String, _ body: () throws -> Void) throws {
        defer { try? load("") }
        try load(line + "\n")
        try body()
    }

    /// The notifications one pane's view posts while `body` runs.
    private func posts(_ name: Notification.Name, from view: YEN.SurfaceView,
                       _ body: () -> Void) -> [[AnyHashable: Any]] {
        nonisolated(unsafe) var seen: [[AnyHashable: Any]] = []
        let token = NotificationCenter.default.addObserver(forName: name, object: view, queue: nil) {
            seen.append($0.userInfo ?? [:])
        }
        defer { NotificationCenter.default.removeObserver(token) }
        body()
        return seen
    }

    @Test func theSettingAlonePicksTheEngine() throws {
        let engine = try Pane("/bin/sleep 60", direct: false)
        #expect(engine.view.surfaceModel is YEN.EngineSurface)
        #expect(engine.view.subviews.isEmpty)
        #expect(try Pane("/bin/sleep 60").surface != nil)
    }

    @Test func thePaneRunsTheRequestedCommandWithTheAppsEnvironment() async throws {
        let pane = try Pane(#"/bin/sh -c 'echo "$PANE_TEST $YEN_SURFACE_ID"; stty size; read line; echo "got $line"; sleep 60'"#)
        #expect(await pane.shows("from the app \(pane.view.id.uuidString)"))
        let grid = try #require(pane.view.surfaceSize)
        #expect(grid.columns > 40 && grid.rows > 10)
        #expect(await pane.shows("\(grid.rows) \(grid.columns)"))
        pane.surface?.sendText("typed")
        #expect(pane.surface?.send(YEN.Input.RawKey(committed: "\r", action: .press)) == true)
        #expect(await pane.shows("got typed"))
        #expect(pane.surface?.foregroundPID != nil)
        #expect(pane.view.processExited == false)
    }

    @Test func theDrawingViewStaysAtTheTopLeftAndTakesNoInput() async throws {
        let pane = try Pane("/bin/sleep 60")
        let drawing = try #require(pane.surface?.host.view)
        for size in [NSSize(width: 600, height: 300), NSSize(width: 420, height: 180)] {
            pane.view.setFrameSize(size)
            #expect(drawing.frame.maxY == pane.view.bounds.maxY)
            pane.view.sizeDidChange(size)
            #expect(drawing.frame.maxY == pane.view.bounds.maxY)
            #expect(drawing.frame.minX == 0)
            #expect(drawing.frame.size == size)
        }
        // A window animation reports the final size before the frame has it.
        pane.view.sizeDidChange(NSSize(width: 420, height: 100))
        #expect(drawing.frame == NSRect(x: 0, y: 80, width: 420, height: 100))
        #expect(pane.view.hitTest(NSPoint(x: 20, y: 20)) === pane.view)
    }

    @Test func releasingTheViewEndsItsChild() async throws {
        var pane: Pane? = try Pane("/bin/sleep 60")
        weak let view = pane?.view
        #expect(await pane?.until { view?.surfaceModel?.foregroundPID != nil } == true)
        let child = pid_t(try #require(view?.surfaceModel?.foregroundPID))
        pane?.view.removeFromSuperview()
        pane = nil
        let end = ContinuousClock.now + .seconds(20)
        while kill(child, 0) == 0, ContinuousClock.now < end { try await Task.sleep(for: .milliseconds(20)) }
        #expect(kill(child, 0) == -1)
        #expect(view == nil)
    }

    @Test func eventsReachThePropertiesAndNotificationsTheAppWatches() throws {
        let pane = try Pane("/bin/sleep 60"), view = pane.view
        let surface = try #require(pane.surface)
        surface.paneSent(.workingDirectory("/tmp"))
        #expect(view.pwd == "/tmp")
        surface.paneSent(.linkHover("https://example.com"))
        #expect(view.hoverUrl == "https://example.com")
        surface.paneSent(.searchStarted(needle: "word"))
        surface.paneSent(.searchTotal(3))
        surface.paneSent(.searchSelected(1))
        #expect(view.searchState?.needle.text == "word")
        #expect(view.searchState?.total == 3)
        #expect(view.searchState?.selected == 1)
        surface.paneSent(.searchEnded)
        #expect(view.searchState == nil)

        #expect(posts(.yenBellDidRing, from: view) { surface.paneSent(.bell) }.count == 1)
        let scrollbar = posts(.yenDidUpdateScrollbar, from: view) {
            surface.paneSent(.scrollbar(total: 90, offset: 7, visible: 20))
        }.first?[Notification.Name.ScrollbarKey] as? YEN.Action.Scrollbar
        #expect(scrollbar?.total == 90)
        #expect(scrollbar?.offset == 7)
        #expect(scrollbar?.len == 20)
        #expect(posts(.yenDidChangeReadonly, from: view) { surface.paneSent(.readOnly(true)) }
            .first?[Notification.Name.ReadonlyKey] as? Bool == true)
    }

    /// The search field sends its text and its buttons as actions, and shows what the pane reports.
    @Test func theSearchFieldFindsTextInAPane() async throws {
        let pane = try Pane(#"/bin/sh -c 'printf "cat 1\ncat 2\ncat 3 READY"; exec sleep 60'"#), view = pane.view
        #expect(await pane.shows("READY"))
        let surface = try #require(pane.surface)
        #expect(!view.navigateSearchToNext())
        // With no text, the field only reads the shared find pasteboard. A test must not write that one.
        #expect(surface.perform(action: "start_search"))
        let field = try #require(view.searchState)
        field.setNeedle("cat")
        #expect(await pane.until { field.total == 3 })
        #expect(field.selected == nil)
        #expect(view.navigateSearchToNext())
        #expect(await pane.until { field.selected == 0 })
        #expect(view.navigateSearchToPrevious())
        #expect(await pane.until { field.selected == 2 })
        field.setNeedle("cat 2")
        #expect(await pane.until { field.total == 1 && field.selected == nil })
        // Escape and the close button end the search through the field.
        view.endSearch()
        #expect(view.searchState == nil && !view.navigateSearchToNext())
        // The key binding closes the field.
        #expect(surface.perform(action: "start_search"))
        view.searchState?.setNeedle("cat")
        #expect(await pane.until { view.searchState?.total == 3 })
        #expect(surface.perform(action: "end_search"))
        #expect(view.searchState == nil && !surface.perform(action: "end_search"))
    }

    @Test func actionsAnswerWhetherTheAppDidThem() throws {
        let pane = try Pane("/bin/sleep 60"), view = pane.view
        let surface = try #require(pane.surface)
        var done = false
        let splits = posts(YEN.Notification.yenNewSplit, from: view) { done = surface.panePerform(.newSplit(.down)) }
        #expect(done)
        #expect(splits.first?["direction"] as? TerminalCommand.Direction == .down)
        // One pane in one tab: the engine refuses these, so a `performable:` key reaches the program.
        #expect(!surface.panePerform(.toggleSplitZoom))
        #expect(!surface.panePerform(.focusSplit(.next)))
        #expect(!surface.panePerform(.selectTab(.next)))
        let closes = posts(YEN.Notification.yenCloseSurface, from: view) { done = surface.panePerform(.closePane) }
        #expect(done)
        #expect(closes.first?["process_alive"] is Bool)
    }

    /// The engine asks every surface it knows, in a window or not (src/App.zig needsConfirmQuit).
    @Test func quitAsksForARunningCommand() async throws {
        let app = try #require((NSApp.delegate as? AppDelegate)?.yen)
        let pane = try Pane("/bin/sleep 60")
        #expect(await pane.until { pane.surface?.foregroundPID != nil })
        #expect(app.needsConfirmQuit)
        pane.surface?.host.close()
        #expect(await pane.until { !app.needsConfirmQuit })
    }

    /// include/yen.h: the engine's panes and the library read these numbers from the app's own values.
    @Test func theAppsValuesHaveTheNumbersOfTheEngine() throws {
        typealias Mods = YEN.Input.Mods
        let mods: [(Mods, yen_input_mods_e)] = [
            (.none, YEN_MODS_NONE), (.shift, YEN_MODS_SHIFT), (.ctrl, YEN_MODS_CTRL), (.alt, YEN_MODS_ALT),
            (.super, YEN_MODS_SUPER), (.caps, YEN_MODS_CAPS), (.shiftRight, YEN_MODS_SHIFT_RIGHT),
            (.ctrlRight, YEN_MODS_CTRL_RIGHT), (.altRight, YEN_MODS_ALT_RIGHT), (.superRight, YEN_MODS_SUPER_RIGHT),
        ]
        for (value, engine) in mods { #expect(value.rawValue == engine.rawValue) }
        let flags: [(YEN.Input.BindingFlags, yen_binding_flags_e)] = [
            (.consumed, YEN_BINDING_FLAGS_CONSUMED), (.all, YEN_BINDING_FLAGS_ALL),
            (.global, YEN_BINDING_FLAGS_GLOBAL), (.performable, YEN_BINDING_FLAGS_PERFORMABLE),
        ]
        for (value, engine) in flags { #expect(value.rawValue == engine.rawValue) }
        let buttons: [YEN.Input.MouseButton] = [.unknown, .four, .five, .six, .seven, .eight, .nine, .ten, .eleven]
        for button in buttons { #expect(button.host == .other(button.cMouseButton.rawValue)) }

        // Control and command never make text, and the character is the one without modifiers.
        let event = try #require(NSEvent.keyEvent(
            with: .keyDown, location: .zero, modifierFlags: [.control, .option, .capsLock], timestamp: 0, windowNumber: 0,
            context: nil, characters: "\u{1}", charactersIgnoringModifiers: "a", isARepeat: false, keyCode: 0))
        let key = YEN.Input.RawKey(event, action: .press)
        #expect(key.keyCode == 0 && key.mods == [.ctrl, .alt, .caps] && key.consumedMods == [.alt, .caps])
        #expect(key.unshiftedCodepoint == event.characters(byApplyingModifiers: [])?.unicodeScalars.first?.value)
        #expect(key.unshiftedCodepoint != 0 && key.unshiftedCodepoint != 1)
    }

    /// The numbers of OSC 9;4, and the names of OSC 22 that the app can show.
    @Test func progressAndPointerShapesReachTheView() throws {
        let pane = try Pane("/bin/sleep 60"), view = pane.view
        let surface = try #require(pane.surface)
        let states: [(Int32, YEN.Action.ProgressReport.State)] = [(1, .set), (2, .error), (3, .indeterminate), (4, .pause)]
        for (number, state) in states {
            surface.paneSent(.progress(state: number, percent: 40))
            #expect(view.progressReport?.state == state && view.progressReport?.progress == 40)
        }
        surface.paneSent(.progress(state: 3, percent: -1))
        #expect(view.progressReport?.state == .indeterminate && view.progressReport?.progress == nil)
        let shapes: [(String, CursorStyle)] = [
            ("pointer", .link), ("w-resize", .resizeLeft), ("e-resize", .resizeRight), ("n-resize", .resizeUp),
            ("s-resize", .resizeDown), ("ns-resize", .resizeUpDown), ("ew-resize", .resizeLeftRight),
            ("text", .horizontalText), ("vertical-text", .verticalText), ("context-menu", .contextMenu),
        ]
        for (name, style) in shapes {
            surface.paneSent(.mouseShape(name))
            #expect("\(view.pointerStyle)" == "\(style)", "\(name)")
        }
        // The app cannot show this one, so the pointer stays.
        surface.paneSent(.mouseShape("zoom-in"))
        #expect("\(view.pointerStyle)" == "\(CursorStyle.contextMenu)")
    }

    /// src/apprt/surface.zig shouldInheritWorkingDirectory
    @Test(arguments: [
        ("window", YEN.SurfaceContext.window), ("tab", .tab), ("split", .split),
    ])
    func aNewPaneTakesTheFolderOnlyWhenItsSettingSaysSo(_ name: String, _ context: YEN.SurfaceContext) throws {
        let pane = try Pane("/bin/sleep 60")
        pane.view.pwd = "/tmp"
        // A pane knows the folder it was asked to start in before its program runs and reports one.
        let new = try Pane("/bin/sleep 60", folder: "/tmp")
        try #require(new.view.pwd == nil)
        for surface in [pane.surface, new.surface] {
            #expect(surface?.inherited(context).workingDirectory == "/tmp")
        }
        try withSetting("\(name)-inherit-working-directory = false") {
            for surface in [pane.surface, new.surface] {
                for other in [YEN.SurfaceContext.window, .tab, .split] {
                    #expect(surface?.inherited(other).workingDirectory == (other == context ? nil : "/tmp"))
                }
            }
        }
    }

    @Test func theAppsClipboardsAnswerAPane() async throws {
        let shared = NSPasteboard.yenSelection
        NSPasteboard.yenSelection = .withUniqueName()
        defer {
            NSPasteboard.yenSelection.releaseGlobally()
            NSPasteboard.yenSelection = shared
        }
        let pane = try Pane(#"/bin/sh -c 'printf READY; read line; echo "got $line"; sleep 60'"#)
        #expect(await pane.shows("READY"))
        let surface = try #require(pane.surface)
        // src/Surface.zig paste_from_selection: an empty clipboard leaves a `performable:` key to the program.
        #expect(!surface.perform(action: "paste_from_selection"))
        let contents: [YenVT.ClipboardContent] = [
            .init(mime: "text/plain", data: Array("word".utf8)), .init(mime: "text/html", data: Array("<b>word</b>".utf8)),
        ]
        #expect(surface.panePerform(.copy(contents, .selection)))
        #expect(NSPasteboard.yenSelection.string(forType: .string) == "word")
        #expect(NSPasteboard.yenSelection.string(forType: .html) == "<b>word</b>")
        #expect(surface.perform(action: "paste_from_selection"))
        surface.sendText("\r")
        #expect(await pane.shows("got word"))
    }

    @Test func aRejectedPasteboardWriteReportsFailureToTheProgram() async throws {
        let request = #"\033]5522;type=write:id=w1\033\\\033]5522;type=wdata:mime=dGV4dC9wbGFpbg==;eWVu\033\\\033]5522;type=wdata\033\\"#
        let pane = try Pane(zsh(#"stty raw -echo; printf READY; read -rk1 c; printf '\#(request)'; exec cat -vu"#))
        let surface = try #require(pane.surface)
        try #require(await pane.shows("READY"))
        try #require(YEN.DirectSurface.board(.standard).name.rawValue == "vt-app-tests.\(getpid()).general")
        var rejected = false
        surface.setPasteboardData = { _, data, type in
            rejected = type == .string && data == Data("yen".utf8)
            return false
        }
        surface.sendText("x")
        try #require(await pane.shows("id=w1"))
        #expect(rejected)
        #expect(surface.contents(visibleOnly: false).contains("type=write:status=EIO:id=w1"))
    }

    @Test(arguments: [true, false])
    func aProgramWritesTwoFormatsTogether(rejectSecond: Bool) async throws {
        let plain = Data("yen".utf8), rich = Data("<b>yen</b>".utf8)
        func packet(_ body: String) -> String { #"\033]5522;type=\#(body)\033\\"# }
        func format(_ mime: String, _ bytes: Data) -> String {
            packet("wdata:mime=\(Data(mime.utf8).base64EncodedString());\(bytes.base64EncodedString())")
        }
        let request = packet("write:id=w2") + format("text/plain", plain)
            + format("text/html", rich) + packet("wdata")
        let pane = try Pane(zsh(#"stty raw -echo; printf READY; read -rk1 c; printf '\#(request)'; exec cat -vu"#))
        let surface = try #require(pane.surface)
        try #require(await pane.shows("READY"))
        let board = YEN.DirectSurface.board(.standard)
        try #require(board.name.rawValue == "vt-app-tests.\(getpid()).general")
        board.clearContents()
        try #require(board.setString("before", forType: .string))
        let before = board.changeCount
        let original = surface.setPasteboardData
        var calls: [NSPasteboard.PasteboardType] = []
        surface.setPasteboardData = { item, data, type in
            calls.append(type)
            if rejectSecond && calls.count == 2 { return false }
            return original(item, data, type)
        }
        surface.sendText("x")
        try #require(await pane.shows("id=w2"))
        let reply = surface.contents(visibleOnly: false)
        #expect(calls.count == 2 && Set(calls) == [.string, .html])
        if rejectSecond {
            #expect(reply.contains("type=write:status=EIO:id=w2"))
            #expect(board.changeCount == before)
            #expect(board.string(forType: .string) == "before")
            #expect(board.data(forType: .html) == nil)
        } else {
            #expect(reply.contains("type=write:status=DONE:id=w2"))
            #expect(board.data(forType: .string) == plain)
            #expect(board.data(forType: .html) == rich)
        }
    }

    /// Only the types a program names are loaded, and only a listing names the others.
    @Test func aProgramReadsTheTypesItNames() throws {
        let board = NSPasteboard.withUniqueName()
        defer { board.releaseGlobally() }
        board.declareTypes([.string, .png], owner: nil)
        board.setString("word", forType: .string)
        board.setData(Data([1, 2, 255]), forType: .png)
        let read = YEN.DirectSurface.read(board, mimes: ["image/png", "text/html"], list: false)
        #expect(read.contents == [.init(mime: "image/png", data: [1, 2, 255])])
        #expect(read.available.isEmpty)
        let listed = YEN.DirectSurface.read(board, mimes: [], list: true)
        #expect(listed.contents.isEmpty)
        #expect(Set(listed.available).isSuperset(of: ["text/plain", "image/png"]))
    }

    /// The test tool gives the process its own clipboards, because every app shares the real ones.
    @Test func eachClipboardIsItsOwnPasteboard() {
        let own = "vt-app-tests.\(getpid())."
        #expect(YEN.DirectSurface.board(.standard).name.rawValue == own + "general")
        #expect(YEN.DirectSurface.board(.selection).name == NSPasteboard.yenSelection.name)
        #expect(NSPasteboard.yenSelection.name.rawValue == own + "com.yenchat.yen.selection")
        let find = NSPasteboard.Name.find
        #expect(NSPasteboard(name: find).name.rawValue == own + find.rawValue)
    }

    /// src/App.zig performAllAction, and src/apprt/embedded.zig newSurfaceOptions for the size a new pane takes.
    @Test func workForEveryPaneReachesEachAndANewPaneTakesTheFontSize() async throws {
        let first = try Pane("/bin/sleep 60"), second = try Pane("/bin/sleep 60")
        for pane in [first, second] { #expect(await pane.until { pane.surface?.foregroundPID != nil }) }
        let before = try #require(first.surface?.host.fontSize)
        #expect(first.surface?.panePerform(.everyPane("increase_font_size:2")) == true)
        for pane in [first, second] {
            #expect(pane.surface?.host.fontSize == before + 2)
            #expect(pane.surface?.splitConfiguration().fontSize == Float32(before + 2))
        }
        try withSetting("window-inherit-font-size = false") {
            #expect(first.surface?.splitConfiguration().fontSize == nil)
        }
    }

    /// `YENDirectPanes` can put a pane on the engine in every build with direct panes.
    @Test func workForEveryPaneReachesAPaneOnTheEngine() async throws {
        UserDefaults.yen.set(false, forKey: YEN.DirectSurface.settingKey)
        defer { UserDefaults.yen.removeObject(forKey: YEN.DirectSurface.settingKey) }
        var config = YEN.SurfaceConfiguration()
        config.command = "/bin/sleep 60"
        let controller = TerminalController.newWindow(app, withBaseConfig: config)
        keep(controller)
        defer { close(controller) }
        try #require(await until { controller.focusedSurface?.window != nil })
        let pane = try #require(controller.focusedSurface?.surfaceModel as? YEN.EngineSurface)
        let before = try #require(pane.splitConfiguration().fontSize)
        #expect(YEN.DirectSurface.application(.everyPane("increase_font_size:2")))
        #expect(await until { pane.splitConfiguration().fontSize == before + 2 })
    }

    /// Binding.zig Set.reverse: a binding by the key's place is another trigger than Command-N of the defaults, so the menu
    /// keeps that key, and a pane of either engine runs the item before its own binding.
    @Test(arguments: [true, false]) func aMenuKeyComesBeforeABindingOfItsPlace(direct: Bool) async throws {
        final class Target: NSObject {
            var ran = 0
            @objc func run(_ item: NSMenuItem) { ran += 1 }
        }
        let delegate = try #require(NSApp.delegate as? AppDelegate), menu = NSMenu(), target = Target()
        let item = menu.addItem(withTitle: "New Window", action: #selector(Target.run), keyEquivalent: "")
        item.target = target
        delegate.setValue(item, forKey: "menuNewWindow")
        defer { delegate.setValue(nil, forKey: "menuNewWindow") }
        let file = try #require(ProcessInfo.processInfo.environment["YEN_CONFIG_PATH"])
        try configure("keybind = super+key_n=text:hello\nkeybind = super+key_j=text:hello")
        defer {
            try? Data().write(to: URL(fileURLWithPath: file))
            app.reloadConfig()
        }
        delegate.perform(Selector(("yenConfigDidChange:")), with: Notification(
            name: .yenConfigDidChange, userInfo: [Notification.Name.YENConfigChangeKey: app.config]))
        #expect(await until { item.keyEquivalent == "n" })

        let pane = try Pane(zsh("stty raw -echo; printf READY; exec cat -v"), direct: direct)
        #expect((pane.view.surfaceModel is YEN.DirectSurface) == direct)
        func shown() -> String { pane.view.surfaceModel?.contents(visibleOnly: false).components(separatedBy: "READY").last ?? "" }
        #expect(await pane.until { pane.view.surfaceModel?.contents(visibleOnly: false).contains("READY") == true })
        pane.view.focusDidChange(true)
        for (code, expected) in [(CGKeyCode(0x2D), 1), (0x26, 1)] {
            let key = try #require(CGEvent(keyboardEventSource: nil, virtualKey: code, keyDown: true))
            key.flags = .maskCommand
            #expect(pane.view.performKeyEquivalent(with: try #require(NSEvent(cgEvent: key))))
            #expect(target.ran == expected)
        }
        #expect(await pane.until { shown().contains("hello") })
        #expect(shown().trimmingCharacters(in: .whitespacesAndNewlines) == "hello")
    }

    /// What VoiceOver reads from a pane: the text, its lines and ranges, and the selection.
    private struct Spoken: Equatable {
        let text, selected: String?
        let count, line: Int
        let visible, range: NSRange
        let part: String?
        /// The attributes in `NSAccessibilityFontTextAttribute`: each engine makes its own font object from the bundled file.
        let font: [String?]

        init(_ view: YEN.SurfaceView) {
            text = view.accessibilityValue() as? String
            count = view.accessibilityNumberOfCharacters()
            visible = view.accessibilityVisibleCharacterRange()
            line = view.accessibilityLine(for: count)
            let place = NSRange(location: 20, length: 40)
            part = view.accessibilityString(for: place)
            let named = view.accessibilityAttributedString(for: place)?.attribute(.font, at: 0, effectiveRange: nil) as? NSFont
            font = [named?.fontName, named?.familyName, named?.displayName, named?.pointSize.description]
            selected = view.accessibilitySelectedText()
            range = view.accessibilitySelectedTextRange()
        }
    }

    /// Text above the screen, wide and combined characters, written and missing spaces at the end, a wrapped line.
    @Test func voiceOverReadsTheSameInBothEngines() async throws {
        let script = #"""
            printf "\e[H\e[2J\e[3J"
            for i in {1..40}; do print -r -- "row $i  "; done
            printf "\346\274\242\345\255\227 e\314\201 \360\237\230\200\tend\n\n%0200d\nlast\e]2;ready\a"
            sleep 60
            """#
        var spoken: [[Spoken]] = []
        for direct in [true, false] {
            let pane = try Pane(zsh(script), direct: direct), view = pane.view
            #expect(await pane.until { view.title == "ready" })
            var steps: [Spoken] = []
            for step in ["scroll_to_bottom", "select_all", "adjust_selection:up", "adjust_selection:left"] {
                _ = view.surfaceModel?.perform(action: step)
                steps.append(Spoken(view))
            }
            // The engine scrolls later, on the thread of the program's output (src/Surface.zig scroll_to_top).
            _ = view.surfaceModel?.perform(action: "scroll_to_top")
            #expect(await pane.until { view.surfaceModel?.contents(visibleOnly: true).hasPrefix("row 1 ") == true })
            spoken.append(steps + [Spoken(view)])
        }
        #expect(spoken[0] == spoken[1])
        #expect(spoken[0][0].text?.contains("row 1  \n") == true && spoken[0][0].text?.contains("漢字 e\u{301} 😀") == true)
        #expect(spoken[0][0].font == ["JetBrainsMono-Regular", "JetBrains Mono", "JetBrains Mono Regular", "13.0"])
        #expect(spoken[0][0].selected == nil && spoken[0][1].selected?.hasSuffix("last") == true)
    }

    /// macOS counts UTF-16 units: an emoji has 2, a flag 4, a family 8, and an e with a combining accent 2.
    @Test(arguments: [false, true]) func accessibilityCountsUTF16Units(_ direct: Bool) async throws {
        let pane = try Pane(#"""
        /bin/sh -c 'printf "\033[H\033[2J\033[3J"; for n in 1 2 3 4 5 6 7 8 9 10 11 12 13 14 15 16 17 18 19 20 21 22 23 24 25; do
        echo "😀 $n"; done; printf "a😀🇯🇵e\314\201x 日本 two\n👨‍👩‍👧 END"; sleep 60'
        """#, direct: direct), view = pane.view
        #expect(await pane.until { view.surfaceModel?.contents(visibleOnly: false).contains("END") == true })
        let text = try #require(view.accessibilityValue() as? NSString)
        #expect(view.accessibilityNumberOfCharacters() == text.length)
        #expect(view.accessibilityVisibleCharacterRange() == NSRange(location: 0, length: text.length))
        for (word, line) in [("😀 1\n", 0), ("😀 25", 24), ("a😀", 25), ("🇯🇵", 25), ("e\u{301}", 25), ("本", 25),
                             ("👨‍👩‍👧", 26), ("END", 26)] {
            let range = text.range(of: word, options: .literal)
            try #require(range.location != NSNotFound, "\(word)")
            #expect(view.accessibilityLine(for: range.location) == line, "\(word)")
            #expect(view.accessibilityString(for: range) == word)
            #expect(view.accessibilityAttributedString(for: range)?.string == word)
        }
        #expect(view.accessibilityLine(for: text.length) == 26)

        let grid = try #require(view.surfaceSize), surface = try #require(view.surfaceModel)
        // Points of a cell, with the row counted from the last one.
        func point(_ column: Double, _ up: Int) -> YEN.Input.MousePosEvent {
            .init(x: 2 + column * view.cellSize.width, y: 2 + (Double(Int(grid.rows) - up) - 0.5) * view.cellSize.height)
        }
        for (from, to, up, word) in [(6.1, 6.9, 1, "x"), (8.1, 11.9, 1, "日本"), (1.1, 4.9, 1, "😀🇯🇵"), (5.1, 6.9, 1, "e\u{301}x"), (3.1, 5.9, 0, "END")] {
            surface.sendMousePos(point(from, up))
            _ = surface.sendMouseButton(.init(action: .press, button: .left))
            surface.sendMousePos(point(to, up))
            _ = surface.sendMouseButton(.init(action: .release, button: .left))
            #expect(view.accessibilitySelectedText() == word)
            let range = view.accessibilitySelectedTextRange()
            #expect(view.accessibilityString(for: range) == word)
            #expect(range == text.range(of: word, options: .literal), "\(word) \(range)")
        }
    }

    private func zsh(_ script: String) -> String {
        "/usr/bin/env LC_ALL=C /bin/zsh -f -c '\(script.replacingOccurrences(of: "'", with: #"'\''"#))'"
    }

    /// Write the app's configuration file and reload it.
    private func load(_ text: String) throws {
        let environment = ProcessInfo.processInfo.environment
        let path = try #require(environment["YEN_CONFIG_PATH"])
        // Only the test tool's own file may be written.
        try #require(path.hasPrefix(try #require(environment["CFFIXED_USER_HOME"]) + "/"))
        try Data(text.utf8).write(to: URL(fileURLWithPath: path))
        try #require((NSApp.delegate as? AppDelegate)?.yen).reloadConfig()
    }

    /// src/Surface.zig recomputeInitialSize: at the start, and again when the cell size changes.
    @Test func theWindowSizeComesFromTheConfiguration() async throws {
        defer { try? load("") }
        let grid = "window-width = 61\nwindow-height = 17\n"
        try load(grid + "font-size = 13\n")
        let pane = try Pane("/bin/sleep 60")
        let first = try #require(pane.view.initialSize)
        pane.view.sizeDidChange(first)
        #expect(await pane.until { pane.view.surfaceSize?.columns == 61 && pane.view.surfaceSize?.rows == 17 })
        try load(grid + "font-size = 26\n")
        let second = try #require(pane.view.initialSize)
        #expect(second.width > first.width && second.height > first.height)
        // The engine sends no size without both settings, so the last one stays.
        try load("window-width = 61\nfont-size = 13\n")
        #expect(pane.view.initialSize == second)
        #expect(try Pane("/bin/sleep 60").view.initialSize == nil)
    }

    /// A pane reads the configuration files when it opens, and again on each reload of the app.
    @Test func aReloadChangesALivePane() async throws {
        let app = try #require((NSApp.delegate as? AppDelegate)?.yen)
        defer { try? load("") }

        try load("background = #112233\nfont-size = 15\nright-click-action = ignore\n")
        // The program asks for the background on each key.
        let pane = try Pane(zsh(#"stty raw -echo; printf READY; while read -rk1 c; do printf "\e]11;?\a"; IFS= read -rd $'\a' r; printf "<%s>" "${r#*;}"; done"#))
        #expect(await pane.shows("READY"))
        let surface = try #require(pane.surface)
        let rightPress = YEN.Input.MouseButtonEvent(action: .press, button: .right)
        surface.sendText("x")
        #expect(await pane.shows("<rgb:1111/2222/3333>"))
        #expect(surface.host.fontSize == 15)
        // An ignored press is used up, and a press for the menu goes back to the app.
        #expect(surface.sendMouseButton(rightPress))

        try load("background = #445566\nfont-size = 18\nright-click-action = context-menu\n")
        surface.sendText("x")
        #expect(await pane.shows("<rgb:4444/5555/6666>"))
        #expect(surface.host.fontSize == 18)
        #expect(!surface.sendMouseButton(rightPress))
        #expect(await pane.until { pane.view.derivedConfig.backgroundColor == app.config.backgroundColor })
    }

    @Test func aChangeOfAppearanceSendsExactlyOneReport() async throws {
        let pane = try await hexPane(#"\e[?2031h"#)
        let surface = try #require(pane.surface)
        let dark = surface.host.scheme == .light
        let updates = posts(.yenConfigDidChange, from: pane.view) {
            surface.setDarkMode(dark)
            surface.setDarkMode(dark)
        }
        #expect(updates.count == 1)
        await expect(pane, received: dark ? "\u{1B}[?997;1n" : "\u{1B}[?997;2n")
    }

    /// A real window, the observer of the app's delegate, and two themes: a program that asked with mode 2031 hears of each
    /// change once, also when the app applies its settings again.
    @Test func aProgramHearsOnceOfEachAppearance() async throws {
        let direct = true
        let folder = try themes(["day": "background = #ffffff\n", "night": "background = #101010\n"])
        let before = NSApp.effectiveAppearance.isDark
        NSApp.appearance = NSAppearance(named: .aqua)
        app.setDarkMode(false)
        let observer = NSApp.observe(\.effectiveAppearance, options: .new) { [app] _, change in
            guard let appearance = change.newValue else { return }
            MainActor.assumeIsolated { app.setDarkMode(appearance.isDark) }
        }
        defer {
            observer.invalidate()
            NSApp.appearance = nil
            app.setDarkMode(before)
            try? load("")
            try? FileManager.default.removeItem(atPath: folder)
        }
        try load("theme = light:\(folder)/day,dark:\(folder)/night\nconfirm-close-surface = false\n")
        YEN.DirectSurface.choose(direct)
        defer { YEN.DirectSurface.choose(nil) }
        var config = YEN.SurfaceConfiguration()
        config.command = hexProgram(#"\e[?2031h"#)
        let controller = TerminalController.newWindow(app, withBaseConfig: config)
        keep(controller)
        defer { close(controller) }
        try #require(await until { controller.focusedSurface?.title == "ready" })
        let view = try #require(controller.focusedSurface)
        #expect((view.surfaceModel is YEN.DirectSurface) == direct)
        var reports = ""
        for dark in [true, false] {
            NSApp.appearance = NSAppearance(named: dark ? .darkAqua : .aqua)
            for soft in [false, true, false] {
                app.reloadConfig(soft: soft)
                try await Task.sleep(for: .milliseconds(200))
            }
            #expect(await until { bytes(NSColor(view.derivedConfig.backgroundColor)) == (dark ? [16, 16, 16] : [255, 255, 255]) })
            reports += dark ? "\u{1B}[?997;1n" : "\u{1B}[?997;2n"
            await expect(view, received: reports)
            reports += "!"
        }
    }

    /// A folder with a file for each theme.
    private func themes(_ files: [String: String]) throws -> String {
        let folder = NSTemporaryDirectory() + "themes-\(UUID().uuidString)"
        try FileManager.default.createDirectory(atPath: folder, withIntermediateDirectories: true)
        for (name, text) in files { try Data(text.utf8).write(to: URL(fileURLWithPath: "\(folder)/\(name)")) }
        return folder
    }

    /// Asks for a color on `a`, `b` and `c`, and changes the cursor's color on `s` and `r`.
    private var colorProgram: String {
        zsh(#"""
        stty raw -echo
        ask() { printf "\e]$1;?\a"; IFS= read -rd $'\a' r; printf "$1=<%s>" "${r##*;}"; }
        printf "\e]2;ready\a"
        while read -rk1 c; do case $c in
          (a) ask "4;1" ;; (b) ask 11 ;; (c) ask 12 ;; (s) printf "\e]12;#070809\a" ;; (r) printf "\e]112\a" ;;
        esac; done
        """#)
    }

    /// The palette entry goes back to the engine's red, and OSC 112 to the cell's color and not to an earlier fixed one.
    @Test(arguments: [true, false]) func aRunningPaneLosesAPaletteEntryAndKeepsACursorOfTheCell(direct: Bool) async throws {
        defer { try? load("") }
        try load("palette = 1=#112233\nforeground = #445566\ncursor-color = #ff5100\n")
        let pane = try Pane(colorProgram, direct: direct)
        #expect(await pane.until { pane.view.title == "ready" })
        var replies: [String] = []
        func answer(_ key: String, _ expected: String) async {
            // The child reads its reply from the same stream as the next key.
            pane.view.surfaceModel?.sendText(key)
            replies.append("<rgb:\(expected)>")
            #expect(await pane.until {
                let text = pane.view.surfaceModel?.contents(visibleOnly: false).filter { !$0.isWhitespace } ?? ""
                return text.matches(of: /<rgb:[^>]*>/).map { String($0.output) } == replies
            }, "\(key): \(pane.view.surfaceModel?.contents(visibleOnly: false).suffix(200) ?? "")")
        }
        await answer("a", "1111/2222/3333")
        await answer("c", "ffff/5151/0000")
        try load("foreground = #445566\ncursor-color = cell-foreground\n")
        await answer("a", "cccc/6666/6666")
        await answer("c", "4444/5555/6666")
        await answer("sc", "0707/0808/0909")
        try load("foreground = #778899\ncursor-color = cell-foreground\n")
        await answer("c", "0707/0808/0909")
        await answer("rc", "7777/8888/9999")
    }

    @Test(arguments: [true, false]) func aReloadDropsTheFirstKeyOfASequence(direct: Bool) async throws {
        defer { try? load("") }
        try load("keybind = ctrl+a>n=text:old\n")
        let pane = try await hexPane(direct: direct), view = pane.view
        view.inputMethod = { [unowned view] event in
            if !event.modifierFlags.contains(.control) { view.commit((event.characters ?? "") as NSString) }
        }
        view.keyDown(with: try view.key(0x00, "\u{1}", .control, plain: "a"))
        #expect(await pane.until { view.keySequence.count == 1 })
        try load("keybind = ctrl+b=text:new\n")
        #expect(await pane.until { view.keySequence.isEmpty })
        view.keyDown(with: try view.key(0x2D, "n"))
        view.keyDown(with: try view.key(0x0B, "\u{2}", .control, plain: "b"))
        await expect(pane, received: "nnew")
    }

    /// The app starts with an empty file and writes its theme there, or keeps the file when a folder of the person has the
    /// theme's name. The pane then has the colors without a theme, and the app says which file it could not read.
    @Test(arguments: [true, false]) func aPaneStartsWhenAFolderHidesTheThemeOfTheApp(direct: Bool) async throws {
        let files = FileManager.default, places = ThemeConfigRepair.Environment.live()
        let hiding = places.userThemesDirectory + "/YEN", theme = places.bundledThemesDirectory + "/YEN"
        // Both are the tool's own.
        try #require(hiding.hasPrefix(NSHomeDirectory() + "/") && theme.hasPrefix(Bundle.main.bundlePath + "/"))
        try #require(!files.fileExists(atPath: hiding) && !files.fileExists(atPath: theme))
        try files.createDirectory(atPath: places.bundledThemesDirectory, withIntermediateDirectories: true)
        try Data("background = #123456\n".utf8).write(to: URL(fileURLWithPath: theme))
        defer {
            try? files.removeItem(atPath: theme)
            try? files.removeItem(atPath: hiding)
            try? load("")
        }
        for (hidden, text, written, background) in [
            (false, "", "theme = YEN\n", "1212/3434/5656"), (true, "", "", "2828/2c2c/3434"),
            (true, "theme = YEN\n", "theme = YEN\n", "2828/2c2c/3434")
        ] {
            if hidden { try files.createDirectory(atPath: hiding, withIntermediateDirectories: true) }
            try Data(text.utf8).write(to: URL(fileURLWithPath: places.configPath))
            #expect(ThemeConfigRepair.repairConfigFile(in: places) == (written != text))
            #expect(try String(contentsOfFile: places.configPath, encoding: .utf8) == written)
            app.reloadConfig()
            #expect(app.config.errors.contains { $0 == #"not reading theme from "YEN": it is a directory"# } == (hidden && !written.isEmpty), "\(app.config.errors)")
            let pane = try Pane(colorProgram, direct: direct)
            #expect(await pane.until { pane.view.title == "ready" })
            pane.view.surfaceModel?.sendText("b")
            #expect(await pane.shows("11=<rgb:\(background)>"), "\(hidden) \(pane.view.surfaceModel?.contents(visibleOnly: false) ?? "")")
        }
    }

    /// A paste fills the terminal's buffer when its program does not read. The app goes on, and a later key waits its turn.
    @Test(arguments: [true, false]) func aBlockedPasteArrivesWholeBeforeLaterKeys(direct: Bool) async throws {
        let folder = try themes([:])
        defer { try? FileManager.default.removeItem(atPath: folder) }
        let text = (0..<8192).map { String(format: "%08dabcdefghijklmnopqrstuvwx", $0) }.joined()
        try #require(text.utf8.count == 256 * 1024)
        let expected = Data("\u{1B}[200~\(text)\u{1B}[201~end".utf8)
        let pane = try Pane(zsh(#"""
        cd '\#(folder)'; stty raw -echo; printf "\e[?2004h\e]2;ready\a"
        dd bs=1 count=1 of=received 2>/dev/null
        printf "\e]2;blocked\a"
        while [[ ! -e go ]]; do sleep 0.05; done
        head -c \#(expected.count - 1) >> received
        printf "\e]2;done\a"; sleep 60
        """#), direct: direct)
        #expect(await pane.until { pane.view.title == "ready" })
        pane.view.surfaceModel?.pasteText(text)
        for letter in "end" { pane.view.surfaceModel?.send(YEN.Input.RawKey(committed: String(letter), action: .press)) }
        #expect(await pane.until { pane.view.title == "blocked" })
        try await Task.sleep(for: .milliseconds(300))
        #expect(try Data(contentsOf: URL(fileURLWithPath: folder + "/received")).count == 1)
        try Data().write(to: URL(fileURLWithPath: folder + "/go"))
        #expect(await pane.until { pane.view.title == "done" })
        let received = try Data(contentsOf: URL(fileURLWithPath: folder + "/received"))
        // The bytes themselves would fill the log.
        let same = received == expected
        #expect(same, "\(received.count) of \(expected.count) bytes")
    }

    /// The marked text is longer than the pane is wide, and the committed text longer than one buffer of the key encoder.
    @Test(arguments: [true, false]) func aLongCompositionArrivesWhole(direct: Bool) async throws {
        let pane = try await hexPane(direct: direct), view = pane.view
        var typed = ""
        for count in [42, 43, 300, 1500] {
            let text = String(repeating: "漢字", count: count / 2) + (count % 2 == 0 ? "" : "家")
            view.mark(text)
            #expect(view.hasMarkedText())
            view.inputMethod = { [unowned view] _ in view.commit(text as NSString) }
            view.keyDown(with: try view.key(0x24, "\r"))
            #expect(!view.hasMarkedText())
            typed += text
        }
        await expect(pane, received: typed)
    }

    /// A window takes the new colors first and then gives its panes the appearance (TerminalWindow syncAppearance).
    @Test(arguments: [true, false]) func aNewAppearanceReachesTheWindowColors(direct: Bool) async throws {
        let app = try #require((NSApp.delegate as? AppDelegate)?.yen)
        let folder = NSTemporaryDirectory() + "themes-\(UUID().uuidString)"
        try FileManager.default.createDirectory(atPath: folder, withIntermediateDirectories: true)
        try Data("background = #ffffff\n".utf8).write(to: URL(fileURLWithPath: folder + "/day"))
        try Data("background = #101010\n".utf8).write(to: URL(fileURLWithPath: folder + "/night"))
        let before = NSApp.effectiveAppearance.isDark
        func appear(dark: Bool) {
            NSApp.appearance = NSAppearance(named: dark ? .darkAqua : .aqua)
            app.setDarkMode(dark)
        }
        defer {
            appear(dark: before)
            NSApp.appearance = nil
            try? load("")
            try? FileManager.default.removeItem(atPath: folder)
        }
        appear(dark: false)
        try load("theme = light:\(folder)/day,dark:\(folder)/night\n")
        let pane = try Pane("/bin/sleep 60", direct: direct), view = pane.view
        let window = view.$derivedConfig.sink { _ in
            DispatchQueue.main.async { view.surfaceModel?.setDarkMode(NSApp.effectiveAppearance.isDark) }
        }
        defer { window.cancel() }
        for (dark, white) in [(true, 16.0 / 255), (false, 1), (true, 16.0 / 255)] {
            appear(dark: dark)
            func shown() -> Bool {
                let color = NSColor(view.derivedConfig.backgroundColor).usingColorSpace(.sRGB)
                return abs((color?.greenComponent ?? -1) - white) < 0.001
            }
            #expect(await pane.until(shown), "dark: \(dark)")
            // A color of the appearance before can match first.
            try await Task.sleep(for: .milliseconds(300))
            #expect(shown(), "dark: \(dark), later")
        }
    }

    /// A window wallpaper gives each pane its own file. src/Surface.zig updateConfig reads it for the pane's appearance.
    @Test(arguments: [true, false]) func aPanesOwnFileKeepsItsAppearance(direct: Bool) async throws {
        let app = try #require((NSApp.delegate as? AppDelegate)?.yen)
        let folder = NSTemporaryDirectory() + "own-\(UUID().uuidString)"
        try FileManager.default.createDirectory(atPath: folder, withIntermediateDirectories: true)
        for (name, text) in [("day", "background = #ffffff\n"), ("night", "background = #101010\n"),
                             ("own", "theme = light:\(folder)/day,dark:\(folder)/night\nbackground-opacity = 0\n")] {
            try Data(text.utf8).write(to: URL(fileURLWithPath: "\(folder)/\(name)"))
        }
        let before = NSApp.effectiveAppearance.isDark
        NSApp.appearance = NSAppearance(named: .darkAqua)
        app.setDarkMode(true)
        defer {
            NSApp.appearance = nil
            app.setDarkMode(before)
            try? FileManager.default.removeItem(atPath: folder)
        }
        let pane = try Pane("/bin/sleep 60", direct: direct), view = pane.view
        view.surfaceModel?.setDarkMode(true)
        view.surfaceModel?.apply(YEN.Config(at: folder + "/own"))
        #expect(await pane.until { view.derivedConfig.backgroundOpacity == 0 })
        let color = try #require(NSColor(view.derivedConfig.backgroundColor).usingColorSpace(.sRGB))
        #expect(abs(color.greenComponent - 16.0 / 255) < 0.001)
        // src/config/Config.zig finalize: a light and dark theme makes window-theme follow the system.
        #expect(view.derivedConfig.windowAppearance == nil)
    }

    /// A pane that asks for a reload gives every reader the new files.
    @Test(arguments: [true, false]) func aReloadFromAPaneReadsTheNewFiles(direct: Bool) async throws {
        let app = try #require((NSApp.delegate as? AppDelegate)?.yen)
        defer { try? load("") }
        try load("font-size = 15\n")
        let pane = try Pane("/bin/sleep 60", direct: direct)
        let path = try #require(ProcessInfo.processInfo.environment["YEN_CONFIG_PATH"])
        try Data("font-size = 18\nbackground-opacity = 0.5\n".utf8).write(to: URL(fileURLWithPath: path))
        nonisolated(unsafe) var sizes: [Double] = []
        let token = NotificationCenter.default.addObserver(forName: .yenConfigDidChange, object: nil, queue: nil) {
            let config = $0.userInfo?[Notification.Name.YENConfigChangeKey] as? YEN.Config
            sizes.append(Double(config?.settings.values(.light).fontSize ?? 0))
        }
        defer { NotificationCenter.default.removeObserver(token) }
        #expect(pane.view.surfaceModel?.perform(action: "reload_config") == true)
        // One for the app and one for the pane's view.
        #expect(await pane.until { sizes.count >= 2 })
        #expect(sizes.allSatisfy { $0 == 18 })
        #expect(app.config.settings.values(.light).fontSize == 18)
        // The typed switch changes where these two come from.
        #expect(app.config.backgroundOpacity == 0.5)
        #expect(await pane.until { pane.view.derivedConfig.backgroundOpacity == 0.5 })
    }

    /// What hears of new settings can ask for newer ones. The app, its panes and what hears of them later then keep the newest.
    @Test func aReloadDuringAReloadKeepsTheNewestSettings() async throws {
        let app = try #require((NSApp.delegate as? AppDelegate)?.yen)
        let path = try #require(ProcessInfo.processInfo.environment["YEN_CONFIG_PATH"])
        defer { try? load("") }
        try load("background-opacity = 0.9\n")
        let pane = try Pane("/bin/sleep 60")
        nonisolated(unsafe) var newer: String? = "background-opacity = 0.3\n"
        let token = NotificationCenter.default.addObserver(forName: .yenConfigDidChange, object: nil, queue: nil) {
            guard $0.object == nil, let text = newer else { return }
            newer = nil
            MainActor.assumeIsolated {
                try? Data(text.utf8).write(to: URL(fileURLWithPath: path))
                app.reloadConfig()
            }
        }
        defer { NotificationCenter.default.removeObserver(token) }
        nonisolated(unsafe) var heard: [Double] = []
        let late = NotificationCenter.default.addObserver(forName: .yenConfigDidChange, object: nil, queue: nil) {
            guard $0.object == nil, let config = $0.userInfo?[Notification.Name.YENConfigChangeKey] as? YEN.Config else { return }
            heard.append(config.backgroundOpacity)
        }
        defer { NotificationCenter.default.removeObserver(late) }
        try load("background-opacity = 0.2\n")
        #expect(newer == nil)
        #if YEN_TYPED_CONFIG
        #expect(app.config.backgroundOpacity == 0.3)
        #expect(heard.last == 0.3, "heard \(heard)")
        #expect(await pane.until { pane.view.derivedConfig.backgroundOpacity == 0.3 })
        // An older value that arrives later would show by now.
        try await Task.sleep(for: .milliseconds(300))
        #expect(pane.view.derivedConfig.backgroundOpacity == 0.3)
        #else
        // The engine's build stores the settings after everything has heard of them, until the engine goes.
        #expect(app.config.backgroundOpacity == 0.2)
        #endif
    }

    /// An engine pane frees itself later, and its app object must then still exist, as in the app.
    private static var keptApp: YEN.App?

    /// The engine's app object serves only the engine's panes. Without it a reload and a new appearance still reach
    /// everything that listens, once each (src/App.zig updateConfig and colorSchemeEvent).
    @Test func theAppNeedsTheEnginesObjectOnlyForAnEnginePane() throws {
        let shared = try #require((NSApp.delegate as? AppDelegate)?.yen)
        let folder = NSTemporaryDirectory() + "app-\(UUID().uuidString)"
        try FileManager.default.createDirectory(atPath: folder, withIntermediateDirectories: true)
        for (name, text) in [("day", "background = #ffffff\n"), ("night", "background = #101010\n"), ("own", "")] {
            try Data(text.utf8).write(to: URL(fileURLWithPath: "\(folder)/\(name)"))
        }
        let before = NSApp.effectiveAppearance.isDark
        NSApp.appearance = NSAppearance(named: .aqua)
        let app = YEN.App(configPath: folder + "/own")
        Self.keptApp = app
        nonisolated(unsafe) var heard: [YEN.Config?] = []
        let token = NotificationCenter.default.addObserver(forName: .yenConfigDidChange, object: nil, queue: nil) {
            if $0.object == nil { heard.append($0.userInfo?[Notification.Name.YENConfigChangeKey] as? YEN.Config) }
        }
        defer {
            NotificationCenter.default.removeObserver(token)
            NSApp.appearance = nil
            shared.setDarkMode(before)
            shared.reloadConfig()
            try? FileManager.default.removeItem(atPath: folder)
        }
        func green() -> Int? {
            NSColor(app.config.backgroundColor).usingColorSpace(.sRGB).map { Int(($0.greenComponent * 255).rounded()) }
        }
        #expect(app.readiness == .ready && app.paneFactory != nil)

        try Data("theme = light:\(folder)/day,dark:\(folder)/night\n".utf8).write(to: URL(fileURLWithPath: folder + "/own"))
        app.reloadConfig()
        #expect(heard.count == 1 && heard.last! === app.config && green() == 255)
        NSApp.appearance = NSAppearance(named: .darkAqua)
        for _ in 1...2 { app.setDarkMode(true) }
        #expect(heard.count == 2 && heard.last! === app.config && green() == 16)

        func pane(direct: Bool) -> YEN.SurfaceView? {
            YEN.DirectSurface.choose(direct)
            defer { YEN.DirectSurface.choose(nil) }
            var config = YEN.SurfaceConfiguration()
            config.command = "/bin/sleep 60"
            return app.paneFactory?.make(config)
        }
        #expect(pane(direct: true)?.surfaceModel is YEN.DirectSurface)
        #if YEN_DIRECT_PANES
        #expect(app.app == nil)
        #endif
        #expect(pane(direct: false)?.surfaceModel is YEN.EngineSurface)
        #expect(app.app != nil && green() == 16)

        // Both kinds of pane hear a reload once.
        heard = []
        app.reloadConfig()
        #expect(heard.count == 1 && heard.last! === app.config && green() == 16)
    }

    private func hexProgram(_ modes: String) -> String {
        zsh(#"stty raw -echo; printf "\#(modes)=\e]2;ready\a"; while read -rk1 c; do printf "%02x" "'$c"; done"#)
    }

    /// A pane whose program is ready, takes raw keys and shows each byte in hex.
    private func hexPane(_ modes: String = "", direct: Bool = true) async throws -> Pane {
        let pane = try Pane(hexProgram(modes), direct: direct)
        #expect(await pane.until { pane.view.title == "ready" })
        // The view takes text only while the app handles an event. Reading the queue would launch the app.
        let event = try #require(NSEvent.otherEvent(
            with: .applicationDefined, location: .zero, modifierFlags: [], timestamp: 0, windowNumber: 0, context: nil,
            subtype: 0, data1: 0, data2: 0))
        NSApp.perform(NSSelectorFromString("_setCurrentEvent:"), with: event)
        try #require(NSApp.currentEvent != nil)
        return pane
    }

    /// All bytes the program received.
    private func expect(_ pane: Pane, received text: String, _ place: SourceLocation = #_sourceLocation) async {
        await expect(pane.view, received: text, place)
    }

    private func expect(_ view: YEN.SurfaceView, received text: String, _ place: SourceLocation = #_sourceLocation) async {
        func hex(_ text: String) -> String { text.utf8.map { String(format: "%02x", $0) }.joined() }
        // `login` writes above the mark.
        func screen() -> String {
            let text = view.surfaceModel?.contents(visibleOnly: false) ?? ""
            return text.components(separatedBy: "=").last?.filter { !$0.isWhitespace } ?? ""
        }
        view.surfaceModel?.sendText("!")
        #expect(await until { screen().hasSuffix("21") }, sourceLocation: place)
        #expect(screen() == hex(text + "!"), sourceLocation: place)
    }

    /// The key that ends a composition: an arrow also moves the cursor, and Tab and Space only commit.
    @Test(arguments: [
        ("", "하", UInt16(0x7C), "\u{F703}", "하\u{1B}[C"), ("", "か", UInt16(0x30), "\t", "か"),
        (#"\e[>8u"#, "か", UInt16(0x31), " ", "か"),
    ])
    func aKeyThatCommitsMarkedText(_ modes: String, _ text: String, _ code: UInt16, _ characters: String,
                                   _ received: String) async throws {
        let pane = try await hexPane(modes)
        pane.view.mark(text)
        pane.view.inputMethod = { [unowned view = pane.view] _ in view.commit(text as NSString) }
        pane.view.keyDown(with: try pane.view.key(code, characters))
        #expect(!pane.view.hasMarkedText())
        await expect(pane, received: received)
    }

    @Test func aHeldBackspaceEditsTheMarkedTextOnly() async throws {
        let pane = try await hexPane()
        var marked = "かきく", repeats: [Bool] = []
        pane.view.mark(marked)
        pane.view.inputMethod = { [unowned view = pane.view] event in
            repeats.append(event.isARepeat)
            marked.removeLast()
            view.mark(marked)
        }
        for again in [false, true, true] {
            pane.view.keyDown(with: try pane.view.key(0x33, "\u{7F}", repeats: again))
        }
        #expect(repeats == [false, true, true])
        await expect(pane, received: "")
    }

    /// With Option as Alt the input method sees the key without Option, so no dead key starts and no symbol appears.
    @Test(arguments: [
        ("", UInt16(0x03), "Ï", "F", NSEvent.ModifierFlags([.option, .shift]), "F", "\u{1B}F"),
        ("", UInt16(0x0E), "", "e", NSEvent.ModifierFlags.option, "e", "\u{1B}e"),
        (#"\e[>4;2m"#, UInt16(0x03), "ƒ", "f", NSEvent.ModifierFlags.option, "f", "\u{1B}[27;3;102~"),
    ])
    func optionAsAltReachesTheInputMethodAsAPlainKey(
        _ modes: String, _ code: UInt16, _ characters: String, _ plain: String, _ mods: NSEvent.ModifierFlags,
        _ typed: String, _ received: String
    ) async throws {
        try load("macos-option-as-alt = true\n")
        defer { try? load("") }
        let pane = try await hexPane(modes)
        var seen: [NSEvent] = []
        pane.view.inputMethod = { [unowned view = pane.view] event in
            seen.append(event)
            view.commit((event.characters ?? "") as NSString)
        }
        pane.view.keyDown(with: try pane.view.key(code, characters, mods, plain: plain))
        #expect(seen.map(\.characters) == [typed])
        #expect(seen.first?.modifierFlags.contains(.option) == false)
        await expect(pane, received: received)
    }

    /// AppKit beeps for Control+/ unless the view takes it as Control+_.
    @Test func controlSlashIsTakenWithoutABeep() async throws {
        let pane = try await hexPane()
        pane.view.focusDidChange(true)
        #expect(pane.view.performKeyEquivalent(with: try pane.view.key(0x2C, "/", .control)))
        await expect(pane, received: "\u{1F}")
    }

    @Test(arguments: [true, false], [true, false])
    func commandUpAcrossFocus(ownerFirst: Bool, commandFirst: Bool) async throws {
        try load("keybind = super+arrow_up=unbind\n")
        defer { try? load("") }
        let owner = try await hexPane(#"\e[>3u"#)
        defer { owner.surface?.host.close() }
        let peer = try await hexPane(#"\e[>3u"#)
        defer { peer.surface?.host.close() }
        let window = owner.window
        try #require(window.contentView).addSubview(peer.view)
        peer.view.focusDidChange(false)
        try #require(window.makeFirstResponder(owner.view))
        owner.view.flagsChanged(with: try owner.view.key(0x37, "", .command, type: .flagsChanged))
        owner.view.keyDown(with: try owner.view.key(0x7E, "\u{F700}", [.command, .function]))

        try #require(window.makeFirstResponder(peer.view))
        try #require(!owner.view.focused && peer.view.focused)
        let responder = try #require(window.firstResponder as? TypingView)
        func releaseCommand() throws {
            responder.flagsChanged(with: try responder.key(0x37, "", type: .flagsChanged))
        }
        if commandFirst { try releaseCommand() }

        // AppKit stops at the first monitor that consumes the event.
        let monitors = ownerFirst ? [owner.view, peer.view] : [peer.view, owner.view]
        func releaseUp(_ mods: NSEvent.ModifierFlags) throws {
            var event: NSEvent? = try responder.key(0x7E, "\u{F700}", mods, type: .keyUp)
            for view in monitors {
                guard let next = event else { return }
                event = view.localEventHandler(next)
            }
            if let event { window.firstResponder?.keyUp(with: event) }
        }
        try releaseUp(commandFirst ? .function : [.command, .function])
        if !commandFirst { try releaseCommand() }
        #expect(window.firstResponder === peer.view)
        await expect(owner, received: "\u{1B}[1;9:1A\u{1B}[1;9:3A")

        // The peer must still deliver the next press and its own release.
        responder.keyDown(with: try responder.key(0x7E, "\u{F700}", .function))
        try releaseUp(.function)
        await expect(peer, received: "\u{1B}[1;1:1A\u{1B}[1;1:3A")
    }

    @Test func aModifierAloneReachesAProgramThatAsksForIt() async throws {
        let pane = try await hexPane(#"\e[>10u"#)
        pane.view.flagsChanged(with: try pane.view.key(0x38, "", .shift, type: .flagsChanged))
        pane.view.flagsChanged(with: try pane.view.key(0x38, "", type: .flagsChanged))
        await expect(pane, received: "\u{1B}[57441;2u\u{1B}[57441;1:3u")
    }

    @Test func twoHalvesOfACharacterArriveAsOne() async throws {
        let pane = try await hexPane()
        for half in "😀".utf16 { pane.view.commit(NSString(characters: [half], length: 1)) }
        await expect(pane, received: "😀")
    }

    @Test func aQuestionWaitsOnTheViewForItsAnswer() async throws {
        let pane = try Pane(#"/bin/sh -c 'printf READY; head -n 2; sleep 60'"#)
        #expect(await pane.shows("READY"))
        pane.surface?.pasteText("one\ntwo\n")
        let question = try #require(pane.view.pendingClipboardConfirmation)
        #expect(question.contents == "one\ntwo\n")
        #expect(pane.surface?.contents(visibleOnly: false).contains("two") == false)
        question.complete()
        #expect(await pane.shows("two"))
    }

    @Test func theInspectorActionShowsAndHidesIt() async throws {
        let pane = try Pane("/bin/cat")
        defer { pane.surface?.host.close() }
        let surface = try #require(pane.surface)
        surface.send(.toggleInspector)
        #expect(pane.view.inspectorVisible)
        #expect(surface.perform(action: "inspector:show") && pane.view.inspectorVisible)
        #expect(surface.perform(action: "inspector:hide") && !pane.view.inspectorVisible)
        #expect(surface.perform(action: "inspector:toggle") && pane.view.inspectorVisible)
    }

    /// Command-Option-I puts the inspector below the pane. It takes half of the room and gives it back, with the keys.
    @Test(arguments: [true, false]) func theInspectorSharesTheWindowOfItsPane(direct: Bool) async throws {
        YEN.DirectSurface.choose(direct)
        defer { YEN.DirectSurface.choose(nil) }
        var config = YEN.SurfaceConfiguration()
        config.command = "/bin/cat"
        let controller = TerminalController.newWindow(app, withBaseConfig: config)
        keep(controller)
        defer { close(controller) }
        try #require(await until { controller.focusedSurface?.window != nil })
        let window = try #require(controller.window), pane = try #require(controller.focusedSurface)
        #expect((pane.surfaceModel is YEN.DirectSurface) == direct)
        var content: [String] { spoken(in: window.contentView as Any) }
        func inspects() -> Bool {
            direct ? content.contains { $0.hasPrefix("Event Mode, ") } : views(window.contentView).contains { $0 is YEN.InspectorView }
        }
        try await asAccessibilityClient {
            #expect(await until { window.firstResponder === pane && (pane.surfaceSize?.rows ?? 0) > 10 })
            let whole = place(pane), rows = try #require(pane.surfaceSize?.rows)
            #expect(!inspects())

            let key = try #require(CGEvent(keyboardEventSource: nil, virtualKey: 0x22, keyDown: true))
            key.flags = [.maskCommand, .maskAlternate]
            pane.focusDidChange(true)
            #expect(pane.performKeyEquivalent(with: try #require(NSEvent(cgEvent: key))))
            #expect(await until { inspects() })
            #expect(await until { pane.surfaceSize.map { $0.rows <= rows / 2 } == true })
            let shared = place(pane)
            #expect(shared.maxY == whole.maxY && shared.width == whole.width && abs(shared.height - whole.height / 2) <= 5, "\(shared) of \(whole)")
            #expect(await until { window.firstResponder !== pane })

            controller.toggleTerminalInspector(nil)
            #expect(await until { place(pane) == whole && pane.surfaceSize?.rows == rows })
            #expect(await until { window.firstResponder === pane })
            #expect(!inspects())
        }
    }

    /// Each row speaks its label and its value, so VoiceOver finds what the view shows.
    @Test(arguments: [
        (YEN.DirectInspectorView.Panel.terminal, "Event Mode", "button"), (.terminal, "?2004", "bracketed_paste, on"),
        (.screen, "Position (x, y)", "(5, 0)"), (.cell, "Codepoint", "U+0052 R"), (.pages, "Viewport", "active"),
        (.surface, "Click State", "none"),
    ]) func eachInspectorPanelShowsItsValues(panel: YEN.DirectInspectorView.Panel, label: String, value: String) async throws {
        let pane = try Pane(#"/bin/sh -c "printf '\\033[H\\033[2J\\033[3J\\033[?1002;2004hREADY'; sleep 60""#)
        defer { pane.surface?.host.close() }
        #expect(await pane.shows("READY"))
        try await inspecting(pane, panel) { inspector in
            #expect(await pane.until { spoken(in: inspector).contains("\(label), \(value)") }, "\(spoken(in: inspector))")
        }
    }

    @Test func theInspectorReadsOnceInACoveredWindowAndGoesOnWhenItIsSeen() async throws {
        let pane = try Pane(#"/bin/sh -c "stty raw -echo; printf '\\033[H\\033[2J\\033[3JREADY'; exec cat -v""#)
        defer { pane.surface?.host.close() }
        #expect(await pane.shows("READY"))
        let host = try #require(pane.surface?.host)
        try await inspecting(pane, .screen) { inspector in
            @MainActor func at(_ column: Int) -> Bool { spoken(in: inspector).contains("Position (x, y), (\(column), 0)") }
            #expect(await pane.until { at(5) }, "\(spoken(in: inspector))")
            host.send(text: "a")
            #expect(await pane.shows("READYa"))
            #expect(await !pane.until(within: .milliseconds(600)) { at(6) })
            pane.window.isSeen = true
            #expect(await pane.until { at(6) }, "\(spoken(in: inspector))")
            pane.window.isSeen = false
            try await Task.sleep(for: .milliseconds(300))
            host.send(text: "b")
            #expect(await pane.shows("READYab"))
            #expect(await !pane.until(within: .milliseconds(600)) { at(7) })
            // The pane moves to another window and has none for a moment.
            pane.view.removeFromSuperview()
            try await Task.sleep(for: .milliseconds(300))
            let other = CoveredWindow(contentRect: pane.window.frame, styleMask: .titled, backing: .buffered, defer: true)
            other.isReleasedWhenClosed = false
            other.isSeen = true
            other.contentView?.addSubview(pane.view)
            #expect(await pane.until { at(7) }, "\(spoken(in: inspector))")
        }
    }

    @Test func theKeyboardPanelShowsEachKeyAndKeepsNoneAfterwards() async throws {
        let pane = try Pane("/bin/sh -c \"stty raw -echo; printf READY; exec cat -v\"")
        defer { pane.surface?.host.close() }
        #expect(await pane.shows("READY"))
        let host = try #require(pane.surface?.host)
        host.recordKeys(true) { false }
        for text in ["a", "a"] { _ = host.send(HostKey(keyCode: 0, action: .press, text: text, unshifted: 0x61)) }
        let key = "Press: key_a, UTF-8: U+61  PTY: a"
        try await inspecting(pane, .keyboard) { inspector in
            #expect(await pane.until { spoken(in: inspector).filter { $0 == key }.count == 2 }, "\(spoken(in: inspector))")
        }
        #expect(await pane.until { host.recordedKeys.isEmpty }, "A closed panel keeps no keys")
    }

    @Test func theTerminalIOPanelShowsEachEventAndKeepsNoneAfterwards() async throws {
        let pane = try Pane(#"/bin/sh -c "stty raw -echo; printf READY; exec cat""#)
        defer { pane.surface?.host.close() }
        #expect(await pane.shows("READY"))
        let host = try #require(pane.surface?.host)
        host.recordOutput(true) { false }
        pane.window.isSeen = true
        try await inspecting(pane, .output) { inspector in
            #expect(await pane.until { spoken(in: inspector).contains { $0.contains("Waiting for output") } }, "\(spoken(in: inspector))")
            host.send(text: "a\u{7}")
            #expect(await pane.until { spoken(in: inspector).contains("2  execute, BEL (0x7)") }, "\(spoken(in: inspector))")
            #expect(!spoken(in: inspector).contains { $0.contains("print, ") }, "Text shows only when the person asks for it")
        }
        #expect(await pane.until { host.recordedOutput.isEmpty }, "A closed panel keeps no output")
    }

    @Test func theTerminalIOPanelSaysWhyItKeepsNothing() async throws {
        let pane = try Pane("/bin/sh -c \"stty -echo; echo READY; read -r line; stty echo; sleep 60\"")
        defer { pane.surface?.host.close() }
        #expect(await pane.shows("READY"))
        let host = try #require(pane.surface?.host)
        host.recordOutput(true) { false }
        pane.window.isSeen = true
        try await inspecting(pane, .output) { inspector in
            #expect(await pane.until { spoken(in: inspector).contains { $0.contains("Recording is paused") } }, "\(spoken(in: inspector))")
            host.send(text: "secret\r")
            #expect(await pane.until { spoken(in: inspector).contains { $0.contains("Recording stopped") } }, "\(spoken(in: inspector))")
            #expect(await pane.until { host.canResumeOutput && !spoken(in: inspector).contains { $0.contains("You can resume when") } })
        }
    }

    @Test func theTerminalIOPanelSaysWhenResumeWorks() async throws {
        let pane = try Pane("/bin/sh -c \"stty -echo; echo READY; exec sleep 60\"")
        defer { pane.surface?.host.close() }
        #expect(await pane.shows("READY"))
        let host = try #require(pane.surface?.host)
        host.recordOutput(true) { false }
        pane.window.isSeen = true
        try await inspecting(pane, .output) { inspector in
            host.send(text: "secret\r")
            #expect(await pane.until { spoken(in: inspector).contains { $0.contains("You can resume when") } }, "\(spoken(in: inspector))")
        }
    }

    @Test(arguments: [YEN.DirectInspectorView.Panel.keyboard, .output])
    func aRecordingPanelSaysThatTheProgramHasEnded(panel: YEN.DirectInspectorView.Panel) async throws {
        let pane = try Pane("/bin/sh -c \"echo READY\"")
        defer { pane.surface?.host.close() }
        #expect(await pane.until { pane.surface?.host.processExited == true })
        try await inspecting(pane, panel) { inspector in
            #expect(await pane.until { spoken(in: inspector).contains { $0.contains("The program has ended") } }, "\(spoken(in: inspector))")
        }
    }

    @Test func theTerminalIOPanelKeepsNothingWhileItsWindowIsCovered() async throws {
        let pane = try Pane(#"/bin/sh -c "stty raw -echo; printf READY; exec cat""#)
        defer { pane.surface?.host.close() }
        #expect(await pane.shows("READY"))
        let host = try #require(pane.surface?.host)
        host.recordOutput(true) { false }
        try await inspecting(pane, .output) { inspector in
            #expect(await pane.until { spoken(in: inspector).contains { $0.contains("Waiting for output") } }, "\(spoken(in: inspector))")
            host.send(text: "a\u{7}")
            #expect(await pane.shows("READYa"))
            pane.window.isSeen = true
            try await Task.sleep(for: .milliseconds(300))
            host.send(text: "b\r")
            #expect(await pane.until { !host.recordedOutput.isEmpty })
            #expect(host.recordedOutput.map(\.text) == ["CR (0xD)"])
        }
    }

    /// A segmented control with 7 names is wider than a narrow split.
    @Test func theInspectorFitsInANarrowSplit() throws {
        let pane = try Pane("/bin/sleep 60")
        defer { pane.surface?.host.close() }
        let host = try #require(pane.surface?.host)
        for panel in YEN.DirectInspectorView.Panel.allCases {
            let width = NSHostingController(rootView: YEN.DirectInspectorView(pane: host, panel: panel))
                .sizeThatFits(in: CGSize(width: 240, height: 600)).width
            #expect(width <= 240, "\(panel.rawValue): \(width)")
        }
    }

    @Test func theKeyboardPanelSaysThatAPasswordPausesIt() async throws {
        let pane = try Pane("/bin/sh -c \"stty -echo; echo READY; read -r line\"")
        defer { pane.surface?.host.close() }
        #expect(await pane.shows("READY"))
        try await inspecting(pane, .keyboard) { inspector in
            #expect(await pane.until { spoken(in: inspector).contains { $0.contains("Recording is paused") } },
                    "\(spoken(in: inspector))")
        }
    }

    private func inspecting(_ pane: Pane, _ panel: YEN.DirectInspectorView.Panel,
                            _ body: (NSView) async throws -> Void) async throws {
        let host = try #require(pane.surface?.host)
        let inspector = NSHostingView(rootView: YEN.DirectInspectorView(pane: host, panel: panel))
        inspector.frame = NSRect(x: 0, y: 0, width: 600, height: 3000)
        pane.window.contentView?.addSubview(inspector)
        try await asAccessibilityClient { try await body(inspector) }
        inspector.removeFromSuperview()
    }

    @Test func aClipboardQuestionShowsAPictureAndCanBeRemembered() throws {
        let pane = try Pane("/bin/sleep 60")
        let image = NSImage(size: NSSize(width: 2, height: 2), flipped: false) { NSColor.red.setFill(); $0.fill(); return true }
        let picture = YenVT.ClipboardContent(mime: "image/tiff", data: Array(try #require(image.tiffRepresentation)))
        var answers: [[Bool]] = []
        for remembered in [true, false] {
            pane.surface?.paneAsks(HostQuestion(kind: .clipboardRead, text: "image", contents: remembered ? [picture] : [],
                                                canRemember: remembered) { answers.append([$0, $1]) })
            let question = try #require(pane.view.pendingClipboardConfirmation)
            #expect(question.canRemember == remembered && (question.previewImage != nil) == remembered)
            question.complete(remember: remembered)
        }
        #expect(answers == [[true, true], [true, false]])
    }

    // MARK: Both engines give the same answers

    /// The input method's window sits at the cursor, also with marked text and at the right edge.
    @Test func theCandidateWindowHasTheSamePlaceOnBothEngines() async throws {
        var answers: [[NSRect]] = []
        for direct in [false, true] {
            let pane = try Pane(#"/bin/sh -c 'printf "ab日本"; read x; stty size | { read r c; printf "\033[2;${c}H"; }; printf "\033]2;edge\a"; sleep 60'"#,
                                direct: direct), view = pane.view
            #expect(await pane.shows("ab日本"))
            var found: [NSRect] = []
            func ask() {
                for range in [NSRange(), NSRange(location: 0, length: 1), NSRange(location: 1, length: 0)] {
                    found.append(view.firstRect(forCharacterRange: range, actualRange: nil))
                }
            }
            let cell = view.cellSize.width
            ask()
            for text in ["´", "かな", "e\u{301}", ""] {
                view.mark(text)
                ask()
            }
            #expect(cell > 0 && found[0].minX - view.window!.convertToScreen(view.convert(view.bounds, to: nil)).minX > 5 * cell)
            try #require(await pane.until { pane.shellHasViewSize() })
            #expect(view.surfaceModel?.send(YEN.Input.RawKey(committed: "\r", action: .press)) == true)
            #expect(await pane.until { view.title == "edge" })
            let columns = CGFloat(try #require(view.surfaceSize).columns)
            let bounds = try #require(view.window).convertToScreen(view.convert(view.bounds, to: nil))
            let lastColumn = bounds.minX + 2 + (columns - 0.5) * cell
            for text in ["かな", ""] {
                view.mark(text)
                let first = found.count
                ask()
                #expect(found[first].minX == lastColumn)
            }
            answers.append(found)
        }
        #expect(answers[1] == answers[0])
    }

    /// What the input method does at each key, and what the program then has.
    struct Composition {
        let keys: [(marks: String, commits: String)]
        let received: String
    }

    /// A dead key marks its accent. The next key replaces it, Escape and Backspace drop it, and a second accent
    /// types the first. Japanese and Chinese convert the marked text before they commit it; Korean commits a finished
    /// syllable with the key that starts the next one.
    @Test(arguments: [
        Composition(keys: [("´", ""), ("", "é")], received: "é"), Composition(keys: [("´", ""), ("", "´´")], received: "´´"),
        Composition(keys: [("´", ""), ("´", "´"), ("", "é")], received: "´é"), Composition(keys: [("´", ""), ("", "")], received: ""),
        Composition(keys: [("´", ""), ("", ""), ("", "e")], received: "e"),
        Composition(keys: [("に", ""), ("にほ", ""), ("日本", ""), ("", "日本")], received: "日本"),
        Composition(keys: [("ㅎ", ""), ("하", ""), ("한", ""), ("ㄱ", "한"), ("", "그")], received: "한그"),
        Composition(keys: [("zhong wen", ""), ("中文", ""), ("", "中文")], received: "中文")
    ], [false, true])
    func aCompositionTypesOnlyItsResult(_ sample: Composition, _ direct: Bool) async throws {
        let pane = try await hexPane(direct: direct), view = pane.view
        for (index, key) in sample.keys.enumerated() {
            view.inputMethod = { [unowned view] _ in
                if !key.commits.isEmpty { view.commit(key.commits as NSString) }
                if key.marks.isEmpty { view.unmarkText() } else { view.mark(key.marks) }
            }
            let cancels = key.marks.isEmpty && key.commits.isEmpty
            view.keyDown(with: index == 0 ? try view.key(0x27, "", plain: "'")
                : cancels ? try view.key(0x35, "\u{1B}") : try view.key(0x0E, "e"))
            #expect(view.hasMarkedText() == !key.marks.isEmpty)
        }
        await expect(pane, received: sample.received)
    }

    /// Dictation and the character viewer insert text without a key, also while an input method has marked text.
    @Test(arguments: [false, true]) func textWithoutAKeyReplacesTheMarkedText(_ direct: Bool) async throws {
        let pane = try await hexPane(direct: direct)
        pane.view.mark("か")
        pane.view.commit("spoken words 😀")
        #expect(!pane.view.hasMarkedText())
        await expect(pane, received: "spoken words 😀")
    }

    /// The panes that hold secure input, and whether each has the focus.
    private var secured: [ObjectIdentifier: Bool]? {
        Mirror(reflecting: SecureInput.shared).descendant("scoped") as? [ObjectIdentifier: Bool]
    }

    @Test(arguments: [false, true]) func aPasswordPromptHoldsSecureInputWhileItsPaneHasTheFocus(_ direct: Bool) async throws {
        var pane: Pane? = try Pane(zsh("stty -echo; print READY; read secret; stty echo; print DONE; stty -echo; read secret"),
                                   direct: direct)
        let id = ObjectIdentifier(try #require(pane?.view))
        #expect(await pane?.shows("READY") == true)
        pane?.view.focusDidChange(true)
        #expect(await pane?.until { secured?[id] == true } == true)
        pane?.view.focusDidChange(false)
        #expect(secured?[id] == false)
        pane?.view.focusDidChange(true)
        #expect(secured?[id] == true)
        #expect(pane?.view.surfaceModel?.send(YEN.Input.RawKey(committed: "\r", action: .press)) == true)
        #expect(await pane?.shows("DONE") == true)
        // The second prompt is open when its pane goes.
        #expect(await pane?.until { secured?[id] == true } == true)
        pane?.view.removeFromSuperview()
        pane = nil
        let end = ContinuousClock.now + .seconds(20)
        while secured?[id] != nil, ContinuousClock.now < end { try await Task.sleep(for: .milliseconds(20)) }
        #expect(secured != nil && secured?[id] == nil)
    }

    private let historyCommand =
        #"/bin/sh -c 'stty -echo || exit 1; printf "\033]2;ready\007"; "# +
        #"read -r go || exit 1; stty echo || exit 1; printf "\033]2;grid $(stty size)\007"; "# +
        #"i=0; while [ $i -lt 20000 ]; do i=$((i+1)); echo "line $i"; done; printf END; sleep 60'"#

    private func historyPane(direct: Bool) async throws -> Pane {
        let pane = try Pane(historyCommand, direct: direct)
        // A write at the initial width can change which whole pages the scrollback limit drops.
        try #require(await pane.until { pane.view.title == "ready" && pane.shellHasViewSize() })
        try #require(pane.view.surfaceModel?.send(YEN.Input.RawKey(committed: "\r", action: .press)) == true)
        #expect(await pane.shows("END"))
        let grid = try #require(pane.view.surfaceSize)
        #expect(await pane.until { pane.view.title == "grid \(grid.rows) \(grid.columns)" })
        return pane
    }

    /// The rows that stay above the screen for a configured limit in bytes or rows.
    @Test(arguments: ["= 0", "= 1", "= 200000", "= 1000000", "-lines = 300"])
    func aLimitKeepsTheSameHistoryOnBothEngines(_ limit: String) async throws {
        try load("scrollback-limit\(limit)\n")
        defer { try? load("") }
        var kept: [String] = []
        for direct in [false, true] {
            let pane = try await historyPane(direct: direct)
            kept.append(try #require(pane.view.surfaceModel?.contents(visibleOnly: false)))
        }
        // The rows themselves would fill the log.
        let same = kept[1] == kept[0]
        #expect(same, "rows \(kept.map { $0.split(separator: "\n").count })")
        #expect(kept[0].hasSuffix("line 20000\nEND"))
    }

    /// What VoiceOver reads from a pane: the text, its lines and ranges, its font, and the selection.
    private func voiceOver(_ view: YEN.SurfaceView) -> [String] {
        let count = view.accessibilityNumberOfCharacters(), place = NSRange(location: 20, length: 40)
        let font = view.accessibilityAttributedString(for: place)?.attribute(.font, at: 0, effectiveRange: nil) as? NSFont
        return [
            "text \(view.accessibilityValue() as? String ?? "none")", "count \(count)", "line \(view.accessibilityLine(for: count))",
            "visible \(view.accessibilityVisibleCharacterRange())", "part \(view.accessibilityString(for: place) ?? "none")",
            "font \([font?.fontName, font?.familyName, font?.displayName, font?.pointSize.description].map { $0 ?? "none" })",
            "selected \(view.accessibilitySelectedText() ?? "none")", "range \(view.accessibilitySelectedTextRange())"
        ]
    }

    /// Which engine answered, on which system.
    @Test func recordAbout() throws {
        let info = yen_info()
        let version = String(decoding: UnsafeRawBufferPointer(start: info.version, count: Int(info.version_len)), as: UTF8.self)
        try EngineRecord.add("about", settings: ["region = \(Locale.current.identifier)"],
                               [version, ProcessInfo.processInfo.operatingSystemVersionString])
    }

    /// Text above the screen, wide and combined characters, written and missing spaces at the end, a wrapped line.
    @Test func recordVoiceOver() async throws {
        let script = #"""
            printf "\e[H\e[2J\e[3J"
            for i in {1..40}; do print -r -- "row $i  "; done
            printf "\346\274\242\345\255\227 e\314\201 \360\237\230\200\tend\n\n%0200d\nlast\e]2;ready\a"
            sleep 60
            """#
        let pane = try Pane(zsh(script), direct: false), view = pane.view
        #expect(await pane.until { view.title == "ready" })
        try #require(view.surfaceModel != nil && !(view.surfaceModel is YEN.DirectSurface))
        var heard: [String] = []
        for step in ["scroll_to_bottom", "select_all", "adjust_selection:up", "adjust_selection:left", "scroll_to_top"] {
            _ = view.surfaceModel?.perform(action: step)
            if step == "scroll_to_top" { #expect(await pane.until { view.surfaceModel?.contents(visibleOnly: true).hasPrefix("row 1 ") == true }) }
            heard += voiceOver(view)
        }
        try EngineRecord.check("voiceover", settings: ["command = \(zsh(script))"], heard)
    }

    /// The input method's window sits at the cursor, also with marked text and at the right edge.
    @Test func recordCandidateWindow() async throws {
        let command = #"/bin/sh -c 'printf "ab日本"; read x; stty size | { read r c; printf "\033[2;${c}H"; }; printf "\033]2;edge\a"; sleep 60'"#
        let pane = try Pane(command, direct: false), view = pane.view
        #expect(await pane.shows("ab日本"))
        try #require(view.surfaceModel != nil && !(view.surfaceModel is YEN.DirectSurface))
        let grid = try #require(view.window).convertToScreen(view.convert(view.bounds, to: nil)).insetBy(dx: 2, dy: 2), cell = view.cellSize
        let columns = CGFloat(try #require(view.surfaceSize).columns)
        try #require(cell.width > 0 && cell.height > 0)
        var found: [String] = []
        /// In cells from the top left of the grid, because the size of a cell follows the display. At the edge, from the last column.
        func ask(_ name: String, from column: CGFloat = 0) {
            for range in [NSRange(), NSRange(location: 0, length: 1), NSRange(location: 1, length: 0)] {
                let place = view.firstRect(forCharacterRange: range, actualRange: nil)
                let cells = [(place.minX - grid.minX) / cell.width - column, (grid.maxY - place.maxY) / cell.height,
                             place.width / cell.width, place.height / cell.height]
                found.append("\(name) \(range) " + cells.map { String(format: "%.1f", $0) }.joined(separator: " "))
            }
        }
        ask("plain")
        for text in ["´", "かな", "e\u{301}", ""] {
            view.mark(text)
            ask("marked \(text)")
        }
        try #require(await pane.until { pane.shellHasViewSize() })
        #expect(view.surfaceModel?.send(YEN.Input.RawKey(committed: "\r", action: .press)) == true)
        #expect(await pane.until { view.title == "edge" })
        for text in ["かな", ""] {
            view.mark(text)
            ask("edge \(text)", from: columns)
        }
        try EngineRecord.check("candidate window", settings: ["command = \(command)"], found)
    }

    @Test(arguments: ["= 0", "= 1", "= 200000", "= 1000000", "-lines = 300"])
    func recordHistory(_ limit: String) async throws {
        try load("scrollback-limit\(limit)\n")
        defer { try? load("") }
        let pane = try await historyPane(direct: false)
        try #require(!(pane.view.surfaceModel is YEN.DirectSurface))
        let kept = try #require(pane.view.surfaceModel?.contents(visibleOnly: false))
        #expect(kept.hasSuffix("line 20000\nEND"))
        try EngineRecord.check("history\(limit)", settings: ["scrollback-limit\(limit)", "command = \(historyCommand)"], ["\(kept.split(separator: "\n").count)"])
    }
}
#endif
