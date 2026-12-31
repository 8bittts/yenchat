#if YEN_VT_DEBUG
import AppKit
import Testing
import YENKit
@testable import YEN

/// The same shell and the same session in a pane of each engine. The embedded engine's pane is the reference.
/// `login` resets HOME to the account's, so each shell starts through a stand-in that sets private folders and
/// starts no shell while a file of the account is still in reach.
@MainActor
@Suite(.serialized)
struct DirectSessionTests {
    @MainActor
    private final class Home {
        /// A session's socket path has room for 103 bytes only.
        let root: String
        var sockets: String { root + "/s" }
        private var sessions: [String] = []

        init() throws {
            var template = Array("/private/tmp/yen-pane.XXXXXX".utf8CString)
            root = String(cString: try #require(mkdtemp(&template)))
            for folder in ["bin", "home", "s"] {
                try FileManager.default.createDirectory(atPath: "\(root)/\(folder)", withIntermediateDirectories: false,
                                                        attributes: [.posixPermissions: 0o700])
            }
            for shell in ["zsh", "bash", "fish", "elvish", "nu"] {
                // These shells may be missing here, so their stand-ins only report how they were started.
                let start = ["zsh", "bash"].contains(shell) ? #"exec -l /bin/\#(shell) "$@""# : "exec /bin/sleep 60"
                let script = """
                #!/bin/bash
                { printf '%s\\0' "$@"; printf '\\n\\0'; /usr/bin/env -0; printf 'FILE_LIMIT=%s\\0' "$(ulimit -n)"; } > "$PANE_DUMP.part"
                private='\(root)/home'
                # Shell setup names the account's own history file, and an interactive Bash writes it at exit.
                export HOME="$private" HISTFILE="$private/.history" XDG_CONFIG_HOME="$private/config"
                export XDG_DATA_HOME="$private/data" XDG_STATE_HOME="$private/state" YEN_CONFIG_PATH="$private/config.yen"
                # The bundled zsh loader reads the second name and then sets the first one.
                export YEN_ZSH_ZDOTDIR="$private"
                case "$ZDOTDIR" in */shell-integration/zsh) ;; *) export ZDOTDIR="$private" ;; esac
                for name in HOME HISTFILE YEN_ZSH_ZDOTDIR XDG_CONFIG_HOME XDG_DATA_HOME XDG_STATE_HOME YEN_CONFIG_PATH; do
                  case "${!name}" in "$private"|"$private"/*) ;; *) echo "$name is not private"; exec /bin/sleep 60 ;; esac
                done
                # Both engines add their tools before the loader runs. Give the loader a clean path.
                if [ "$CHECK_LOADER" = 1 ]; then export PATH=/usr/bin:/bin:/usr/sbin:/sbin; fi
                /bin/mv "$PANE_DUMP.part" "$PANE_DUMP"
                \(start)

                """
                try script.write(toFile: "\(root)/bin/\(shell)", atomically: false, encoding: .utf8)
                chmod("\(root)/bin/\(shell)", 0o755)
            }
            let rc = "PS1='ready> '\nPROMPT='ready> '\nexport FROM_RC=yes\n"
            for file in [".zshrc", ".bash_profile", ".profile"] {
                try rc.write(toFile: "\(root)/home/\(file)", atomically: false, encoding: .utf8)
            }
        }

        func newSession() -> String {
            sessions.append(UUID().uuidString)
            return sessions.last ?? ""
        }

        deinit {
            for name in sessions {
                let kill = Process()
                kill.executableURL = Bundle.main.resourceURL?.appendingPathComponent("bin/zmx")
                kill.arguments = ["kill", name]
                kill.environment = ["ZMX_DIR": root + "/s", "HOME": root + "/home"]
                kill.standardOutput = nil
                try? kill.run()
                kill.waitUntilExit()
            }
            try? FileManager.default.removeItem(atPath: root)
        }

        /// The recorded answers name no folder, person or build of the Mac that recorded them.
        func general(_ text: String) -> String {
            let account = getpwuid(getuid()).pointee
            return [(root, "ROOT"), (Bundle.main.bundlePath, "APP"), (NSHomeDirectory(), "TOOL"),
                    (String(cString: account.pw_dir), "ACCOUNT")]
                .reduce(text) { $0.replacingOccurrences(of: $1.0, with: $1.1) }
                .replacingOccurrences(of: "\\b\(NSRegularExpression.escapedPattern(for: String(cString: account.pw_name)))\\b", with: "PERSON", options: .regularExpression)
                .replacingOccurrences(of: "=0x\(String(getuid(), radix: 16, uppercase: true)):", with: "=UID:")
        }
    }

