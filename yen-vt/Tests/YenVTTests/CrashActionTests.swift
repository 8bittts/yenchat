import Darwin
import Dispatch
import Foundation
import Metal
import Testing
@testable import YenVT

/// The action `crash` (src/Surface.zig performBindingAction) ends YEN on the thread that it names.
@MainActor
struct CrashActionTests {
    private static let marker = "YEN_VT_CRASH_CHILD"

    @Test(arguments: [("main", "com.apple.main-thread"), ("io", "yen-vt.terminal.pane"), ("render", "yen.render")])
    func theNamedThreadEndsTheApp(_ place: String, _ queue: String) async throws {
        if let named = ProcessInfo.processInfo.environment[Self.marker] {
            if named == place { try await Self.crash(place) }
            return
        }
        let child = try TestChild.process("CrashActionTests/", [Self.marker: place])
        let output = Pipe()
        child.standardOutput = output
        child.standardError = output
        try child.run()
        let log = String(decoding: output.fileHandleForReading.readDataToEndOfFile(), as: UTF8.self)
        child.waitUntilExit()
        #expect(child.terminationReason == .exit && child.terminationStatus == 42)
        #expect(log.contains("trapped on \(queue)\n") && log.contains("crashing intentionally"), "\(log)")
    }

    private static func crash(_ place: String) async throws {
        signal(SIGTRAP) { _ in
            puts("trapped on " + String(cString: __dispatch_queue_get_label(nil)))
            fflush(stdout)
            _exit(42)
        }
        let host = try HostFixture.asking("READY")
        host.pane.start()
        try #require(await host.until { host.pane.text(visibleOnly: true).contains("READY") })
        // Without a window nothing draws, so the pane gets a surface of its own.
        try #require(host.pane.content).showSurface(device: #require(MTLCreateSystemDefaultDevice()), scale: 1) { _ in
            { { _, _ in } }
        }
        #expect(host.pane.perform(action: "crash:\(place)"))
        try await Task.sleep(for: .seconds(10))
    }
}
