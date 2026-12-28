// The second step of engine-keys.sh: sends the keys through the encoder of Ghostty itself. The key event is made as
// src/apprt/embedded.zig (KeyEvent.core) makes it, and the options are those of a new terminal (terminal/modes.zig).
const std = @import("std");
const encoder = @import("input/key_encode.zig");
const keycodes = @import("input/keycodes.zig");
const key = @import("input/key.zig");
const Flags = @import("terminal/kitty/key.zig").Flags;

pub fn main(init: std.process.Init) !void {
    const io = init.io;
    const alloc = init.arena.allocator();
    const cases = try std.Io.Dir.cwd().readFileAlloc(io, "cases.tsv", alloc, .unlimited);
    var out: std.Io.Writer.Allocating = .init(alloc);
    var lines = std.mem.splitScalar(u8, std.mem.trimEnd(u8, cases, "\n"), '\n');
    while (lines.next()) |line| {
        var fields: [9][]const u8 = undefined;
        var it = std.mem.splitScalar(u8, line, '\t');
        for (&fields) |*field| field.* = it.next().?;
        const native = try std.fmt.parseInt(u32, fields[2], 10);
        const utf8 = try alloc.alloc(u8, if (fields[7][0] == '-') 0 else fields[7].len / 2);
        if (utf8.len > 0) _ = try std.fmt.hexToBytes(utf8, fields[7]);
        const event: key.KeyEvent = .{
            .action = if (std.mem.eql(u8, fields[1], "press")) .press else .release,
            .key = for (keycodes.entries) |entry| {
                if (entry.native == native) break entry.key;
            } else .unidentified,
            .mods = @bitCast(try std.fmt.parseInt(u16, fields[3], 10)),
            .consumed_mods = @bitCast(try std.fmt.parseInt(u16, fields[4], 10)),
            .composing = std.mem.eql(u8, fields[6], "composing"),
            .utf8 = utf8,
            .unshifted_codepoint = try std.fmt.parseInt(u21, fields[8], 10),
        };
        try out.writer.writeAll(line);
        const Mode = struct { other: bool = false, kitty: u5 = 0 };
        for ([_]Mode{ .{}, .{ .other = true }, .{ .kitty = 1 }, .{ .kitty = 31 } }) |mode| {
            var bytes: std.Io.Writer.Allocating = .init(alloc);
            try encoder.encode(&bytes.writer, event, .{
                .alt_esc_prefix = true,
                .ignore_keypad_with_numlock = true,
                .modify_other_keys_state_2 = mode.other,
                .kitty_flags = @as(Flags, @bitCast(mode.kitty)),
                .macos_option_as_alt = if (std.mem.eql(u8, fields[5], "alt")) .true else .false,
            });
            const text = bytes.written();
            try out.writer.writeByte('\t');
            if (text.len == 0) try out.writer.writeByte('-') else try out.writer.print("{x}", .{text});
        }
        try out.writer.writeByte('\n');
    }
    try std.Io.Dir.cwd().writeFile(io, .{ .sub_path = "matrix.tsv", .data = out.written() });
}
