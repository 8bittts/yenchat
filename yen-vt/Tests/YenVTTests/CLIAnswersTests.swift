import CryptoKit
import Foundation
import Testing
@testable import YenVT

/// Runs each recorded command line and compares its status, output, errors and files with the engine's.
/// `scripts/rebuild/138-vt-cli-answers.ts` writes the record, and `tests/761-vt-cli.test.ts` proves that it is current.
struct CLIAnswersTests {
    struct Case: Decodable, CustomTestStringConvertible {
        let args: [String]
        let env: [String: String]?
        let files: [String: String]?
        let status: Int32?
        let out: String
        let err: String
        let after: [String: String?]?

        var testDescription: String {
            (args + (env ?? [:]).sorted { $0.key < $1.key }.map { "\($0.key)=\($0.value)" }).joined(separator: " ")
        }
    }

    static let cases: [Case] = {
        let path = URL(filePath: #filePath).deletingLastPathComponent().appending(path: "CLIAnswers.json")
        guard let data = try? Data(contentsOf: path) else { return [] }
        return (try? JSONDecoder().decode([Case].self, from: data)) ?? []
    }()

    @Test func vtCLIAnswersExist() { #expect(Self.cases.count > 70) }

    @Test(arguments: cases) func vtCLIActionAnswersAsTheEngine(_ sample: Case) throws {
        let home = try CLIHome(sample.files ?? [:])
        defer { home.remove() }
        let found = home.run(sample.args, sample.env ?? [:])
        #expect(found.status == sample.status)
        #expect(found.err == sample.err)
        #expect(Self.comparable(found.out) == Self.comparable(sample.out), "\(found.out.prefix(2000))")
        for (name, text) in sample.after ?? [:] { #expect(home.text(name) == text, "\(name)") }
    }

    /// The build lines name parts that this program does not have, so only the version above them must agree.
    private static func comparable(_ text: String) -> String {
        if text.hasPrefix("sha256:") { return text }
        if text.count >= 20_000 {
            let digest = SHA256.hash(data: Data(text.utf8))
            return "sha256:" + digest.map { ($0 < 16 ? "0" : "") + String($0, radix: 16) }.joined()
        }
        guard text.hasPrefix("YEN "), let end = text.range(of: "\nBuild Config\n") else { return text }
        return String(text[..<end.upperBound])
    }
}

/// A private home with the paths and variables of the recording script.
struct CLIHome {
    let path: String

    init(_ files: [String: String] = [:]) throws {
        let folder = Fixture.scratch.appendingPathComponent("cli-\(UUID().uuidString)")
        try FileManager.default.createDirectory(at: folder.appending(path: "tmp"), withIntermediateDirectories: true)
        path = String(cString: realpath(folder.path, nil))
        for (name, text) in files {
            let file = URL(filePath: path).appending(path: name)
            try FileManager.default.createDirectory(at: file.deletingLastPathComponent(), withIntermediateDirectories: true)
            try Data(text.replacing("$HOME", with: path).utf8).write(to: file)
            if text.hasPrefix("#!") { chmod(file.path, 0o755) }
        }
    }

    func remove() { try? FileManager.default.removeItem(atPath: path) }

    func text(_ name: String) -> String? {
        (try? String(contentsOfFile: "\(path)/\(name)", encoding: .utf8)).map(plain)
    }

    func plain(_ text: String) -> String { text.replacing(path, with: "$HOME") }

    func run(_ arguments: [String], _ extra: [String: String] = [:]) -> (status: Int32?, out: String, err: String) {
        var out: [UInt8] = [], err: [UInt8] = []
        var environment = ["CFFIXED_USER_HOME": path, "HOME": path, "PATH": "/usr/bin:/bin", "SHELL": "/bin/zsh",
                           "TMPDIR": "\(path)/tmp", "XDG_CACHE_HOME": "\(path)/.cache",
                           "XDG_CONFIG_HOME": "\(path)/.config", "XDG_STATE_HOME": "\(path)/.local/state"]
        environment.merge(extra.mapValues { $0.replacing("$HOME", with: path) }) { $1 }
        var system = CLISystem(
            arguments: arguments.map { $0.replacing("$HOME", with: path) }, environment: environment,
            version: "2.0.0", channel: .stable
        )
        system.writeOutput = { out += $0 }
        system.writeError = { err += $0 }
        let status = CLIAction.run(system)
        return (status, plain(String(decoding: out, as: UTF8.self)), plain(String(decoding: err, as: UTF8.self)))
    }
}