    /// A pane of either engine on a view that never reaches the screen.
    @MainActor
    private final class Pane {
        private let view: YEN.SurfaceView
        private(set) var surface: (any YEN.Surface)?
        var asksPassword: Bool { view.passwordInput }
        var text: String { surface?.contents(visibleOnly: false) ?? "" }
        var title: String { view.title }

        init(_ command: String, direct: Bool, environment: [String: String]) throws {
            let app = try #require((NSApp.delegate as? AppDelegate)?.yen)
            // Before the view, so that both of its panes run on the same engine, as in the app.
            YEN.DirectSurface.choose(direct)
            defer { YEN.DirectSurface.choose(nil) }
            var idle = YEN.SurfaceConfiguration()
            idle.command = "/bin/sleep 600"
            view = YEN.SurfaceView(app, baseConfig: idle)
            var config = YEN.SurfaceConfiguration()
            config.command = command
            config.environmentVariables = environment
            config.workingDirectory = "/private/tmp"
            // The view refuses a session for a pane with its own command, so open the pane under it.
            surface = YEN.PaneFactory(app: app).open(config, in: view)
            _ = try #require(surface).resize(width: 2400, height: 600)
            surface?.setFocused(true)
        }

        func close() { surface = nil }

        func shows(_ text: String) async -> Bool {
            await DirectSessionTests.until { self.text.contains(text) }
        }

        func enter(_ line: String) {
            surface?.sendText(line)
            _ = surface?.send(YEN.Input.RawKey(committed: "\r", action: .press))
        }
    }

    fileprivate static func until(_ condition: () -> Bool) async -> Bool {
        let end = ContinuousClock.now + .seconds(20)
        while !condition() {
            guard ContinuousClock.now < end else { return false }
            try? await Task.sleep(for: .milliseconds(20))
        }
        return true
    }

    /// What the shell got: its arguments and its environment.
    private func start(_ command: String, direct: Bool, in home: Home,
                       environment: [String: String] = [:]) async throws -> (Pane, [String], [String: String]) {
        let dump = "\(home.root)/dump-\(UUID().uuidString)"
        let pane = try Pane("\(home.root)/bin/\(command)", direct: direct,
                            environment: environment.merging(["PANE_DUMP": dump, "YEN_SURFACE_ID": "one"]) { $1 })
        try #require(await Self.until { FileManager.default.fileExists(atPath: dump) },
                     "\(command) did not start: \(pane.text)")
        let fields = try String(contentsOfFile: dump, encoding: .utf8).split(separator: "\0", omittingEmptySubsequences: false)
        let end = try #require(fields.firstIndex(of: "\n"))
        var variables: [String: String] = [:]
        for field in fields[(end + 1)...] {
            let pair = field.split(separator: "=", maxSplits: 1, omittingEmptySubsequences: false)
            if pair.count == 2 { variables[String(pair[0])] = String(pair[1]) }
        }
        variables["PANE_DUMP"] = nil
        return (pane, fields[..<end].map(String.init), variables)
    }

    @Test(arguments: [
        "zsh", "zsh -i", "bash --norc -i", "bash --rcfile /dev/null -i script -- --norc -c", "bash -c true",
        "bash --posix", "fish", "fish -i", "elvish", "nu", "nu --login -- -c", "nu -c true"
    ])
    func theShellGetsTheSameArgumentsAndEnvironment(_ command: String) async throws {
        let home = try Home()
        for extra in [[:], ["ZDOTDIR": home.root + "/home", "ENV": "/mine", "XDG_DATA_DIRS": "/one:/two"]] {
            var (engine, engineArguments, engineVariables) = try await start(command, direct: false, in: home, environment: extra)
            var (direct, directArguments, directVariables) = try await start(command, direct: true, in: home, environment: extra)
            #expect(directArguments == engineArguments)
            // The engine takes the folder from the app's own HOME, which `login` replaces with the account's.
            let history = engineVariables["YEN_BASH_UNEXPORT_HISTFILE"].map { _ in String(cString: getpwuid(getuid()).pointee.pw_dir) + "/.bash_history" }
            #expect(directVariables.removeValue(forKey: "HISTFILE") == history)
            #expect((engineVariables.removeValue(forKey: "HISTFILE") == nil) == (history == nil))
            for name in Set(engineVariables.keys).union(directVariables.keys).sorted() {
                #expect(directVariables[name] == engineVariables[name], "\(name)")
            }
            engine.close()
            direct.close()
        }
    }

