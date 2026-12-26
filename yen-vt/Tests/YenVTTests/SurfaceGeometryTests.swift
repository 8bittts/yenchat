import Dispatch
import Synchronization
import Testing
@testable import YenVT

struct SurfaceGeometryTests {
    @Test func sameGridRejectsStaleMetricsAndRestoredDimensions() throws {
        let pane = try Fixture.pane(Fixture.command("exec /bin/sleep 60"), cols: 40, rows: 8)
        defer { pane.close() }
        let original = pane.geometry
        let first = try pane.capture()
        #expect(PaneSurface.accepts(first, for: original))
        var wrongWidth = original
        wrongWidth.cellWidth += 1
        #expect(!PaneSurface.accepts(first, for: wrongWidth))
        var wrongHeight = original
        wrongHeight.cellHeight += 1
        #expect(!PaneSurface.accepts(first, for: wrongHeight))
        try pane.resize(cellWidth: original.cellWidth + 3, cellHeight: original.cellHeight + 5)
        let changed = try pane.capture()
        #expect(changed.cols == first.cols && changed.rows == first.rows)
        #expect(changed.cellWidth != first.cellWidth && changed.cellHeight != first.cellHeight)
        #expect(!PaneSurface.accepts(changed, for: original))
        #expect(!PaneSurface.accepts(first, for: pane.geometry))
        #expect(PaneSurface.accepts(changed, for: pane.geometry))
        try pane.resize(cellWidth: original.cellWidth, cellHeight: original.cellHeight)
        let restored = try pane.capture()
        #expect(restored.cellWidth == first.cellWidth && restored.cellHeight == first.cellHeight)
        #expect(!PaneSurface.accepts(restored, for: original))
        #expect(PaneSurface.accepts(restored, for: pane.geometry))
    }

    @Test func pendingReplacementWaitsForReleaseFromChild() throws {
        let script = #"""
        stty raw -echo
        printf 'before\033]2;ready\007'
        read -rk1
        printf '\033[?2026l'
        exec /bin/sleep 60
        """#
        let recorder = EventRecorder()
        let probe = ExecutorProbe()
        var switches = PaneTestSwitches()
        switches.probe = probe
        let pane = try Fixture.pane(Fixture.command(script), holdTimeout: 60, switches: switches, recorder: recorder)
        defer { pane.close() }
        try #require(waitUntil { pane.title == "ready" })
        let installed = pane.geometry
        pane.writeOutput("\u{1b}[?2026h-first")
        try pane.resize(cellWidth: installed.cellWidth + 1, cellHeight: installed.cellHeight + 1)
        #expect(!pane.renderHoldActive)
        #expect(recorder.events.contains(.renderHold(false)))
        let current = pane.geometry
        #expect(PaneSurface.replacement(for: installed, in: pane) == current)

        // A new hold begins before the queued main-thread reconciliation.
        pane.writeOutput("\u{1b}[?2026h-second")
        try #require(pane.renderHoldActive)
        #expect(PaneSurface.replacement(for: installed, in: pane) == nil)
        let tick = DispatchSemaphore(value: 0)
        let frames = Mutex<[FrameModel]>([])
        let worker = RenderWorker(pane: pane, requestDisplay: { tick.signal() },
                                  failed: { Issue.record("Draw failed: \($0)") }) { frame, done in
            frames.withLock { $0.append(frame) }
            done(nil)
        }
        defer { worker.stop() }
        try #require(waitUntil { probe.all.contains { $0.call == "clean" } })
        #expect(frames.withLock { $0.isEmpty })
        try pane.type("x", enter: false)
        try #require(tick.wait(timeout: .now() + 5) == .success)
        #expect(!worker.offer())
        let drawn = frames.withLock { $0 }
        try #require(drawn.count == 1)
        #expect(!drawn[0].held)
        #expect(drawn[0].text.first == "before-first-second")
        #expect(!PaneSurface.accepts(drawn[0], for: installed))
        #expect(PaneSurface.accepts(drawn[0], for: current))
        #expect(PaneSurface.replacement(for: installed, in: pane) == current)
        #expect(PaneSurface.replacement(for: current, in: pane) == nil)
        #expect(probe.all.filter { $0.call == "clean" }.count == 2)
        #expect(pane.renderHoldTimeouts == 0)
    }

    @Test func frozenGeometrySurvivesUntilResizeReleasesWorker() throws {
        let probe = ExecutorProbe()
        var switches = PaneTestSwitches()
        switches.probe = probe
        let pane = try Fixture.pane(Fixture.command("exec /bin/sleep 60"), holdTimeout: 60, switches: switches)
        defer { pane.close() }
        let installed = pane.geometry
        pane.writeOutput("before")
        // Delay the release callback independently of the engine's automatic reset on resize.
        pane.core.perform { pane.renderer.holdChanged(true, terminal: $0) }
        try pane.resize(cellWidth: 17, cellHeight: 31)
        pane.writeOutput("\u{1b}[?2026h-after")
        let frozen = try pane.capture()
        try #require(frozen.held && frozen.geometryRevision == installed.revision)
        #expect(frozen.text.first == "before")
        #expect(PaneSurface.replacement(for: installed, in: pane) == nil)
        let tick = DispatchSemaphore(value: 0)
        let worker = RenderWorker(pane: pane, requestDisplay: { tick.signal() },
                                  failed: { Issue.record("Draw failed: \($0)") }) { frame, done in
            #expect(!frame.held)
            #expect(frame.text.first == "before-after")
            #expect(!PaneSurface.accepts(frame, for: installed))
            #expect(PaneSurface.accepts(frame, for: pane.geometry))
            done(nil)
        }
        defer { worker.stop() }
        try #require(waitUntil { probe.all.filter { $0.call == "clean" }.count == 2 })
        try pane.resize(cellWidth: 18, cellHeight: 32)
        try #require(tick.wait(timeout: .now() + 5) == .success)
        #expect(!worker.offer())
        #expect(PaneSurface.replacement(for: installed, in: pane) == pane.geometry)
        #expect(pane.renderHoldTimeouts == 0)
    }
}
