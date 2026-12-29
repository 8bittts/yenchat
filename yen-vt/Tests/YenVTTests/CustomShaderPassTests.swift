import CoreText
import Foundation
import GhosttyVt
import ImageIO
import Metal
import Synchronization
import Testing
@testable import YenVT

/// Every expected value comes from src/renderer/generic.zig: updateCustomShaderUniformsFromState,
/// updateCustomShaderUniformsForFrame and the last part of drawFrame.
struct CustomShaderPassTests {
    private let device: any MTLDevice
    private let queue: any MTLCommandQueue
    private let canvas = (width: 64, height: 40)

    init() throws {
        device = try #require(MTLCreateSystemDefaultDevice())
        queue = try #require(device.makeCommandQueue())
    }

    private func frame(cursor: CursorModel? = nil, focused: Bool = true, dirty: String = "full") -> FrameModel {
        let row = RowModel(id: 1, revision: 1, cells: (0..<7).map { _ in
            CellModel(text: "", foreground: nil, background: nil, flags: 0, wide: 0)
        })
        var frame = FrameModel(cols: 7, rows: 2, cellWidth: 8, cellHeight: 16, background: RGB(10, 20, 30),
                               foreground: RGB(40, 50, 60), cursorColor: RGB(70, 80, 90), lines: [row, row],
                               cursor: cursor, images: [], dirty: dirty, rowsRebuilt: 0, rowsReused: 0, held: false)
        frame.palette = (0..<256).map { RGB(UInt8($0), UInt8(255 - $0), 7) }
        frame.cursorColors.text = .rgb(RGBColor(red: 1, green: 2, blue: 3))
        frame.selectionColors = SelectionColors(foreground: .rgb(RGBColor(red: 4, green: 5, blue: 6)),
                                                background: .rgb(RGBColor(red: 7, green: 8, blue: 9)))
        frame.focused = focused
        frame.margins = Margins(left: 3, top: 2, right: 5, bottom: 6)
        return frame
    }

    private func effects(_ bodies: String..., helpers: String = "", failed: @escaping @Sendable (Error) -> Void = {
        Issue.record("Shader failed: \($0)")
    }) async throws -> PaneEffects {
        let root = try #require(ProcessInfo.processInfo.environment["YEN_VT_SCRATCH"])
        var files: [CustomShaders.File] = []
        for body in bodies {
            let path = root + "/pass-\(UUID().uuidString)"
            try Data("\(helpers)\nvoid mainImage(out vec4 c, in vec2 p) { \(body) }".utf8).write(to: URL(fileURLWithPath: path))
            files.append(.init(path: Array(path.utf8), optional: false))
        }
        let effects = PaneEffects(failed: failed)
        effects.setShaders(try await CustomShaders.load(files), animation: .true)
        return effects
    }

    private func texture(_ width: Int, _ height: Int, _ pixel: (Int, Int) -> [UInt8]) throws -> any MTLTexture {
        let descriptor = MTLTextureDescriptor.texture2DDescriptor(pixelFormat: .rgba8Unorm, width: width,
                                                                  height: height, mipmapped: false)
        descriptor.storageMode = .shared
        let texture = try #require(device.makeTexture(descriptor: descriptor))
        let bytes = (0..<height).flatMap { y in (0..<width).flatMap { x in pixel(x, y) } }
        texture.replace(region: MTLRegionMake2D(0, 0, width, height), mipmapLevel: 0, withBytes: bytes, bytesPerRow: width * 4)
        return texture
    }

    private func cells() throws -> any MTLTexture {
        try texture(64, 40) { x, y in [UInt8(x * 4), UInt8(y * 6), 200, 255] }
    }

    /// The first frame that shows the shaders.
    private func draw(_ effects: PaneEffects, _ frame: FrameModel, cells: (any MTLTexture)? = nil,
                      seconds: Double = 0) throws -> [[UInt8]] {
        let first = try render(effects, frame, cells: cells, seconds: seconds)
        guard first.isPlain && !effects.shaders.isEmpty else { return first.pixels }
        #expect(effects.finishCompiling())
        return try render(effects, frame, cells: cells, seconds: seconds).pixels
    }

