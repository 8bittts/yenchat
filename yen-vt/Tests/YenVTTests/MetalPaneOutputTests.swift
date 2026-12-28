import Foundation
import Synchronization
import Testing
@testable import YenVT

struct MetalPaneOutputTests {
    private let frame = FrameModel(cols: 1, rows: 1, cellWidth: 9, cellHeight: 18,
        background: RGB(12, 33, 49), foreground: RGB(220, 200, 190), cursorColor: nil,
        lines: [RowModel(id: [1], revision: 1, cells: [
            CellModel(text: "W", foreground: nil, background: nil, flags: 0, wide: 0)
        ])], cursor: nil, images: [], dirty: "clean", rowsRebuilt: 0, rowsReused: 1, held: false)

    private final class Pixels: Sendable { let bytes = Mutex<[UInt8]>([]) }
    private typealias Target = PaneOutput<Pixels>
    private final class Fake: Sendable {
        let drawer = CoreGraphicsDrawer(font: .systemMonospaced)

        func submit(_ frame: FrameModel, scale: Int, pixels: Pixels,
                    complete: @escaping RenderWorker.Completion) throws {
            let image = try render(frame, images: [:], drawer: drawer, scale: CGFloat(scale))
            pixels.bytes.withLock { $0 = image.rgba }
            complete(nil)
        }
    }

    private func draw(_ target: Target) throws -> Error? {
        let done = DispatchSemaphore(value: 0)
        let result = Mutex<Error?>(nil)
        let draw: RenderWorker.Draw = target.draw
        try draw(frame) { error in
            result.withLock { $0 = error }
            done.signal()
        }
        try #require(done.wait(timeout: .now() + 5) == .success)
        return result.withLock { $0 }
    }

    @Test func missingThenAvailable() throws {
        let target = Target(request: {})
        let pixels = Pixels()
        let available = Mutex(false)
        target.show(scale: 1, acquire: { available.withLock { $0 } ? pixels : nil }, submit: Fake().submit)
        #expect(try draw(target) != nil)
        #expect(pixels.bytes.withLock { $0.isEmpty })
        available.withLock { $0 = true }
        #expect(try draw(target) == nil)
        let full = try render(frame, images: [:], drawer: CoreGraphicsDrawer(font: .systemMonospaced, caching: false),
                              scale: 1)
        #expect(pixels.bytes.withLock { $0 == full.rgba })
    }

    @Test func reportsEncodingAndCompletionFailures() throws {
        let target = Target(request: {})
        for encoding in [true, false] {
            target.show(scale: 1, acquire: { Pixels() }) { _, _, _, complete in
                if encoding { throw VTError.host("encode") }
                complete(VTError.host("command"))
            }
            let error = try draw(target) as? VTError
            #expect(error == .host(encoding ? "encode" : "command"))
        }
    }

    @Test func delayedDestinationCannotCrossHideAndReturn() throws {
        let requests = Mutex(0)
        let target = Target { requests.withLock { $0 += 1 } }
        let started = DispatchSemaphore(value: 0)
        let release = DispatchSemaphore(value: 0)
        let done = DispatchSemaphore(value: 0)
        weak var old: Fake?
        do {
            let first = Fake()
            old = first
            target.show(scale: 1, acquire: {
                started.signal()
                if release.wait(timeout: .now() + 5) != .success { Issue.record("Draw blocked acquisition") }
                return Pixels()
            }, submit: first.submit)
        }
        target.draw(frame) { error in
            #expect(error == nil)
            done.signal()
        }
        defer { release.signal() }
        try #require(started.wait(timeout: .now() + 5) == .success)
        target.hide()
        #expect(old == nil)
        let next = Pixels()
        target.show(scale: 2, acquire: { next }, submit: Fake().submit)
        try #require(done.wait(timeout: .now() + 1) == .success)
        #expect(next.bytes.withLock { $0.isEmpty })
        #expect(requests.withLock { $0 } == 2)
        #expect(try draw(target) == nil)
        let full = try render(frame, images: [:], drawer: CoreGraphicsDrawer(font: .systemMonospaced, caching: false),
                              scale: 2)
        #expect(next.bytes.withLock { $0 == full.rgba })
        target.hide()
        #expect(try draw(target) == nil)
    }

