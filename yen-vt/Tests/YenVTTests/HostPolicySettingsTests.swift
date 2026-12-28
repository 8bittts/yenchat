import Foundation
import Testing
@testable import YenVT

/// Settings that decide a question or a window size, from the file to what the app and the child see.
@MainActor
struct HostPolicySettingsTests {
    private let files: SettingsFixture

    init() throws { files = try SettingsFixture() }

    /// src/Surface.zig completeClipboardPaste
    @Test(arguments: [
        ("", false, "a\nb", true), ("", false, "ab", false),
        ("", true, "a\nb", false), ("", true, "a\u{1B}[201~b", true),
        ("clipboard-paste-bracketed-safe = false", true, "a\nb", true),
        ("clipboard-paste-bracketed-safe = false", true, "ab", false),
        ("clipboard-paste-protection = false", false, "a\nb", false),
        ("clipboard-paste-protection = false", true, "a\u{1B}[201~b", false),
        ("clipboard-paste-protection = false\nclipboard-paste-bracketed-safe = false", true, "a\nb", false),
    ]) func aPasteAsksOnlyWhenConfigured(text: String, bracketed: Bool, paste: String, asks: Bool) throws {
        let host = try HostFixture("exec sleep 60", settings: files.load(text))
        defer { host.pane.close() }
        let core = try #require(host.pane.start()).core
        if bracketed { core.write(Array("\u{1B}[?2004h".utf8)) }
        host.pane.paste(paste)
        #expect(host.recorder.questions.map(\.text) == (asks ? [paste] : []))
    }

    @Test func aReloadChangesWhatAPasteAsks() async throws {
        let host = try HostFixture("printf READY; head -n 2; printf DONE", settings: files.load(""))
        defer { host.pane.close() }
        host.pane.start()
        #expect(await host.until { host.pane.text(visibleOnly: false).contains("READY") })
        host.pane.paste("held\nx\n")
        #expect(host.recorder.questions.count == 1)
        host.pane.apply(try files.load("clipboard-paste-protection = false"))
        host.pane.paste("one\ntwo\n")
        #expect(host.recorder.questions.count == 1)
        #expect(await host.until { host.closed == [true] })
        let shown = host.pane.text(visibleOnly: false)
        #expect(shown.contains("two") && shown.contains("DONE") && !shown.contains("held"))
    }

    /// src/Surface.zig needsConfirmQuit
    @Test func closingAsksAsConfigured() async throws {
        let host = try HostFixture("read line", settings: files.load("confirm-close-surface = false"))
        defer { host.pane.close() }
        let pane = try #require(host.pane.start())
        #expect(!host.pane.needsConfirmQuit)
        pane.readOnly = true
        #expect(host.pane.needsConfirmQuit)
        pane.readOnly = false
        pane.core.write(Array("\r\n\u{1B}]133;A\u{7}$ \u{1B}]133;B\u{7}".utf8))
        host.pane.apply(try files.load(""))
        #expect(!host.pane.needsConfirmQuit)
        host.pane.apply(try files.load("confirm-close-surface = always"))
        #expect(host.pane.needsConfirmQuit)
        host.pane.send(text: "end\n")
        #expect(await host.until { host.closed == [true] })
        #expect(!host.pane.needsConfirmQuit)
    }

    /// src/Surface.zig clipboardWrite and startClipboardRequest; src/termio/stream_handler.zig deviceAttributes
    @Test func aReloadChangesWhatAProgramMayDoWithTheClipboard() async throws {
        let host = try HostFixture("stty raw -echo; printf READY; exec cat -vu",
                                   settings: files.load("clipboard-read = allow\nclipboard-write = deny"))
        defer { host.pane.close() }
        host.recorder.clipboard = [ClipboardContent(mime: "text/plain", data: Array("yen".utf8))]
        let core = try #require(host.pane.start()).core
        func shown() -> String { host.pane.text(visibleOnly: true) }
        /// What the program gets back; the status report comes last.
        func answers(_ query: String) async -> String {
            core.write(Array("\u{1B}[H\u{1B}[2J\(query)".utf8))
            // The app answers a clipboard request on the main queue, the terminal a status request at once.
            await withCheckedContinuation { done in DispatchQueue.main.async { done.resume() } }
            core.write(Array("\u{1B}[5n".utf8))
            #expect(await host.until { shown().contains("^[[0n") })
            return shown()
        }
        let read = "\u{1B}]52;c;?\u{1B}\\", write = "\u{1B}]52;c;bmV3\u{7}", attributes = "\u{1B}[c"
        #expect(await host.until { shown().contains("READY") })

        #expect(await answers(read).contains("52;c;eWVu"))
        #expect(await !answers(write + attributes).contains(";52c"))
        #expect(host.recorder.questions.isEmpty && host.recorder.actions.isEmpty)

        host.pane.apply(try files.load("clipboard-read = deny\nclipboard-write = ask"))
        #expect(await !answers(read).contains("eWVu"))
        #expect(host.recorder.questions.isEmpty)
        #expect(await answers(write + attributes).contains(";52c"))
        #expect(host.recorder.questions.map(\.kind) == [.clipboardWrite] && host.recorder.actions.isEmpty)

        // The engine's defaults: ask to read, allow to write.
        host.pane.apply(try files.load(""))
        #expect(await !answers(read).contains("eWVu"))
        #expect(host.recorder.questions.map(\.kind) == [.clipboardWrite, .clipboardRead])
        _ = await answers(write)
        #expect(host.recorder.actions == [.copy([ClipboardContent(mime: "text/plain", data: Array("new".utf8))], .standard)])
    }

