import AppKit
import Testing
@testable import YEN

@MainActor
@Suite(.serialized)
struct TerminalBackgroundImageLoaderTests {
    private let url = URL(fileURLWithPath: "/tmp/yen-background-loader-test.png")
    private let cacheKey = "shared-background-key"
    private let probe = DecodeProbe()

    @Test func windowsThatOpenTogetherShareOneDecodeAndOneCachedImage() async throws {
        let loader = makeLoader()
        let first = Task { await imageIdentity(loader) }
        await probe.waitUntilStarted()
        let second = Task { await imageIdentity(loader) }
        #expect(await waitUntil { loader._testInFlightWaiterCount(forCacheKey: cacheKey) == 2 })

        probe.release()
        let image = try #require(await first.value)
        #expect(await second.value == image)
        #expect(await imageIdentity(loader) == image)
        #expect(await probe.decodes == 1)
    }

    @Test func aWindowThatClosesLeavesTheDecodeToTheOtherWindow() async {
        let loader = makeLoader()
        let closed = Task { await imageIdentity(loader) }
        await probe.waitUntilStarted()
        let open = Task { await imageIdentity(loader) }
        #expect(await waitUntil { loader._testInFlightWaiterCount(forCacheKey: cacheKey) == 2 })

        closed.cancel()
        #expect(await waitUntil { loader._testInFlightWaiterCount(forCacheKey: cacheKey) == 1 })
        probe.release()

        #expect(await closed.value == nil)
        #expect(await open.value != nil)
        #expect(await probe.decodes == 1)
        #expect(await !probe.wasCancelled)
    }

    /// The probe returns an image even when it is cancelled, as ImageIO can.
    @Test func theLastWindowToCloseStopsTheDecodeAndItsLateImageIsNotCached() async {
        let loader = makeLoader()
        let closed = Task { await imageIdentity(loader) }
        await probe.waitUntilStarted()

        closed.cancel()
        #expect(await waitUntil { await probe.wasCancelled })
        probe.release()
        #expect(await closed.value == nil)
        #expect(loader._testInFlightWaiterCount(forCacheKey: cacheKey) == 0)

        #expect(await loader.image(at: url) != nil)
        #expect(await probe.decodes == 2)
    }

    /// Each edit of a background file adds a full-size image. 0 is NSCache's word for no limit.
    @Test func theCacheIsLimitedButHoldsAPictureForALargeDisplay() {
        let loader = makeLoader()
        #expect(loader._testCacheCountLimit > 0)
        #expect(loader._testCacheTotalCostLimit >= 6016 * 3384 * 4)
    }

    /// Task results must be `Sendable`, and `NSImage` is only `Sendable` from macOS 14,
    /// so requests made inside a `Task` return the image's identity instead. The loader's
    /// cache keeps the image alive, so equal identities mean the same instance.
    private func imageIdentity(_ loader: TerminalBackgroundImageLoader) async -> ObjectIdentifier? {
        await loader.image(at: url).map(ObjectIdentifier.init)
    }

    private func makeLoader() -> TerminalBackgroundImageLoader {
        TerminalBackgroundImageLoader(
            cacheKeyResolver: { [cacheKey] _ in cacheKey }, decoder: { [probe] _ in await probe.decode() }
        )
    }

    private func waitUntil(_ condition: () async -> Bool) async -> Bool {
        let deadline = ContinuousClock.now + .seconds(20)
        while await !condition(), ContinuousClock.now < deadline {
            try? await Task.sleep(for: .milliseconds(1))
        }
        return await condition()
    }
}

/// A decode that runs until the test releases it or the loader cancels it.
private actor DecodeProbe {
    private(set) var decodes = 0
    private(set) var wasCancelled = false
    private let started = AsyncStream<Never>.makeStream()
    private let released = AsyncStream<Never>.makeStream()

    func decode() async -> CGImage? {
        decodes += 1
        started.continuation.finish()
        for await _ in released.stream {}
        if Task.isCancelled { wasCancelled = true }

        return CGContext(
            data: nil, width: 1, height: 1, bitsPerComponent: 8, bytesPerRow: 4,
            space: CGColorSpaceCreateDeviceRGB(), bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue
        )?.makeImage()
    }

    nonisolated func waitUntilStarted() async {
        for await _ in started.stream {}
    }

    nonisolated func release() {
        released.continuation.finish()
    }
}
