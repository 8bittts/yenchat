#!/bin/bash
# Vendor zmx Binary (arm64, built against the signed libghostty-vt release)
#
# zmx keeps each terminal pane's process alive in its own daemon and replays the
# screen on reattach (_docs/00-foundation.md -> Decisions). It renders that
# replay with libghostty-vt, so this script compiles it against the source
# release that yen-vt/vt-inputs.json pins for the app too, instead of the
# upstream commit zmx pins. The release sources get no edit.
#
# Source edits of zmx, each fail-closed when its anchor is missing:
#   build.zig.zon  the engine dependency points at the unpacked release
#                  (yen-engine), and translate_c is the one the release ships,
#                  so the build needs no other package
#   build.zig      the version banner reads the engine id, not the upstream hash
#   build.zig      the executable is built without debug info (.strip = true)
#   build.zig      only the macOS release targets stay: the engine refuses to
#                  configure a Linux target when Zig may not fetch packages
#   src/main.zig   the version banner label says "engine"
#   src/daemonize.zig  the daemon records its session tty in <ZMX_DIR>/<name>.tty,
#                  so YEN can read the inner pty's termios (password detection);
#                  zmx ls skips that non-socket file
#   src/socket.zig  a new session listens before its socket gets its name, so no
#                  client finds a socket that refuses it and deletes it;
#                  src/util.zig leaves the hidden name out of zmx ls
#   src/terminal.zig  the attach snapshot unwraps soft-wrapped rows, so the pane
#                  re-wraps them itself and can reflow them when it grows; the
#                  redraw for a client that fell behind (src/loop.zig) leaves
#                  out the scrollback, so it never gets old lines twice, and
#                  first puts every mode back to its default and draws the
#                  primary screen under an alternate one
#   src/loop.zig   output queues are bounded at 256 KiB: the attach client holds
#                  its socket and the daemon holds the pty while the leader is
#                  behind and still reading, so a slow reader makes the program
#                  wait as on a plain terminal; a leader that takes no byte for
#                  1 s stops holding when another client reads, and for 30 s
#                  also when it is alone, and up to 4 MiB of what it misses
#                  waits for it; a client that falls behind, or a leader past
#                  that, is redrawn from the visible screen; a session that
#                  ends still delivers its queued output and redraws. The
#                  queues of `zmx run` and `zmx tail` clients stay unbounded: they are not terminals,
#                  so a redraw cannot replace what they skip, and YEN calls
#                  zmx only with attach, kill and ls
#
# Reproducible output, so the baseline output pin can hold across rebuilds:
# - Debug info carries a timestamped object map, and the linker derives the
#   Mach-O UUID from it, so the binary is built stripped.
# - Zig's cache hash embeds the absolute build path, and a C++ dependency
#   compiles a cache path into a string, so every build runs from one fixed
#   path ($ZMX_BUILD_ROOT), guarded by a lock directory.
#
# The engine id (the release version plus a digest of its pin and of this
# recipe) is passed as VENDOR_BUILD_INPUT_ID, so a new release or a new source
# edit rebuilds zmx and re-records its pin.
#
# The release files come from VT_RELEASE, a folder that must hold them all, or
# from YEN_VENDOR_CACHE (~/.cache/yen-vendor), which is filled on first use.
# The zmx archive is kept there too, so a later build needs no network.
#
# Stores at yen-terminal/customizations/vendor/zmx/
#
# Usage: ./scripts/48-vendor-zmx.sh
#        ./scripts/48-vendor-zmx.sh --force
#        ./scripts/48-vendor-zmx.sh --print-input-id   (what 14-vendor.sh compares)
#        VENDOR_LATEST_TAG=vX.Y.Z ./scripts/48-vendor-zmx.sh
#        VT_RELEASE=<folder> ./scripts/48-vendor-zmx.sh

set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
REPO_ROOT="$(cd "$SCRIPT_DIR/.." && pwd)"
source "$SCRIPT_DIR/lib/vendor-binary.sh"

if [ "${1:-}" = "--help" ] || [ "${1:-}" = "-h" ]; then
    echo "Usage: ./scripts/48-vendor-zmx.sh [--force | --print-input-id]"
    exit 0
fi
PRINT_INPUT_ID=false
[ "${1:-}" = "--print-input-id" ] && PRINT_INPUT_ID=true
FORCE=false
[ "$PRINT_INPUT_ID" = true ] || FORCE=$(parse_force_flag "$@")

require_tool "shasum"
require_tool "python3"

VT_PIN="$REPO_ROOT/yen-vt/vt-inputs.json"

# Engine identity, from tracked files only, so every checkout computes the same
# id: the pinned release (its version, signed list and archives), the script
# that verifies it, and this recipe.
engine_input_id() {
    python3 - "$VT_PIN" "$SCRIPT_DIR/lib/vt-release.py" "$0" <<'PY'
import hashlib, json, re, sys
pin = json.load(open(sys.argv[1]))
version = pin["version"]
if not re.fullmatch(r"\d+\.\d+\.\d+", version):
    sys.exit(f"ERROR: not a release version: {version}")
parts = [pin["publicKey"], pin["signed"]["SHA256SUMS"]["sha256"]]
parts += [pin["source"][f"libghostty-vt-{version}{kind}.tar.gz"] for kind in ("", "-deps")]
parts += [hashlib.sha256(open(path, "rb").read()).hexdigest() for path in sys.argv[2:]]
print(f"vt-{version}-{hashlib.sha256(chr(10).join(parts).encode()).hexdigest()[:16]}")
PY
}

