import CoreGraphics
import Foundation
import GhosttyVt
import Testing
@testable import YenVT

/// Labels and formats: src/inspector/widgets/surface.zig and key.zig; the limit of 50 is Inspector.zig recordKeyEvent.
@MainActor
struct InspectorInputTests {
    private func value(_ label: String, in sections: [InspectorSection]) -> String? {
        sections.flatMap(\.rows).first { $0.label == label }?.value
    }

    @Test func theSurfacePanelShowsTheSizesAndThePointer() async throws {
        let settings = try HostFixture.settings { $0.padding = .init(top: 3, left: 5, bottom: 0, right: 0) }
        let host = try HostFixture("printf READY; sleep 60", settings: settings)
        defer { host.pane.close() }
        _ = host.pane.resize(to: CGSize(width: 800, height: 400), scale: 2)
        let pane = try #require(host.pane.start()), cell = pane.geometry
        let first = try #require(await host.pane.inspectSurface()).sections
        #expect(value("Screen Size", in: first) == "1600px × 800px")
        #expect(value("Grid Size", in: first) == "\(cell.cols)c × \(cell.rows)r")
        #expect(value("Cell Size", in: first) == "\(cell.cellWidth)px × \(cell.cellHeight)px")
        let right = 1600 - 10 - Int(cell.cols) * Int(cell.cellWidth), bottom = 800 - 6 - Int(cell.rows) * Int(cell.cellHeight)
        #expect(value("Window Padding", in: first) == "T=6 B=\(bottom) L=10 R=\(right) px")
        #expect(value("Size (Points)", in: first) == "13.00 pt")
        #expect(value("Size (Pixels)", in: first) == "26.00 px")
        #expect(value("Hover Grid", in: first) == "none" && value("Click State", in: first) == "none")

        // The middle of column 3, row 2.
        let x = 10 + Int(cell.cellWidth) * 7 / 2, y = 6 + Int(cell.cellHeight) * 5 / 2
        host.pane.movePointer(to: CGPoint(x: CGFloat(x) / 2, y: CGFloat(y) / 2), mods: 0)
        _ = host.pane.press(.left, down: true, mods: 0)
        let pressed = try #require(await host.pane.inspectSurface()).sections
        #expect(value("Hover Grid", in: pressed) == "row=2, col=3")
        #expect(value("Hover Point", in: pressed) == "(\(x - 10)px, \(y - 6)px)")
        #expect(value("Click State", in: pressed) == "L")
        #expect(value("Click Grid", in: pressed) == "row=2, col=3")
        #expect(value("Click Point", in: pressed) == "(\(x)px, \(y)px)")
        _ = host.pane.press(.left, down: false, mods: 0)
        #expect(value("Click State", in: try #require(await host.pane.inspectSurface()).sections) == "none")
    }

