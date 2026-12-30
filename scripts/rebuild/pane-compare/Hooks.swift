import AppKit
import IOSurface
import Metal
import Synchronization

/// Uptime in nanoseconds, the same clock in the host and in the program of a pane.
nonisolated func now() -> UInt64 { clock_gettime_nsec_np(CLOCK_UPTIME_RAW) }

/// When each finished frame reached the compositor, from every pane of this process.
enum Frames {
    /// `corner` is the color of the first cell. Only the engine's frames can be read.
    struct Frame { let time: UInt64, corner: UInt32? }
    private static let all = Mutex<[Frame]>([])
    static func add(corner: UInt32? = nil) { all.withLock { $0.append(Frame(time: now(), corner: corner)) } }
    static func since(_ start: UInt64) -> [Frame] { all.withLock { $0.filter { $0.time >= start } } }
}

private func corner(_ surface: IOSurface) -> UInt32 {
    surface.lock(options: .readOnly, seed: nil)
    defer { surface.unlock(options: .readOnly, seed: nil) }
    return surface.baseAddress.loadUnaligned(fromByteOffset: 12 * surface.bytesPerRow + 8 * 4, as: UInt32.self)
}

private typealias Contents = @convention(c) (CALayer, Selector, AnyObject?) -> Void
private typealias Present = @convention(c) (AnyObject, Selector, AnyObject) -> Void

/// Count a frame where its GPU work is done: the engine then gives its layer an IOSurface, and a direct
/// pane's command buffer completes. Call this before the first pane.
func installHooks() {
    let set = NSSelectorFromString("setContents:")
    let method = class_getInstanceMethod(CALayer.self, set)!
    nonisolated(unsafe) let assign = unsafeBitCast(method_getImplementation(method), to: Contents.self)
    let contents: @convention(block) @Sendable (CALayer, AnyObject?) -> Void = { layer, value in
        if let surface = value as? IOSurface, NSStringFromClass(type(of: layer)) == "IOSurfaceLayer" {
            Frames.add(corner: corner(surface))
        }
        assign(layer, NSSelectorFromString("setContents:"), value)
    }
    method_setImplementation(method, imp_implementationWithBlock(contents))

    let show = NSSelectorFromString("presentDrawable:")
    let buffer = MTLCreateSystemDefaultDevice()!.makeCommandQueue()!.makeCommandBuffer()!
    let presenting = class_getInstanceMethod(type(of: buffer), show)!
    nonisolated(unsafe) let present = unsafeBitCast(method_getImplementation(presenting), to: Present.self)
    let count: @convention(block) @Sendable (AnyObject, AnyObject) -> Void = { commands, drawable in
        (commands as! any MTLCommandBuffer).addCompletedHandler { _ in Frames.add() }
        present(commands, NSSelectorFromString("presentDrawable:"), drawable)
    }
    method_setImplementation(presenting, imp_implementationWithBlock(count))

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
