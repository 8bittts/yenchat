import Dispatch
import Metal
import Synchronization
import QuartzCore
import Testing
@testable import YenVT

@MainActor
struct MetalDrawableTests {
    @Test func lazyPipelineSurvivesConcurrentLayerReplacements() {
        final class Device {}
        let device = Device()
        let view = PanePipelines<Int>()
        let builds = Mutex(0)
        let layers = (0..<32).map { _ in
            view.pipeline(for: device) {
                builds.withLock { $0 += 1; return $0 }
            }
        }
        #expect(builds.withLock { $0 } == 0)
        DispatchQueue.concurrentPerform(iterations: layers.count) { i in
            do {
                let value = try layers[i]()
                #expect(value == 1)
            } catch { Issue.record(error) }
        }
        #expect(builds.withLock { $0 } == 1)
    }

    @Test func lazyPipelineReplacementDuringCompilation() throws {
        final class Device {}
        let device = Device()
        let view = PanePipelines<Int>()
        let started = DispatchSemaphore(value: 0)
        let replaced = DispatchSemaphore(value: 0)
        let finished = DispatchSemaphore(value: 0)
        let first = view.pipeline(for: device) {
            started.signal()
            guard replaced.wait(timeout: .now() + 5) == .success else {
                throw VTError.host("Layer replacement waited on compilation")
            }
            return 1
        }
        DispatchQueue.global().async {
            defer { finished.signal() }
            do { _ = try first() } catch { Issue.record(error) }
        }
        try #require(started.wait(timeout: .now() + 5) == .success)
        let next = view.pipeline(for: device) { 2 }
        replaced.signal()
        try #require(finished.wait(timeout: .now() + 5) == .success)
        #expect(try next() == 1)
    }

    @Test func lazyPipelineRetriesAndSeparatesDevicesAndViews() throws {
        final class Device {}
        let device = Device()
        let other = Device()
        let view = PanePipelines<Int>()
        let attempts = Mutex(0)
        let resolve = view.pipeline(for: device) {
            let attempt = attempts.withLock { $0 += 1; return $0 }
            if attempt == 1 { throw VTError.host("compile") }
            return attempt
        }
        #expect(throws: VTError.host("compile")) { try resolve() }
        #expect(try resolve() == 2)
        #expect(try view.pipeline(for: other) { 3 }() == 3)
        #expect(try PanePipelines<Int>().pipeline(for: device) { 4 }() == 4)
        #expect(try view.pipeline(for: device) { 5 }() == 2)
    }

    @Test func requiresMatchingPixelsAndLinearFormats() throws {
        let source: MetalDrawable.Surface = (37, 19, .rgba8Unorm)
        try MetalDrawable.validate(source: source, destination: (37, 19, .bgra8Unorm))
        let invalid: [MetalDrawable.Surface] = [
            (36, 19, .bgra8Unorm), (37, 20, .bgra8Unorm), (37, 19, .bgra8Unorm_srgb), (37, 19, .rgba8Unorm)
        ]
        for target in invalid {
            #expect(throws: VTError.self) { try MetalDrawable.validate(source: source, destination: target) }
        }
        #expect(throws: VTError.self) {
            try MetalDrawable.validate(source: (37, 19, .rgba8Unorm_srgb), destination: (37, 19, .bgra8Unorm))
        }
    }

    @Test func preservesEveryChannelAndEdge() throws {
        let device = try #require(MTLCreateSystemDefaultDevice())
        let output = try output(device)
        let queue = try #require(device.makeCommandQueue())
        for scale in [1, 2] {
            let width = 37 * scale
            let height = 19 * scale
            let source = try texture(device, .rgba8Unorm, width, height)
            let target = try texture(device, .bgra8Unorm, width, height)
            var rgba = [UInt8]()
            var bgra = [UInt8]()
            for y in 0..<height {
                for x in 0..<width {
                    let red = UInt8(truncatingIfNeeded: x + y * width)
                    let green = UInt8(truncatingIfNeeded: y * 13)
                    let blue = UInt8(truncatingIfNeeded: 251 - x * 3)
                    let alpha = UInt8(truncatingIfNeeded: 255 - x - y)
                    rgba += [red, green, blue, alpha]
                    bgra += [blue, green, red, alpha]
                }
            }
            let region = MTLRegionMake2D(0, 0, width, height)
            rgba.withUnsafeBytes {
                source.replace(region: region, mipmapLevel: 0, withBytes: $0.baseAddress!, bytesPerRow: width * 4)
            }
            let commands = try #require(queue.makeCommandBuffer())
            try output.encode(source: source, destination: target, commands: commands)
            try #require(commands.status == .notEnqueued)
            commands.commit()
            commands.waitUntilCompleted()
            try #require(commands.status == .completed)
            var actual = [UInt8](repeating: 0, count: bgra.count)
            target.getBytes(&actual, bytesPerRow: width * 4, from: region, mipmapLevel: 0)
            #expect(actual.elementsEqual(bgra))
        }
    }

    @Test func refusesResizeRaces() throws {
        let device = try #require(MTLCreateSystemDefaultDevice())
        let output = try output(device)
        let queue = try #require(device.makeCommandQueue())
        let source = try texture(device, .rgba8Unorm, 37, 19)
        for (width, height) in [(36, 19), (37, 20)] {
            let target = try texture(device, .bgra8Unorm, width, height)
            let commands = try #require(queue.makeCommandBuffer())
            #expect(throws: VTError.self) {
                try output.encode(source: source, destination: target, commands: commands)
            }
            #expect(commands.status == .notEnqueued)
        }
    }

    private func output(_ device: any MTLDevice) throws -> MetalDrawable {
        let layer = CAMetalLayer()
        layer.device = device
        layer.pixelFormat = .bgra8Unorm
        return try MetalDrawable(device: device, layer: layer)
    }

    private func texture(_ device: any MTLDevice, _ format: MTLPixelFormat,
                         _ width: Int, _ height: Int) throws -> any MTLTexture {
        let descriptor = MTLTextureDescriptor.texture2DDescriptor(pixelFormat: format, width: width,
                                                                  height: height, mipmapped: false)
        descriptor.storageMode = .shared
        descriptor.usage = format == .rgba8Unorm ? .shaderRead : .renderTarget
        return try #require(device.makeTexture(descriptor: descriptor))
    }
}
