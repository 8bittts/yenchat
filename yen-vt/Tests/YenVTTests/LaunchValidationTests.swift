import Darwin
import Dispatch
import Foundation
import Synchronization
import Testing
@testable import YenVT

struct LaunchValidationTests {
    private func spec(_ executable: String = "/usr/bin/env", _ arguments: [String] = [],
                      env: [String: String] = [:], cwd: String? = nil) -> LaunchSpec {
        LaunchSpec(executable: executable, arguments: arguments, environment: env, workingDirectory: cwd)
    }

    private func output(_ launch: LaunchSpec, term: String = "xterm-yen") throws -> String {
        let bytes = Mutex([UInt8]())
        let end = DispatchSemaphore(value: 0)
        let process = try PTYProcess(
            spec: launch, geometry: TeardownTests.geometry, label: "validation", term: term,
            onOutput: { chunk in bytes.withLock { $0.append(contentsOf: chunk) } },
            onEnd: { end.signal() }, onExit: { _ in })
        defer { process.terminate(grace: 0) }
        process.startReading()
        try #require(end.wait(timeout: .now() + 10) == .success)
        try #require(waitUntil { process.exit != nil })
        try #require(process.exit?.code == 0)
        return bytes.withLock { String(decoding: $0, as: UTF8.self) }
    }

    private func reject(_ launch: LaunchSpec, _ field: String, term: String = "xterm-yen") throws {
        do {
            let text = try output(launch, term: term)
            Issue.record("Malformed \(field) reached the child: \(text.debugDescription)")
        } catch VTError.host(let message) {
            #expect(!message.contains("SYNTHETIC"))
            #expect(!message.isEmpty)
        }
    }

    @Test func nulCannotChangeExecutableArgumentDirectoryOrTerm() throws {
        try reject(spec("/usr/bin/printf\0SYNTHETIC", ["path-prefix"]), "executable")
        try reject(spec("/usr/bin/printf", ["<%s>", "prefix\0SYNTHETIC", "last"]), "argument")
        try reject(spec("/usr/bin/printf", ["cwd-prefix"], cwd: Fixture.home + "\0SYNTHETIC"), "directory")
        try reject(spec(), "empty terminal name", term: "")
        try reject(spec(), "terminal name", term: "partial\0SYNTHETIC")
        try reject(spec(""), "missing executable")
    }

    @Test func malformedEnvironmentCannotChangeNamesOrValues() throws {
        try reject(spec(env: ["NAME=SYNTHETIC": "value"]), "name with equals")
        try reject(spec(env: ["NAME=\u{301}SYNTHETIC": "value"]), "equals with combining accent")
        try reject(spec(env: ["NAME\0SYNTHETIC": "value"]), "name with null")
        try reject(spec(env: ["": "SYNTHETIC"]), "empty name")
        try reject(spec(env: ["NAME": "prefix\0SYNTHETIC"]), "value")
        try reject(spec(env: ["TERM": "prefix\0SYNTHETIC"]), "overridden value")
    }

    @Test func allocationFailureCannotShortenEitherVector() throws {
        let launch = spec("/usr/bin/printf", ["<%s>", "middle", "last"], env: ["EXTRA": "test"])
        for failed in ["middle", "EXTRA=test"] {
            var injected = false
            #expect(throws: VTError.self) {
                let process = try PTYProcess(
                    spec: launch, geometry: TeardownTests.geometry, label: "allocation",
                    duplicate: { value in
                        guard value == failed else { return strdup(value) }
                        injected = true
                        return nil
                    },
                    onOutput: { _ in }, onEnd: {}, onExit: { _ in })
                defer { process.terminate(grace: 0) }
                Issue.record("Spawned a child after failing to allocate \(failed)")
            }
            #expect(injected)
        }
    }

    @Test func explicitRelativeExecutableKeepsEmptyAndLiteralArguments() throws {
        let launch = spec("./printf", ["<%s>", "", "two words", "$HOME", "a=b", "é"], cwd: "/usr/bin")
        #expect(try output(launch) == "<><two words><$HOME><a=b><é>")
    }

    @Test func environmentPreservesEmptyValuesAndNonShellNames() throws {
        let text = try output(spec(env: ["A-B": "", "X Y": "a=b=c", "OTHER": "é"]))
        #expect(text.components(separatedBy: "\r\n").sorted() == [
            "", "A-B=", "COLORTERM=truecolor", "OTHER=é", "TERM=xterm-yen", "TERM_PROGRAM=yen", "X Y=a=b=c"
        ])
    }
}
