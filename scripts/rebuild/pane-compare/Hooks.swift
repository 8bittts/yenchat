import AppKit
import IOSurface
import Metal
import Synchronization

/// Uptime in nanoseconds, the same clock in the host and in the program of a pane.
nonisolated func now() -> UInt64 { clock_gettime_nsec_np(CLOCK_UPTIME_RAW) }

/// When each finished frame reached the compositor, from every pane of this process.
enum Frames {
    /// `corner` is the color of the first cell.
    typealias Frame = FinishedFrame
    private static let all = Mutex<[Frame]>([])
    static func add(corner: UInt32? = nil) { all.withLock { $0.append(Frame(time: now(), corner: corner)) } }
    static func since(_ start: UInt64) -> [Frame] { all.withLock { $0.filter { $0.time >= start } } }
}

/// The time that the graphics processor spent on the finished command buffers of this process.
enum Graphics {
    private static let seconds = Mutex(0.0)
    static var milliseconds: Double { seconds.withLock { $0 * 1000 } }
    static func add(_ buffer: any MTLCommandBuffer) {
        seconds.withLock { $0 += buffer.gpuEndTime - buffer.gpuStartTime }
    }
}

private func corner(_ surface: IOSurface) -> UInt32 {
    guard surface.width > 8, surface.height > 12, surface.bytesPerElement == 4,
          surface.lock(options: .readOnly, seed: nil) == 0 else { stop("no readable first cell") }
    defer { surface.unlock(options: .readOnly, seed: nil) }
    return surface.baseAddress.loadUnaligned(fromByteOffset: 12 * surface.bytesPerRow + 8 * 4, as: UInt32.self)
}

private typealias Contents = @convention(c) (CALayer, Selector, AnyObject?) -> Void
private typealias Commit = @convention(c) (AnyObject, Selector) -> Void
private typealias Present = @convention(c) (AnyObject, Selector, AnyObject) -> Void

/// Count a frame where its GPU work is done: the engine then gives its layer an IOSurface, and a direct
/// pane's command buffer completes. Call this before the first pane.
func installHooks(readMarker: Bool) {
    let set = NSSelectorFromString("setContents:")
    let method = class_getInstanceMethod(CALayer.self, set)!
    nonisolated(unsafe) let assign = unsafeBitCast(method_getImplementation(method), to: Contents.self)
    let contents: @convention(block) @Sendable (CALayer, AnyObject?) -> Void = { layer, value in
        if let surface = value as? IOSurface, NSStringFromClass(type(of: layer)) == "IOSurfaceLayer" {
            Frames.add(corner: readMarker ? corner(surface) : nil)
        }
        assign(layer, NSSelectorFromString("setContents:"), value)
    }
    method_setImplementation(method, imp_implementationWithBlock(contents))

    if readMarker {
        typealias Next = @convention(c) (CAMetalLayer, Selector) -> (any CAMetalDrawable)?
        let selector = #selector(CAMetalLayer.nextDrawable)
        let method = class_getInstanceMethod(CAMetalLayer.self, selector)!
        nonisolated(unsafe) let original = unsafeBitCast(method_getImplementation(method), to: Next.self)
        let next: @convention(block) @Sendable (CAMetalLayer) -> (any CAMetalDrawable)? = { layer in
            layer.framebufferOnly = false
            return original(layer, #selector(CAMetalLayer.nextDrawable))
        }
        method_setImplementation(method, imp_implementationWithBlock(next))
    }
    let show = NSSelectorFromString("presentDrawable:")
    let buffer = MTLCreateSystemDefaultDevice()!.makeCommandQueue()!.makeCommandBuffer()!
    let presenting = class_getInstanceMethod(type(of: buffer), show)!
    nonisolated(unsafe) let present = unsafeBitCast(method_getImplementation(presenting), to: Present.self)
    let count: @convention(block) @Sendable (AnyObject, AnyObject) -> Void = { commands, drawable in
        let buffer = commands as! any MTLCommandBuffer
        if readMarker {
            guard let texture = (drawable as? any CAMetalDrawable)?.texture,
                  let surface = texture.iosurface else { stop("no readable drawable") }
            let pixels = surface as IOSurface
            buffer.addCompletedHandler { done in
                guard done.status == .completed else { stop("a frame failed") }
                Frames.add(corner: corner(pixels))
            }
        } else {
            buffer.addCompletedHandler { _ in Frames.add() }
        }
        present(commands, NSSelectorFromString("presentDrawable:"), drawable)
    }
    method_setImplementation(presenting, imp_implementationWithBlock(count))

    let commit = NSSelectorFromString("commit")
    let committing = class_getInstanceMethod(type(of: buffer), commit)!
    nonisolated(unsafe) let submit = unsafeBitCast(method_getImplementation(committing), to: Commit.self)
    let time: @convention(block) @Sendable (AnyObject) -> Void = { commands in
        (commands as! any MTLCommandBuffer).addCompletedHandler { Graphics.add($0) }
        submit(commands, NSSelectorFromString("commit"))
    }
    method_setImplementation(committing, imp_implementationWithBlock(time))

    // The display link of a view never ticks while its window is not on a screen.
    let link = class_getInstanceMethod(NSView.self, #selector(NSView.displayLink(target:selector:)))!
    let make: @convention(block) @Sendable (NSView, AnyObject, Selector) -> CADisplayLink = { _, target, selector in
        nonisolated(unsafe) let target = target
        nonisolated(unsafe) var made: CADisplayLink!
        MainActor.assumeIsolated { made = mainDisplay().displayLink(target: target, selector: selector) }
        return made
    }
    method_setImplementation(link, imp_implementationWithBlock(make))
}

/// The display whose link paces the engine's frames (`yen_surface_set_display_id`).
@MainActor func mainDisplay() -> NSScreen {
    let number = NSDeviceDescriptionKey("NSScreenNumber")
    guard let screen = NSScreen.screens.first(where: { $0.deviceDescription[number] as? UInt32 == CGMainDisplayID() }) else {
        stop("the main display has no screen")
    }
    return screen
}

/// Counts the ticks of the display link that paces both sides.
@MainActor final class Ticks: NSObject {
    private var times: [UInt64] = []
    @objc private func tick(_ link: CADisplayLink) { times.append(now()) }

    static func perSecond() async throws -> Double {
        let ticks = Ticks()
        let link = mainDisplay().displayLink(target: ticks, selector: #selector(tick))
        link.add(to: .main, forMode: .common)
        defer { link.invalidate() }
        try await Task.sleep(for: .seconds(1))
        guard let first = ticks.times.first, let last = ticks.times.last, last > first else { throw Failure("the display link does not tick") }
        return Double(ticks.times.count - 1) / (Double(last - first) / 1e9)
    }
}

/// A window that is never ordered in and says whether it can be seen.
final class UnshownWindow: NSWindow {
    var shown = true {
        didSet { NotificationCenter.default.post(name: NSWindow.didChangeOcclusionStateNotification, object: self) }
    }
    override var occlusionState: NSWindow.OcclusionState { shown ? [.visible] : [] }
    override var backingScaleFactor: CGFloat { 2 }
    override var canBecomeKey: Bool { false }
    override var canBecomeMain: Bool { false }
}
