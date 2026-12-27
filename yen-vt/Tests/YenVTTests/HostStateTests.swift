import CoreText
import Foundation
import Testing
@testable import YenVT

@MainActor
struct HostStateTests {
    /// src/Surface.zig needsConfirmQuit with the default `confirm-close-surface = true`.
    @Test func onlyAPromptOrAnEndedChildClosesWithoutAQuestion() async throws {
        let host = try await HostFixture.showing("text")
        defer { host.pane.close() }
        let core = try #require(host.pane.pane).core
        #expect(host.pane.needsConfirmQuit)
        core.write(Array("\r\n\u{1B}]133;A\u{7}$ \u{1B}]133;B\u{7}".utf8))
        #expect(!host.pane.needsConfirmQuit)
        core.write(Array("\u{1B}[?1049h".utf8))
        #expect(host.pane.needsConfirmQuit)
        core.write(Array("\u{1B}[?1049l".utf8))
        #expect(!host.pane.needsConfirmQuit)
        core.write(Array("ls\r\n\u{1B}]133;C\u{7}out".utf8))
        #expect(host.pane.needsConfirmQuit)
    }

    @Test func anEndedChildNeedsNoQuestion() async throws {
        let host = try HostFixture("true")
        defer { host.pane.close() }
        #expect(!host.pane.needsConfirmQuit)
        host.pane.start()
        #expect(await host.until { host.closed == [true] })
        #expect(!host.pane.needsConfirmQuit)
    }

    @Test func theTerminalNameIsTheChildsOwn() async throws {
        let host = try HostFixture(#"printf '\033]2;%s\007' "$(tty)"; exec sleep 60"#)
        defer { host.pane.close() }
        #expect(host.pane.ttyName == nil)
        host.pane.start()
        var name: String?
        #expect(await host.until {
            for case .title(let title) in host.recorder.events where title.hasPrefix("/dev/tty") { name = title }
            return name != nil
        })
        #expect(host.pane.ttyName == name)
    }

    /// The renderer holds the face in pixels; embedded.zig yen_surface_quicklook_font divides by the scale.
    @Test func theTextFontIsInPoints() async throws {
        let host = try await HostFixture.showing("")
        defer { host.pane.close() }
        let font = try #require(host.pane.textFont)
        #expect(CTFontGetSize(font) == 13)
        #expect(CTFontCopyPostScriptName(font) as String == "JetBrainsMono-Regular")
    }
}