    private final class Retired {
        weak var pixels: Pixels?
        init(_ pixels: Pixels) { self.pixels = pixels }
    }

    @Test func blockedReplacementsKeepOnlyBoundedDestinationsAndDrawLatest() throws {
        let target = Target(request: {})
        let started = DispatchSemaphore(value: 0)
        let release = DispatchSemaphore(value: 0)
        let retired = Mutex(0)
        var layers: [Retired] = []
        defer {
            for _ in layers { release.signal() }
            target.hide()
        }

        for index in 0..<16 {
            let pixels = Pixels()
            layers.append(Retired(pixels))
            target.show(scale: 1, acquire: {
                started.signal()
                if release.wait(timeout: .now() + 5) != .success { Issue.record("Acquisition never released") }
                return pixels
            }) { _, _, _, complete in
                Issue.record("Submitted a retired destination")
                complete(nil)
            }
            target.draw(frame) { error in
                #expect(error == nil)
                retired.withLock { $0 += 1 }
            }
            if index < 2 {
                try #require(started.wait(timeout: .now() + 1) == .success)
            }
            target.hide()
        }

        let retained = layers.filter { $0.pixels != nil }.count
        #expect(retained <= 2)
        #expect(retired.withLock { $0 } == layers.count)
        let latest = Pixels()
        target.show(scale: 2, acquire: { latest }) { _, scale, destination, complete in
            #expect(scale == 2 && destination === latest)
            destination.bytes.withLock { $0 = [42] }
            complete(nil)
        }
        let done = DispatchSemaphore(value: 0)
        target.draw(frame) { error in
            #expect(error == nil)
            done.signal()
        }
        release.signal()
        try #require(done.wait(timeout: .now() + 1) == .success)
        #expect(latest.bytes.withLock { $0 } == [42])
    }

    @Test func retiredWorkerCannotDrawToNewSurface() throws {
        let target = Target(request: {})
        let retired = target.show(scale: 1, acquire: { Pixels() }, submit: Fake().submit)
        let pixels = Pixels()
        let acquired = Mutex(0)
        target.show(scale: 2, acquire: {
            acquired.withLock { $0 += 1 }
            return pixels
        }, submit: Fake().submit)

        let done = DispatchSemaphore(value: 0)
        try retired(frame) { error in
            #expect(error == nil)
            done.signal()
        }
        try #require(done.wait(timeout: .now() + 3) == .success)
        #expect(acquired.withLock { $0 } == 0)
        #expect(pixels.bytes.withLock { $0.isEmpty })
        #expect(try draw(target) == nil)
        #expect(acquired.withLock { $0 } == 1)
    }

    /// The surfaces share a layer, and it shows the drawable that came last.
    @Test func newSurfaceDrawsAfterTheLastFrameOfTheOldOne() throws {
        let target = Target(request: {})
        let began = DispatchSemaphore(value: 0), release = DispatchSemaphore(value: 0), done = DispatchSemaphore(value: 0)
        let order = Mutex<[String]>([])
        target.show(scale: 1, acquire: { Pixels() }) { _, _, _, complete in
            began.signal()
            _ = release.wait(timeout: .now() + 5)
            order.withLock { $0.append("old") }
            complete(nil)
        }
        target.draw(frame) { _ in done.signal() }
        try #require(began.wait(timeout: .now() + 3) == .success)
        target.show(scale: 1, acquire: { Pixels() }) { _, _, _, complete in
            order.withLock { $0.append("new") }
            complete(nil)
        }
        target.draw(frame) { _ in done.signal() }
        _ = done.wait(timeout: .now() + 0.3)
        release.signal()
        for _ in 0..<2 where order.withLock({ $0.count }) < 2 { _ = done.wait(timeout: .now() + 3) }
        #expect(order.withLock { $0 } == ["old", "new"])
    }
}
