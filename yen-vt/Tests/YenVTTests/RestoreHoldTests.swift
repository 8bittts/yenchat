import AppKit
import Synchronization
import Testing
@testable import YenVT

@MainActor
struct RestoreHoldTests {
    @Test func collapsedGridWaitsForSynchronizedOutput() async throws {
        try await restoreAfterHold(expiring: false)
    }

    @Test func collapsedGridRecoversWhenQuietHoldExpires() async throws {
        try await restoreAfterHold(expiring: true)
    }

    @Test func failedFirstSurfaceRetriesOnceWithoutInput() async throws {
        let pane = try Fixture.pane(Fixture.command("exec /bin/sleep 60"))
        defer { pane.close() }
        let view = try physicalTestView(pane)
        let failure = VTError.host("Injected failure")
        let device = try #require(MTLCreateSystemDefaultDevice())
        let drawn = Mutex(0)
        var attempts = 0
        do {
            try view.showSurface(device: device, scale: 2) { _ in
                attempts += 1
                if attempts == 1 { throw failure }
                return { { _, _ in drawn.withLock { $0 += 1 } } }
            }
            Issue.record("Expected a failed initial destination")
        } catch { #expect(error as? VTError == failure) }
        let end = ContinuousClock.now + .seconds(3)
        while drawn.withLock({ $0 }) == 0 && ContinuousClock.now < end {
            try await Task.sleep(for: .milliseconds(10))
        }
        #expect(attempts == 2)
        #expect(drawn.withLock { $0 } > 0)
        #expect(view.layer?.sublayers?.compactMap { $0 as? CAMetalLayer }.count == 1)
    }

    @Test func permanentFailureStopsAfterOneRetryAndHideCancelsIt() async throws {
        let device = try #require(MTLCreateSystemDefaultDevice())
        for hide in [true, false] {
            let pane = try Fixture.pane(Fixture.command("exec /bin/sleep 60"))
            defer { pane.close() }
            let view = try physicalTestView(pane)
            let failure = VTError.host("Rejected destination")
            var attempts = 0
            var errors = 0
            view.onError = { error in
                #expect(error as? VTError == failure)
                errors += 1
            }
            do {
                try view.showSurface(device: device, scale: 2) { _ -> MetalPaneOutput.Acquire in
                    attempts += 1
                    throw failure
                }
                Issue.record("Expected the destination to fail")
            } catch { #expect(error as? VTError == failure) }
            if hide { view.isHidden = true }
            let deadline = ContinuousClock.now + .seconds(3)
            while !hide && attempts < 2 && ContinuousClock.now < deadline {
                try await Task.sleep(for: .milliseconds(10))
            }
            for _ in 0..<8 { await Task.yield() }
            #expect(attempts == (hide ? 1 : 2))
            #expect(errors == (hide ? 0 : 1))
            #expect(view.layer?.sublayers?.compactMap { $0 as? CAMetalLayer }.isEmpty != false)
        }
    }

    @Test func releaseAfterCollapseSurvivesOneFailedCapture() async throws {
        try await restoreAfterHold(expiring: false, failOnce: true)
    }

    @Test func hidingDuringCaptureRetryKeepsTheSurfaceDetached() async throws {
        try await restoreAfterHold(expiring: false, failOnce: true, hide: true)
    }

    private func restoreAfterHold(expiring: Bool, failOnce: Bool = false, hide: Bool = false) async throws {
        let script = #"""
        stty raw -echo
        printf 'ok\033]2;ready\007'
        read -rk1
        printf '\033[?2026hpending\033]2;holding\007'
        read -rk1
        printf '\033[?2026l'
        exec /bin/sleep 60
        """#
        let armed = Mutex(false)
        let failure = VTError.host("Lost live capture")
        var switches = PaneTestSwitches()
        switches.liveCaptureError = {
            armed.withLock { value in
                defer { value = false }
                return value ? failure : nil
            }
        }
        let pane = try Fixture.pane(Fixture.command(script), holdTimeout: expiring ? 1 : 60, switches: switches)
        defer { pane.close() }
        let view = try physicalTestView(pane)
        var errors = 0
        view.onError = { [weak view] error in
            #expect(error as? VTError == failure)
            errors += 1
            if hide { view?.isHidden = true }
        }
        let device = try #require(MTLCreateSystemDefaultDevice())
        let drawn = Mutex(0)
        try view.showSurface(device: device, scale: 2) { _ in { { _, _ in drawn.withLock { $0 += 1 } } } }
        let old = pane.geometry
        try #require(waitUntil { pane.title == "ready" })
        _ = try pane.capture()
        try pane.type("a", enter: false)
        try #require(waitUntil { pane.title == "holding" })
        try #require(pane.renderHoldActive)
        view.setFrameSize(CGSize(width: 13, height: 27))
        try #require(view.projection == nil)
        view.setFrameSize(CGSize(width: 109, height: 70))
        #expect(pane.geometry == old)
        #expect(pane.renderHoldActive)
        let frozen = try pane.capture()
        #expect(frozen.held)
        #expect(!frozen.lines[0].cells.map(\.text).joined().contains("pending"))
        let before = drawn.withLock { $0 }
        armed.withLock { $0 = failOnce }
        if !expiring { try pane.type("b", enter: false) }

        let end = ContinuousClock.now + .seconds(8)
        if hide {
            while errors == 0 && ContinuousClock.now < end {
                try await Task.sleep(for: .milliseconds(10))
            }
            try #require(view.isHidden)
            for _ in 0..<8 { await Task.yield() }
            #expect(view.layer?.sublayers?.compactMap { $0 as? CAMetalLayer }.isEmpty != false)
            #expect(drawn.withLock { $0 } == before)
            view.isHidden = false
        }
        while drawn.withLock({ $0 }) == before && ContinuousClock.now < end {
            if !failOnce { view.displayTick() }
            try await Task.sleep(for: .milliseconds(10))
        }
        #expect(errors == (failOnce ? 1 : 0))
        #expect(pane.renderHoldTimeouts == (expiring ? 1 : 0))
        #expect(!pane.renderHoldActive)
        #expect(pane.geometry.cols == 11)
        #expect(pane.geometry.rows == 3)
        #expect(pane.geometry.revision == old.revision + 1)
        #expect(view.projection?.grid == pane.geometry)
        #expect(drawn.withLock { $0 } > before)
        #expect(try pane.screenText().contains("okpending"))
        #expect(view.layer?.sublayers?.compactMap { $0 as? CAMetalLayer }.count == 1)
    }
}
