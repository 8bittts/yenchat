import AppKit
import YENKit

private nonisolated(unsafe) var app: yen_app_t?

// The engine calls these from its own threads, so no actor may own them.
private nonisolated func callbacks() -> yen_runtime_config_s {
    yen_runtime_config_s(
        userdata: nil, supports_selection_clipboard: false,
        wakeup_cb: { _ in DispatchQueue.main.async { if let app { yen_app_tick(app) } } },
        action_cb: { _, _, _ in true },
        read_clipboard_cb: { _, _, _, _, _, _ in yen_clipboard_read_result_e(rawValue: 0) },
        confirm_read_clipboard_cb: { _, _, _, _ in }, write_clipboard_cb: { _, _, _, _, _ in },
        close_surface_cb: { _, _ in })
}

/// A surface of the engine that 1.313 ships, driven as the app's `SurfaceView` drives it.
@MainActor
final class SidePane {
    let view = NSView()
    private var surface: yen_surface_t?
    private(set) var closed = false

    static func setUp(config path: String, fonts: URL) throws {
        guard yen_init(UInt(CommandLine.argc), CommandLine.unsafeArgv) == 0, let config = yen_config_new() else {
            throw Failure("the engine did not start")
        }
        yen_config_load_file(config, path)
        yen_config_finalize(config)
        guard yen_config_diagnostics_count(config) == 0 else { throw Failure("the engine refused the configuration") }
        var runtime = callbacks()
        app = yen_app_new(&runtime, config)
        guard let app else { throw Failure("no engine app") }
        yen_app_set_focus(app, true)
        yen_app_set_color_scheme(app, YEN_COLOR_SCHEME_DARK)
    }

    init(command: String, size: CGSize, in parent: NSView) {
        view.frame.size = size
        parent.addSubview(view)
        var config = yen_surface_config_new()
        config.platform_tag = YEN_PLATFORM_MACOS
        config.platform.macos.nsview = Unmanaged.passUnretained(view).toOpaque()
        config.scale_factor = 2
        let made = command.withCString { command in
            FileManager.default.currentDirectoryPath.withCString { folder in
                config.command = command
                config.working_directory = folder
                return yen_surface_new(app!, &config)
            }
        }
        guard let made else { stop("no engine surface") }
        surface = made
        yen_surface_set_content_scale(made, 2, 2)
        yen_surface_set_size(made, UInt32(size.width * 2), UInt32(size.height * 2))
        yen_surface_set_display_id(made, CGMainDisplayID())
        yen_surface_set_occlusion(made, true)
    }

    var grid: String { surface.map(yen_surface_size).map { "\($0.columns)x\($0.rows)" } ?? "" }
    var text: String {
        guard let surface else { return "" }
        func point(_ corner: yen_point_coord_e) -> yen_point_s {
            yen_point_s(tag: YEN_POINT_VIEWPORT, coord: corner, x: 0, y: 0)
        }
        let all = yen_selection_s(top_left: point(YEN_POINT_COORD_TOP_LEFT),
                                  bottom_right: point(YEN_POINT_COORD_BOTTOM_RIGHT), rectangle: false)
        var text = yen_text_s()
        guard yen_surface_read_text(surface, all, &text) else { return "" }
        defer { yen_surface_free_text(surface, &text) }
        return String(cString: text.text)
    }
    func send(_ text: String) { text.withCString { yen_surface_text(surface!, $0, UInt(strlen($0))) } }
    func key(_ code: UInt32, _ text: String) {
        var key = yen_input_key_s()
        key.keycode = code
        key.unshifted_codepoint = text.unicodeScalars.first!.value
        key.action = YEN_ACTION_PRESS
        _ = text.withCString { key.text = $0; return yen_surface_key(surface!, key) }
        key.action = YEN_ACTION_RELEASE
        key.text = nil
        _ = yen_surface_key(surface!, key)
    }
    /// The first bit of the scroll mods marks a precise distance (src/input/mouse.zig ScrollMods).
    func scroll(_ pixels: Double) { yen_surface_mouse_scroll(surface!, 0, pixels, 1) }
    func perform(_ action: String) {
        _ = action.withCString { yen_surface_binding_action(surface!, $0, UInt(strlen($0))) }
    }
    func focus(_ focused: Bool) { yen_surface_set_focus(surface!, focused) }
    func show(_ shown: Bool) { yen_surface_set_occlusion(surface!, shown) }
    func close() {
        if let surface { yen_surface_free(surface) }
        surface = nil
        view.removeFromSuperview()
        closed = true
    }
}