    @Test func theKeyboardPanelShowsWhatEachKeyDid() async throws {
        let host = try await HostFixture.typing("keybind = ctrl+n=text:hi\n")
        defer { host.pane.close() }
        _ = host.pane.send(.letter("x"))
        #expect(host.pane.recordedKeys.isEmpty)
        host.pane.recordKeys(true) { false }
        for key in [HostKey.letter("a"), .escape, .letter("n", UInt16(GHOSTTY_MODS_CTRL))] { _ = host.pane.send(key) }
        let rows = InspectorKey.sections(host.pane.recordedKeys).flatMap(\.rows)
        #expect(rows.map(\.label) == ["Press: Ctrl+key_n", "Press: escape", "Press: key_a"])
        #expect(rows.map(\.value) == [
            "UTF-8: (empty)  PTY: (no data)  Binding: text", "UTF-8: (empty)  PTY: ESC", "UTF-8: U+61  PTY: a",
        ])
        host.pane.clearRecordedKeys()
        #expect(host.pane.recordedKeys.isEmpty)
        _ = host.pane.send(.letter("b"))
        #expect(host.pane.recordedKeys.count == 1)
        host.pane.recordKeys(false)
        #expect(host.pane.recordedKeys.isEmpty)
    }

    /// key.zig label
    @Test func aKeyWithoutANameShowsItsText() async throws {
        let host = try await HostFixture.typing()
        defer { host.pane.close() }
        host.pane.recordKeys(true) { false }
        _ = host.pane.send(HostKey(keyCode: 0xffff, action: .press, text: "é"))
        _ = host.pane.send(HostKey(keyCode: 0xffff, action: .press))
        #expect(InspectorKey.sections(host.pane.recordedKeys).flatMap(\.rows).map(\.label) == ["Press: unidentified", "Press: é"])
    }

    /// The view tells rows apart by their id, and a newer key must not take the id of an older one.
    @Test func theSameKeyTwiceGivesTwoRowsThatKeepTheirIds() async throws {
        let host = try await HostFixture.typing()
        defer { host.pane.close() }
        host.pane.recordKeys(true) { false }
        func ids() -> [String] { InspectorKey.sections(host.pane.recordedKeys).flatMap(\.rows).map(\.id) }
        _ = host.pane.send(.letter("a"))
        let first = ids()
        _ = host.pane.send(.letter("a"))
        #expect(ids().count == 2 && Set(ids()).count == 2 && ids().last == first.first)
        host.pane.clearRecordedKeys()
        _ = host.pane.send(.letter("a"))
        #expect(Set(ids() + first).count == 2)
    }

    @Test func onlyTheLastFiftyKeysStay() async throws {
        let host = try await HostFixture.typing()
        defer { host.pane.close() }
        host.pane.recordKeys(true) { false }
        for _ in 0..<50 { _ = host.pane.send(.letter("a")) }
        _ = host.pane.send(.letter("b"))
        #expect(host.pane.recordedKeys.count == 50)
        #expect(host.pane.recordedKeys.last?.text == "b" && host.pane.recordedKeys.first?.text == "a")
    }

    /// The watch for secure input is up to 200 ms late and stops without focus, so each key asks the terminal.
    @Test func aPasswordIsNeverRecorded() async throws {
        let host = try HostFixture("stty -echo; echo READY; read -r line; stty echo; echo DONE; read -r line")
        defer { host.pane.close() }
        host.pane.start()
        host.pane.setFocused(false)
        host.pane.recordKeys(true) { false }
        #expect(await host.until(.seconds(20)) { host.pane.text(visibleOnly: false).contains("READY") })
        let events = host.recorder.events.count
        #expect(host.pane.keyRecordingIsPaused)
        _ = host.pane.send(.letter("a"))
        _ = host.pane.send(HostKey(keyCode: 0x24, action: .press, text: "\r", unshifted: 13))
        #expect(host.pane.recordedKeys.isEmpty)
        #expect(host.recorder.events.count == events, "The question alone must not change secure input")
        #expect(await host.until(.seconds(20)) { host.pane.text(visibleOnly: false).contains("DONE") })
        #expect(!host.pane.keyRecordingIsPaused)
        // The last key of a password goes up after the echo is back.
        _ = host.pane.send(.letter("a", 0, .release))
        #expect(host.pane.recordedKeys.isEmpty)
        _ = host.pane.send(.letter("b"))
        #expect(host.pane.recordedKeys.map(\.text) == ["b"])
    }

    /// A key can be down when the prompt opens, and be a key of the password too.
    @Test(arguments: [KeyInput.Action.release, .repeatPress])
    func aKeyThatWasDownBeforeThePasswordIsNotKeptAfterIt(during: KeyInput.Action) async throws {
        let host = try await HostFixture.typing()
        defer { host.pane.close() }
        var isSecure = false
        host.pane.recordKeys(true) { isSecure }
        _ = host.pane.send(.letter("a"))
        isSecure = true
        _ = host.pane.send(.letter("a", 0, during))
        host.pane.clearRecordedKeys()
        _ = host.pane.send(.letter("a"))
        isSecure = false
        _ = host.pane.send(.letter("a", 0, .repeatPress))
        _ = host.pane.send(.letter("a", 0, .release))
        #expect(host.pane.recordedKeys.isEmpty)
    }

    /// What is typed before the child exists can be a password that the program reads later.
    @Test func aPaneWithoutAChildKeepsNoKey() async throws {
        let host = try HostFixture("exec cat")
        host.pane.recordKeys(true) { false }
        _ = host.pane.resize(to: .zero, scale: 2)
        _ = host.pane.send(.letter("a"))
        #expect(host.pane.pane == nil && host.pane.keyRecordingIsPaused)
        #expect(host.pane.recordedKeys.isEmpty)
        host.pane.close()
    }

    @Test func secureInputStopsTheRecording() async throws {
        let host = try await HostFixture.typing()
        defer { host.pane.close() }
        var isSecure = true
        host.pane.recordKeys(true) { isSecure }
        #expect(host.pane.keyRecordingIsPaused)
        _ = host.pane.send(.letter("a"))
        #expect(host.pane.recordedKeys.isEmpty)
        isSecure = false
        _ = host.pane.send(.letter("b"))
        #expect(host.pane.recordedKeys.map(\.text) == ["b"])
    }

    @Test func onlyThePaneThatRecordsKeepsKeysAndItsEndDropsThem() async throws {
        let host = try await HostFixture.typing(), other = try await HostFixture.typing()
        defer { other.pane.close() }
        host.pane.recordKeys(true) { false }
        for pane in [host.pane, other.pane] { _ = pane.send(.letter("a")) }
        #expect(host.pane.recordedKeys.count == 1 && other.pane.recordedKeys.isEmpty)
        host.pane.close()
        #expect(host.pane.recordedKeys.isEmpty)
        host.pane.recordKeys(true) { false }
        #expect(host.pane.keyLog == nil)
    }
}
