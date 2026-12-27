//! Draws a list of texts with the engine's own font code and prints each glyph's place and mask.
//! `136-text-reference.ts` copies this file and `cases.json` into `src/font` of a clone.
const std = @import("std");
const macos = @import("macos");
const font = @import("main.zig");
const terminal = @import("../terminal/main.zig");
const Config = @import("../config.zig").Config;
const cellpkg = @import("../renderer/cell.zig");
const getConstraint = @import("nerd_font_attributes.zig").getConstraint;

const print = std.debug.print;

const Group = struct {
    name: []const u8,
    file: [:0]const u8,
    points: f32,
    scale: u16,
    config: []const []const u8,
    texts: []const []const u8,
};

const Args = struct {
    data: []const []const u8,
    i: usize = 0,

    pub fn next(self: *Args) ?[]const u8 {
        if (self.i >= self.data.len) return null;
        defer self.i += 1;
        return self.data[self.i];
    }
};

extern fn CFURLCreateFromFileSystemRepresentation(?*anyopaque, [*]const u8, isize, bool) ?*anyopaque;
extern fn CTFontManagerRegisterFontsForURL(*anyopaque, u32, ?*?*anyopaque) bool;

/// Registration is for this process only, so discovery finds the fixture and the Mac does not change.
fn register(path: [:0]const u8) !void {
    const url = CFURLCreateFromFileSystemRepresentation(null, path.ptr, @intCast(path.len), false) orelse
        return error.InvalidFontPath;
    // Two groups can share one file. A second registration fails and changes nothing.
    _ = CTFontManagerRegisterFontsForURL(url, 1, null);
}

test "yen text reference" {
    const alloc = std.testing.allocator;
    const parsed = try std.json.parseFromSlice([]const Group, alloc, @embedFile("cases.json"), .{});
    defer parsed.deinit();
    print("\nBEGIN {}\n", .{parsed.value.len});
    for (parsed.value) |group| try draw(alloc, group);
    print("END\n", .{});
}

fn draw(alloc: std.mem.Allocator, group: Group) !void {
    try register(group.file);
    var cfg = try Config.default(alloc);
    defer cfg.deinit();
    var args: Args = .{ .data = group.config };
    try cfg.loadIter(alloc, &args);
    if (!cfg._diagnostics.empty()) return error.InvalidConfiguration;
    try cfg.finalize();

    var set = try font.SharedGridSet.init(alloc);
    defer set.deinit();
    var derived = try font.SharedGridSet.DerivedConfig.init(alloc, &cfg);
    defer derived.deinit();
    const dpi = 72 * group.scale;
    const key, const grid = try set.ref(&derived, .{ .points = group.points, .xdpi = dpi, .ydpi = dpi });
    defer set.deref(key);
    grid.resolver.styles.set(.bold, cfg.@"font-style-bold" != .false);
    grid.resolver.styles.set(.italic, cfg.@"font-style-italic" != .false);
    grid.resolver.styles.set(.bold_italic, cfg.@"font-style-bold-italic" != .false);
    var shaper = try font.Shaper.init(alloc, .{ .features = cfg.@"font-feature".list.items });
    defer shaper.deinit();

    const m = grid.metrics;
    print("GROUP {s} {} {}", .{ group.name, group.points, group.scale });
    inline for (.{
        m.cell_width,         m.cell_height,             m.cell_baseline,      m.underline_position,
        m.underline_thickness, m.strikethrough_position, m.strikethrough_thickness, m.overline_position,
        m.overline_thickness, m.box_thickness,           m.cursor_thickness,   m.cursor_height,
        m.face_width,         m.face_height,             m.face_y,             m.icon_height,
        m.icon_height_single,
    }) |value| print(" {}", .{value});
    print("\n", .{});

    for (group.texts) |text| {
        const cols = 24;
        var t = try terminal.Terminal.init(std.testing.io, alloc, .{ .cols = cols, .rows = 2 });
        defer t.deinit(alloc);
        t.modes.set(.grapheme_cluster, true);
        var stream = t.vtStream();
        defer stream.deinit();
        stream.nextSlice(text);
        var state: terminal.RenderState = .empty;
        defer state.deinit(alloc);
        try state.update(alloc, &t);
        const cells = state.row_data.get(0).cells.slice();
        const raws = cells.items(.raw);
        print("CASE {x}\n", .{text});

        var options: font.shape.RunOptions = .{
            .grid = grid,
            .cells = cells,
            .cursor_x = if (state.cursor.viewport) |v| (if (v.y == 0) v.x else null) else null,
        };
        options.applyBreakConfig(cfg.@"font-shaping-break");
        var runs = shaper.runIterator(options);
        while (try runs.next(alloc)) |run| {
            var buffer: [256]u8 = undefined;
            const name = if (run.font_index.special() != null) "sprite" else name: {
                const face = try grid.resolver.collection.getFace(run.font_index);
                break :name try face.name(&buffer);
            };
            for (try shaper.shape(run)) |cell| {
                const x = run.offset + cell.x;
                const cp = raws[x].codepoint();
                const render = try grid.renderGlyph(alloc, run.font_index, cell.glyph_index, .{
                    .grid_metrics = m,
                    .thicken = cfg.@"font-thicken",
                    .thicken_strength = cfg.@"font-thicken-strength",
                    .cell_width = raws[x].gridWidth(),
                    .constraint = getConstraint(cp) orelse
                        if (cellpkg.isSymbol(cp)) .{ .size = .fit } else .none,
                    .constraint_width = cellpkg.constraintWidth(raws, x, cols),
                });
                const g = render.glyph;
                if (g.width == 0 or g.height == 0) continue;
                const color = render.presentation == .emoji;
                const atlas = if (color) &grid.atlas_color else &grid.atlas_grayscale;
                const depth: usize = if (color) 4 else 1;
                print("G {} {} {} {} {} {} ", .{
                    x,
                    @as(u8, @intFromBool(color)),
                    g.offset_x + cell.x_offset,
                    @as(i32, @intCast(m.cell_height)) - g.offset_y - cell.y_offset,
                    g.width,
                    g.height,
                });
                for (0..g.height) |row| for (0..g.width) |col| print("{x:0>2}", .{
                    atlas.data[((g.atlas_y + row) * atlas.size + g.atlas_x + col) * depth + depth - 1],
                });
                print(" {s}\n", .{name});
            }
        }
    }
}
