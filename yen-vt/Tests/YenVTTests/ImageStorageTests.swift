import GhosttyVt
import Testing
@testable import YenVT

struct ImageStorageTests {
    // The engine stores up to image-storage-limit, 320 MB (src/config/Config.zig); the library alone 10 MB.
    @Test(arguments: [(nil, 320_000_000), (0, 0), (5_000_000, 5_000_000)] as [(UInt64?, UInt64)])
    func aNewPaneStoresImagesUpToItsLimit(_ set: UInt64?, _ stored: UInt64) throws {
        var configuration = PaneConfiguration(launch: Fixture.command("exec /bin/sleep 20"), cols: 80, rows: 24,
                                              identity: Fixture.identity, label: "test")
        configuration.imageStorageLimit = set
        let pane = try Pane(configuration: configuration, clipboard: DenyingClipboard(), sink: EventRecorder().sink)
        defer { pane.close(grace: 0) }
        let limit = try pane.core.perform { t in
            var value: UInt64 = 0
            try vt(ghostty_terminal_get(t, GHOSTTY_TERMINAL_DATA_KITTY_IMAGE_STORAGE_LIMIT, &value), "limit")
            return value
        }
        #expect(limit == stored)
    }
}