    /// src/termio/Termio.zig changeConfig
    @Test func aReloadChangesTheAnswerToAnEnquiry() async throws {
        let host = try HostFixture("stty raw -echo; printf READY; exec cat -vu", settings: files.load("enquiry-response = first"))
        defer { host.pane.close() }
        let core = try #require(host.pane.start()).core
        for (text, answer) in [("", "READY"), ("enquiry-response = first", "first"), ("enquiry-response = second", "second")] {
            if !text.isEmpty {
                host.pane.apply(try files.load(text))
                core.write([5])
            }
            #expect(await host.until { host.pane.text(visibleOnly: true).contains(answer) })
        }
    }

    /// src/Surface.zig showDesktopNotification and resizeWindow
    @Test func aReloadChangesWhatAProgramMayDo() async throws {
        let report = #"printf '\033]9;%s\007\033[8;30;90t' "#
        let host = try HostFixture("\(report) first; read a; sleep 1.1; \(report) second; read a; sleep 1.1; \(report) third",
                                   settings: files.load("desktop-notifications = false\nvt-window-resize-allowed = true"))
        defer { host.pane.close() }
        func seen() -> (notes: [String], sizes: Int) {
            var notes: [String] = [], sizes = 0
            for event in host.recorder.events {
                if case .notification(_, let body) = event { notes.append(body) }
                if case .resizeWindow = event { sizes += 1 }
            }
            return (notes, sizes)
        }
        host.pane.start()
        #expect(await host.until { seen().sizes == 1 })
        host.pane.apply(try files.load(""))
        host.pane.send(text: "\n")
        #expect(await host.until { seen().notes == ["second"] })
        host.pane.apply(try files.load("desktop-notifications = false"))
        host.pane.send(text: "\n")
        #expect(await host.until { host.closed == [true] })
        #expect(seen().notes == ["second"] && seen().sizes == 1)
    }

    /// src/Surface.zig recomputeInitialSize and the limits of Config.zig finalize.
    @Test func aWindowOpensWithTheConfiguredGrid() async throws {
        let padding = "window-padding-x = 11,3\nwindow-padding-y = 7\n"
        let host = try HostFixture("stty size", settings: files.load(padding + "window-width = 61\nwindow-height = 17"))
        defer { host.pane.close() }
        let size = try #require(host.pane.configuredSize)
        _ = host.pane.resize(to: size, scale: 2)
        host.pane.start()
        #expect(await host.until { host.closed == [true] })
        #expect(host.pane.text(visibleOnly: false).contains("17 61"))

        host.pane.apply(try files.load(padding + "window-width = 1\nwindow-height = 1\nfont-size = 20"))
        let grid = host.pane.resize(to: try #require(host.pane.configuredSize), scale: 2)
        #expect(grid?.columns == 10 && grid?.rows == 4)
        for half in ["", "window-width = 61", "window-height = 17"] {
            host.pane.apply(try files.load(half))
            #expect(host.pane.configuredSize == nil)
        }
    }

    /// A pane paints with the values of its file, at the start and after each reload.
    /// What each value paints is proved in the renderer's own suites.
    @Test func aPanePaintsWithTheConfiguredValuesAndWithEachReload() async throws {
        let host = try HostFixture("printf READY; exec /bin/sleep 60", settings: files.load("""
            search-foreground = cell-background
            search-background = #102030
            search-selected-foreground = #405060
            search-selected-background = cell-foreground
            bold-color = #708090
            faint-opacity = 0.25
            minimum-contrast = 3
            cursor-opacity = 0.75
            window-padding-color = extend-always
            background-opacity = 0.5
            background-opacity-cells = true
            window-colorspace = display-p3
            alpha-blending = linear-corrected
            """))
        defer { host.pane.close() }
        let pane = try #require(host.pane.start())
        func color(_ red: UInt8, _ green: UInt8, _ blue: UInt8) -> RGBColor { RGBColor(red: red, green: green, blue: blue) }
        let wanted = PaintSettings(
            bold: .color(color(0x70, 0x80, 0x90)), faintOpacity: 0.25, minimumContrast: 3, cursorOpacity: 0.75,
            search: SearchColors(
                match: SelectionColors(foreground: .cellBackground, background: .rgb(color(0x10, 0x20, 0x30))),
                selected: SelectionColors(foreground: .rgb(color(0x40, 0x50, 0x60)), background: .cellForeground)),
            padding: .extendAlways, backgroundOpacity: 0.5, translucentCells: true, displayP3: true, blending: .corrected)
        #expect(try pane.capture().paint == wanted)

        try host.pane.apply(files.load("bold-color = bright\nwindow-padding-color = extend\nalpha-blending = linear"))
        #expect(try pane.capture().paint == PaintSettings(bold: .bright, padding: .extend, blending: .linear))
        try host.pane.apply(files.load(""))
        #expect(try pane.capture().paint == PaintSettings())
    }

    /// The app's glass view paints the background, so the pane leaves it clear (renderer/generic.zig updateFrame).
    @Test(arguments: [("macos-glass-regular", 0), ("macos-glass-clear", 0), ("true", 128), ("20", 128), ("false", 128)] as [(String, UInt8)])
    func onlyAGlassStyleLeavesTheBackgroundToTheApp(blur: String, alpha: UInt8) async throws {
        let text = "background-opacity = 0.5\nbackground-blur = \(blur)"
        let host = try HostFixture("printf READY; exec /bin/sleep 60", settings: files.load(text))
        defer { host.pane.close() }
        let paint = try #require(host.pane.start()).capture().paint
        #expect(paint.backgroundAlpha == alpha)
        #expect(paint.backgroundOpacity == 0.5)
    }
}
