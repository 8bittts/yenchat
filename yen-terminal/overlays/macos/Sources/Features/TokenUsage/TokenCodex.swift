import Foundation

/// What a Codex rollout says between its requests: the working folder and the account's limits.
struct TokenCodex: Codable {
    /// The rollout's working folder, from its session header and each turn's context.
    private var cwd: String?
    /// Codex can write a request again after midnight; it belongs to the day it was made.
    private var lastRequestBeforeWindow: String?
    private var previousReading: TokenPlanReading?
    private(set) var plan: TokenPlanReading?

    /// Lines the Codex reader parses: token counts, and the two records that name the working folder.
    static let markers = ["\"token_count\"", "\"turn_context\"", "\"session_meta\""]

    static func isArchive(_ url: URL) -> Bool {
        url.lastPathComponent.hasPrefix("rollout-") && url.lastPathComponent.hasSuffix(".jsonl.zst")
    }

    static func rolloutID(_ url: URL) -> String {
        let rollout = isArchive(url) ? url.deletingPathExtension() : url
        let name = rollout.deletingPathExtension().lastPathComponent
        let uuid = #"[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}"#
        return name.range(of: uuid, options: .regularExpression).map { String(name[$0]) } ?? name
    }

    /// The request a line reports, if it reports one. Only `last_token_usage` is a request's own
    /// use: the running total of a subagent's rollout starts at its parent's. The total names the
    /// request, because Codex writes the same counts again when only the limits changed.
    mutating func record(_ bytes: Data, rollout: String, day: DateInterval) -> TokenRecord? {
        guard let obj = try? JSONSerialization.jsonObject(with: bytes) as? TokenRecord.Object,
              let payload = obj["payload"] as? TokenRecord.Object else { return nil }
        if obj["type"] as? String == "turn_context" || obj["type"] as? String == "session_meta" {
            if let folder = TokenRecord.folder(payload["cwd"]) { cwd = folder }
            return nil
        }
        guard obj["type"] as? String == "event_msg", payload["type"] as? String == "token_count",
              let stamp = TokenRecord.date(obj["timestamp"]) else { return nil }
        if let limits = payload["rate_limits"] as? TokenRecord.Object, let reading = TokenPlanReading.codex(limits, at: stamp) {
            plan = reading.isRollingPlaceholder(after: previousReading) ? nil : reading
            previousReading = reading
        }
        guard stamp < day.end, let info = payload["info"] as? TokenRecord.Object,
              let total = info["total_token_usage"] as? TokenRecord.Object,
              let last = info["last_token_usage"] as? TokenRecord.Object else { return nil }
        // Cached input is part of the input, and reasoning is part of the output.
        func tokens(_ usage: TokenRecord.Object) -> Int {
            TokenRecord.number(usage["input_tokens"]) + TokenRecord.number(usage["output_tokens"])
        }
        let key = TokenRecord.key(rollout, String(tokens(total)))
        if stamp < day.start {
            lastRequestBeforeWindow = key
            return nil
        }
        guard key != lastRequestBeforeWindow else { return nil }
        return TokenRecord(key: key, count: tokens(last),
                           output: TokenRecord.number(last["output_tokens"]), day: TokenRecord.localDay(stamp),
                           hour: TokenRecord.localHour(stamp), project: cwd)
    }
}