    private func drawOnce(_ effects: PaneEffects, _ frame: FrameModel) throws -> [[UInt8]] {
        try render(effects, frame, cells: nil, seconds: 0).pixels
    }

    private func render(_ effects: PaneEffects, _ frame: FrameModel, cells: (any MTLTexture)?,
                        seconds: Double) throws -> (pixels: [[UInt8]], isPlain: Bool) {
        let cells = try cells ?? self.cells()
        let commands = try #require(queue.makeCommandBuffer())
        let font = CTFontCreateWithName("Menlo" as CFString, 12, nil)
        var targets: PaneEffects.Targets?
        let result = try effects.draw(frame, cursor: CursorPaint(frame, scale: 1, font: font), cells: cells,
                                      targets: &targets, commands: commands, now: 1_000_000_000 + UInt64(seconds * 1e9))
        #expect(result.width == canvas.width && result.height == canvas.height && result.pixelFormat == .rgba8Unorm)
        let copy = try texture(result.width, result.height) { _, _ in [0, 0, 0, 0] }
        let blit = try #require(commands.makeBlitCommandEncoder())
        blit.copy(from: result, to: copy)
        blit.endEncoding()
        commands.commit()
        commands.waitUntilCompleted()
        #expect(commands.status == .completed)
        var bytes = [UInt8](repeating: 0, count: result.width * result.height * 4)
        copy.getBytes(&bytes, bytesPerRow: result.width * 4, from: MTLRegionMake2D(0, 0, result.width, result.height), mipmapLevel: 0)
        return (stride(from: 0, to: bytes.count, by: 4).map { Array(bytes[$0..<$0 + 4]) }, result === cells)
    }

    private func terminal() -> [[UInt8]] {
        (0..<canvas.height).flatMap { y in (0..<canvas.width).map { x in [UInt8(x * 4), UInt8(y * 6), 200, 255] } }
    }

    @Test func aShaderReadsTheTerminal() async throws {
        let effects = try await effects("c = texture(iChannel0, p / iResolution.xy);")
        #expect(try draw(effects, frame()) == terminal())
    }

    @Test func theOriginIsTheTopLeftPixel() async throws {
        let effects = try await effects("c = vec4(floor(p) / 255.0, fract(p.x), 1.0);")
        let pixels = try draw(effects, frame())
        #expect(pixels[0] == [0, 0, 128, 255])
        #expect(pixels[5 * canvas.width + 9] == [9, 5, 128, 255])
    }

    @Test func eachShaderReadsTheOneBeforeIt() async throws {
        let half = "c = texture(iChannel0, p / iResolution.xy); c.rgb *= 0.5;"
        let add = "c = texture(iChannel0, p / iResolution.xy); c.rgb += 0.2;"
        // 200 halves to 100 and gains 51; the other order gives 125.5.
        #expect(try draw(try await effects(half, add), frame())[5 * 64 + 9][2] == 151)
        let reversed = try draw(try await effects(add, half), frame())[5 * 64 + 9][2]
        #expect(reversed == 125 || reversed == 126)
        // An odd and an even number of passes both end in the returned texture.
        #expect(try draw(try await effects(add, half, add), frame())[5 * 64 + 9][2] == reversed + 51)
    }

    private static let values = [
        "iResolution.x", "iResolution.y", "iResolution.z", "iTime", "iTimeDelta", "iFrameRate", "float(iFrame)",
        "iChannelTime[0]", "iChannelResolution[0].x", "iChannelResolution[0].y", "iChannelResolution[0].z",
        "iChannelResolution[1].x", "iMouse.x", "iDate.w", "iSampleRate",
        "iCurrentCursor.x", "iCurrentCursor.y", "iCurrentCursor.z", "iCurrentCursor.w",
        "iPreviousCursor.x", "iPreviousCursor.y", "iPreviousCursor.z", "iPreviousCursor.w",
        "iCurrentCursorColor.r * 255.0", "iCurrentCursorColor.a", "iPreviousCursorColor.r * 255.0", "iPreviousCursorColor.a",
        "float(iCurrentCursorStyle)", "float(iPreviousCursorStyle)", "float(iCursorVisible)",
        "iTimeCursorChange", "iTimeFocus", "float(iFocus)",
        "iPalette[0].g * 255.0", "iPalette[200].r * 255.0", "iPalette[255].b * 255.0",
        "iBackgroundColor.r * 255.0", "iForegroundColor.g * 255.0", "iCursorColor.b * 255.0", "iCursorText.r * 255.0",
        "iSelectionForegroundColor.g * 255.0", "iSelectionBackgroundColor.b * 255.0",
    ]

