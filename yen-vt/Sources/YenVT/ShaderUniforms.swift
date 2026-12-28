import CoreGraphics
import GhosttyVt
import Metal

/// What a custom shader can read. The rules follow Ghostty's src/renderer/generic.zig, updateCustomShaderUniforms.
struct ShaderUniforms {
    // The order and the types put each value at its std140 offset in the shader's `Globals` block.
    private struct Head {
        var resolutionAndTime = SIMD4<Float>(0, 0, 1, 0)
        var timeDelta: Float = 0
        var frameRate: Float = 60
        var frame: Int32 = 0
        var channelTime = (SIMD4<Float>.zero, SIMD4<Float>.zero, SIMD4<Float>.zero, SIMD4<Float>.zero)
        var channelResolution = (SIMD4<Float>.zero, SIMD4<Float>.zero, SIMD4<Float>.zero, SIMD4<Float>.zero)
        var mouse = SIMD4<Float>.zero, date = SIMD4<Float>.zero
        var sampleRate: Float = 0
        var cursor = SIMD4<Float>.zero, previousCursor = SIMD4<Float>.zero
        var cursorColor = SIMD4<Float>.zero, previousCursorColor = SIMD4<Float>.zero
        var style: Int32 = 0, previousStyle: Int32 = 0, cursorVisible: Int32 = 0
        var cursorTime: Float = 0, focusTime: Float = 0
        var focused: Int32 = 1
    }

    private struct Colors {
        var background = SIMD4<Float>.zero, foreground = SIMD4<Float>.zero
        var cursor = SIMD4<Float>.zero, cursorText = SIMD4<Float>.zero
        var selectionForeground = SIMD4<Float>.zero, selectionBackground = SIMD4<Float>.zero
    }

    private var head = Head()
    private var palette = [SIMD4<Float>](repeating: .zero, count: 256)
    private var colors = Colors()
    private var started: UInt64?
    private var last: UInt64?
    var needsCursorStyle = true

    /// Call once for each drawn frame. `now` counts nanoseconds.
    mutating func advance(_ frame: FrameModel, cursor: CursorPaint?, size: SIMD2<Float>, now: UInt64) {
        readTerminal(frame)
        let start = started ?? now
        started = start
        let time = Float(now - start) / 1e9
        head.timeDelta = Float(now - (last ?? now)) / 1e9
        last = now
        head.frame += 1
        head.resolutionAndTime = .init(size.x, size.y, 1, time)
        head.channelResolution.0 = .init(size.x, size.y, 1, 0)
        if let cursor { place(cursor, in: frame.margins, time: time) }
        if frame.focused && head.focused == 0 { head.focusTime = time }
        head.focused = frame.focused ? 1 : 0
    }

    private mutating func readTerminal(_ frame: FrameModel) {
        if frame.palette.count == palette.count { palette = frame.palette.map { Self.unit($0) } }
        colors.background = Self.unit(frame.background)
        colors.foreground = Self.unit(frame.foreground)
        if let color = frame.cursorColor { colors.cursor = Self.unit(color) }
        Self.set(&colors.cursorText, frame.cursorColors.text)
        Self.set(&colors.selectionForeground, frame.selectionColors.foreground)
        Self.set(&colors.selectionBackground, frame.selectionColors.background)
        guard let cursor = frame.cursor.map({ (visible: $0.visible, style: $0.style) }) ?? frame.offscreenCursor else { return }
        head.cursorVisible = cursor.visible ? 1 : 0
        let style = Self.style(cursor.style)
        // A plain frame can consume the terminal's changes while Metal compiles.
        let refresh = needsCursorStyle || frame.offscreenCursor != nil
        needsCursorStyle = false
        guard frame.dirty != "clean" || (refresh && style != head.style) else { return }
        head.previousStyle = head.style
        head.style = style
    }

    /// The painted box. Its y value is the bottom edge, because y grows downward in Metal.
    private mutating func place(_ cursor: CursorPaint, in margins: Margins, time: Float) {
        let box = cursor.rectangles.dropFirst().reduce(cursor.rectangles[0]) { $0.union($1) }
        let place = SIMD4(Float(box.minX) + Float(margins.left), Float(box.maxY) + Float(margins.top),
                          Float(box.width), Float(box.height))
        var color = Self.unit(cursor.color)
        color.w = Float(cursor.alpha) / 255
        guard place != head.cursor || color != head.cursorColor else { return }
        (head.previousCursor, head.previousCursorColor) = (head.cursor, head.cursorColor)
        (head.cursor, head.cursorColor) = (place, color)
        head.cursorTime = time
    }

    private static func style(_ style: UInt32) -> Int32 {
        switch style {
        case GHOSTTY_CURSOR_STYLE_BLOCK_HOLLOW.rawValue: 1
        case GHOSTTY_CURSOR_STYLE_BAR.rawValue: 2
        case GHOSTTY_CURSOR_STYLE_UNDERLINE.rawValue: 3
        default: 0
        }
    }

    private static func unit(_ c: RGB) -> SIMD4<Float> { SIMD4(Float(c.r), Float(c.g), Float(c.b), 255) / 255 }

    private static func set(_ color: inout SIMD4<Float>, _ value: TerminalColorValue?) {
        if case .rgb(let c) = value { color = unit(RGB(c.red, c.green, c.blue)) }
    }

    func buffer(on device: any MTLDevice) throws -> any MTLBuffer {
        let headSize = MemoryLayout<Head>.stride, paletteSize = palette.count * MemoryLayout<SIMD4<Float>>.stride
        guard headSize == 304,
              let buffer = device.makeBuffer(length: headSize + paletteSize + MemoryLayout<Colors>.stride,
                                             options: .storageModeShared) else {
            throw VTError.host("Cannot stage shader uniforms")
        }
        buffer.contents().storeBytes(of: head, as: Head.self)
        palette.withUnsafeBytes { (buffer.contents() + headSize).copyMemory(from: $0.baseAddress!, byteCount: paletteSize) }
        (buffer.contents() + headSize + paletteSize).storeBytes(of: colors, as: Colors.self)
        return buffer
    }
}
