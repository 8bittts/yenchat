import GhosttyVt
import Testing
@testable import YenVT

struct ImageStorageTests {
    // The engine stores up to image-storage-limit, 320 MB (src/config/Config.zig); the library alone 10 MB.
    @Test func imageStorageMatchesTheEngine() throws {
        let pane = try Fixture.pane(Fixture.command("exec /bin/sleep 20"))
        defer { pane.close(grace: 0) }
        let limit = try pane.core.perform { t in
            var value: UInt64 = 0
            try vt(ghostty_terminal_get(t, GHOSTTY_TERMINAL_DATA_KITTY_IMAGE_STORAGE_LIMIT, &value), "limit")
            return value
        }
        #expect(limit == 320_000_000)
    }
}
