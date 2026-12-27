import Testing
@testable import YenVT

@MainActor
struct HostSearchTests {
    @Test func theAppLearnsTheTotalTheChosenMatchAndTheEnd() async throws {
        let host = try HostFixture("printf 'cat cat READY'; exec /bin/sleep 60")
        defer { host.pane.close() }
        #expect(!host.pane.search(""))
        host.pane.start()
        #expect(await host.until { host.pane.text(visibleOnly: false).contains("READY") })
        #expect(host.pane.search("cat"))
        #expect(await host.until { host.recorder.events.contains(.searchTotal(2)) })
        #expect(host.pane.selectMatch(next: true))
        #expect(await host.until { host.recorder.events.contains(.searchSelected(0)) })
        #expect(host.pane.search(""))
        #expect(await host.until { host.recorder.events.suffix(2) == [.searchTotal(nil), .searchSelected(nil)] })
        #expect(!host.pane.selectMatch(next: true))
    }
}
