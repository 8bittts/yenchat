import Foundation

@main
struct CompressedHistoryTest {
    static func main() throws {
        let home = URL(fileURLWithPath: CommandLine.arguments[1])
        let index = TokenUsageIndex(home: home, directory: home.appendingPathComponent("cache"))
        let root = TokenTool.codex.root(home: home)
        let fm = FileManager.default
        let now = try Date("2026-01-15T12:00:00Z", strategy: .iso8601)
        let tomorrow = now.addingTimeInterval(86400)
        let helper = home.appendingPathComponent("bin/yen-zstd"), parked = home.appendingPathComponent("parked")
        func start(_ files: [String: String]) throws {
            for folder in [index.directory, root] where fm.fileExists(atPath: folder.path) { try fm.removeItem(at: folder) }
            try fm.createDirectory(at: root, withIntermediateDirectories: true)
            for (name, source) in files { try install(name, source) }
        }
        func install(_ name: String, _ source: String, used: Date? = nil) throws {
            let file = root.appendingPathComponent("rollout-2026-01-14T09-00-00-5f6a7b8c-0a4e-4f5a-9b8c-" + name)
            try Data(contentsOf: home.appendingPathComponent(source)).write(to: file, options: .atomic)
            try fm.setAttributes([.modificationDate: used ?? now], ofItemAtPath: file.path)
        }
        func check(_ label: String, at date: Date? = nil, _ expected: [Int]?) throws {
            let days = try index.history(now: date ?? now)[.codex]?.suffix(expected?.count ?? 1)
            guard days.map(Array.init) == expected else {
                print("FAIL", label, days as Any, "expected", expected as Any)
                exit(1)
            }
            print("PASS", label)
        }

        try start(["000000000001.jsonl": "plain", "000000000001.jsonl.zst": "valid"])
        try check("a rollout and its archive count once", [40])
        guard try index.read(now: now, tools: [.codex])[.codex] == 0 else { exit(2) }

        for (name, expected) in ["truncated": 40, "junk": 40, "window": 40, "malformed": 71, "partial": 71, "long": 162] {
            try start(["000000000001.jsonl.zst": "valid", "000000000002.jsonl.zst": name])
            try check(name, [expected])
        }

        try start(["000000000001.jsonl.zst": "valid"])
        try fm.moveItem(at: helper, to: parked)
        try check("a decoder that does not start gives no totals", nil)
        try fm.moveItem(at: parked, to: helper)
        try check("the next read has them", [40])

        // Without the decoder a read of any archive fails, so these totals come from the saved days.
        try fm.moveItem(at: helper, to: parked)
        try install("000000000002.jsonl.zst", "long")
        try check("a saved day is not read again", [40])
        for name in ["000000000001.jsonl.zst", "000000000002.jsonl.zst"] { try install(name, "valid", used: now.addingTimeInterval(-86400)) }
        try check("an archive last used before the missing days is not read", at: tomorrow, [40, 0])
        try fm.moveItem(at: parked, to: helper)

        try start([:])
        for (name, source) in [("rollout-local.jsonl", "local"), ("rollout-local.jsonl.zst", "valid")] {
            let file = root.appendingPathComponent(name)
            try fm.copyItem(at: home.appendingPathComponent(source), to: file)
            try fm.setAttributes([.modificationDate: now], ofItemAtPath: file.path)
        }
        // The files share 17 tokens. Only the plain file has 31 and only the archive has 23.
        try check("a rollout with no UUID and its archive count once", [71])

        try start(["000000000001.jsonl.zst": "midnight"])
        try check("the day before midnight", [53])
        try check("a request written again after midnight counts once", at: tomorrow, [53, 61])

        for (plain, compressed) in [("early", "lateArchive"), ("late", "earlyArchive")] {
            let copies = ["000000000001.jsonl": plain, "000000000001.jsonl.zst": compressed]
            try start(copies)
            try check("first day wins with \(plain) plain copy", at: tomorrow, [53, 61])
            try start(copies)
            try check("save first day with \(plain) plain copy", [53])
            try check("skip saved request with \(plain) plain copy", at: tomorrow, [53, 61])
        }

        try start(["000000000001.jsonl": "late", "000000000001.jsonl.zst": "damagedEarly"])
        try check("a damaged archive contributes no earlier request", [0])
        try check("a damaged archive cannot suppress a valid request", at: tomorrow, [0, 114])
        try start(["000000000001.jsonl": "early", "000000000002.jsonl.zst": "lateArchive"])
        try check("save a different rollout with the same count", [53])
        try check("different rollouts keep independent requests", at: tomorrow, [53, 114])

        try start(["000000000001.jsonl": "noon", "000000000001.jsonl.zst": "twoEarly"])
        try check("one count for a later hour", [110])
        let bins = try index.rhythm(now: now)
        let wednesday = 3 * 24
        guard bins[wednesday + 9] == 53, bins[wednesday + 11] == 57, bins[wednesday + 12] == 0 else {
            print("FAIL earliest hour", bins)
            exit(1)
        }
        print("PASS earliest hour")
        try start(["000000000001.jsonl": "late", "000000000001.jsonl.zst": "twoEarly"])
        try check("save two earlier requests", [110])
        try check("the repeated request need not be the last in another copy", at: tomorrow, [110, 61])

        try start(["000000000001.jsonl": "nine", "000000000001.jsonl.zst": "noonArchive"])
        try check("one count with a later archive", [53])
        let other = try index.rhythm(now: now)
        guard other[wednesday + 9] == 53, other[wednesday + 12] == 0 else {
            print("FAIL earliest hour in plain file")
            exit(1)
        }
        print("PASS earliest hour in plain file")
        try start(["000000000001.jsonl.zst": "oneFile"])
        try check("save two earlier requests from one archive", [110])
        try check("the repeated request need not be the last in one archive", at: tomorrow, [110, 61])
        try start(["000000000001.jsonl": "late"])
        try install("000000000001.jsonl.zst", "earlyArchive", used: now.addingTimeInterval(-43260))
        try check("save a request in an older copy", [53])
        try check("a newer copy still shares the earlier request", at: tomorrow, [53, 61])
    }
}
