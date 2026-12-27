#if DEBUG && YEN_VT_DEBUG
import AppKit
import Testing
import YENKit
import YenVT
@testable import YEN

/// Panes on YEN's own engine behind the app's own view, in windows that never reach the screen.
@MainActor
@Suite(.serialized)
struct DirectSurfaceTests {
    @MainActor
    private final class Pane {
        let view: YEN.SurfaceView
        let window = NSWindow(contentRect: NSRect(x: 0, y: 0, width: 640, height: 400), styleMask: .titled,
                              backing: .buffered, defer: true)
        var surface: YEN.DirectSurface? { view.surfaceModel as? YEN.DirectSurface }

        init(_ command: String, direct: Bool = true) throws {
            UserDefaults.yen.set(direct, forKey: YEN.DirectSurface.settingKey)
            defer { UserDefaults.yen.removeObject(forKey: YEN.DirectSurface.settingKey) }
            let app = try #require((NSApp.delegate as? AppDelegate)?.yen.app)
            var config = YEN.SurfaceConfiguration()
            config.command = command
            config.environmentVariables["PANE_TEST"] = "from the app"
            view = YEN.SurfaceView(app, baseConfig: config)
            window.isReleasedWhenClosed = false
            window.contentView = NSView()
            window.contentView?.addSubview(view)
            view.frame = NSRect(x: 0, y: 0, width: 600, height: 300)
            view.sizeDidChange(view.frame.size)
        }

        func shows(_ text: String) async -> Bool {
            await until { self.surface?.contents(visibleOnly: false).contains(text) == true }
        }

        func until(_ condition: () -> Bool) async -> Bool {
            let end = ContinuousClock.now + .seconds(20)
            while !condition() {
                guard ContinuousClock.now < end else { return false }
                try? await Task.sleep(for: .milliseconds(20))
            }
            return true
        }
    }

    /// The app's configuration holds only `line` while `body` runs.
    private func withSetting(_ line: String, _ body: () throws -> Void) throws {
        let config = try #require((NSApp.delegate as? AppDelegate)?.yen.config)
        let loaded = try #require(config.config), before = try #require(yen_config_clone(loaded))
        let file = FileManager.default.temporaryDirectory.appendingPathComponent("\(UUID().uuidString).yen")
        try Data("\(line)\n".utf8).write(to: file)
        config.clone(config: try #require(YEN.Config.loadConfig(at: file.path, finalize: true)))
        defer {
            config.clone(config: before)
            try? FileManager.default.removeItem(at: file)
        }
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

    /// src/apprt/surface.zig shouldInheritWorkingDirectory
    @Test(arguments: [
        ("window", YEN_SURFACE_CONTEXT_WINDOW), ("tab", YEN_SURFACE_CONTEXT_TAB), ("split", YEN_SURFACE_CONTEXT_SPLIT),
    ])
    func aNewPaneTakesTheFolderOnlyWhenItsSettingSaysSo(_ name: String, _ context: yen_surface_context_e) throws {
        let pane = try Pane("/bin/sleep 60")
        pane.view.pwd = "/tmp"
        #expect(pane.surface?.inherited(context).workingDirectory == "/tmp")
        try withSetting("\(name)-inherit-working-directory = false") {
            for other in [YEN_SURFACE_CONTEXT_WINDOW, YEN_SURFACE_CONTEXT_TAB, YEN_SURFACE_CONTEXT_SPLIT] {
                #expect(pane.surface?.inherited(other).workingDirectory == (other == context ? nil : "/tmp"))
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
}
#endif
