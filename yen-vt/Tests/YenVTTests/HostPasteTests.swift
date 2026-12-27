import CoreGraphics
import Foundation
import Testing
@testable import YenVT

/// Pastes of a direct pane. Expected results come from the pinned engine: src/Surface.zig startClipboardRequest,
/// completeClipboardPaste, completeClipboardPasteEvent and textCallback; src/terminal/paste.zig.
@MainActor
struct HostPasteTests {
    private let text = ClipboardContent(mime: "text/plain", data: Array("one\ntwo".utf8))
    private let image = ClipboardContent(mime: "image/png", data: [0, 1])

    /// A program that shows every byte it gets, with ^[ for escape.
    private func reading(_ modes: String, _ change: (inout HostSettings.Resolved) -> Void = { _ in }) async throws -> HostFixture {
        let host = try HostFixture("stty raw -echo; printf '\(modes)READY'; exec cat -vu", settings: HostFixture.settings(change))
        host.recorder.clipboard = [text, image]
        _ = host.pane.resize(to: CGSize(width: 2404, height: 344), scale: 2)
        host.pane.start()
        try #require(await shown("READY", host))
        return host
    }

    private func shown(_ text: String, _ host: HostFixture) async -> Bool {
        await host.until { host.pane.text(visibleOnly: true).replacing("\n", with: "").contains(text) }
    }

    private func encoded(_ text: String) -> String { Data(text.utf8).base64EncodedString() }

    // MARK: Paste events, mode 5522

    @Test(arguments: [("paste_from_clipboard", ""), ("paste_from_selection", ":loc=primary")])
    func aProgramGetsTheTypesAndNotTheText(_ action: String, _ location: String) async throws {
        let host = try await reading(#"\033[?5522h"#)
        defer { host.pane.close() }
        #expect(host.pane.perform(action: action))
        #expect(await shown(";" + encoded("text/plain image/png\n") + #"^[\"#, host))
        #expect(await shown("type=read:status=OK\(location):pw=", host))
        #expect(!host.pane.text(visibleOnly: true).contains("one"))
        #expect(host.recorder.actions.isEmpty && host.recorder.questions.isEmpty)
        #expect(host.recorder.clipboardsRead == [location.isEmpty ? .standard : .selection])
        #expect(host.recorder.mimesRead == [[]])
    }

    /// The person pasted, so the program reads once without a question.
    @Test func thePasswordOfAnEventReadsOnceWithoutAQuestion() async throws {
        let host = try await reading(#"\033[?5522h"#)
        defer { host.pane.close() }
        #expect(host.pane.perform(action: "paste_from_clipboard"))
        try #require(await shown("status=DONE", host))
        let screen = host.pane.text(visibleOnly: true).replacing("\n", with: "")
        let password = try #require(screen.firstMatch(of: /:pw=([A-Za-z0-9+\/=]+)/)?.1)
        let query = Array("\u{1b}]5522;type=read:pw=\(password):name=\(encoded("test"));\(encoded("text/plain"))\u{1b}\\".utf8)
        let core = try #require(host.pane.pane).core
        core.write(query)
        #expect(await shown(";" + encoded("one\ntwo"), host))
        #expect(host.recorder.questions.isEmpty)
        core.write(query)
        #expect(await host.until { host.recorder.questions.map(\.kind) == [.clipboardRead] })
    }

    @Test func aReadOnlyPaneSendsNoEvent() async throws {
        let host = try await reading(#"\033[?5522h"#)
        defer { host.pane.close() }
        host.pane.pane?.readOnly = true
        #expect(host.pane.perform(action: "paste_from_clipboard"))
        try #require(host.pane.pane).core.write(Array("\u{1b}[5n".utf8))
        #expect(await shown("^[[0n", host))
        #expect(!host.pane.text(visibleOnly: true).contains("5522"))
    }

    @Test func typedAndDroppedTextIsNeverAnEvent() async throws {
        let host = try await reading(#"\033[?5522h"#)
        defer { host.pane.close() }
        host.pane.send(text: "typed")
        host.pane.paste("dropped")
        #expect(await shown("READYtypeddropped", host))
    }

    // MARK: Paste protection

    @Test(arguments: [("", true, true, true), ("", false, true, false), (#"\033[?2004h"#, true, true, false),
                      (#"\033[?2004h"#, true, false, true), (#"\033[?2004h"#, false, false, false)])
    func unsafeTextAsksAsTheSettingsSay(_ modes: String, _ protects: Bool, _ trusts: Bool, _ asks: Bool) async throws {
        let host = try await reading(modes) {
            $0.input.protectsPaste = protects
            $0.input.trustsBracketedPaste = trusts
        }
        defer { host.pane.close() }
        host.pane.paste("one\ntwo")
        #expect(host.recorder.questions.map(\.kind) == (asks ? [.unsafePaste] : []))
        if !asks { #expect(await shown("two", host)) }
    }
}
