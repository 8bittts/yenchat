import Foundation
import Metal
import Synchronization
import Testing
@testable import YenVT

/// renderer/generic.zig drawFrame draws the cells into the target that the display shows. The rows that did not
/// change stay in the backing texture here, so one pass draws both.
struct ScreenPassTests {
    private static let color = "\u{1b}[?25l\u{1b}[41mred\u{1b}[0m \u{1b}[1;32m->\u{1b}[0m 金 \u{1b}[3;33mslant\u{1b}[0m"

    private final class Shown: @unchecked Sendable {
        let screen: any MTLTexture
        /// Whether the frame came as a texture that still had to be copied.
        var copied = false
        private let done = DispatchSemaphore(value: 0)
        private let error = Mutex<Error?>(nil)

        init(_ frame: FrameModel, scale: Int, on device: any MTLDevice) throws {
            let (width, height) = frame.pixels(scale)
            let descriptor = MTLTextureDescriptor.texture2DDescriptor(pixelFormat: .bgra8Unorm, width: width, height: height,
                                                                      mipmapped: false)
            descriptor.storageMode = .shared
            descriptor.usage = .renderTarget
            screen = try #require(device.makeTexture(descriptor: descriptor))
            // A drawable comes back with the pixels of an old frame.
            let old = [UInt8](repeating: 0x5A, count: 4 * width * height)
            screen.replace(region: MTLRegionMake2D(0, 0, width, height), mipmapLevel: 0, withBytes: old, bytesPerRow: 4 * width)
        }

        func submit(_ frame: FrameModel, scale: Int, to presenter: GlyphPresenter, effects: PaneEffects? = nil) throws {
            let destination = FrameDestination(screen: screen) { [self] texture, _ in copied = texture != nil }
            try presenter.submit(frame, scale: scale, effects: effects, output: destination) { [self] result in
                error.withLock { $0 = result }
                done.signal()
            }
            try #require(done.wait(timeout: .now() + 10) == .success)
            if let failure = error.withLock({ $0 }) { throw failure }
        }

        var rgba: [UInt8] {
            var bytes = [UInt8](repeating: 0, count: 4 * screen.width * screen.height)
            screen.getBytes(&bytes, bytesPerRow: 4 * screen.width, from: MTLRegionMake2D(0, 0, screen.width, screen.height),
                            mipmapLevel: 0)
            for i in stride(from: 0, to: bytes.count, by: 4) { bytes.swapAt(i, i + 2) }
            return bytes
        }
    }

    @Test(arguments: [1, 2]) func onePassDrawsTheRowsAndTheWholeScreen(_ scale: Int) throws {
        let pane = try Fixture.pane(Fixture.command("exec /bin/sleep 60"), cols: 24, rows: 5)
        defer { pane.close() }
        let device = try #require(MTLCreateSystemDefaultDevice())
        let presenter = try GlyphPresenter(device: device, font: .systemMonospaced)
        let copying = try GlyphPresenter(device: device, font: .systemMonospaced)
        for text in [Self.color, "\r\n\u{1b}[?25hsecond", "\r\n\u{1b}[7mthird\u{1b}[0m", "", "\u{1b}[H\u{1b}[2J\u{1b}[3 q"] {
            pane.writeOutput(text)
            let frame = try pane.capture(), shown = try Shown(frame, scale: scale, on: device)
            try shown.submit(frame, scale: scale, to: presenter)
            #expect(!shown.copied)
            #expect(try shown.rgba == GlyphPresenterTests().pixels(frame, scale, copying))
        }
    }

    @Test func aShaderStillGetsTheCellsFirst() async throws {
        let pane = try Fixture.pane(Fixture.command("exec /bin/sleep 60"), cols: 8, rows: 2)
        defer { pane.close() }
        let device = try #require(MTLCreateSystemDefaultDevice())
        let presenter = try GlyphPresenter(device: device, font: .systemMonospaced)
        let root = try #require(ProcessInfo.processInfo.environment["YEN_VT_SCRATCH"])
        let path = root + "/screen-\(UUID().uuidString)"
        try Data("void mainImage(out vec4 c, in vec2 p) { c = vec4(0.0, 1.0, 0.0, 1.0); }".utf8).write(to: URL(fileURLWithPath: path))
        let effects = PaneEffects { Issue.record($0) }
        effects.setShaders(try await CustomShaders.load([.init(path: Array(path.utf8), optional: false)]), animation: .false)
        let end = ContinuousClock.now + .seconds(20)
        var frames = 0
        while frames == 0 || (!effects.run && ContinuousClock.now < end) {
            let frame = try pane.capture(), shown = try Shown(frame, scale: 1, on: device)
            try shown.submit(frame, scale: 1, to: presenter, effects: effects)
            #expect(shown.copied)
            frames += 1
            try await Task.sleep(for: .milliseconds(5))
        }
        try #require(effects.run)
    }

    @Test func aScreenOfAnotherSizeIsRefused() throws {
        let pane = try Fixture.pane(Fixture.command("exec /bin/sleep 60"), cols: 8, rows: 2)
        defer { pane.close() }
        let device = try #require(MTLCreateSystemDefaultDevice())
        let presenter = try GlyphPresenter(device: device, font: .systemMonospaced)
        let frame = try pane.capture(), shown = try Shown(frame, scale: 1, on: device)
        #expect(throws: VTError.self) { try shown.submit(frame, scale: 2, to: presenter) }
        try shown.submit(frame, scale: 1, to: presenter)
        #expect(!shown.copied)
    }
}