    /// The words of a language setting, and the region of the account when it is not the one of this Mac.
    @Test(arguments: [
        (["LANG": ""], "en_US"), (["LANG": ""], "de_DE"), (["LANG": ""], "en_DE"), (["LANG": ""], "zh_Hans_CN"),
        (["LANG": "fr_FR.UTF-8"], "en_US"), (["LANG": "nonsense"], "de_DE"), (["LANG": "", "LC_ALL": "it_IT.UTF-8"], "en_DE"),
        (["LANG": "", "LC_ALL": "nonsense"], "en_US")
    ])
    func theAppStartsItsProcessAsTheEngineDoes(_ language: [String: String], _ region: String) throws {
        func start(_ by: String) throws -> String {
            let child = Process(), output = Pipe()
            child.executableURL = Bundle.main.executableURL
            child.arguments = ["--start-process", by, "-AppleLocale", region]
            child.environment = ProcessInfo.processInfo.environment.filter { !$0.key.hasPrefix("LC_") }.merging(language) { $1 }
            child.standardOutput = output
            try child.run()
            let data = try #require(try output.fileHandleForReading.readToEnd())
            child.waitUntilExit()
            #expect(child.terminationStatus == 0)
            return String(decoding: data, as: UTF8.self)
        }
        let engine = try start("engine")
        #expect(engine.contains("LANG=") && engine.contains("SIGPIPE=ignored"))
        #expect(try start("app") == engine)
    }