    private func read(_ effects: PaneEffects, _ frame: FrameModel, seconds: Double) throws -> [String: Int] {
        let pixels = try draw(effects, frame, seconds: seconds)
        return Dictionary(uniqueKeysWithValues: Self.values.enumerated().map { ($1, Int(pixels[$0][0])) })
    }

    @Test func theFirstCleanFrameAfterCompilationUsesTheVisibleCursorStyle() async throws {
        let shader = try await effects("c = vec4(float(iCurrentCursorStyle), float(iPreviousCursorStyle), 0.0, 255.0) / 255.0;")
        let sources = shader.shaders
        func clean(_ style: UInt32) -> FrameModel {
            frame(cursor: CursorModel(x: 2, y: 1, visible: true, style: style, blinking: false), dirty: "clean")
        }
        let bar = clean(GHOSTTY_CURSOR_STYLE_BAR.rawValue)
        #expect(try draw(shader, bar).first == [2, 0, 0, 255])
        shader.setShaders([], animation: .true)
        let underline = clean(GHOSTTY_CURSOR_STYLE_UNDERLINE.rawValue)
        #expect(try drawOnce(shader, underline) == terminal())
        shader.setShaders(sources, animation: .true)
        #expect(try draw(shader, underline).first == [3, 2, 0, 255])
        #expect(try draw(shader, underline, seconds: 1).first == [3, 2, 0, 255])
    }

    @Test func aShaderSeesCursorModeAndStyleOutsideTheViewport() async throws {
        try VTLibrary.bootstrap()
        let grid = Geometry(cols: 8, rows: 2, cellWidth: 8, cellHeight: 16)
        let core = try TerminalCore(geometry: grid, scrollback: .reference, label: "shader-cursor")
        let pipeline = try RenderPipeline(core: core, holdTimeout: 1, sink: EventRecorder().sink)
        let shader = try await effects("c = vec4(float(iCursorVisible), float(iCurrentCursorStyle) / 255.0, 0.0, 1.0);")
        core.write(Array("a\r\nb\r\nc\r\nd\u{1b}[?25h\u{1b}[6 q".utf8))
        try core.scrollViewport(GhosttyTerminalScrollViewport(tag: GHOSTTY_TERMINAL_SCROLL_VIEWPORT_TOP, value: .init()))
        let visible = try pipeline.capture()
        try #require(visible.cursor == nil)
        #expect(try draw(shader, visible).first == [255, 2, 0, 255])
        core.write(Array("\u{1b}[?25l\u{1b}[4 q".utf8))
        let hidden = try pipeline.capture()
        try #require(hidden.cursor == nil)
        #expect(try draw(shader, hidden).first == [0, 3, 0, 255])
    }

    private struct OffscreenStep: Decodable {
        let write, scroll: String
        let changed, onScreen: Bool
        let visible, style, previousStyle, currentVisible, currentStyle: UInt8
    }

