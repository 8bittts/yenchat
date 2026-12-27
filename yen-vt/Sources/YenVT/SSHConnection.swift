import Foundation

/// 1 run of the system's `ssh` with YEN's terminal on the other side.
struct SSHConnection {
    var program = "ssh"
    var arguments: [String] = []
    var forwardsEnvironment = true, installsTerminfo = true, usesCache = true, isVerbose = false
    private let system: CLISystem

    init(_ system: CLISystem) { self.system = system }

    func run() -> Int32 {
        let session = installsTerminfo ? prepare() : (terminal: "xterm-256color", newHost: nil)
        var process = CLIProcess(system)
        // ssh sends its own TERM. `SetEnv` here would replace each `SetEnv` of the user's configuration.
        if forwardsEnvironment || installsTerminfo { process.environment["TERM"] = session.terminal }
        let sent = forwardsEnvironment ? ["COLORTERM", "TERM_PROGRAM", "TERM_PROGRAM_VERSION"] : []
        let command = [program] + sent.flatMap { ["-o", "SendEnv=\($0)"] } + arguments
        report("exec: " + command.joined(separator: " "))
        let status: Int32
        do { status = try process.run(command, as: .session).status } catch {
            system.errorOutput("Error: failed to run \(program): \(error.name)\n")
            return 1
        }
        report("exit: \(status)")
        if status == 0, let host = session.newHost { remember(host) }
        return status
    }

    /// Installs the terminfo entry on a new host. `newHost` enters the cache after a good session.
    private func prepare() -> (terminal: String, newHost: String?) {
        let fallback = (terminal: "xterm-256color", newHost: String?.none)
        let command = Command(arguments)
        guard command.hasSession else {
            report("no remote session; skipping terminfo install")
            return fallback
        }
        guard let answer = try? CLIProcess(system).run([program, "-G"] + arguments, as: .answer), answer.status == 0,
              let settings = Settings(String(decoding: answer.output, as: UTF8.self))
        else {
            warn("could not resolve ssh destination; skipping terminfo install")
            return fallback
        }
        let host = settings.destination
        if isKnown(host) { return ("xterm-yen", nil) }
        guard settings.opensTerminal(hasCommand: command.hasCommand, isTerminal: system.isTerminal(system.input)) else {
            report("no remote terminal; skipping terminfo install")
            return fallback
        }
        // The entry goes through stdin.
        guard !settings.hasNoInput else {
            report("stdin is null; skipping terminfo install")
            return fallback
        }
        system.errorOutput("Setting up xterm-yen terminfo on \(host)...\n")
        guard install(command, settings) else {
            warn("failed to install terminfo: InstallFailed")
            return fallback
        }
        return ("xterm-yen", usesCache ? host : nil)
    }

    private func isKnown(_ host: String) -> Bool {
        guard usesCache else {
            report("dest: \(host) (cache disabled)")
            return false
        }
        let cache = SSHCache(system)
        var version: String?
        if SSHCache.isValid(host) {
            do { version = try cache.entries()[host]?.version } catch {
                warn("unable to read the cache '\(cache.path)': \(error.name)")
            }
        }
        let isKnown = version == CLITerminfo.version
        report("dest: \(host) (\(isKnown ? "cached, skipping install" : "not cached"))")
        return isKnown
    }

    private func remember(_ host: String) {
        let cache = SSHCache(system)
        guard SSHCache.isValid(host) else { return report("cache: skipped \(host): InvalidCacheKey") }
        do {
            try cache.add(host, now: Int64(Date().timeIntervalSince1970))
            report("cache: wrote \(host)")
        } catch {
            warn("unable to add '\(host)' to the cache '\(cache.path)': \(error.name)")
        }
    }

