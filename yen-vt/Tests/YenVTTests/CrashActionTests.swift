import AppKit
import Testing
@testable import YenVT

/// The action `crash` (src/Surface.zig performBindingAction) ends YEN on the thread that it names.
struct CrashActionTests {
    @Test(arguments: [("main", "com.apple.main-thread"), ("io", "yen-vt.terminal.pane"), ("render", "yen.render")])
    func theNamedThreadEndsTheApp(_ place: String, _ queue: String) async throws {
        let result = await #expect(processExitsWith: .exitCode(42), observing: [\.standardOutputContent, \.standardErrorContent]) {
            [place = place as String] in
            signal(SIGTRAP) { _ in
                puts("trapped on " + String(cString: __dispatch_queue_get_label(nil)))
                fflush(stdout)
                _exit(42)
            }
            try await CrashActionTests.crash(place)
        }
        let output = String(decoding: result?.standardOutputContent ?? [], as: UTF8.self)
        let message = String(decoding: result?.standardErrorContent ?? [], as: UTF8.self)
        #expect(output.contains("trapped on \(queue)\n"))
        #expect(message.contains("crashing intentionally"))
    }

    @MainActor private static func crash(_ place: String) async throws {
        let host = try HostFixture.asking("READY")
        host.pane.start()
        try #require(await host.until { host.pane.text(visibleOnly: true).contains("READY") })
        let done = host.pane.perform(action: "crash:\(place)")
        try await Task.sleep(for: .seconds(10))
        print("still alive, performed: \(done)")
    }
}