    /// Effects/engine-shaders.sh recorded the steps with Ghostty's own terminal and uniform code. Ghostty reads the cursor
    /// only when a row on the screen changed, and `current` is what it would read otherwise. YEN reads the visibility for each
    /// frame, and also the style while the cursor is outside.
    @Test func aShaderSeesTheCursorAlsoWhenNoRowChanged() async throws {
        let file = URL(fileURLWithPath: #filePath).deletingLastPathComponent().deletingLastPathComponent()
            .appendingPathComponent("Effects/shader-offscreen.json")
        let steps = try JSONDecoder().decode([OffscreenStep].self, from: Data(contentsOf: file))
        let late = steps.filter { [$0.visible, $0.style] != [$0.currentVisible, $0.currentStyle] }
        try #require(late.contains { $0.onScreen } && late.contains { !$0.onScreen } && !late.contains { $0.changed })
        try #require(steps.contains { $0.changed && !$0.onScreen && $0.visible == 0 })
        try VTLibrary.bootstrap()
        let grid = Geometry(cols: 8, rows: 2, cellWidth: 8, cellHeight: 16)
        let core = try TerminalCore(geometry: grid, scrollback: .reference, label: "shader-offscreen")
        let pipeline = try RenderPipeline(core: core, holdTimeout: 1, sink: EventRecorder().sink)
        let shader = try await effects("c = vec4(float(iCursorVisible), float(iCurrentCursorStyle), float(iPreviousCursorStyle), 255.0) / 255.0;")
        for (index, step) in steps.enumerated() {
            core.write(Array(step.write.utf8))
            switch step.scroll {
            case "top": try core.scrollViewport(.init(tag: GHOSTTY_TERMINAL_SCROLL_VIEWPORT_TOP, value: .init()))
            case "down": try core.scrollViewport(.init(tag: GHOSTTY_TERMINAL_SCROLL_VIEWPORT_DELTA, value: .init(delta: 1)))
            case "bottom": try core.scrollViewport(.init(tag: GHOSTTY_TERMINAL_SCROLL_VIEWPORT_BOTTOM, value: .init()))
            default: break
            }
            let frame = try pipeline.capture()
            #expect((frame.cursor != nil) == step.onScreen && (frame.dirty != "clean") == step.changed, "step \(index)")
            let pixel = try #require(try draw(shader, frame, seconds: Double(index)).first)
            #expect(pixel[0] == step.currentVisible, "step \(index)")
            #expect(pixel[1] == (step.onScreen ? step.style : step.currentStyle), "step \(index)")
            // YEN has already seen the styles of the time outside, so its previous one is newer there and on the way back.
            if step.changed { #expect(pixel[2] == [4: 3, 8: 0][index] ?? step.previousStyle, "step \(index)") }
        }
    }

    @Test func uniformsFollowTheTerminalAndTheClock() async throws {
        let chain = Self.values.enumerated().map { "if (i == \($0)) return \($1);" }.joined(separator: "\n")
        let effects = try await effects("c = vec4(value(int(p.x)) / 255.0, 0.0, 0.0, 1.0);",
                                        helpers: "float value(int i) {\n\(chain)\nreturn 0.0; }")
        var expected = Dictionary(uniqueKeysWithValues: Self.values.map { ($0, 0) })
        func expect(_ changes: [String: Int], _ frame: FrameModel, seconds: Double, line: Int = #line) throws {
            expected.merge(changes) { $1 }
            let actual = try read(effects, frame, seconds: seconds)
            for name in Self.values where actual[name] != expected[name] {
                Issue.record("line \(line): \(name) is \(actual[name] ?? -1), expected \(expected[name] ?? -1)")
            }
        }
        func cursor(_ x: Int, _ y: Int, _ style: UInt32, visible: Bool = true) -> CursorModel {
            CursorModel(x: x, y: y, visible: visible, style: style, blinking: false)
        }
        // The library counts bar, block, underline, hollow; a shader counts block, hollow, bar, underline.
        try expect([
            "iResolution.x": 64, "iResolution.y": 40, "iResolution.z": 1, "iFrameRate": 60, "float(iFrame)": 1,
            "iChannelResolution[0].x": 64, "iChannelResolution[0].y": 40, "iChannelResolution[0].z": 1,
            // Column 2 and row 1 in cells of 8 by 16, inside a padding of 3 and 2. The y value is the bottom edge.
            "iCurrentCursor.x": 19, "iCurrentCursor.y": 34, "iCurrentCursor.z": 8, "iCurrentCursor.w": 16,
            "iCurrentCursorColor.r * 255.0": 70, "iCurrentCursorColor.a": 1,
            "float(iCursorVisible)": 1, "float(iFocus)": 1,
            "iPalette[0].g * 255.0": 255, "iPalette[200].r * 255.0": 200, "iPalette[255].b * 255.0": 7,
            "iBackgroundColor.r * 255.0": 10, "iForegroundColor.g * 255.0": 50, "iCursorColor.b * 255.0": 90,
            "iCursorText.r * 255.0": 1, "iSelectionForegroundColor.g * 255.0": 5, "iSelectionBackgroundColor.b * 255.0": 9,
        ], frame(cursor: cursor(2, 1, 1)), seconds: 0)
        // The bar sits one pixel left of its cell and one pixel wide.
        try expect([
            "iTime": 3, "iTimeDelta": 3, "float(iFrame)": 2,
            "iCurrentCursor.x": 34, "iCurrentCursor.y": 18, "iCurrentCursor.z": 1,
            "iPreviousCursor.x": 19, "iPreviousCursor.y": 34, "iPreviousCursor.z": 8, "iPreviousCursor.w": 16,
            "iPreviousCursorColor.r * 255.0": 70, "iPreviousCursorColor.a": 1,
            "float(iCurrentCursorStyle)": 2, "iTimeCursorChange": 3,
        ], frame(cursor: cursor(4, 0, 0)), seconds: 3)
        // A frame without new terminal output keeps both styles; a hidden cursor keeps its last place.
        try expect(["iTime": 5, "iTimeDelta": 2, "float(iFrame)": 3],
                   frame(cursor: cursor(4, 0, 0), dirty: "clean"), seconds: 5)
        try expect(["iTime": 6, "iTimeDelta": 1, "float(iFrame)": 4, "float(iCursorVisible)": 0,
                    "float(iPreviousCursorStyle)": 2, "float(iCurrentCursorStyle)": 3],
                   frame(cursor: cursor(5, 1, 2, visible: false), dirty: "partial"), seconds: 6)
        // Without focus the drawn cursor is a hollow block, but the style is the one the terminal asks for.
        try expect(["iTime": 8, "iTimeDelta": 2, "float(iFrame)": 5, "float(iCursorVisible)": 1, "float(iFocus)": 0,
                    "float(iPreviousCursorStyle)": 3, "float(iCurrentCursorStyle)": 3, "iTimeCursorChange": 8,
                    "iPreviousCursor.x": 34, "iPreviousCursor.y": 18, "iPreviousCursor.z": 1,
                    "iCurrentCursor.x": 43, "iCurrentCursor.y": 34, "iCurrentCursor.z": 8],
                   frame(cursor: cursor(5, 1, 2), focused: false, dirty: "partial"), seconds: 8)
        try expect(["iTime": 9, "iTimeDelta": 1, "float(iFrame)": 6, "float(iFocus)": 1, "iTimeFocus": 9],
                   frame(cursor: cursor(5, 1, 3), dirty: "clean"), seconds: 9)
    }

    /// Effects/engine-shaders.sh made the picture with Ghostty's own translator and uniform code.
    @Test func timeAndCursorShadersMatchTheEngine() async throws {
        let folder = URL(fileURLWithPath: #filePath).deletingLastPathComponent().deletingLastPathComponent()
            .appendingPathComponent("Effects")
        let times = try JSONDecoder().decode([Double].self, from: Data(contentsOf: folder.appendingPathComponent("custom-shader.json")))
        let source = try #require(CGImageSourceCreateWithURL(folder.appendingPathComponent("custom-shader.png") as CFURL, nil))
        let image = try #require(CGImageSourceCreateImageAtIndex(source, 0, nil))
        try #require(times.count == 6 && image.width == 384 && image.height == 160 && image.bytesPerRow == 1536)
        let sheet = Array(try #require(image.dataProvider?.data) as Data)
        // The steps of engine-shaders.zig.
        func cursor(_ x: Int, _ y: Int, _ style: UInt32, visible: Bool = true) -> CursorModel {
            CursorModel(x: x, y: y, visible: visible, style: style, blinking: false)
        }
        var translucent = frame(cursor: cursor(5, 1, 0))
        translucent.paint.cursorOpacity = 0.5
        let steps = [
            frame(cursor: cursor(2, 1, 1)), frame(cursor: cursor(4, 0, 0)), frame(cursor: cursor(4, 0, 0), dirty: "clean"),
            frame(cursor: cursor(5, 1, 1), focused: false), translucent, frame(cursor: cursor(0, 0, 2, visible: false)),
        ]
        for row in 0..<4 {
            let path = folder.appendingPathComponent(["shader-time.glsl", "shader-cursor.glsl"][row % 2]).path
            let effects = PaneEffects { Issue.record("Shader failed: \($0)") }
            effects.setShaders(try await CustomShaders.load([.init(path: Array(path.utf8), optional: false)]), animation: .true)
            for (column, step) in steps.enumerated() {
                var step = step
                step.paint.blending = row < 2 ? .native : .linear
                let pixels = try draw(effects, step, seconds: times[column])
                var worst = 0
                for (i, pixel) in pixels.enumerated() {
                    let place = ((row * 40 + i / 64) * 384 + column * 64 + i % 64) * 4
                    for channel in 0..<4 { worst = max(worst, abs(Int(pixel[channel]) - Int(sheet[place + channel]))) }
                }
                #expect(worst <= 1, "row \(row), step \(column)")
            }
        }
    }

    /// Ghostty keeps no pass at all after such a failure and shows an empty pane; YEN shows the plain terminal.
    @Test func textThatMetalRefusesLeavesThePlainTerminal() async throws {
        let failures = Mutex<[String]>([])
        let good = try await effects("c = vec4(0.0);")
        let effects = PaneEffects { error in failures.withLock { $0.append(String(describing: error)) } }
        effects.setShaders(good.shaders + ["not Metal"], animation: .true)
        #expect(try drawOnce(effects, frame()) == terminal())
        #expect(await until { failures.withLock { !$0.isEmpty } })
        for _ in 0..<2 { #expect(try drawOnce(effects, frame()) == terminal()) }
        #expect(!effects.run)
        #expect(failures.withLock { $0.count } == 1)
    }

    private func until(_ condition: () throws -> Bool) async rethrows -> Bool {
        let end = ContinuousClock.now + .seconds(10)
        while try !condition() {
            guard ContinuousClock.now < end else { return false }
            try? await Task.sleep(for: .milliseconds(5))
        }
        return true
    }

    private func slow(_ compiler: SlowCompiler) -> PaneEffects {
        PaneEffects(compile: compiler.compile) { Issue.record("Shader failed: \($0)") }
    }

    @Test func theTerminalShowsWhileMetalCompiles() async throws {
        let compiler = SlowCompiler(), effects = slow(compiler)
        effects.setShaders(try await self.effects("c = vec4(1.0);").shaders, animation: .true)
        for _ in 0..<3 { #expect(try drawOnce(effects, frame()) == terminal()) }
        #expect(compiler.ended == 0)
        compiler.open()
        #expect(try await until { try drawOnce(effects, frame()) == Array(repeating: [255, 255, 255, 255], count: 64 * 40) })
        #expect(compiler.ended == 1)
    }

    @Test func disablingAShaderDropsItsLateFailureWithoutAnotherDraw() async throws {
        let compiler = SlowCompiler()
        let failures = Mutex<[String]>([])
        let queue = DispatchQueue(label: "shader-failure")
        let effects = PaneEffects(compile: compiler.compile, compileQueue: queue) { error in
            failures.withLock { $0.append(String(describing: error)) }
        }
        effects.setShaders(["not Metal"], animation: .true)
        #expect(try drawOnce(effects, frame()) == terminal())
        try #require(await until { compiler.started == 1 })
        effects.setShaders([], animation: .true)
        compiler.open()
        let drained = Mutex(false)
        queue.async { drained.withLock { $0 = true } }
        try #require(await until { drained.withLock { $0 } })
        #expect(compiler.ended == 1)
        #expect(!effects.run)
        #expect(failures.withLock { $0 }.isEmpty)
    }

    @Test func aReplacedSettingThatStillWaitsIsNotCompiled() async throws {
        let queue = DispatchQueue(label: "shader-queue"), compiled = Mutex<[[String]]>([])
        let effects = PaneEffects(compile: { shaders, format, device in
            compiled.withLock { $0.append(shaders) }
            return try PaneEffects.pipelines(shaders, format, on: device)
        }, compileQueue: queue) { Issue.record("Shader failed: \($0)") }
        queue.suspend()
        var last = [String]()
        for shade in ["0.0", "0.5", "1.0"] {
            last = try await self.effects("c = vec4(\(shade));").shaders
            effects.setShaders(last, animation: .true)
            #expect(try drawOnce(effects, frame()) == terminal())
        }
        queue.resume()
        #expect(effects.finishCompiling())
        #expect(compiled.withLock { $0 } == [last])
    }

    @Test func aLateResultOfAnOldSettingIsDropped() async throws {
        let compiler = SlowCompiler(), effects = slow(compiler)
        let black = Array(repeating: [0, 0, 0, 255] as [UInt8], count: 64 * 40)
        effects.setShaders(try await self.effects("c = vec4(1.0);").shaders, animation: .true)
        #expect(try drawOnce(effects, frame()) == terminal())
        try #require(await until { compiler.started == 1 })
        effects.setShaders(try await self.effects("c = vec4(0.0, 0.0, 0.0, 1.0);").shaders, animation: .true)
        #expect(try await until { try drawOnce(effects, frame()) == black })
        #expect(compiler.ended == 1)
        compiler.open()
        #expect(await until { compiler.ended == 2 })
        try await Task.sleep(for: .milliseconds(50))
        #expect(try drawOnce(effects, frame()) == black)
        effects.setShaders([], animation: .true)
        #expect(try drawOnce(effects, frame()) == terminal())
    }

    @Test func aClosedPaneDoesNotWaitForTheCompiler() async throws {
        let compiler = SlowCompiler()
        var effects: PaneEffects? = slow(compiler)
        weak var closed = effects
        effects?.setShaders(try await self.effects("c = vec4(1.0);").shaders, animation: .true)
        #expect(try drawOnce(try #require(effects), frame()) == terminal())
        try #require(await until { compiler.started == 1 })
        effects = nil
        #expect(closed == nil && compiler.ended == 0)
        compiler.open()
        #expect(await until { compiler.ended == 1 })
    }

    @Test func manyShadersInARowDoNotKeepMemory() async throws {
        try await TestChild.alone("CustomShaderPassTests/manyShadersInARow") {
            func show(_ count: Int) async throws -> Int {
                for _ in 0..<count {
                    // Metal keeps the result of a text that it knows, so each text is new.
                    let sum = (0..<1500).map { _ in "iTime * \(Float.random(in: 1..<2))" }.joined(separator: "+")
                    let effects = try await self.effects("c = vec4(min(0.0, \(sum)));")
                    _ = try autoreleasepool { try draw(effects, frame()) }
                }
                return Int(TestChild.footprint() >> 20)
            }
            // The first ones fill the caches of the translator and of Metal.
            let start = try await show(10), end = try await show(30)
            #expect(end < start + 30, "\(start) MB, then \(end) MB")
        }
    }

    @Test func animationFollowsTheSettingAndTheFocus() async throws {
        let effects = try await effects("c = vec4(1.0);")
        #expect(effects.animates(focused: true) && !effects.animates(focused: false))
        effects.setShaders(effects.shaders, animation: .always)
        #expect(effects.animates(focused: true) && effects.animates(focused: false))
        effects.setShaders(effects.shaders, animation: .false)
        #expect(!effects.animates(focused: true) && !effects.animates(focused: false))
        effects.setShaders([], animation: .always)
        #expect(!effects.animates(focused: true))
    }
}

/// Stands in for Metal's compiler: the first set of shaders waits for `open`, or for 10 seconds.
final class SlowCompiler: Sendable {
    private let gate = DispatchSemaphore(value: 0)
    private let runs = Mutex((started: 0, ended: 0))

    var started: Int { runs.withLock { $0.started } }
    var ended: Int { runs.withLock { $0.ended } }
    func open() { gate.signal() }

    var compile: PaneEffects.Compile {
        { [self] shaders, format, device in
            let first = runs.withLock { runs in runs.started += 1; return runs.started == 1 }
            if first { _ = gate.wait(timeout: .now() + 10) }
            defer { runs.withLock { $0.ended += 1 } }
            return try PaneEffects.pipelines(shaders, format, on: device)
        }
    }
}

extension PaneEffects {
    /// Wait for the compile that the last draw started.
    func finishCompiling() -> Bool {
        let end = ContinuousClock.now + .seconds(10)
        while !run && ContinuousClock.now < end { Thread.sleep(forTimeInterval: 0.001) }
        return run
    }
}
