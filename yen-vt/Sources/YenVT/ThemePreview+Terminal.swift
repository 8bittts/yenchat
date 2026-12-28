import Foundation

extension CLISystem {
    /// Shows the preview until a key, a signal or a failed write ends it, and then gives the terminal back.
    func show(_ preview: ThemePreview) -> Int32 {
        guard let device = controllingTerminal() else { return run(preview) }
        defer { close(device) }
        var system = self
        system.input = device
        return system.run(preview)
    }

    /// Opens the terminal itself when the input is /dev/tty, which macOS refuses in a kqueue.
    private func controllingTerminal() -> Int32? {
        var given = stat(), alias = stat(), process = proc_bsdinfo()
        let size = Int32(MemoryLayout<proc_bsdinfo>.size)
        guard fstat(input, &given) == 0, stat("/dev/tty", &alias) == 0, given.st_rdev == alias.st_rdev,
              given.st_mode & S_IFMT == S_IFCHR, proc_pidinfo(getpid(), PROC_PIDTBSDINFO, 0, &process, size) == size,
              let name = devname(dev_t(bitPattern: process.e_tdev), S_IFCHR) else { return nil }
        let device = open("/dev/" + String(cString: name), O_RDWR | O_NOCTTY | O_CLOEXEC)
        return device >= 0 ? device : nil
    }

    private func run(_ preview: ThemePreview) -> Int32 {
        var preview = preview
        func refuse() -> Int32 {
            errorOutput("The preview cannot read keys from this input: \(String(cString: strerror(errno)))\n")
            return 1
        }
        var settings = termios()
        guard tcgetattr(input, &settings) == 0 else { return refuse() }
        let queue = kqueue()
        guard queue >= 0 else { return refuse() }
        defer { close(queue) }

        let ends = [SIGHUP, SIGINT, SIGQUIT, SIGTERM]
        var watched = (ends + [SIGWINCH]).map { Self.event(UInt($0), EVFILT_SIGNAL) } + [Self.event(UInt(input), EVFILT_READ)]
        guard kevent(queue, &watched, Int32(watched.count), nil, 0, nil) == 0 else { return refuse() }
        // The queue still gets a signal that the process ignores.
        let actions = ends.map { signal($0, SIG_IGN) }
        defer { for (number, action) in zip(ends, actions) { signal(number, action) } }

        var raw = settings
        cfmakeraw(&raw)
        guard tcsetattr(input, TCSANOW, &raw) == 0 else { return 1 }
        defer {
            // The other screen has its own keyboard state, so the exact keys end before it closes.
            output("\u{1b}[?1003;1006;2031l\u{1b}[<u\u{1b}[0m\u{1b}[?1049l\u{1b}[?25h")
            // Reports that are still on their way would reach the shell.
            tcsetattr(input, TCSAFLUSH, &settings)
        }
        output("\u{1b}[?1049h\u{1b}]2;YEN Theme Preview\u{1b}\\\u{1b}[>1u\u{1b}[?1003;1006;2031h\u{1b}[?996n")

        var keys = CLIKeys()
        guard draw(&preview) else { return 1 }
        while true {
            let events: [CLIEvent]
            switch next(queue, &keys) {
            case .signal(SIGWINCH): events = []
            case .signal(let number): return 128 + number
            case .closed: return 1
            case .events(let read):
                if read.isEmpty { continue }
                events = read
            }
            for event in events {
                switch preview.update(event) {
                case .quit: return 0
                case .copy(let text): output("\u{1b}]52;c;\(Data(text.utf8).base64EncodedString())\u{1b}\\")
                case .write(let name): preview.failure = write(theme: name)
                case nil: break
                }
            }
            guard draw(&preview) else { return 1 }
        }
    }

    private func draw(_ preview: inout ThemePreview) -> Bool {
        var size = winsize()
        let isKnown = ioctl(output, TIOCGWINSZ, &size) == 0 && size.ws_col > 0 && size.ws_row > 0
        let screen = preview.screen(columns: isKnown ? Int(size.ws_col) : 80, rows: isKnown ? Int(size.ws_row) : 24)
        return Self.write(screen.bytes, to: output)
    }

    private enum Input { case events([CLIEvent]), signal(Int32), closed }

    private func next(_ queue: Int32, _ keys: inout CLIKeys) -> Input {
        var event = kevent()
        // The rest of a key arrives in this time. A person who presses ESC does not notice it.
        var wait = timespec(tv_sec: 0, tv_nsec: 100_000_000)
        let count = keys.isWaiting ? kevent(queue, nil, 0, &event, 1, &wait) : kevent(queue, nil, 0, &event, 1, nil)
        if count == 0 { return .events(keys.events([], isLast: true)) }
        guard count > 0 else { return errno == EINTR ? .events([]) : .closed }
        if event.filter == EVFILT_SIGNAL { return .signal(Int32(event.ident)) }
        var bytes = [UInt8](repeating: 0, count: 4096)
        let size = read(input, &bytes, bytes.count)
        return size > 0 ? .events(keys.events(Array(bytes.prefix(size)))) : .closed
    }

    private static func event(_ number: UInt, _ filter: Int32) -> kevent {
        kevent(ident: number, filter: Int16(filter), flags: UInt16(EV_ADD), fflags: 0, data: 0, udata: nil)
    }

    /// Returns why the file could not be written.
    private func write(theme name: String) -> String? {
        guard !name.unicodeScalars.contains(where: { $0.properties.generalCategory == .control }) else {
            return "A configuration cannot hold the name of this theme."
        }
        let paths = CLIConfiguration.Paths(self)
        let folder = URL(filePath: paths.preferred).deletingLastPathComponent().appending(path: "auto")
        do { try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true) } catch {
            return error.localizedDescription
        }
        func reason() -> String { String(cString: strerror(errno)) }
        let own = paths.all.compactMap { path in
            var info = stat()
            return stat(path, &info) == 0 ? info : nil
        }
        // A rename would replace a link and a read-only file.
        let file = open(folder.appending(path: "theme.yen").path, O_WRONLY | O_CREAT | O_CLOEXEC, 0o644)
        guard file >= 0 else { return reason() }
        defer { close(file) }
        var info = stat()
        guard fstat(file, &info) == 0 else { return reason() }
        guard !own.contains(where: { $0.st_dev == info.st_dev && $0.st_ino == info.st_ino }) else {
            return "auto/theme.yen is a link to your configuration, which a theme must not replace."
        }
        guard ftruncate(file, 0) == 0, Self.write(Array("theme = \(name)\n".utf8), to: file) else { return reason() }
        return nil
    }
}
