import Foundation
import Metal
import Synchronization
import Testing
@testable import YenVT

struct GlyphPresenterTests {
    private enum Failure: Error { case interrupted, timeout }

    @Test func interruptedUploadsMatchFirstDraw() throws {
        let pane = try Fixture.pane(Fixture.command("exec /bin/sleep 60"), cols: 24, rows: 8)
        defer { pane.close() }
        let device = try #require(MTLCreateSystemDefaultDevice())
        let presenter = try GlyphPresenter(device: device, font: .systemMonospaced)
        for scale in [1, 2] {
            pane.writeOutput("abc")
            _ = try pixels(try pane.capture(), scale, presenter)
            pane.writeOutput(scale == 1 ? "Wi" : "qj")
            let frame = try pane.capture()
            do {
                try presenter.submit(frame, scale: scale, output: { _, _ in throw Failure.interrupted },
                                     complete: { _ in Issue.record("Interrupted encoding completed") })
                Issue.record("Interrupted encoding did not throw")
            } catch Failure.interrupted {}
            let reference = try GlyphPresenter(device: device, font: .systemMonospaced)
            let expected = try pixels(frame, scale, reference)
            let actual = try pixels(try pane.capture(), scale, presenter)
            #expect(actual == expected)
            #expect(actual.count == frame.rows * frame.cellHeight * frame.cols * frame.cellWidth * scale * scale * 4)
            try pane.resize(cols: 32, rows: 9)
            let resized = try pane.capture()
            let fresh = try GlyphPresenter(device: device, font: .systemMonospaced)
            let next = try pixels(resized, scale, presenter)
            let full = try pixels(resized, scale, fresh)
            #expect(next == full)
        }
    }

    private func pixels(_ frame: FrameModel, _ scale: Int, _ presenter: GlyphPresenter) throws -> [UInt8] {
        let done = DispatchSemaphore(value: 0)
        let error = Mutex<Error?>(nil)
        var copy: (any MTLTexture)?
        try presenter.submit(frame, scale: scale, output: { source, commands in
            let descriptor = MTLTextureDescriptor.texture2DDescriptor(pixelFormat: .rgba8Unorm,
                width: source.width, height: source.height, mipmapped: false)
            descriptor.storageMode = .shared
            let target = try #require(source.device.makeTexture(descriptor: descriptor))
            let blit = try #require(commands.makeBlitCommandEncoder())
            blit.copy(from: source, to: target)
            blit.endEncoding()
            copy = target
        }, complete: { result in
            error.withLock { $0 = result }
            done.signal()
        })
        guard done.wait(timeout: .now() + 10) == .success else { throw Failure.timeout }
        if let failure = error.withLock({ $0 }) { throw failure }
        let target = try #require(copy)
        var data = [UInt8](repeating: 0, count: target.width * target.height * 4)
        target.getBytes(&data, bytesPerRow: target.width * 4, from: MTLRegionMake2D(0, 0, target.width, target.height), mipmapLevel: 0)
        return data
    }
}
