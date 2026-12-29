import YenVTPTY

/// What the app sets once for its whole process, before its first pane (src/global.zig init).
public enum ProcessStart {
    public static func run() {
        keepFileLimit()
    }

    /// Each pane's program gets the limit that the app has now (src/Command.zig).
    public static func keepFileLimit() { yen_vt_pty_keep_file_limit() }
}
