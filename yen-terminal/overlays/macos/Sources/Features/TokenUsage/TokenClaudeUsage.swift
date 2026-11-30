import Foundation

/// Claude Code keeps its per-model weekly limits, such as Fable, only in its usage cache
/// (`~/.claude.json` `cachedUsageUtilization`) and writes that cache only when it fetches usage; its
/// statusline carries the plan-wide windows alone. While Claude Plan Limits is on, YEN asks the
/// installed Claude Code for usage, then reads the cache as before (`TokenLocalPlans.claude`).
/// It asks with a control request on standard input and passes no prompt, so no version of Claude
/// Code can turn the run into a model request; one that does not know the request answers with an
/// error. Claude Code signs in and makes the request itself: YEN reads no credential, opens no
/// connection and keeps nothing of the answer but whether it succeeded.
enum TokenClaudeUsage {
    /// The shortest time between two runs the menu starts by itself, and the newest cache it refreshes.
    static let interval: TimeInterval = 900
    /// The same floor when the user asks with Refresh.
    static let manualInterval: TimeInterval = 60
    /// A run that takes longer is stopped.
    static let timeout: Duration = .seconds(60)
    /// Test hook: the Claude Code CLI to run instead of the installed one.
    static let binaryEnvironmentKey = "YEN_CLAUDE_BIN"

    /// Print mode that reads requests from standard input. The run saves no session, runs none of
    /// the user's hooks and starts none of their MCP servers.
    static let arguments = ["-p", "--input-format", "stream-json", "--output-format", "stream-json", "--verbose",
                            "--no-session-persistence", "--settings", #"{"disableAllHooks":true}"#,
                            "--strict-mcp-config", "--mcp-config", #"{"mcpServers":{}}"#]
    static let requestID = "yen-usage"
    /// The one line the run receives: Claude Code's structured usage request, without its scan of
    /// local transcripts. Standard input then closes, so Claude Code exits.
    static let request = #"{"type":"control_request","request_id":"yen-usage","request":{"subtype":"get_usage","skip_behaviors":true}}"# + "\n"

    /// Whether the output holds Claude Code's success answer to `request`. An older Claude Code
    /// answers with an error, and one that prints nothing exits cleanly, so the exit status says little.
    static func answered(_ output: Data) -> Bool {
        output.split(separator: 10).contains { line in
            guard let object = TokenRecord.object(Data(line), containing: "control_response"),
                  object["type"] as? String == "control_response",
                  let response = object["response"] as? TokenRecord.Object else { return false }
            return response["request_id"] as? String == requestID && response["subtype"] as? String == "success"
        }
    }

    enum Outcome: Equatable, Sendable {
        /// Plan Limits is off, no limits were ever saved, or the last fetch is recent enough.
        case notDue
        /// No Claude Code CLI was found.
        case unavailable
        case fetched
        case failed
    }

    /// Runs the CLI at a path for a home folder; true when Claude Code answered the usage request.
    typealias Runner = @Sendable (_ executable: String, _ home: URL) async -> Bool

    /// Where Claude Code's installers put the CLI: the native installer, the older local
    /// install, then the Homebrew and `/usr/local` prefixes.
    static func candidatePaths(home: URL) -> [String] {
        [home.appendingPathComponent(".local/bin/claude").path, home.appendingPathComponent(".claude/local/claude").path,
         "/opt/homebrew/bin/claude", "/usr/local/bin/claude"]
    }

    static func executable(home: URL, environment: [String: String] = ProcessInfo.processInfo.environment,
                           isExecutable: (String) -> Bool = { FileManager.default.isExecutableFile(atPath: $0) }) -> String? {
        if let override = environment[binaryEnvironmentKey], !override.isEmpty {
            return isExecutable(override) ? override : nil
        }
        return candidatePaths(home: home).first(where: isExecutable)
    }

    /// A run is due when Claude Plan Limits is on, the statusline block has saved limits at least
    /// once (so the account has plan limits), and neither the last run nor Claude Code's own last
    /// fetch is newer than `minimum`.
    static func isDue(home: URL, now: Date, lastRun: Date?, minimum: TimeInterval) -> Bool {
        guard TokenClaudeLimits.state(home: home) == .active,
              FileManager.default.fileExists(atPath: TokenClaudeLimits.capture(home: home).path) else { return false }
        for stamp in [lastRun, TokenLocalPlans.claudeFetched(home: home)] {
            if let stamp, (0..<minimum).contains(now.timeIntervalSince(stamp)) { return false }
        }
        return true
    }

    static func refresh(home: URL, now: Date = Date(), lastRun: Date?, minimum: TimeInterval = interval,
                        environment: [String: String] = ProcessInfo.processInfo.environment,
                        run: Runner = TokenClaudeUsage.run) async -> Outcome {
        guard isDue(home: home, now: now, lastRun: lastRun, minimum: minimum) else { return .notDue }
        guard let executable = executable(home: home, environment: environment) else { return .unavailable }
        return await run(executable, home) ? .fetched : .failed
    }

    /// Starts Claude Code in YEN's own state folder, so the run loads no project's instructions.
    static let run: Runner = { executable, home in
        let folder = TokenClaudeLimits.capture(home: home).deletingLastPathComponent()
        let outcome = await SessionsProcess.run(executable, arguments, environment: SessionsProcess.helperEnvironment(),
                                                directory: folder, input: Data(request.utf8), timeout: timeout)
        return outcome.status == 0 && answered(outcome.stdout)
    }
}
