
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

// What a shader reads of the cursor while the screen shows only older rows. `CustomShaderPassTests` replays the steps.
test "yen shader offscreen cursor" {
    const alloc = std.testing.allocator;
    const io = global.io();
    var t = try terminal.Terminal.init(io, alloc, .{ .cols = 8, .rows = 2 });
    defer t.deinit(alloc);
    var stream = t.vtStream();
    defer stream.deinit();

    var r: Renderer(@import("Metal.zig")) = undefined;
    r.has_custom_shaders = true;
    r.config.cursor_text = null;
    r.config.selection_foreground = null;
    r.config.selection_background = null;
    r.custom_shader_uniforms = START_VALUES;
    r.terminal_state = .empty;
    defer r.terminal_state.deinit(alloc);

    const Step = struct { write: []const u8 = "", scroll: enum { none, top, down, bottom } = .none };
    const steps = [_]Step{
        .{ .write = "a\r\nb\r\nc\r\nd\x1b[6 q" },
        .{ .scroll = .top },
        .{ .write = "\x1b[?25l" },
        .{ .write = "\x1b[4 q" },
        .{ .scroll = .down },
        .{ .write = "\x1b[?25h\x1b[2 q" },
        .{},
        .{ .write = "e" },
        .{ .scroll = .bottom },
        .{ .write = "\x1b[?25l\x1b[4 q" },
        .{ .write = "f" },
    };
    var out: std.Io.Writer.Allocating = .init(alloc);
    defer out.deinit();
    for (steps, 0..) |step, i| {
        stream.nextSlice(step.write);
        switch (step.scroll) {
            .none => {},
            .top => t.scrollViewport(.top),
            .down => t.scrollViewport(.{ .delta = 1 }),
            .bottom => t.scrollViewport(.bottom),
        }
        try r.terminal_state.update(alloc, &t);
        const changed = r.terminal_state.dirty != .false;
        const before = r.custom_shader_uniforms;
        r.terminal_state.dirty = .full;
        r.updateCustomShaderUniformsFromState();
        const current = r.custom_shader_uniforms;
        r.custom_shader_uniforms = before;
        r.terminal_state.dirty = if (changed) .full else .false;
        r.updateCustomShaderUniformsFromState();
        r.terminal_state.dirty = .false;
        const u = &r.custom_shader_uniforms;
        try out.writer.print("{s}\n  {f}", .{ if (i == 0) "[" else ",", std.json.fmt(.{
            .write = step.write,
            .scroll = @tagName(step.scroll),
            .changed = changed,
            .onScreen = r.terminal_state.cursor.viewport != null,
            .visible = u.cursor_visible,
            .style = u.current_cursor_style,
            .previousStyle = u.previous_cursor_style,
            .currentVisible = current.cursor_visible,
            .currentStyle = current.current_cursor_style,
        }, .{}) });
    }
    try out.writer.writeAll("\n]\n");
    try std.Io.Dir.cwd().writeFile(io, .{ .sub_path = "yen-out/shader-offscreen.json", .data = out.written() });
}
