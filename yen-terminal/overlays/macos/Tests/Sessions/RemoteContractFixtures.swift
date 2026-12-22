import AppKit
import Foundation
import Testing
@testable import YEN

/// Shared by the remote session suites and RemoteHostsPaletteContractTests:
/// stand-in CLIs that never run ssh, and panes attached to 1 session on
/// another Mac.
@MainActor
enum RemoteContractFixtures {
    // Closing a live window in a test can restart the test host.
    static var retainedControllers: [TerminalController] = []

    /// A stand-in CLI that ends at once, for a test that never looks at the client.
    nonisolated static let endedCLI = "/usr/bin/true"

    /// A stand-in CLI that keeps running, like an attached client.
    nonisolated static let liveCLI = (try? script("sleep 600", at: NSTemporaryDirectory() + "yen-remote-live-cli")) ?? "/usr/bin/false"

    /// Runs `body` with the path of an executable shell script, removed afterwards.
    nonisolated static func withScript<T>(_ source: String, _ body: (String) async throws -> T) async throws -> T {
        let path = try script(source, at: NSTemporaryDirectory() + "yen-stand-in-\(UUID().uuidString)")
        defer { try? FileManager.default.removeItem(atPath: path) }
        return try await body(path)
    }

    nonisolated static func script(_ source: String, at path: String) throws -> String {
        try "#!/bin/bash\n\(source)\n".write(toFile: path, atomically: true, encoding: .utf8)
        try FileManager.default.setAttributes([.posixPermissions: 0o755], ofItemAtPath: path)
        return path
    }

    nonisolated static let sessionID = UUID(uuidString: "6F1D2C3B-0A4E-4F5A-9B8C-1D2E3F4A5B6C")!

    nonisolated static var identity: RemotePaneIdentity {
        RemotePaneIdentity(displayName: "Studio", sshTarget: "studio.example.invalid", sessionID: sessionID)!
    }

    nonisolated static func markedConfig(_ identity: RemotePaneIdentity = identity) -> YEN.SurfaceConfiguration {
        var config = YEN.SurfaceConfiguration()
        config.environmentVariables[RemotePanes.markerEnvironmentKey] = RemotePanes.marker(for: identity)
        return config
    }

    nonisolated static func withCLI<T>(_ path: String = endedCLI, _ body: () throws -> T) rethrows -> T {
        RemotePanes._testSetCLIPath(path)
        defer { RemotePanes._testSetCLIPath(nil) }
        return try body()
    }

    static func controller(_ config: YEN.SurfaceConfiguration?, cli: String = liveCLI) throws -> TerminalController {
        let app = try #require(NSApp.delegate as? AppDelegate, "Expected AppDelegate-backed test host.")
        let controller = withCLI(cli) { TerminalController(app.yen, withBaseConfig: config) }
        retainedControllers.append(controller)
        return controller
    }

    /// A tab with 1 local pane and 1 remote pane beside it, both running.
    static func mixedTab(
        local config: YEN.SurfaceConfiguration? = nil
    ) throws -> (controller: TerminalController, local: YEN.SurfaceView, remote: YEN.SurfaceView) {
        let controller = try controller(config)
        let local = try #require(controller.surfaceTree.first)
        let engine = try #require(controller.yen.app)
        let remote = withCLI(liveCLI) { YEN.SurfaceView(engine, baseConfig: markedConfig()) }
        controller.surfaceTree = try controller.surfaceTree.inserting(view: remote, at: local, direction: .right)
        return (controller, local, remote)
    }

    /// Let AppKit and SwiftUI deliver queued work.
    static func spin(_ seconds: TimeInterval = 0.5) {
        RunLoop.main.run(until: Date().addingTimeInterval(seconds))
    }

    static func waitUntil(_ condition: () -> Bool) {
        for _ in 0..<80 where !condition() {
            RunLoop.main.run(until: Date().addingTimeInterval(0.05))
        }
    }
}
