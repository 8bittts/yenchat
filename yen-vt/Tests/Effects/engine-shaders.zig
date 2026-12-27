
// engine-shaders.swift adds this test to a scratch copy of src/renderer/generic.zig, where it can call
// the private functions of the renderer. The sizes and colors are those of CustomShaderPassTests.
test "yen shader reference" {
    const alloc = std.testing.allocator;
    const io = global.io();
    const out = std.Io.Dir.cwd();
    inline for (.{ "shader-time", "shader-cursor" }) |name| {
        const text = try shadertoy.loadFromFile(alloc, "yen-out/" ++ name ++ ".glsl", .msl);
        defer alloc.free(text);
        try out.writeFile(io, .{ .sub_path = "yen-out/" ++ name ++ ".metal", .data = text });
    }

    var r: Renderer(@import("Metal.zig")) = undefined;
    r.has_custom_shaders = true;
    r.custom_shader_focused_changed = false;
    r.first_frame_time = null;
    r.last_frame_time = null;
    r.focused = true;
    r.config.cursor_text = .{ .color = .{ .r = 1, .g = 2, .b = 3 } };
    r.config.selection_foreground = .{ .color = .{ .r = 4, .g = 5, .b = 6 } };
    r.config.selection_background = .{ .color = .{ .r = 7, .g = 8, .b = 9 } };
    r.size = .{
        .screen = .{ .width = 64, .height = 40 },
        .cell = .{ .width = 8, .height = 16 },
        .padding = .{ .left = 3, .top = 2, .right = 5, .bottom = 6 },
    };
    // The start values are in the initializer of the renderer, which needs a window.
    r.custom_shader_uniforms = START_VALUES;
    r.terminal_state = .empty;
    r.terminal_state.colors.background = .{ .r = 10, .g = 20, .b = 30 };
    r.terminal_state.colors.foreground = .{ .r = 40, .g = 50, .b = 60 };
    r.terminal_state.colors.cursor = .{ .r = 70, .g = 80, .b = 90 };
    for (&r.terminal_state.colors.palette, 0..) |*color, i|
        color.* = .{ .r = @intCast(i), .g = @intCast(255 - i), .b = 7 };
    r.cells = .{};
    try r.cells.resize(alloc, .{ .columns = 7, .rows = 2 });
    defer r.cells.deinit(alloc);
    var atlas = try font.Atlas.init(alloc, 512, .grayscale);
    defer atlas.deinit(alloc);
    var metrics: font.Metrics = std.mem.zeroes(font.Metrics);
    metrics.cell_width = 8;
    metrics.cell_height = 16;
    metrics.cursor_height = 16;
    metrics.cursor_thickness = 1;
    const face: font.sprite.Face = .{ .metrics = metrics };

    // Each step: the cursor, what the terminal asks for, what the renderer draws, and the state of the frame.
    const Step = struct {
        x: u16,
        y: u16,
        asked: terminal.CursorStyle,
        drawn: ?renderer.CursorStyle,
        dirty: bool = true,
        focused: bool = true,
        alpha: u8 = 255,
        wait: i64,
    };
    const steps = [_]Step{
        .{ .x = 2, .y = 1, .asked = .block, .drawn = .block, .wait = 0 },
        .{ .x = 4, .y = 0, .asked = .bar, .drawn = .bar, .wait = 340 },
        .{ .x = 4, .y = 0, .asked = .bar, .drawn = .bar, .dirty = false, .wait = 110 },
        .{ .x = 5, .y = 1, .asked = .block, .drawn = .block_hollow, .focused = false, .wait = 230 },
        .{ .x = 5, .y = 1, .asked = .bar, .drawn = .bar, .alpha = 128, .wait = 90 },
        .{ .x = 0, .y = 0, .asked = .underline, .drawn = null, .wait = 60 },
    };
    for (steps, 0..) |step, i| {
        try std.Io.sleep(io, .fromMilliseconds(step.wait), .awake);
        if (step.focused != r.focused) {
            r.focused = step.focused;
            r.custom_shader_focused_changed = true;
        }
        r.terminal_state.dirty = if (step.dirty) .full else .false;
        r.terminal_state.cursor.visible = step.drawn != null;
        r.terminal_state.cursor.visual_style = step.asked;
        r.updateCustomShaderUniformsFromState();
        if (step.drawn) |style| {
            const sprite: font.Sprite = switch (style) {
                .block => .cursor_rect,
                .block_hollow => .cursor_hollow_rect,
                .bar => .cursor_bar,
                .underline => .cursor_underline,
                .lock => unreachable,
            };
            const glyph = try face.renderGlyph(alloc, &atlas, @backingInt(sprite), .{ .grid_metrics = metrics });
            r.cells.setCursor(.{
                .atlas = .grayscale,
                .grid_pos = .{ step.x, step.y },
                .color = .{ 70, 80, 90, step.alpha },
                .glyph_size = .{ glyph.width, glyph.height },
                .bearings = .{ @intCast(glyph.offset_x), @intCast(glyph.offset_y) },
            }, style);
        } else r.cells.setCursor(null, null);
        try r.updateCustomShaderUniformsForFrame();
        var name: [32]u8 = undefined;
        try out.writeFile(io, .{
            .sub_path = try std.fmt.bufPrint(&name, "yen-out/uniforms-{d}", .{i}),
            .data = std.mem.asBytes(&r.custom_shader_uniforms),
        });
    }
}
