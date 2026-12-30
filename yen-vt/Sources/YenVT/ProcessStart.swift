import Darwin
import Foundation
import YenVTPTY

/// What the app sets once for its whole process, before its first pane (src/global.zig init).
public enum ProcessStart {
    public static func run() {
        keepFileLimit()
        raiseFileLimit()
        // A write to a pane that has just closed must fail and not end the app.
        signal(SIGPIPE, SIG_IGN)
        setLanguage()
    }

    /// Each pane's program gets the limit that the app has now (src/Command.zig).
    public static func keepFileLimit() { yen_vt_pty_keep_file_limit() }

    /// Each pane needs some open files, and an app from the Finder starts with 256 (src/os/file.zig fixMaxFiles).
    private static func raiseFileLimit() {
        var limit = rlimit(), most: Int32 = 0, size = MemoryLayout<Int32>.size
        guard getrlimit(RLIMIT_NOFILE, &limit) == 0,
              sysctlbyname("kern.maxfilesperproc", &most, &size, nil, 0) == 0 else { return }
        let wanted = min(limit.rlim_max, rlim_t(most))
        guard limit.rlim_cur < wanted else { return }
        limit.rlim_cur = wanted
        setrlimit(RLIMIT_NOFILE, &limit)
    }

    /// The Finder gives an app no language, and the shells take it from the app (src/os/locale.zig ensureLocale).
    /// `LANGUAGE` is only for an app with translations, so it is not set.
    private static func setLanguage() {
        if getenv("LANG").map({ $0.pointee == 0 }) ?? true, let language = Locale.current.language.languageCode,
           let region = Locale.current.region {
            setenv("LANG", "\(language.identifier)_\(region.identifier).UTF-8", 1)
        }
        if setlocale(LC_ALL, "") != nil { return }
        // The system has no such locale: try its own choice, and then English.
        if getenv("LANG").map({ $0.pointee != 0 }) ?? false {
            unsetenv("LANG")
            if let own = setlocale(LC_ALL, ""), strcmp(own, "C") != 0 { return }
        }
        if setlocale(LC_ALL, "en_US.UTF-8") != nil { setenv("LANG", "en_US.UTF-8", 1) }
    }
}
