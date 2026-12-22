import Foundation

/// Reads OpenCode's local message store and decodes its log format.
struct TokenOpenCode {
    let db: SQLiteDatabase

    /// Tokens by local day and hour, and by session folder, inside the interval, read in one snapshot.
    struct Detail: Codable, Equatable {
        var hours: [Int: [Int: Int]] = [:]
        var projects: [String: Int] = [:]
        var total: Int { hours.values.reduce(0) { $0 + $1.values.reduce(0, +) } }
    }

    func detail(in interval: DateInterval) throws -> Detail {
        var result = Detail()
        try db.transaction {
            let folders = try folderSource()
            let rows = try db.prepare("""
                SELECT created,n,\(folders == nil ? "NULL" : "f.directory") FROM (\(try source())) AS m
                \(folders.map { "LEFT JOIN (\($0)) AS f ON f.id=m.sid" } ?? "")
                """)
            rows.bind(1, Int(interval.start.timeIntervalSince1970 * 1000))
            rows.bind(2, Int(interval.end.timeIntervalSince1970 * 1000))
            while try rows.step() {
                let stamp = Date(timeIntervalSince1970: rows.double(0) / 1000), count = rows.int(1)
                result.hours[TokenRecord.localDay(stamp), default: [:]][TokenRecord.localHour(stamp), default: 0] += count
                if let folder = TokenRecord.folder(rows.text(2)) { result.projects[folder, default: 0] += count }
            }
        }
        return result
    }

    /// Session id to working folder, from whichever session tables the store has with both columns.
    /// Session counters carry no message, so usage read from them has no folder.
    private func folderSource() throws -> String? {
        let parts = try ["session", "session_v2"].filter { try has("id", in: $0) && has("directory", in: $0) }
            .map { "SELECT id,directory FROM \($0)" }
        guard parts.count == 2 else { return parts.first }
        return parts[0] + " UNION ALL " + parts[1] + " WHERE id NOT IN (SELECT id FROM session)"
    }

    /// Every counted item created from ?1 up to ?2 (milliseconds), as `created`, `sid` (session)
    /// and `n` (tokens).
    private func source() throws -> String {
        let sessions = """
            SELECT time_created AS created,NULL AS sid,COALESCE(tokens_input,0)+COALESCE(tokens_output,0)
                +COALESCE(tokens_reasoning,0)+COALESCE(tokens_cache_read,0)+COALESCE(tokens_cache_write,0) AS n
            FROM session WHERE time_created>=?1 AND time_created<?2
            """
        let current = try has("data", in: "session_message"), older = try has("data", in: "message")
        var parts: [String] = []
        if current { parts.append(Self.messages("session_message", "type='assistant'")) }
        if older {
            // During a migration a message can be in both tables; the current copy counts.
            parts.append(Self.messages("message", "json_extract(data,'$.role')='assistant'"
                + (current ? " AND id NOT IN (SELECT id FROM session_message)" : "")))
        }
        guard !parts.isEmpty else { return sessions }
        let messages = parts.joined(separator: " UNION ALL ")
        // A day without usage does not justify attributing lifetime session counters to it, and
        // current stores can have sessions without those counters.
        let history = try db.prepare("SELECT 1 FROM (\(messages)) WHERE n>0 LIMIT 1")
        history.bind(1, 0); history.bind(2, Int.max)
        return try !history.step() && has("tokens_input", in: "session") ? sessions : messages
    }

    /// The time stands outside the message and comes first, so SQLite parses only the interval's
    /// messages: the store is hundreds of megabytes and is read again after each reply.
    private static func messages(_ table: String, _ filter: String) -> String {
        let tokens = ["input", "output", "reasoning", "cache.read", "cache.write"]
            .map { "COALESCE(json_extract(data,'$.tokens.\($0)'),0)" }.joined(separator: "+")
        return "SELECT time_created AS created,session_id AS sid,\(tokens) AS n FROM \(table)"
            + " WHERE time_created>=?1 AND time_created<?2 AND \(filter)"
    }

    private func has(_ column: String, in table: String) throws -> Bool {
        let row = try db.prepare("SELECT 1 FROM pragma_table_info(?) WHERE name=?")
        row.bind(1, table); row.bind(2, column)
        return try row.step()
    }

	static func parseFields(_ line: String) -> [String: String] {
		var line = line
		return line.withUTF8 { bytes -> [String: String] in
			let space = UInt8(ascii: " ")
			let equals = UInt8(ascii: "=")
			let quote = UInt8(ascii: "\"")
			let backslash = UInt8(ascii: "\\")
			let count = bytes.count
			var fields: [String: String] = [:]
			var i = 0

			func slice(_ range: Range<Int>) -> String {
				range.isEmpty
					? "" : String(decoding: UnsafeBufferPointer(rebasing: bytes[range]), as: UTF8.self)
			}

			while i < count {
				while i < count, bytes[i] == space { i += 1 }
				let keyStart = i
				while i < count, bytes[i] != equals, bytes[i] != space { i += 1 }
				guard i < count, bytes[i] == equals else {
					while i < count, bytes[i] != space { i += 1 }
					continue
				}
				let key = slice(keyStart..<i)
				i += 1

				let value: String
				if i < count, bytes[i] == quote {
					i += 1
					let valueStart = i
					var hasEscape = false
					while i < count {
						if bytes[i] == backslash, i + 1 < count {
							hasEscape = true
							i += 2
							continue
						}
						if bytes[i] == quote { break }
						i += 1
					}
					let valueEnd = min(i, count)
					if hasEscape {
						var out: [UInt8] = []
						out.reserveCapacity(valueEnd - valueStart)
						var j = valueStart
						while j < valueEnd {
							if bytes[j] == backslash, j + 1 < count {
								out.append(bytes[j + 1])
								j += 2
								continue
							}
							out.append(bytes[j])
							j += 1
						}
						value = String(decoding: out, as: UTF8.self)
					} else {
						value = slice(valueStart..<valueEnd)
					}
					if i < count, bytes[i] == quote { i += 1 }
				} else {
					let valueStart = i
					while i < count, bytes[i] != space { i += 1 }
					value = slice(valueStart..<i)
				}
				if !key.isEmpty { fields[key] = value }
			}

			return fields
		}
	}

}
