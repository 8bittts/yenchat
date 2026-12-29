import Dispatch
import GhosttyVt

/// The terminal can replace a generation even while synchronized output
/// freezes its placement. Own the bytes before returning from the hold callback.
final class ImageCapture: @unchecked Sendable {
    typealias Pixels = [UInt64: ImagePixels]
    fileprivate typealias Source = (width: Int, height: Int, format: GhosttyKittyImageFormat, pixels: PixelPages)

    struct Snapshot {
        fileprivate let ticket: UInt64
        fileprivate let cached: Pixels
        fileprivate let sources: [UInt64: Source]
    }

    private unowned let core: TerminalCore
    private let probe: ExecutorProbe?

    // Mutable state belongs to the terminal queue. Conversion never holds it.
    private var copies = 0
    private var ticket: UInt64 = 0
    private var cache: Pixels = [:]
    private var held: Result<[UInt64: Source], Error>?
    private var places: GhosttyKittyGraphicsPlacementIterator?

    init(core: TerminalCore, probe: ExecutorProbe?) {
        self.core = core
        self.probe = probe
    }

    deinit { ghostty_kitty_graphics_placement_iterator_free(places) }

    var copyCount: Int { core.perform { _ in copies } }

    func startHold(_ terminal: GhosttyTerminal, placements: () throws -> [ImagePlacementModel]) {
        ticket &+= 1
        held = Result { try copies(of: placements(), from: terminal) }
    }

    func endHold() {
        ticket &+= 1
        held = nil
    }

    /// A hold already copied its pictures, so it needs no placements here.
    func beginCapture(_ placements: [ImagePlacementModel], _ terminal: GhosttyTerminal) throws -> Snapshot {
        ticket &+= 1
        return Snapshot(ticket: ticket, cached: cache, sources: try held?.get() ?? copies(of: placements, from: terminal))
    }

    private func copies(of placements: [ImagePlacementModel], from terminal: GhosttyTerminal) throws -> [UInt64: Source] {
        var sources: [UInt64: Source] = [:]
        for p in placements where cache[p.generation] == nil && sources[p.generation] == nil {
            sources[p.generation] = try copy(p, from: terminal)
        }
        return sources
    }

    func hasPlacements(_ t: GhosttyTerminal) throws -> Bool {
        if places == nil {
            try vt(ghostty_kitty_graphics_placement_iterator_new(nil, &places), "placement_iterator_new")
        }
        var iterator = places
        try vt(ghostty_kitty_graphics_get(graphics(t), GHOSTTY_KITTY_GRAPHICS_DATA_PLACEMENT_ITERATOR, &iterator),
               "kitty_graphics_get(PLACEMENT_ITERATOR)")
        return ghostty_kitty_graphics_placement_next(places)
    }

    private func graphics(_ t: GhosttyTerminal) throws -> GhosttyKittyGraphics? {
        var graphics: GhosttyKittyGraphics?
        try vt(ghostty_terminal_get(t, GHOSTTY_TERMINAL_DATA_KITTY_GRAPHICS, &graphics),
               "terminal_get(KITTY_GRAPHICS)")
        return graphics
    }

    func pixels(for placements: [ImagePlacementModel], from snapshot: Snapshot) throws -> Pixels {
        var visible = Set<UInt64>()
        let missing = placements.filter {
            visible.insert($0.generation).inserted && snapshot.cached[$0.generation] == nil
        }
        guard !missing.isEmpty || snapshot.cached.count != visible.count else { return snapshot.cached }
        var next = snapshot.cached.filter { visible.contains($0.key) }
        for p in missing {
            guard let source = snapshot.sources[p.generation],
                  let rgba = toRGBA(source.pixels, format: source.format, count: source.width * source.height) else { continue }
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
        var next: UInt64 = 0
        let now = DispatchTime.now().uptimeNanoseconds / 1_000_000
        guard try vtValue(ghostty_kitty_graphics_animation_tick(graphics(t), now, &next), "animation_tick") else { return nil }
        return DispatchTime(uptimeNanoseconds: next * 1_000_000)
    }

    private func copy(_ p: ImagePlacementModel, from t: GhosttyTerminal) throws -> Source? {
        guard let image = ghostty_kitty_graphics_image(try graphics(t), p.imageID) else { return nil }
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
        guard let copy = PixelPages(count: pixels.len, fill: { $0.copyMemory(from: .init(start: pixels.ptr, count: pixels.len)) })
        else { return nil }
        copies += 1
        return (Int(width), Int(height), format, copy)
    }

    /// Widen the library's decoded formats to RGBA for drawing.
    private func toRGBA(_ source: PixelPages, format: GhosttyKittyImageFormat, count: Int) -> PixelPages? {
        probe?.note("convert_image", onTerminalQueue: core.isOnQueue)
        let depth: Int
        switch format {
        case GHOSTTY_KITTY_IMAGE_FORMAT_RGBA: depth = 4
        case GHOSTTY_KITTY_IMAGE_FORMAT_RGB: depth = 3
        case GHOSTTY_KITTY_IMAGE_FORMAT_GRAY_ALPHA: depth = 2
        case GHOSTTY_KITTY_IMAGE_FORMAT_GRAY: depth = 1
        default: return nil
        }
        let bytes = source.bytes
        guard bytes.count == count * depth else { return nil }
        if depth == 4 { return source }
        let (green, blue) = depth == 3 ? (1, 2) : (0, 0)
        return PixelPages(count: count * 4) { out in
            for i in 0..<count {
                let pixel = i * depth
                out[i * 4] = bytes[pixel]
                out[i * 4 + 1] = bytes[pixel + green]
                out[i * 4 + 2] = bytes[pixel + blue]
                out[i * 4 + 3] = depth == 2 ? bytes[pixel + 1] : 255
            }
        }
    }
}
