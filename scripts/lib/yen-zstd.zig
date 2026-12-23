const std = @import("std");
const zstd = std.compress.zstd;

var input: [zstd.block_size_max]u8 = undefined;
var window: [zstd.default_window_len + zstd.block_size_max]u8 = undefined;

/// Writes the decompressed bytes of standard input to standard output. Bytes already
/// written count only when the process exits with 0.
pub fn main(init: std.process.Init) !void {
    var source = std.Io.File.stdin().readerStreaming(init.io, &input);
    var output = std.Io.File.stdout().writerStreaming(init.io, &.{});
    var decoder = zstd.Decompress.init(&source.interface, &window, .{});
    _ = try decoder.reader.streamRemaining(&output.interface);
}