    private func install(_ command: Command, _ settings: Settings) -> Bool {
        // A socket path has about 100 bytes, so the name is short.
        let folder = String((system.environment["TMPDIR"] ?? system.environment["TMP"] ?? "/tmp").reversed().drop { $0 == "/" }.reversed())
        var generator = SystemRandomNumberGenerator()
        let random = Data((0..<16).map { _ in UInt8.random(in: 0...255, using: &generator) }).base64EncodedString()
        let name = random.replacing("+", with: "-").replacing("/", with: "_").prefix { $0 != "=" }
        let options = ["ControlMaster=yes", "ControlPersist=no", "ControlPath=\(folder)/yen-ssh-\(name)", "ClearAllForwardings=yes"]
            + (settings.hasRemoteCommand ? ["RemoteCommand=none"] : [])
        // The login shell of the other side may not read POSIX syntax. Only `--verbose` shows the installer's errors.
        let script = isVerbose
            ? "sh -c 'tic -x -o ~/.terminfo - && infocmp -x xterm-yen >/dev/null'"
            : "sh -c 'tic -x -o ~/.terminfo - 2>/dev/null && infocmp -x xterm-yen >/dev/null 2>&1'"
        // -T comes after the user's options: a remote terminal never passes on the end of the input.
        let line = [program] + options.flatMap { ["-o", $0] } + command.options + ["-T"] + command.destination + [script]
        report("exec: " + line.joined(separator: " "))
        let entry = Array(CLITerminfo.source.utf8)
        return (try? CLIProcess(system).run(line, as: .reader(entry, showsOutput: false)))?.status == 0
    }

    private func report(_ text: String) {
        if isVerbose { system.errorOutput("+ssh: \(text)\n") }
    }

    private func warn(_ text: String) { system.errorOutput("Warning: \(text)\n") }
}

extension SSHConnection {
    /// The parts of an `ssh` command line that lead to the host.
    private struct Command {
        /// The options, with the host among them unless `--` comes before it.
        private(set) var options: [String]
        /// `--` and the host after it.
        private(set) var destination: [String] = []
        private(set) var hasCommand = false
        private(set) var hasSession = true

        init(_ arguments: [String]) {
            options = arguments
            var hasHost = false, skipsValue = false
            for (index, argument) in arguments.enumerated() {
                if skipsValue {
                    skipsValue = false
                } else if argument == "--" {
                    end(arguments, at: index, hasHost: hasHost)
                    return
                } else if argument.utf8.count > 1 && argument.hasPrefix("-") {
                    skipsValue = read(argument)
                } else if hasHost {
                    options = Array(arguments[..<index])
                    hasCommand = Self.isCommand(arguments[index...])
                    return
                } else {
                    hasHost = true
                }
            }
        }

        private mutating func end(_ arguments: [String], at index: Int, hasHost: Bool) {
            let rest = arguments[(index + 1)...]
            options = Array(arguments[..<index])
            if !hasHost { destination = ["--"] + rest.prefix(1) }
            hasCommand = Self.isCommand(rest.dropFirst(hasHost ? 0 : 1))
        }

        /// Returns whether the next argument is the value of an option in this one.
        private mutating func read(_ cluster: String) -> Bool {
            let letters = Array(cluster.dropFirst())
            for (index, letter) in letters.enumerated() {
                if "GOQV".contains(letter) { hasSession = false }
                if "BbcDEeFIiJLlmOoPpQRSWw".contains(letter) { return index == letters.count - 1 }
            }
            return false
        }

        private static func isCommand(_ rest: ArraySlice<String>) -> Bool { rest.count > 1 || rest.first?.isEmpty == false }
    }

    /// What `ssh -G` says about the connection.
    private struct Settings {
        let destination: String
        private let values: [Substring: Substring]

        init?(_ text: String) {
            let pairs = text.split(separator: "\n").compactMap { line -> (Substring, Substring)? in
                guard let space = line.firstIndex(of: " ") else { return nil }
                return (line[..<space], line[line.index(after: space)...])
            }
            values = Dictionary(pairs) { $1 }
            guard let user = values["user"], let host = values["hostname"], !user.isEmpty, !host.isEmpty else { return nil }
            let port = values["port"] ?? ""
            if port.isEmpty || port == "22" {
                destination = "\(user)@\(host)"
            } else {
                destination = host.contains(":") ? "\(user)@[\(host)]:\(port)" : "\(user)@\(host):\(port)"
            }
        }

        var hasNoInput: Bool { values["stdinnull"] == "yes" }
        var hasRemoteCommand: Bool { values["remotecommand"] != nil }

        func opensTerminal(hasCommand: Bool, isTerminal: Bool) -> Bool {
            guard values["sessiontype"] ?? "default" == "default", values["forkafterauthentication"] != "yes" else { return false }
            switch values["requesttty"] ?? "auto" {
            case "force": return true
            case "true": return isTerminal
            case "auto": return isTerminal && !hasCommand && !hasRemoteCommand
            default: return false
            }
        }
    }
}
