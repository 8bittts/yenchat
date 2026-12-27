import Dispatch
import GhosttyVt

/// The terminal can replace a generation even while synchronized output
/// freezes its placement. Own the bytes before returning from the hold callback.
final class ImageCapture: @unchecked Sendable {
    typealias Pixels = [UInt64: ImagePixels]
    fileprivate typealias Source = (width: Int, height: Int, format: GhosttyKittyImageFormat, bytes: [UInt8])

    struct Snapshot {
        fileprivate let ticket: UInt64
        fileprivate let cached: Pixels
        fileprivate let held: Result<[UInt64: Source], Error>?
    }

    private unowned let core: TerminalCore
    private let probe: ExecutorProbe?

    // Mutable state belongs to the terminal queue. Conversion never holds it.
    private var copies = 0
    private var ticket: UInt64 = 0
    private var cache: Pixels = [:]
    private var held: Result<[UInt64: Source], Error>?

    init(core: TerminalCore, probe: ExecutorProbe?) {
        self.core = core
        self.probe = probe
    }

    var copyCount: Int { core.perform { _ in copies } }

    func startHold(_ terminal: GhosttyTerminal, placements: () throws -> [ImagePlacementModel]) {
        ticket &+= 1
        held = Result {
            var sources: [UInt64: Source] = [:]
            for p in try placements() where cache[p.generation] == nil && sources[p.generation] == nil {
                sources[p.generation] = try copy(p, from: terminal)
            }
            return sources
        }
    }

    func endHold() {
        ticket &+= 1
        held = nil
    }

    func beginCapture() -> Snapshot {
        ticket &+= 1
        return Snapshot(ticket: ticket, cached: cache, held: held)
    }

    func pixels(for placements: [ImagePlacementModel], from snapshot: Snapshot) throws -> Pixels {
        let pinned = try snapshot.held?.get()
        var visible = Set<UInt64>()
        let missing = placements.filter {
            visible.insert($0.generation).inserted && snapshot.cached[$0.generation] == nil
        }
        guard !missing.isEmpty || snapshot.cached.count != visible.count else { return snapshot.cached }
        var next = snapshot.cached.filter { visible.contains($0.key) }
        for p in missing {
            let source: Source?
            if let pinned {
                source = pinned[p.generation]
            } else {
                source = try core.perform { try copy(p, from: $0) }
            }
            guard let source, let rgba = toRGBA(source.bytes, format: source.format,
                                                count: source.width * source.height) else { continue }
            next[p.generation] = ImagePixels(width: source.width, height: source.height, rgba: rgba)
        }
        core.perform { _ in
            // A slower capture must not evict a newer frame's pixels.
            if ticket == snapshot.ticket {
                cache = next
                held = nil
            }
        }
        return next
    }

    /// Show the pictures of playing animations that are due, and tell when the next one is.
    func tick(_ t: GhosttyTerminal) throws -> DispatchTime? {
        var graphics: GhosttyKittyGraphics?
        try vt(ghostty_terminal_get(t, GHOSTTY_TERMINAL_DATA_KITTY_GRAPHICS, &graphics),
               "terminal_get(KITTY_GRAPHICS)")
        var next: UInt64 = 0
        let now = DispatchTime.now().uptimeNanoseconds / 1_000_000
        guard try vtValue(ghostty_kitty_graphics_animation_tick(graphics, now, &next), "animation_tick") else { return nil }
        return DispatchTime(uptimeNanoseconds: next * 1_000_000)
    }

    private func copy(_ p: ImagePlacementModel, from t: GhosttyTerminal) throws -> Source? {
        var graphics: GhosttyKittyGraphics?
        try vt(ghostty_terminal_get(t, GHOSTTY_TERMINAL_DATA_KITTY_GRAPHICS, &graphics),
               "terminal_get(KITTY_GRAPHICS)")
        guard let image = ghostty_kitty_graphics_image(graphics, p.imageID) else { return nil }
        var generation: UInt64 = 0
        try vt(ghostty_kitty_graphics_image_get(image, GHOSTTY_KITTY_GRAPHICS_IMAGE_DATA_GENERATION, &generation),
               "kitty_graphics_image_get(GENERATION)")
        // A newer generation arrived after the capture; the next frame gets it.
        guard generation == p.generation else { return nil }
        var width: UInt32 = 0
        var height: UInt32 = 0
        var format = GHOSTTY_KITTY_IMAGE_FORMAT_RGBA
        var pixels = GhosttyString()
        try vt(ghostty_kitty_graphics_image_get(image, GHOSTTY_KITTY_GRAPHICS_IMAGE_DATA_WIDTH, &width),
               "kitty_graphics_image_get(WIDTH)")
        try vt(ghostty_kitty_graphics_image_get(image, GHOSTTY_KITTY_GRAPHICS_IMAGE_DATA_HEIGHT, &height),
               "kitty_graphics_image_get(HEIGHT)")
        try vt(ghostty_kitty_graphics_image_get(image, GHOSTTY_KITTY_GRAPHICS_IMAGE_DATA_FORMAT, &format),
               "kitty_graphics_image_get(FORMAT)")
        guard try vtValue(ghostty_kitty_graphics_image_get(image, GHOSTTY_KITTY_GRAPHICS_IMAGE_DATA_PIXELS, &pixels),
                          "kitty_graphics_image_get(PIXELS)") else { return nil }
        probe?.note("copy_image", onTerminalQueue: core.isOnQueue)
        copies += 1
        return (Int(width), Int(height), format, copyBytes(pixels))
    }

    /// Widen the library's decoded formats to RGBA for drawing.
    private func toRGBA(_ bytes: [UInt8], format: GhosttyKittyImageFormat, count: Int) -> [UInt8]? {
        probe?.note("convert_image", onTerminalQueue: core.isOnQueue)
        switch format {
        case GHOSTTY_KITTY_IMAGE_FORMAT_RGBA:
            return bytes.count == count * 4 ? bytes : nil
        case GHOSTTY_KITTY_IMAGE_FORMAT_RGB:
            guard bytes.count == count * 3 else { return nil }
            var out = [UInt8](repeating: 255, count: count * 4)
            for i in 0..<count { out[i * 4] = bytes[i * 3]; out[i * 4 + 1] = bytes[i * 3 + 1]; out[i * 4 + 2] = bytes[i * 3 + 2] }
            return out
        case GHOSTTY_KITTY_IMAGE_FORMAT_GRAY_ALPHA:
            guard bytes.count == count * 2 else { return nil }
            var out = [UInt8](repeating: 0, count: count * 4)
            for i in 0..<count { let v = bytes[i * 2]; out[i * 4] = v; out[i * 4 + 1] = v; out[i * 4 + 2] = v; out[i * 4 + 3] = bytes[i * 2 + 1] }
            return out
        case GHOSTTY_KITTY_IMAGE_FORMAT_GRAY:
            guard bytes.count == count else { return nil }
            var out = [UInt8](repeating: 255, count: count * 4)
            for i in 0..<count { out[i * 4] = bytes[i]; out[i * 4 + 1] = bytes[i]; out[i * 4 + 2] = bytes[i] }
            return out
        default:
            return nil
        }
    }
}
