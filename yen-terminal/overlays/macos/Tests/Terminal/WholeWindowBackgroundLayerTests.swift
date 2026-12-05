import AppKit
import Testing
@testable import YEN

/// The whole-window wallpaper must back the titlebar: the surfaces above it are fully
/// transparent, so any strip it does not cover shows what is behind the window.
@MainActor
struct WholeWindowBackgroundLayerTests {
    @Test func reachesTheTopOfAWindowWhoseContentSitsBelowTheTitlebar() async throws {
        let metrics = try #require(await WholeWindowBackgroundLayerTesting.metrics(
            styleMask: [.titled, .closable, .resizable]
        ))

        // The default titlebar styles use a window like this one. Without a titlebar
        // above the content there is nothing to prove.
        #expect(metrics.titlebarHeight > 0)
        #expect(abs(metrics.backgroundTopGap) < 0.5)
    }

    @Test func reachesTheTopOfAWindowWithAFullSizeContentView() async throws {
        let metrics = try #require(await WholeWindowBackgroundLayerTesting.metrics(
            styleMask: [.titled, .closable, .resizable, .fullSizeContentView]
        ))

        // The hidden titlebar style: the wallpaper ends at the window edge, not past it.
        #expect(abs(metrics.titlebarHeight) < 0.5)
        #expect(abs(metrics.backgroundTopGap) < 0.5)
    }
}