    @Test(arguments: ["zsh", "bash"]) func theFirstPromptIsTheSame(_ shell: String) async throws {
        let home = try Home()
        var screens: [String] = []
        for direct in [false, true] {
            let (pane, _, _) = try await start(shell, direct: direct, in: home)
            #expect(await pane.shows("ready>"))
            pane.enter(#"echo "rc=$FROM_RC hooks=${precmd_functions[*]} home=$HOME dir=$ZDOTDIR term=$TERM""#)
            #expect(await pane.shows("rc=yes"))
            // Text typed before the next prompt shows twice: the terminal echoes it and the shell draws it again.
            #expect(await Self.until { pane.text.components(separatedBy: "ready>").count == 3 })
            // The system's own zshrc names the history file again, so ask the running shell.
            pane.enter(#"echo "history=$HISTFILE""#)
            #expect(await pane.shows("history=\(home.root)/home/"))
            #expect(await Self.until { pane.text.components(separatedBy: "ready>").count == 4 })
            // `login` names the time and the terminal of the last login.
            screens.append(pane.text.split(separator: "\n").filter { !$0.hasPrefix("Last login") }.joined(separator: "\n")
                .trimmingCharacters(in: .whitespaces))
            pane.close()
        }
        #expect(screens[1] == screens[0])
    }

    /// A shell that runs inside another YEN gives the app that pane's features. The bundled loader then still runs, and sets
    /// neither the title nor the folder of the app's tools in `PATH`.
    @Test(arguments: ["zsh", "bash", "fish", "elvish", "nu"], [false, true])
    func theLoadersKeepDisabledFeaturesOff(_ shell: String, _ direct: Bool) async throws {
        let app = try #require((NSApp.delegate as? AppDelegate)?.yen)
        let file = URL(fileURLWithPath: try #require(ProcessInfo.processInfo.environment["YEN_CONFIG_PATH"]))
        setenv("YEN_SHELL_FEATURES", "path,title", 1)
        defer {
            unsetenv("YEN_SHELL_FEATURES")
            try? Data().write(to: file)
            app.reloadConfig()
        }
        let home = try Home()
        for on in [true, false] {
            try Data("shell-integration-features = \(on ? "path,title" : "false")\n".utf8).write(to: file)
            app.reloadConfig()
            let (pane, _, variables) = try await start(shell, direct: direct, in: home, environment: ["CHECK_LOADER": "1"])
            #expect(variables["YEN_SHELL_FEATURES"] == (on ? "path,title" : nil))
            // Only a stand-in for the other shells can run here.
            guard ["zsh", "bash"].contains(shell) else {
                pane.close()
                continue
            }
            #expect(await pane.shows("ready>"))
            // The system's Bash 3.2 does not read this file by itself.
            if shell == "bash" { pane.enter(#". "$ENV""#) }
            pane.enter(#"case ":$PATH:" in *":$YEN_BIN_DIR:"*) echo path=on ;; *) echo path=off ;; esac; echo "bin=${YEN_BIN_DIR:+set} loaded=$(typeset -f | grep -c _yen_) $((40 + 2))""#)
            #expect(await Self.until { pane.text.contains(" 42\n") })
            #expect(pane.text.contains("\npath=\(on ? "on" : "off")\n"), "\(pane.text)")
            #expect(pane.text.contains(/\nbin=set loaded=[1-9]/), "\(pane.text)")
            pane.enter("sleep 1; echo end=$((40 + 3))")
            var titles: Set<String> = []
            #expect(await Self.until {
                titles.insert(pane.title)
                return pane.text.contains("end=43")
            })
            #expect(titles.contains { $0.contains("sleep 1") } == on, "\(titles)")
            pane.close()
        }
    }

    @Test(arguments: [false, true]) func bothKindsOfPaneAttachOneSession(directFirst: Bool) async throws {
        let home = try Home()
        let request = ["YEN_PERSISTENT_SESSION": home.newSession(), "ZMX_DIR": home.sockets, "ZMX_SESSION": "outer"]
        let (first, _, variables) = try await start("zsh", direct: directFirst, in: home, environment: request)
        #expect(variables["YEN_PERSISTENT_SESSION"] == nil)
        #expect(await first.shows("ready>"))
        first.enter("mark=kept; echo first=$((40 + 2)) pid=$$")
        #expect(await first.shows("first=42 pid="))
        first.close()

        let second = try Pane("\(home.root)/bin/zsh", direct: !directFirst,
                              environment: request.merging(["PANE_DUMP": home.root + "/unused"]) { $1 })
        #expect(await second.shows("first=42 pid="))
        second.enter("echo second=$mark pid=$$")
        #expect(await second.shows("second=kept pid="))
        let ids = second.text.matches(of: /(?:first=42|second=kept) pid=(\d+)/).map(\.1)
        #expect(ids.count == 2 && Set(ids).count == 1)
        // The shell of the second pane never started, so the first one answered.
        #expect(!FileManager.default.fileExists(atPath: home.root + "/unused"))
        second.close()
    }

    @Test(arguments: [false, true]) func aPasswordPromptInASessionIsSeen(direct: Bool) async throws {
        let home = try Home(), name = home.newSession()
        let (pane, _, _) = try await start("zsh", direct: direct, in: home,
                                           environment: ["YEN_PERSISTENT_SESSION": name, "ZMX_DIR": home.sockets])
        #expect(await pane.shows("ready>"))
        #expect(!pane.asksPassword)
        pane.enter("stty -echo; read secret; stty echo; echo done")
        #expect(await Self.until { pane.asksPassword })
        pane.enter("x")
        #expect(await pane.shows("done"))
        #expect(await Self.until { !pane.asksPassword })
        // Without the record only the helper's raw terminal is left to ask.
        try FileManager.default.removeItem(atPath: "\(home.sockets)/\(name).tty")
        pane.enter("stty -echo; echo wait; read secret; stty echo")
        try await Task.sleep(for: .seconds(1))
        #expect(!pane.asksPassword)
        pane.close()
    }

    @Test(arguments: [
        "zsh", "zsh -i", "bash --norc -i", "bash --rcfile /dev/null -i script -- --norc -c", "bash -c true",
        "bash --posix", "fish", "fish -i", "elvish", "nu", "nu --login -- -c", "nu -c true"
    ])
    func recordShell(_ command: String) async throws {
        let home = try Home()
        let extras = [[:], ["ZDOTDIR": home.root + "/home", "ENV": "/mine", "XDG_DATA_DIRS": "/one:/two"]]
        for (index, extra) in extras.enumerated() {
            var (pane, arguments, variables) = try await start(command, direct: false, in: home, environment: extra)
            // The engine takes the folder from the app's own HOME, which `login` replaces with the account's.
            variables["HISTFILE"] = variables["YEN_BASH_UNEXPORT_HISTFILE"].map { _ in String(cString: getpwuid(getuid()).pointee.pw_dir) + "/.bash_history" }
            // The script's `printf` writes one empty text for a shell without an argument.
            let got = (arguments == [""] ? ["no argument"] : arguments) + ["--"] + variables.map { "\($0)=\($1)" }.sorted()
            try #require(!(pane.surface is YEN.DirectSurface))
            let settings = ["command = BIN/\(command)"] + extra.map { "env = \($0)=\($1)" }.sorted().map(home.general)
            try EngineRecord.check("\(command) \(index)", settings: settings, got.map(home.general))
            pane.close()
        }
    }

    /// The words of a language setting, and the region of the account when it is not the one of this Mac.
    @Test(arguments: [
        (["LANG": ""], "en_US"), (["LANG": ""], "de_DE"), (["LANG": ""], "en_DE"), (["LANG": ""], "zh_Hans_CN"),
        (["LANG": "fr_FR.UTF-8"], "en_US"), (["LANG": "nonsense"], "de_DE"), (["LANG": "", "LC_ALL": "it_IT.UTF-8"], "en_DE"),
        (["LANG": "", "LC_ALL": "nonsense"], "en_US")
    ])
    func recordProcess(_ language: [String: String], _ region: String) throws {
        let child = Process(), output = Pipe()
        child.executableURL = Bundle.main.executableURL
        child.arguments = ["--start-process", "engine", "-AppleLocale", region]
        child.environment = ProcessInfo.processInfo.environment.filter { !$0.key.hasPrefix("LC_") }.merging(language) { $1 }
        child.standardOutput = output
        try child.run()
        let data = try #require(try output.fileHandleForReading.readToEnd())
        child.waitUntilExit()
        #expect(child.terminationStatus == 0)
        var limit = rlimit(), kernel: Int32 = 0, size = MemoryLayout<Int32>.size
        let status = getrlimit(RLIMIT_NOFILE, &limit)
        let read = sysctlbyname("kern.maxfilesperproc", &kernel, &size, nil, 0)
        try #require(status == 0 && read == 0 && kernel > 0)
        let maximum = min(limit.rlim_max, rlim_t(kernel))
        let raw = String(decoding: data, as: UTF8.self)
        let answer = try #require(Self.processAnswer(raw, maximum: maximum), "Expected \(maximum) files in \(raw)")
        let words = language.sorted { $0.key < $1.key }.map { "\($0)=\($1)" }.joined(separator: " ")
        try EngineRecord.check("process \(words) \(region)", settings: ["env = \(words)", "AppleLocale = \(region)"], [answer])
    }

    // A launch starts with 256 open files allowed. The ceiling depends on the Mac and the parent process.
    private static func processAnswer(_ raw: String, maximum: rlim_t) -> String? {
        guard maximum > 256, let range = raw.range(of: " files=\(maximum) SIGPIPE=") else { return nil }
        return raw.replacingCharacters(in: range, with: " files=maximum SIGPIPE=")
    }

    @Test func theFileLimitMustReachTheMaximumOnThisMac() {
        func line(_ value: String) -> String { "LANG=en_US.UTF-8 locale=en_US.UTF-8 files=\(value) SIGPIPE=ignored\n" }
        for maximum: rlim_t in [10240, 245760] {
            #expect(Self.processAnswer(line(String(maximum)), maximum: maximum) == line("maximum"))
            for wrong in ["256", "maximum", String(maximum - 1), String(maximum + 1)] {
                #expect(Self.processAnswer(line(wrong), maximum: maximum) == nil)
            }
        }
        #expect(Self.processAnswer(line("256"), maximum: 256) == nil)
    }

    @Test(arguments: ["zsh", "bash"]) func recordPrompt(_ shell: String) async throws {
        let home = try Home()
        let (pane, _, _) = try await start(shell, direct: false, in: home)
        #expect(await pane.shows("ready>"))
        pane.enter(#"echo "rc=$FROM_RC hooks=${precmd_functions[*]} home=$HOME dir=$ZDOTDIR term=$TERM""#)
        #expect(await pane.shows("rc=yes"))
        // Text typed before the next prompt shows twice: the terminal echoes it and the shell draws it again.
        #expect(await Self.until { pane.text.components(separatedBy: "ready>").count == 3 })
        // The system's own zshrc names the history file again, so ask the running shell.
        pane.enter(#"echo "history=$HISTFILE""#)
        #expect(await pane.shows("history=\(home.root)/home/"))
        #expect(await Self.until { pane.text.components(separatedBy: "ready>").count == 4 })
        // `login` names the time and the terminal of the last login.
        let screen = pane.text.split(separator: "\n").filter { !$0.hasPrefix("Last login") }.joined(separator: "\n")
        try #require(!(pane.surface is YEN.DirectSurface))
        try EngineRecord.check("prompt \(shell)", settings: ["command = BIN/\(shell)"], [home.general(screen.trimmingCharacters(in: .whitespaces))])
        pane.close()
    }
}
#endif
