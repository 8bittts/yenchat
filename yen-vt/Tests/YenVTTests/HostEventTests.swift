import CoreGraphics
import Foundation
import Testing
@testable import YenVT

/// What a program's output makes the app do beside drawing it.
@MainActor
struct HostEventTests {
    private func finished(_ script: String) async throws -> [(code: UInt8?, seconds: Double)] {
        let host = try HostFixture(script)
        defer { host.pane.close() }
        host.pane.start()
        #expect(await host.until { host.closed == [true] })
        return host.recorder.events.compactMap {
            if case .commandFinished(let code, let time) = $0 { (code, Double(time) / 1e9) } else { nil }
        }
    }

    /// src/Surface.zig start_command and stop_command
    @Test func aCommandReportsItsTimeOnce() async throws {
        let commands = try await finished(#"printf '\033]133;D;9\007\033]133;C\007'; sleep 0.3; printf '\033]133;D;3\007\033]133;D;4\007'"#)
        #expect(commands.map(\.code) == [3])
        #expect(try #require(commands.first).seconds >= 0.25)
    }

    /// src/termio/stream_handler.zig semanticPrompt: no code is 0, and a code that is not a byte is 1.
    @Test(arguments: [("", 0), (";300", 1), (";-1", 1), (";255", 255)])
    func aCommandReportsAByte(_ sent: String, _ code: UInt8) async throws {
        let commands = try await finished(#"printf '\033]133;C\007\033]133;D"# + sent + #"\007'"#)
        #expect(commands.map(\.code) == [code])
    }

    /// src/Surface.zig resizeWindow: at least 40 by 10 cells, a 0 side stays 0, and the padding counts.
    @Test func aProgramResizesTheWindowOnlyWhenAllowed() async throws {
        let script = #"printf '\033[8;30;90t\033[8;2;3t\033[8;0;90t\033[8;30;0t'"#
        for allowed in [false, true] {
            let host = try HostFixture(script, settings: HostFixture.settings { $0.windowResizeAllowed = allowed })
            defer { host.pane.close() }
            host.pane.start()
            #expect(await host.until { host.closed == [true] })
            let cell = try #require(host.pane.pane).geometry
            func points(_ columns: UInt32, _ rows: UInt32) -> HostEvent {
                func side(_ cells: UInt32, _ pixels: UInt32) -> UInt32 {
                    cells == 0 ? 0 : UInt32((Double(cells * pixels) / 2 + 4).rounded(.up))
                }
                return .resizeWindow(width: side(columns, UInt32(cell.cellWidth)), height: side(rows, UInt32(cell.cellHeight)))
            }
            let sizes = host.recorder.events.filter { if case .resizeWindow = $0 { true } else { false } }
            #expect(sizes == (allowed ? [points(90, 30), points(40, 10), points(90, 0), points(0, 30)] : []))
        }
    }

    /// src/termio/Exec.zig termiosTimer: a line read without echo is a password, checked while the pane has focus.
    @Test func aPasswordPromptReportsItsStartAndEnd() async throws {
        let host = try HostFixture("stty -echo; read -r line; stty echo; echo DONE; read -r line")
        defer { host.pane.close() }
        host.pane.setFocused(false)
        host.pane.start()
        func states() -> [Bool] {
            host.recorder.events.compactMap { if case .secureInput(let on) = $0 { on } else { nil } }
        }
        try await Task.sleep(for: .milliseconds(700))
        #expect(states() == [])
        host.pane.setFocused(true)
        #expect(await host.until { states() == [true] })
        host.pane.send(text: "secret\r")
        #expect(await host.until { host.pane.text(visibleOnly: false).contains("DONE") })
        #expect(await host.until { states() == [true, false] })
    }

    @Test func aProgramThatReadsKeysIsNotAPasswordPrompt() async throws {
        let host = try HostFixture("stty -echo -icanon; echo READY; sleep 0.7")
        defer { host.pane.close() }
        host.pane.start()
        #expect(await host.until { host.closed == [true] })
        #expect(host.pane.text(visibleOnly: false).contains("READY"))
        #expect(!host.recorder.events.contains(.secureInput(true)))
    }
}