ENGINE_ID="$(engine_input_id)"
if [ "$PRINT_INPUT_ID" = true ]; then
    echo "$ENGINE_ID"
    exit 0
fi
echo "  Engine input: $ENGINE_ID"

require_tool "zig"
require_tool "curl"
require_tool "tar"
require_tool "lipo"
require_tool "file"
require_tool "minisign"
require_tool "strip"

VENDOR_CACHE="${YEN_VENDOR_CACHE:-$HOME/.cache/yen-vendor}"

# Replace exactly the expected anchor in a file; any other count fails closed.
patch_anchor() {
    local file="$1" old="$2" new="$3" min_count="$4"
    python3 - "$file" "$old" "$new" "$min_count" <<'PY' || exit 1
import sys
path, old, new, min_count = sys.argv[1], sys.argv[2], sys.argv[3], int(sys.argv[4])
text = open(path).read()
count = text.count(old)
if count < min_count:
    sys.exit(f"ERROR: zmx patch anchor not found {count}x (need {min_count}) in {path}: {old!r}")
open(path, "w").write(text.replace(old, new))
PY
}

patch_zmx_source() {
    local source_dir="$1"
    python3 - "$source_dir/build.zig.zon" "$source_dir/yen-engine/pkg/translate-c/build.zig.zon" <<'PY' >&2 || exit 1
import re, sys
path, release = sys.argv[1:]
text = open(path).read()
TRANSLATE_C = r"\.translate_c\s*=\s*\.\{[^{}]*\},"
shipped = re.findall(TRANSLATE_C, open(release).read())
if len(shipped) != 1:
    sys.exit(f"ERROR: expected one translate_c dependency in {release}, found {len(shipped)}")
for pattern, new in (
    (r"\.ghostty\s*=\s*\.\{[^{}]*\},", '.ghostty = .{ .path = "yen-engine" },'),
    (TRANSLATE_C, shipped[0]),
):
    text, count = re.subn(pattern, lambda _: new, text)
    if count != 1:
        sys.exit(f"ERROR: expected one match of {pattern} in {path}, found {count}")
open(path, "w").write(text)
PY
    patch_anchor "$source_dir/build.zig" \
        "build_zig_zon.dependencies.ghostty.hash" "\"$ENGINE_ID\"" 1 >&2
    patch_anchor "$source_dir/build.zig" 'linux_targets ++ macos_targets' 'macos_targets' 1 >&2
    patch_anchor "$source_dir/build.zig" \
        '.root_source_file = b.path("src/main.zig"),' \
        '.root_source_file = b.path("src/main.zig"),
        .strip = true,' 1 >&2
    patch_anchor "$source_dir/src/main.zig" 'ghostty_vt\t' 'engine\t\t' 1 >&2
    patch_anchor "$source_dir/src/terminal.zig" \
        '    scroll_fmt.extra = .none; // no modes, cursor, keyboard — just content' \
        '    scroll_fmt.extra = .none; // no modes, cursor, keyboard — just content
            // YEN: send soft-wrapped rows unwrapped; the pane re-wraps them and
            // can then reflow them when it grows.
            scroll_fmt.opts.unwrap = true;' 1 >&2
    patch_anchor "$source_dir/src/terminal.zig" \
        '    vis_fmt.format(&builder.writer) catch |err| {' \
        '    // YEN: unwrap soft-wrapped rows here too (see the scrollback phase).
    vis_fmt.opts.unwrap = true;
    vis_fmt.format(&builder.writer) catch |err| {' 1 >&2
    # Every client deletes the socket of a session that refuses it, and a socket
    # refuses between its bind and its listen. So a session gets its name only
    # once it listens, and never takes the name of one that was faster.
    patch_anchor "$source_dir/src/socket.zig" \
        'pub fn createSocket(sesh: []const u8) !lib_posix.socket_t {' \
        'extern "c" fn renamex_np(from: [*:0]const u8, to: [*:0]const u8, flags: c_uint) c_int;
const rename_excl: c_uint = 4;

pub fn createSocket(sesh: []const u8) !lib_posix.socket_t {' 1 >&2
    patch_anchor "$source_dir/src/socket.zig" \
        '    var unix_addr = try lib_posix.initUnix(sesh);
    try lib_posix.bind(fd, &unix_addr.any, unix_addr.getOsSockLen());
    try lib_posix.listen(fd, 128);
    return fd;' \
        '    // YEN: listen under a hidden name first, then take the real one.
    var name_buf: [max_socket_path_len + 1]u8 = undefined;
    var start_buf: [max_socket_path_len + 1]u8 = undefined;
    const name = try std.fmt.bufPrintSentinel(&name_buf, "{s}", .{sesh}, 0);
    const folder = sesh[0 .. std.mem.lastIndexOfScalar(u8, sesh, 0x2f).? + 1];
    const start = try std.fmt.bufPrintSentinel(&start_buf, "{s}.{d}", .{ folder, std.c.getpid() }, 0);
    _ = std.c.unlink(start);
    errdefer _ = std.c.unlink(start);

    var unix_addr = try lib_posix.initUnix(start);
    try lib_posix.bind(fd, &unix_addr.any, unix_addr.getOsSockLen());
    try lib_posix.listen(fd, 128);
    if (renamex_np(start, name, rename_excl) != 0) return error.AddressInUse;
    return fd;' 1 >&2
    patch_anchor "$source_dir/src/util.zig" \
        '        const exists = socket.sessionExists(io, dir, entry.name) catch continue;' \
        '        if (entry.name[0] == 0x2e) continue; // YEN: a session that is starting (src/socket.zig)
        const exists = socket.sessionExists(io, dir, entry.name) catch continue;' 1 >&2
    patch_anchor "$source_dir/src/daemonize.zig" \
        'const pid = cross.forkpty(&master_fd, null, null, &ws);' \
        'var yen_tty_name: [1024]u8 = std.mem.zeroes([1024]u8);
    const pid = cross.forkpty(&master_fd, &yen_tty_name, null, &ws);' 1 >&2
    patch_anchor "$source_dir/src/daemonize.zig" \
        '    std.log.info("pty spawned session={s} pid={d}", .{ sesh_name, pid });' \
        '    std.log.info("pty spawned session={s} pid={d}", .{ sesh_name, pid });

    // YEN: record the session tty beside the socket so the app can read the
    // inner pty termios for password detection; zmx ls skips non-socket files.
    yen_tty: {
        const dir = std.c.getenv("ZMX_DIR") orelse break :yen_tty;
        var path_buf: [1024]u8 = undefined;
        const path = std.fmt.bufPrintSentinel(&path_buf, "{s}/{s}.tty", .{ std.mem.span(dir), sesh_name }, 0) catch break :yen_tty;
        const fd = std.c.open(path.ptr, .{ .ACCMODE = .WRONLY, .CREAT = true, .TRUNC = true }, @as(c_uint, 0o600));
        if (fd < 0) break :yen_tty;
        defer _ = std.c.close(fd);
        const tty = std.mem.sliceTo(&yen_tty_name, 0);
        _ = std.c.write(fd, tty.ptr, tty.len);
    }' 1 >&2
    # The record goes before the socket closes: from then on a new session can
    # take the name and write its own record.
    patch_anchor "$source_dir/src/loop.zig" \
        '            // for a connect.
            lib_posix.close(server_sock_fd);' \
        '            // for a connect.
            var yen_record: [256]u8 = undefined; // YEN: the terminal record (src/daemonize.zig)
            if (std.fmt.bufPrint(&yen_record, "{s}.tty", .{sesh_name})) |record| {
                dir.deleteFile(new_io, record) catch {};
            } else |_| {}
            lib_posix.close(server_sock_fd);' 1 >&2
    # Bounded output queues (see the header). A slow reader makes the program
    # wait; a client that falls behind skips output and later gets the visible
    # screen and modes, after a CAN that ends any sequence cut in half.
    patch_anchor "$source_dir/src/terminal.zig" \
        'pub fn serializeTerminalState(alloc: std.mem.Allocator, term: *ghostty_vt.Terminal) ?[]const u8 {' \
        '/// YEN: set while the daemon serializes a redraw for a client that skipped
/// output. The scrollback phase is left out, so that client gets the screen
/// and modes once instead of its old lines again.
pub var yen_visible_only = false;

pub fn serializeTerminalState(alloc: std.mem.Allocator, term: *ghostty_vt.Terminal) ?[]const u8 {' 1 >&2
    patch_anchor "$source_dir/src/terminal.zig" \
        '    // If state contains color override, restore it.
    writeColorOverrides(&builder.writer, term);' \
        '    // YEN: a client that skipped output can still hold modes, colors and a
    // screen the session has since left, and the snapshot emits only what is
    // set. So its redraw first ends any sequence the skip cut in half (CAN),
    // puts each mode and the other state back to its default, draws the
    // primary screen under an alternate one, and clears the visible screen.
    // Scrollback stays (no full reset).
    const yen_redraw = struct {
        const alt_modes = [_]ghostty_vt.modes.Mode{ .alt_screen_legacy, .alt_screen, .alt_screen_save_cursor_clear_enter };

        fn reset(w: *std.Io.Writer, t: *ghostty_vt.Terminal, alt_off: *[3]bool) !void {
            try w.writeAll("\x18\x1b[0m");
            inline for (@typeInfo(ghostty_vt.modes.Mode).@"enum".field_names, @typeInfo(ghostty_vt.modes.Mode).@"enum".field_values) |field, field_value| {
                const mode: ghostty_vt.modes.Mode = @fromBackingInt(field_value);
                // DECCOLM can resize or clear the window; the snapshot sets it when on.
                if (mode != .@"132_column") {
                    const tag: ghostty_vt.modes.ModeTag = @bitCast(@backingInt(mode));
                    const on = @field(t.modes.default, field);
                    try w.print("\x1b[{s}{d}{s}", .{ if (tag.ansi) "" else "?", tag.value, if (on) "h" else "l" });
                }
            }
            // Scroll region, kitty keyboard flags, modifyOtherKeys, hyperlink,
            // palette and dynamic colors, character sets, style.
            try w.writeAll("\x1b[r\x1b[=0;1u\x1b[>4m\x1b]8;;\x1b\\\x1b]104\x1b\\\x1b]110\x1b\\\x1b]111\x1b\\\x1b]112\x1b\\\x1b(B\x0f\x1b[0m\x1b[H\x1b[2J");
            if (t.screens.active_key == .primary) return;
            const prim = t.screens.get(.primary) orelse return;
            const pg = &prim.pages;
            const top_left = pg.pin(.{ .active = .{ .x = 0, .y = 0 } }) orelse return;
            const bottom_right = pg.pin(.{ .active = .{ .x = @intCast(pg.cols - 1), .y = @intCast(pg.rows - 1) } }) orelse return;
            var pfmt = ghostty_vt.formatter.ScreenFormatter.init(prim, .vt);
            pfmt.opts.unwrap = true;
            pfmt.content = .{ .selection = ghostty_vt.Selection.init(top_left, bottom_right, false) };
            try pfmt.format(w);
            // The primary cursor and style, which the alternate screen saves on entry.
            pfmt.content = .none;
            pfmt.extra = .all;
            try pfmt.format(w);
            // Enter the alternate screen here, so the cursor saved is the
            // primary one, and hide that mode from the snapshot: a second 1049
            // would save the cursor again.
            inline for (alt_modes, 0..) |m, i| {
                if (t.modes.get(m)) {
                    const tag: ghostty_vt.modes.ModeTag = @bitCast(@backingInt(m));
                    try w.print("\x1b[?{d}h", .{tag.value});
                    t.modes.set(m, false);
                    alt_off[i] = true;
                }
            }
            try w.writeAll("\x1b[H\x1b[2J");
        }

        fn restoreAlt(t: *ghostty_vt.Terminal, alt_off: [3]bool) void {
            inline for (alt_modes, 0..) |m, i| {
                if (alt_off[i]) t.modes.set(m, true);
            }
        }
    };
    var yen_alt_off = [3]bool{ false, false, false };
    defer yen_redraw.restoreAlt(term, yen_alt_off);
    if (yen_visible_only) yen_redraw.reset(&builder.writer, term, &yen_alt_off) catch return null;

    // If state contains color override, restore it.
    writeColorOverrides(&builder.writer, term);' 1 >&2
    patch_anchor "$source_dir/src/terminal.zig" \
        '    if (has_scrollback) {' \
        '    if (has_scrollback and !yen_visible_only) {' 1 >&2
    patch_anchor "$source_dir/src/loop.zig" \
        'const ghostty_vt = terminal.ghostty_vt;' \
        'const ghostty_vt = terminal.ghostty_vt;

// YEN: an output queue stops taking more output above this many bytes, so a
// slow reader makes the program wait, as a plain terminal does. The attach
// client holds its socket; the daemon holds the pty while the leader is behind
// and still reading (Daemon.yenLeaderHolds).
const yen_output_high_water: usize = 256 * 1024;
// YEN: a leader that has taken no byte for this long stops holding the pty
// when another attached client is under the mark.
const yen_leader_grace_ms: i64 = 1000;
// YEN: and for this long, also when it is the only attached client, so a
// remote client that went away (a closed lid) cannot stop a job for hours. A
// slow or napping reader still takes bytes and never gets here.
const yen_leader_stall_ms: i64 = 30_000;
// YEN: a leader that no longer holds the pty still keeps this much of the
// output it missed, so a pane that a busy Mac stalls for some seconds loses no
// line. Past this it is redrawn from the visible screen. A client that led
// when it fell behind keeps this limit until its queue is empty, also when
// another client types. All such former leaders share this much once more:
// past it, the one that has taken nothing for the longest time gives up its
// output (Daemon.yenMakeRoom), so clients that typed in turn cannot fill the
// memory.
const yen_leader_backlog: usize = 4 * 1024 * 1024;
' 1 >&2
    patch_anchor "$source_dir/src/loop.zig" \
        '    const detach_key_disabled = util.isDetachKeyDisabled();
' \
        '    const detach_key_disabled = util.isDetachKeyDisabled();
    // YEN: the daemon hung up while the socket was held; its last output is
    // still unread behind the hang-up.
    var yen_sock_hup = false;
    // YEN: this client asked to detach, so it leaves without flushing stdout.
    var yen_detaching = false;
    // YEN: write what stdout still owes before the client returns, so the last
    // output of a session that ended arrives. Gives up after 5 s without progress.
    const yen_stdout = struct {
        fn flush(alloc: std.mem.Allocator, queue: *std.ArrayList(u8)) void {
            var idle_ms: i32 = 0;
            while (queue.items.len > 0 and idle_ms < 5000) {
                var pfd = [_]lib_posix.pollfd{.{ .fd = lib_posix.STDOUT_FILENO, .events = lib_posix.POLL.OUT, .revents = 0 }};
                const ready = lib_posix.poll(&pfd, 100) catch return;
                if (ready == 0) {
                    idle_ms += 100;
                    continue;
                }
                const wrote = lib_posix.write(lib_posix.STDOUT_FILENO, queue.items) catch |err| {
                    if (err == error.WouldBlock) continue;
                    return;
                };
                if (wrote == 0) {
                    idle_ms += 100;
                    continue;
                }
                queue.replaceRange(alloc, 0, wrote, &[_]u8{}) catch return;
                idle_ms = 0;
            }
        }
    };
' 1 >&2
    patch_anchor "$source_dir/src/loop.zig" \
        '                        try ipc.appendMessage(gpa, &sock_write_buf, .Detach, "");' \
        '                        try ipc.appendMessage(gpa, &sock_write_buf, .Detach, "");
                        yen_detaching = true;' 1 >&2
    patch_anchor "$source_dir/src/loop.zig" \
        '        var sock_events: i16 = lib_posix.POLL.IN;
        if (sock_write_buf.items.len > 0) {
            sock_events |= lib_posix.POLL.OUT;
        }
        try poll_fds.append(gpa, .{
            .fd = client_sock_fd,' \
        '        // YEN: hold the socket while stdout is behind (yen_output_high_water).
        const yen_holding = stdout_buf.items.len >= yen_output_high_water;
        var sock_events: i16 = if (yen_holding) 0 else lib_posix.POLL.IN;
        if (sock_write_buf.items.len > 0) {
            sock_events |= lib_posix.POLL.OUT;
        }
        try poll_fds.append(gpa, .{
            .fd = if (yen_holding and yen_sock_hup) -1 else client_sock_fd,' 1 >&2
    patch_anchor "$source_dir/src/loop.zig" \
        '                std.log.info("server closed connection", .{});' \
        '                std.log.info("server closed connection", .{});
                if (!yen_detaching) yen_stdout.flush(gpa, &stdout_buf);' 1 >&2
    patch_anchor "$source_dir/src/loop.zig" \
        '        if (poll_fds.items[1].revents & (lib_posix.POLL.HUP | lib_posix.POLL.ERR | lib_posix.POLL.NVAL) != 0) {
            std.log.info("poll hup|err|nval", .{});
            return ClientResult{ .kind = .detach, .session_name = null };' \
        '        if (poll_fds.items[1].revents & (lib_posix.POLL.HUP | lib_posix.POLL.ERR | lib_posix.POLL.NVAL) != 0) {
            // YEN: a hang-up can still have output behind it: read on until
            // the socket returns end of file (also once a held socket resumes),
            // unless this client asked to detach.
            const yen_rev = poll_fds.items[1].revents;
            if (!yen_detaching and yen_rev & (lib_posix.POLL.ERR | lib_posix.POLL.NVAL) == 0 and
                (yen_holding or yen_rev & lib_posix.POLL.IN != 0))
            {
                if (yen_holding) yen_sock_hup = true;
                continue;
            }
            std.log.info("poll hup|err|nval", .{});
            if (!yen_detaching) yen_stdout.flush(gpa, &stdout_buf);
            return ClientResult{ .kind = .detach, .session_name = null };' 1 >&2
    patch_anchor "$source_dir/src/loop.zig" \
        '    daemon_loop: while (daemon.running) {' \
        '    // YEN: after the shell exits, keep flushing the client queues (yenDraining).
    daemon_loop: while (daemon.running or daemon.yenDraining(io)) {' 1 >&2
    patch_anchor "$source_dir/src/loop.zig" \
        '        poll_fds.clearRetainingCapacity();

        try poll_fds.append(gpa, .{
            .fd = server_sock_fd,' \
        '        // YEN: a client counts as reading while it is under the mark or
        // was last written to (yen_ok_ms). A client that skipped output gets
        // the screen once its queue is empty, and an empty queue that grew
        // past the mark gives its memory back.
        const yen_now = std.Io.Timestamp.now(io, .awake).toMilliseconds();
        for (daemon.clients.items) |c| {
            if (c.write_buf.items.len < yen_output_high_water) c.yen_ok_ms = yen_now;
            c.yen_led = daemon.leader_client_fd == c.socket_fd or (c.yen_led and c.write_buf.items.len > 0);
            if (c.write_buf.items.len == 0 and c.write_buf.capacity > 2 * yen_output_high_water) Daemon.yenGiveBack(gpa, &c.write_buf);
            if (c.yen_redraw and c.write_buf.items.len == 0) {
                c.yen_redraw = false;
                terminal.yen_visible_only = true;
                const state = util.serializeTerminalState(gpa, &term);
                terminal.yen_visible_only = false;
                if (state) |s| {
                    defer gpa.free(s);
                    ipc.appendMessage(gpa, &c.write_buf, .Output, s) catch {};
                }
                c.has_pending_output = true;
            }
        }

        poll_fds.clearRetainingCapacity();

        try poll_fds.append(gpa, .{
            .fd = server_sock_fd,' 1 >&2
    patch_anchor "$source_dir/src/loop.zig" \
        '        var pty_events: i16 = lib_posix.POLL.IN;
        if (daemon.pty_write_buf.items.len > 0) {
            pty_events |= lib_posix.POLL.OUT;
        }
        try poll_fds.append(gpa, .{
            .fd = pty_fd,' \
        '        // YEN: stop reading the program output while the leader holds the
        // pty (yenLeaderHolds), so the program waits as it would on a plain
        // terminal. With no leader the pty is read as before. After the shell
        // exits the pty is no longer polled.
        var pty_events: i16 = if (daemon.yenLeaderHolds(yen_now)) 0 else lib_posix.POLL.IN;
        if (daemon.pty_write_buf.items.len > 0) {
            pty_events |= lib_posix.POLL.OUT;
        }
        try poll_fds.append(gpa, .{
            .fd = if (daemon.running) pty_fd else -1,' 1 >&2
    patch_anchor "$source_dir/src/loop.zig" \
        '        _ = try lib_posix.poll(poll_fds.items, if (daemon.pending_write != null) 1000 else -1);' \
        '        // YEN: while the leader holds the pty, wake to notice when it stops reading.
        _ = try lib_posix.poll(poll_fds.items, if (daemon.pending_write != null or !daemon.running) 1000 else if (daemon.yenLeaderHolds(yen_now)) 250 else -1);' 1 >&2
    patch_anchor "$source_dir/src/loop.zig" \
        '                    for (daemon.clients.items) |client| {
                        if (!client.wants_output) continue;
                        ipc.appendMessage(gpa, &client.write_buf, .Output, buf[0..n]) catch |err| {' \
        '                    for (daemon.clients.items) |client| {
                        if (!client.wants_output) continue;
                        // YEN: an attached client that falls yen_output_high_water
                        // behind skips output and is redrawn from the session
                        // screen once its queue is empty. One that led skips
                        // later (yenLimit).
                        if (client.is_terminal and (client.yen_redraw or client.write_buf.items.len >= daemon.yenLimit(client))) {
                            client.yen_redraw = true;
                            continue;
                        }
                        ipc.appendMessage(gpa, &client.write_buf, .Output, buf[0..n]) catch |err| {' 1 >&2
    patch_anchor "$source_dir/src/loop.zig" \
        '                        client.has_pending_output = true;
                    }
                }
            }
        }
' \
        '                        client.has_pending_output = true;
                    }
                    daemon.yenMakeRoom(gpa);
                }
            }
        }
' 1 >&2
    patch_anchor "$source_dir/src/loop.zig" \
        '            client.write_buf.clearRetainingCapacity();
            client.has_pending_output = false;' \
        '            client.write_buf.clearRetainingCapacity();
            client.yen_front = 0;
            client.has_pending_output = false;' 1 >&2
    patch_anchor "$source_dir/src/loop.zig" \
        '                    client.write_buf.replaceRange(gpa, 0, n, &[_]u8{}) catch unreachable;' \
        '                    client.yenWrote(n);
                    client.write_buf.replaceRange(gpa, 0, n, &[_]u8{}) catch unreachable;
                    client.yen_ok_ms = yen_now;
                    daemon.yen_drain_idle_since_ms = 0;' 1 >&2
    patch_anchor "$source_dir/src/loop.zig" \
        '    wants_output: bool = false, // subscribed to .Output/.TaskComplete (sent .Init, .Run, or .Tail)' \
        '    wants_output: bool = false, // subscribed to .Output/.TaskComplete (sent .Init, .Run, or .Tail)
    yen_redraw: bool = false, // YEN: skipped output; send the screen when its queue empties
    yen_led: bool = false, // YEN: leads, or led and has not caught up
    yen_ok_ms: i64 = 0, // YEN: when it was last under the mark or written to
    yen_front: usize = 0, // YEN: bytes at the front of write_buf that end a message partly written' 1 >&2
    patch_anchor "$source_dir/src/loop.zig" \
        '    pub fn deinit(self: *Client, gpa: std.mem.Allocator) void {' \
        '    /// YEN: the size of the message that starts at `at`.
    fn yenMessage(self: *const Client, at: usize) usize {
        const header = std.mem.bytesToValue(ipc.Header, self.write_buf.items[at..][0..@sizeOf(ipc.Header)]);
        return @sizeOf(ipc.Header) + header.len;
    }

    /// YEN: call before the `n` bytes leave write_buf.
    fn yenWrote(self: *Client, n: usize) void {
        var at = self.yen_front;
        while (at < n) at += self.yenMessage(at);
        self.yen_front = at - n;
    }

    /// YEN: drop the waiting output and redraw the client once it has read the
    /// rest: the end of a message partly written, and every other answer.
    fn yenDropOutput(self: *Client, gpa: std.mem.Allocator) !void {
        const all = self.write_buf.items;
        var kept: std.ArrayList(u8) = .empty;
        errdefer kept.deinit(gpa);
        try kept.appendSlice(gpa, all[0..self.yen_front]);
        var at = self.yen_front;
        while (at < all.len) {
            const size = self.yenMessage(at);
            if (all[at] != @intFromEnum(ipc.Tag.Output)) try kept.appendSlice(gpa, all[at..][0..size]);
            at += size;
        }
        Daemon.yenGiveBack(gpa, &self.write_buf);
        self.write_buf = kept;
        self.yen_redraw = true;
    }

    pub fn deinit(self: *Client, gpa: std.mem.Allocator) void {' 1 >&2
    patch_anchor "$source_dir/src/loop.zig" \
        '    quiet: bool = false,

    /// Create a Daemon.' \
        '    quiet: bool = false,
    // YEN: when the client queues last made progress after the shell exited.
    yen_drain_idle_since_ms: i64 = 0,

    /// Create a Daemon.' 1 >&2
    patch_anchor "$source_dir/src/loop.zig" \
        '    const PTY_WRITE_BUF_MAX = 256 * 1024;' \
        '    fn yenLeader(self: *const Daemon) ?*Client {
        const fd = self.leader_client_fd orelse return null;
        for (self.clients.items) |c| {
            if (c.socket_fd == fd) return c;
        }
        return null;
    }

    /// YEN: how far a client may fall behind before it skips output.
    fn yenLimit(self: *const Daemon, client: *const Client) usize {
        return if (client.yen_led or self.leader_client_fd == client.socket_fd) yen_leader_backlog else yen_output_high_water;
    }

    /// YEN: while several former leaders wait with more than yen_leader_backlog
    /// together, the one that has taken nothing for the longest time gives way.
    fn yenMakeRoom(self: *Daemon, gpa: std.mem.Allocator) void {
        while (true) {
            var waiting: usize = 0;
            var count: usize = 0;
            var oldest: ?*Client = null;
            for (self.clients.items) |c| {
                if (!c.yen_led or c.socket_fd == self.leader_client_fd or c.write_buf.items.len < yen_output_high_water) continue;
                waiting += c.write_buf.items.len;
                count += 1;
                if (oldest == null or c.yen_ok_ms < oldest.?.yen_ok_ms) oldest = c;
            }
            if (count < 2 or waiting <= yen_leader_backlog) return;
            oldest.?.yen_led = false;
            oldest.?.yenDropOutput(gpa) catch {};
        }
    }

    /// YEN: the leader wants output and is yen_output_high_water behind.
    fn yenLeaderBehind(self: *const Daemon) bool {
        const l = self.yenLeader() orelse return false;
        return l.wants_output and l.write_buf.items.len >= yen_output_high_water;
    }

    /// YEN: a leader that is behind holds the pty while it still reads. Once
    /// it has taken no byte for yen_leader_grace_ms and another terminal
    /// client is under the mark, or for yen_leader_stall_ms in any case, it
    /// stops holding, and the output it misses waits up to yen_leader_backlog.
    fn yenLeaderHolds(self: *const Daemon, now: i64) bool {
        if (!self.yenLeaderBehind()) return false;
        const l = self.yenLeader().?;
        const idle = now - l.yen_ok_ms;
        if (idle < yen_leader_grace_ms) return true;
        if (idle >= yen_leader_stall_ms) return false;
        for (self.clients.items) |c| {
            if (c != l and c.is_terminal and c.write_buf.items.len < yen_output_high_water) return false;
        }
        return true;
    }

    /// YEN: malloc on macOS keeps a freed block of this size resident for reuse, so
    /// tell the kernel first that the pages hold nothing.
    fn yenGiveBack(gpa: std.mem.Allocator, queue: *std.ArrayList(u8)) void {
        const kept = queue.allocatedSlice();
        const page = std.heap.page_size_min;
        const start = std.mem.alignForward(usize, @intFromPtr(kept.ptr), page);
        const end = std.mem.alignBackward(usize, @intFromPtr(kept.ptr) + kept.len, page);
        if (end > start) std.posix.madvise(@ptrFromInt(start), end - start, std.posix.MADV.FREE_REUSABLE) catch {};
        queue.clearAndFree(gpa);
    }

    /// YEN: true while a client queue still holds output, or a client still
    /// waits for its redraw, after the shell exited, until 5 s pass without a
    /// byte written.
    fn yenDraining(self: *Daemon, io: std.Io) bool {
        var pending = false;
        for (self.clients.items) |c| {
            if (c.write_buf.items.len > 0 or c.yen_redraw) pending = true;
        }
        if (!pending) return false;
        const now = std.Io.Timestamp.now(io, .awake).toMilliseconds();
        if (self.yen_drain_idle_since_ms == 0) self.yen_drain_idle_since_ms = now;
        return now - self.yen_drain_idle_since_ms < 5000;
    }

    const PTY_WRITE_BUF_MAX = 256 * 1024;' 1 >&2
}


ZMX_BUILD_ROOT="/private/tmp/yen-vendor-zmx-build"
ZMX_BUILD_LOCK="$ZMX_BUILD_ROOT.lock"

# Print how many of the binary's strings match the pattern ($3 = i ignores
# case). grep counts to the end of the input: a quiet grep exits at its first
# match, strings dies on the closed pipe, and pipefail then reads the match as
# a failed pipeline, which is no match to the caller. strings reads a named
# Mach-O by its sections only and skips the symbol table, where an unstripped
# binary keeps its object paths and symbol names, so it reads the whole file
# from standard input.
zmx_strings_count() {
    local all
    all=$(strings -a - < "$1") || return 1
    printf '%s\n' "$all" | grep -c"${3:-}"E -- "$2" || true
}

# True when the binary's strings hold no temporary, home or build-root folder path.
zmx_build_path_free() {
    local count
    count=$(zmx_strings_count "$1" "/var/folders/|/Users/|$ZMX_BUILD_ROOT") || return 1
    [ "$count" = "0" ]
}

# True when the binary's strings hold the upstream engine name only as the
# release's own name, which is its default reply to a version query.
zmx_build_name_free() {
    local all own
    all=$(zmx_strings_count "$1" "ghostty" i) || return 1
    own=$(zmx_strings_count "$1" "^libghostty$") || return 1
    [ "$all" = "$own" ]
}

# True when the engine inside is the release: YEN's prepared engine names itself
# "libyen" in that same reply.
zmx_build_is_release() {
    local release prepared
    release=$(zmx_strings_count "$1" "^libghostty$") || return 1
    prepared=$(zmx_strings_count "$1" "^libyen$") || return 1
    [ "$release" -gt 0 ] && [ "$prepared" = "0" ]
}

build_arch_binary() {
    local source_dir="$1" zig_target="$2" prefix="$3"
    echo "  Building $zig_target..." >&2
    # A caller's local cache would put its folder's path into the binary (hwy
    # compiles its cache path into a string), so the build uses the build root's.
    # The global cache is a new one too: Zig 0.17 crashes under --system when it
    # holds a package that the engine names and does not use, as an app build
    # leaves there (PACKAGING-LIBGHOSTTY.md of the release).
    (cd "$source_dir" && unset ZIG_LOCAL_CACHE_DIR && ZIG_GLOBAL_CACHE_DIR="$source_dir/.zig-global-cache" zig build -Doptimize=ReleaseSafe -Dtarget="$zig_target" --prefix "$prefix" --system "$source_dir/yen-packages") >&2 || return 1
    [ -x "$prefix/bin/zmx" ] || { echo "ERROR: zmx not produced for $zig_target" >&2; return 1; }
    echo "$prefix/bin/zmx"
}

# The libraries that the engine's terminal module links must be the ones that
# ToolLibraries.txt gives a license for.
check_engine_libraries() {
    python3 - "$1/src/build" "$REPO_ROOT/yen-terminal/customizations/tool-libraries.json" <<'PY'
import json, re, sys
folder, notices = sys.argv[1:]
linked = set()
for file, name in (("GhosttyZig.zig", "initVt"), ("SharedDeps.zig", "addSimd")):
    body = re.search(rf"\bfn {name}\(.*?^}}$", open(f"{folder}/{file}").read(), re.S | re.M)
    if not body:
        sys.exit(f"ERROR: {file} has no {name}")
    found = re.findall(r'lazyDependency\("(\w+)"|addImport\("(\w+)", deps\.', body[0])
    linked.update(a or b for a, b in found)
listed = set(json.load(open(notices))["zmx"]["engine"])
if not linked or linked != listed:
    sys.exit(f"ERROR: the engine links {sorted(linked)}, and tool-libraries.json lists {sorted(listed)}")
PY
}

# Build callback (see the BUILD_FN contract in lib/vendor-binary.sh): the arm64
# binary path on STDOUT; all progress on STDERR.
build_zmx() {
    local source_dir="$1" temp_dir="$2" arm64
    if ! mkdir "$ZMX_BUILD_LOCK" 2>/dev/null; then
        echo "ERROR: another zmx build holds $ZMX_BUILD_LOCK; remove it only if no build is running" >&2
        return 1
    fi
    # This function runs in a command-substitution subshell, so the trap is local.
    trap 'rm -rf "$ZMX_BUILD_ROOT" "$ZMX_BUILD_LOCK"' EXIT
    rm -rf "$ZMX_BUILD_ROOT"
    cp -Rp "$source_dir" "$ZMX_BUILD_ROOT" || return 1
    echo "  Verifying the signed engine release..." >&2
    if [ -n "${VT_RELEASE:-}" ]; then
        python3 -I "$SCRIPT_DIR/lib/vt-release.py" "$VT_PIN" "$VT_RELEASE" "$temp_dir/release" >&2 || return 1
    else
        python3 -I "$SCRIPT_DIR/lib/vt-release.py" "$VT_PIN" "$VENDOR_CACHE/${ENGINE_ID%-*}" "$temp_dir/release" --fetch >&2 || return 1
    fi
    mv "$temp_dir/release/engine" "$ZMX_BUILD_ROOT/yen-engine" || return 1
    mv "$temp_dir/release/packages" "$ZMX_BUILD_ROOT/yen-packages" || return 1
    check_engine_libraries "$ZMX_BUILD_ROOT/yen-engine" >&2 || return 1
    patch_zmx_source "$ZMX_BUILD_ROOT" || return 1
    build_arch_binary "$ZMX_BUILD_ROOT" "aarch64-macos" "$ZMX_BUILD_ROOT/out-arm64" >/dev/null || return 1
    mkdir -p "$temp_dir/out" || return 1
    cp "$ZMX_BUILD_ROOT/out-arm64/bin/zmx" "$temp_dir/out/zmx-arm64" || return 1
    arm64="$temp_dir/out/zmx-arm64"
    # The names of the engine's C++ functions, which .strip leaves in place.
    strip "$arm64" >&2 || return 1
    zmx_build_is_release "$arm64" || { echo "ERROR: zmx build does not hold the released engine" >&2; return 1; }
    zmx_build_name_free "$arm64" || { echo "ERROR: zmx build still carries the upstream engine name" >&2; return 1; }
    zmx_build_path_free "$arm64" || { echo "ERROR: zmx build carries a temporary, home or build-root folder path" >&2; return 1; }
    echo "$arm64"
}

VENDOR_BUILD_INPUT_ID="$ENGINE_ID" VENDOR_SOURCE_CACHE="$VENDOR_CACHE" \
    vendor_source_build "zmx" "neurosnap/zmx" "zmx" ".zmx-baseline" "zmx" build_zmx "$FORCE" "zig build against the signed libghostty-vt release"
