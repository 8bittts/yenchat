import Foundation

extension CLIAction {
    private static let usage = """
    Usage: yen +ssh [flags] [--] <ssh args...>

    Flags:
      --forward-env[=bool]  Send YEN env vars to the remote. Default: true.
      --terminfo[=bool]     Install YEN terminfo on first connect. Default: true.
      --cache[=bool]        Use the terminfo install cache. Default: true.
      --ssh=<path>          Path to the ssh binary. Default: first `ssh` on PATH.
      --verbose             Print +ssh status lines to stderr.
      --help                Show full help.

    ssh flags and the destination go after +ssh's own flags (or after `--`).

    """

    static func ssh(_ arguments: CLIArguments, _ system: CLISystem) throws(CLIArguments.Failure) -> Int32 {
        var connection = SSHConnection(system)
        var unknown: [String] = []
        for (index, argument) in arguments.values.enumerated() {
            if argument == "--" || !argument.hasPrefix("--") {
                connection.arguments = Array(arguments.values[(argument == "--" ? index + 1 : index)...])
                break
            }
            do {
                try CLIArguments([argument]).parse([
                    "forward-env": .flag(true) { connection.forwardsEnvironment = $0 },
                    "terminfo": .flag(true) { connection.installsTerminfo = $0 },
                    "cache": .flag(true) { connection.usesCache = $0 },
                    "ssh": .text { connection.program = $0 ?? "ssh" },
                    "verbose": .flag { connection.isVerbose = $0 }
                ])
            } catch .help {
                throw .help
            } catch {
                let key = argument.dropFirst(2).prefix { $0 != "=" }
                unknown.append(key.isEmpty ? "Error: unknown field\n" : "Error: unknown flag `--\(key)`.\n")
            }
        }
        if unknown.isEmpty && connection.arguments.isEmpty { unknown = ["Error: no ssh arguments provided.\n"] }
        guard unknown.isEmpty else {
            system.errorOutput(unknown.joined() + "\n" + usage)
            return 2
        }
        return connection.run()
    }

    static func sshCache(_ arguments: CLIArguments, _ system: CLISystem) throws(CLIArguments.Failure) -> Int32 {
        func refuse(_ text: String, status: Int32 = 2) -> Int32 {
            system.errorOutput("Error: \(text)\n")
            return status
        }
        var queries: [String] = [], flags: [String] = []
        for argument in arguments.values {
            if argument.hasPrefix("--host=") {
                let host = String(argument.dropFirst(7))
                system.errorOutput(
                    "Warning: --host is deprecated; pass the destination directly, e.g. `yen +ssh-cache \(host)`.\n"
                )
                queries.append(host)
            } else if argument.hasPrefix("-") {
                flags.append(argument)
            } else {
                queries.append(argument)
            }
            if queries.count > 1 { return refuse("only one destination may be specified.") }
        }
        var clears = false, added: String?, removed: String?, age: ConfigurationValues.Duration?
        do {
            try CLIArguments(flags).parse([
                "clear": .flag { clears = $0 }, "add": .text { added = $0 }, "remove": .text { removed = $0 },
                "prune": .duration { age = $0 }
            ])
        } catch .help {
            throw .help
        } catch {
            return refuse(error == .invalidField ? "unknown flag." : "invalid flag value.")
        }
        guard [clears, added != nil, removed != nil, age != nil, !queries.isEmpty].filter({ $0 }).count < 2 else {
            return refuse("only one of a destination, --clear, --add, --remove, or --prune may be specified.")
        }
        for host in [added, removed].compactMap({ $0 }) where !SSHCache.isValid(host) {
            return refuse("invalid destination '\(host)' (expected [user@]hostname[:port])")
        }
        if let age, age.nanoseconds < 1_000_000_000 {
            return refuse("--prune requires a duration of at least one second.")
        }

        let cache = SSHCache(system), now = Int64(Date().timeIntervalSince1970)
        var step = "clear cache"
        do {
            if clears {
                try cache.clear()
            } else if let added {
                step = "add '\(added)' to cache"
                try cache.add(added, now: now)
            } else if let removed {
                step = "remove '\(removed)' from cache"
                guard try cache.update(missing: false, { $0.removeValue(forKey: removed) != nil }) else {
                    return refuse("'\(removed)' is not in the cache.", status: 1)
                }
            } else if let age {
                step = "prune cache"
                let count = try cache.prune(olderThan: Int64(age.nanoseconds / 1_000_000_000), now: now)
                system.output("Pruned cache entries: \(count)\n")
            } else {
                step = "read cache"
                let entries = try cache.entries()
                guard let query = queries.first else {
                    system.output(list(Array(entries.values), now: now))
                    return 0
                }
                guard SSHCache.isValid(query) else {
                    return refuse("invalid destination '\(query)' (expected [user@]hostname[:port])")
                }
                let found = entries.values.filter { SSHCache.matches($0.host, query) }
                system.output(list(found, now: now))
                return found.isEmpty ? 1 : 0
            }
        } catch {
            return refuse("unable to \(step) '\(cache.path)': \(error.name)", status: 1)
        }
        return 0
    }

    private static func list(_ entries: [SSHCache.Entry], now: Int64) -> String {
        let widest = entries.map(\.host.utf8.count).max() ?? 0
        return entries.sorted { $0.host.utf8.lexicographicallyPrecedes($1.host.utf8) }.map { entry in
            // The last second of the year 9999 is the last one that fits.
            let time = Date(timeIntervalSince1970: Double(min(max(entry.time, 0), 253_402_300_799)))
            let gap = String(repeating: " ", count: widest - entry.host.utf8.count + 2)
            return "\(entry.host)\(gap)\(time.formatted(.iso8601)) (\(age(of: entry.time, now: now)))\n"
        }.joined()
    }

    /// The age in its largest unit only.
    private static func age(of time: Int64, now: Int64) -> String {
        let (difference, overflow) = now.subtractingReportingOverflow(time)
        // The engine counts nanoseconds in 64 bits, so 584 years is the most.
        let age = min(overflow ? .max : max(0, difference), Int64(UInt64.max / 1_000_000_000))
        guard age > 0 else { return "now" }
        for unit in ConfigurationValues.Duration.units {
            let seconds = Int64(unit.factor / 1_000_000_000)
            if seconds > 0 && age >= seconds { return "\(age / seconds)\(unit.name) ago" }
        }
        return "now"
    }
}

extension SSHCache {
    func prune(olderThan age: Int64, now: Int64) throws(CLISystemFailure) -> Int {
        try update(missing: 0) { entries in
            let count = entries.count
            entries = entries.filter { _, entry in
                let (difference, overflow) = now.subtractingReportingOverflow(entry.time)
                return !overflow && difference <= age || overflow && entry.time > 0
            }
            return count - entries.count
        }
    }
}
