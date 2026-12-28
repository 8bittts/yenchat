import AppKit
import Metal
import Synchronization
import Testing
@testable import YenVT

/// A display whose refresh never reaches the pane.
private final class StillDisplay: NSObject {
    @objc func refresh() {}
}

@MainActor
struct FrameWorkTests {
    // Ghostty draws from its own thread (renderer/Thread.zig), so a busy app does not stop the output.
    @Test func outputDrawsWhileTheMainThreadIsBusy() throws {
        try #require(CGDisplayIsAsleep(CGMainDisplayID()) == 0, "The display sleeps")
        let device = try #require(MTLCreateSystemDefaultDevice())
        let screen = try #require(NSScreen.main)
        let pane = try Fixture.pane(Fixture.command("exec /bin/sleep 60"))
        defer { pane.close() }
        let view = try physicalTestView(pane, scale: 1)
        let drawn = Mutex(0)
        let enough = DispatchSemaphore(value: 0)
        try view.showSurface(device: device, scale: 1, link: { screen.displayLink(target: $0, selector: $1) }) { _ in
            { { _, _ in
                if drawn.withLock({ $0 += 1; return $0 }) == 10 { enough.signal() }
            } }
        }
        let feeding = Mutex(true)
        defer { feeding.withLock { $0 = false } }
        DispatchQueue.global().async {
            while feeding.withLock({ $0 }) {
                pane.writeOutput("x")
                pane.display.request()
                Thread.sleep(forTimeInterval: 0.005)
            }
        }
        #expect(enough.wait(timeout: .now() + 5) == .success, "\(drawn.withLock { $0 }) frames")
    }

    // A frame is a copy of the whole screen, so finished ones must not pile up behind a busy app.
    @Test(.enabled(if: NSScreen.main != nil && CGDisplayIsAsleep(CGMainDisplayID()) == 0, "The display sleeps"))
    func busyMainThreadGetsOnlyTheNewestFinishedFrame() async throws {
        let device = try #require(MTLCreateSystemDefaultDevice())
        let screen = try #require(NSScreen.main)
        let pane = try Fixture.pane(Fixture.command("exec /bin/sleep 60"))
        defer { pane.close() }
        let view = try physicalTestView(pane, scale: 1)
        let drawn = Mutex(0)
        try view.showSurface(device: device, scale: 1, link: { screen.displayLink(target: $0, selector: $1) }) { _ in
            { { _, _ in drawn.withLock { $0 += 1 } } }
        }
        // A blinking cursor would add a frame of its own.
        pane.writeOutput("\u{1b}[2 q")
        func feed() {
            for _ in 0..<1000 where drawn.withLock({ $0 }) < 10 {
                pane.writeOutput("x")
                pane.display.request()
                Thread.sleep(forTimeInterval: 0.005)
            }
            pane.writeOutput("\r\nabc")
            pane.display.request()
            Thread.sleep(forTimeInterval: 0.5)
        }
        feed()
        let surface = try #require(view.surface)
        try #require(drawn.withLock { $0 } > 10 && surface.reports == 0)
        try await Task.sleep(for: .milliseconds(200))
        #expect(surface.reports == 1)
        let cursor = try #require(try pane.capture().cursor)
        #expect(cursor.x == 3 && view.lastCursor.map { [$0.x, $0.y] } == [cursor.x, cursor.y])
    }

    // Without vsync the engine makes no display link and draws at once (renderer/generic.zig syncDisplayLink).
    @Test(arguments: [true, false])
    func onlyVsyncWaitsForTheDisplay(_ vsync: Bool) async throws {
        let device = try #require(MTLCreateSystemDefaultDevice())
        let pane = try Fixture.pane(Fixture.command("exec /bin/sleep 60"))
        defer { pane.close() }
        let view = try physicalTestView(pane, scale: 1)
        view.vsync = vsync
        let drawn = Mutex(0), links = Mutex(0)
        let screen = try #require(NSScreen.main), still = StillDisplay()
        try view.showSurface(device: device, scale: 1, link: {
            links.withLock { $0 += 1 }
            _ = ($0, $1)
            return screen.displayLink(target: still, selector: #selector(StillDisplay.refresh))
        }) { _ in { { _, _ in drawn.withLock { $0 += 1 } } } }
        for _ in 0..<400 where drawn.withLock({ $0 }) < 5 {
            pane.writeOutput("x")
            pane.display.request()
            try await Task.sleep(for: .milliseconds(5))
        }
        #expect(links.withLock { $0 } == (vsync ? 1 : 0))
        #expect(vsync ? drawn.withLock { $0 } == 1 : drawn.withLock { $0 } >= 5, "\(drawn.withLock { $0 }) frames")
        let layer = try #require(view.layer?.sublayers?.first as? CAMetalLayer)
        #expect(layer.displaySyncEnabled == vsync)
    }

    // font/shaper/Cache.zig keeps shaped runs, so text that comes again is not shaped again.
    @Test func knownRunsAreNotShapedAgain() throws {
        let f = try #require(try InkFixture.cases().first)
        let screen = try PhysicalDoubleUnderlineTests.Screen(f.font)
        _ = try screen.readback("ab->\r\n\u{1b}[1mab->\u{1b}[0m\r\n")
        let shaped = screen.atlas.page.shaped
        let first = shaped.shapings
        #expect(first > 0)
        let line = "\u{1b}[31mab->\u{1b}[0m"
        let again = try screen.readback(line)
        #expect(shaped.shapings == first)
        let fresh = try PhysicalDoubleUnderlineTests.Screen(f.font)
            .readback("ab->\r\n\u{1b}[1mab->\u{1b}[0m\r\n" + line)
        #expect(again.rgba.elementsEqual(fresh.rgba))
        _ = try screen.readback("\rabc>")
        #expect(shaped.shapings == first + 1)
    }

    @Test func framesShareOneBufferUntilOneNeedsMore() throws {
        let f = try #require(try InkFixture.cases().first)
        let screen = try PhysicalDoubleUnderlineTests.Screen(f.font)
        _ = try screen.readback("abc")
        for text in ["\rb", "c", "\r   ", "\rabc"] { _ = try screen.readback(text) }
        #expect(screen.pass.buffersMade == 1)
        let big = "\u{1b}[H" + String(repeating: "\u{1b}[4;9;53;41mW", count: 26)
        let image = try screen.readback(big)
        #expect(screen.pass.buffersMade == 2)
        #expect(image.rgba.elementsEqual(try PhysicalDoubleUnderlineTests.Screen(f.font).readback(big).rgba))
    }
}
