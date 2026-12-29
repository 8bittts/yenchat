import Foundation
import Testing
@testable import YenVT

/// Panes that run side by side in one process, as the tabs and splits of a person do.
@MainActor
struct ManyPanesTests {
    private func descriptors() throws -> Int { try FileManager.default.contentsOfDirectory(atPath: "/dev/fd").count }

    private func open(_ name: Int, rows: Int) throws -> HostFixture {
        let host = try HostFixture("""
        i=0; while [ $i -lt \(rows) ]; do i=$((i+1)); echo "pane \(name) row $i"; done
        printf 'READY-\(name)'; read -r line; printf 'GOT-\(name)-%s.' "$line"; exec /bin/sleep 60
        """)
        try #require(host.pane.start() != nil)
        return host
    }

    private func end(_ hosts: [HostFixture]) async throws {
        let programs = hosts.compactMap(\.pane.foregroundPID)
        #expect(programs.count == hosts.count)
        for host in hosts { host.pane.close() }
        for host in hosts { #expect(await host.until(.seconds(30)) { host.closed == [true] }) }
        #expect(await hosts[0].until(.seconds(30)) { programs.allSatisfy { kill($0, 0) == -1 } })
    }

    @Test(arguments: [(40, 5000), (100, 200)]) func panesKeepTheirTerminalsAndHistoriesApart(count: Int, rows: Int) async throws {
        // The first pane opens what the process then keeps.
        let first = try open(0, rows: 1)
        #expect(await first.until(.seconds(60)) { first.pane.text(visibleOnly: false).contains("READY-0") })
        try await end([first])
        let before = try descriptors()

        let hosts = try (1...count).map { try open($0, rows: rows) }
        for (name, host) in zip(1..., hosts) {
            try #require(await host.until(.seconds(60)) { host.pane.text(visibleOnly: false).contains("READY-\(name)") }, "pane \(name)")
        }
        #expect(Set(hosts.compactMap(\.pane.ttyName)).count == count)
        #expect(Set(hosts.compactMap(\.pane.foregroundPID)).count == count)
        for (name, host) in zip(1..., hosts).reversed() {
            try #require(host.pane.pane).write(Array("to \(name)\n".utf8))
        }
        for (name, host) in zip(1..., hosts) {
            #expect(await host.until(.seconds(30)) { host.pane.text(visibleOnly: false).contains("GOT-\(name)-to \(name).") }, "pane \(name)")
            let kept = host.pane.text(visibleOnly: false).split(separator: "\n").filter { $0.hasPrefix("pane ") }.map(String.init)
            let complete = kept == (1...rows).map { "pane \(name) row \($0)" }
            #expect(complete, "pane \(name) has \(kept.count) rows")
        }
        try await end(hosts)
        _ = await first.until(.seconds(30)) { (try? descriptors()).map { $0 <= before } == true }
        let after = try descriptors()
        #expect(after <= before)
    }
}
