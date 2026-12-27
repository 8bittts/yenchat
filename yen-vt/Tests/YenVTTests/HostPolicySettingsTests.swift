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
}
