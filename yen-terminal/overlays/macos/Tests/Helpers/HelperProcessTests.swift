import Foundation
import Testing
@testable import YEN

struct HelperProcessTests {
    private static func shell(
        _ script: String, environment: [String: String] = [:], directory: URL? = nil,
        input: Data? = nil, outputLimit: Int = .max, timeout: Duration = .seconds(30), grace: Duration = .seconds(1)
    ) async -> HelperProcess.Outcome {
        await HelperProcess.run("/bin/sh", ["-c", script], environment: environment, directory: directory,
                                input: input, outputLimit: outputLimit, timeout: timeout, grace: grace)
    }

    private static func folder() throws -> URL {
        let folder = FileManager.default.temporaryDirectory.appendingPathComponent("yen-helper-\(UUID().uuidString)")
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        return folder
    }

    /// The process id that a helper wrote, once it is ready to be stopped.
    private static func processID(in file: URL) async throws -> pid_t {
        for _ in 0..<1000 {
            if let text = try? String(contentsOf: file, encoding: .utf8), let id = pid_t(text) { return id }
            try await Task.sleep(for: .milliseconds(10))
        }
        throw CocoaError(.fileNoSuchFile)
    }

    private static let ignoresTheFirstSignal = "trap '' TERM; printf $$ > pid.new; mv pid.new pid; while :; do :; done"

    @Test func aHelperGetsItsInputItsFolderAndOnlyTheGivenEnvironment() async throws {
        let folder = try Self.folder()
        defer { try? FileManager.default.removeItem(at: folder) }
        try Data("file ".utf8).write(to: folder.appendingPathComponent("here"))
        let outcome = await Self.shell("cat; cat here; printf \"$GIVEN$HOME\"", environment: ["GIVEN": "given"],
                                       directory: folder, input: Data("input ".utf8))
        #expect(outcome == .init(status: 0, stdout: Data("input file given".utf8), timedOut: false))
    }

    @Test func aHelperThatNeverReadsItsInputEndsNormally() async {
        #expect(await Self.shell("exit 4", input: Data(count: 1 << 20)).status == 4)
    }

    @Test func theStatusTellsAnExitFromASignalAndFromNoStart() async {
        #expect(await Self.shell("printf part; exit 9") == .init(status: 9, stdout: Data("part".utf8), timedOut: false))
        #expect(await Self.shell("kill -9 $$").status == nil)
        let missing = await HelperProcess.run("/nonexistent/yen-test-executable", [], environment: [:], timeout: .seconds(30))
        #expect(missing == .init(status: nil, stdout: Data(), timedOut: false))
    }

    @Test func everyHelpersWholeOutputArrives() async {
        await withTaskGroup(of: HelperProcess.Outcome.self) { group in
            for _ in 0..<16 { group.addTask { await Self.shell("head -c 131072 /dev/zero") } }
            var whole = 0
            for await outcome in group where outcome.status == 0 && outcome.stdout.count == 131_072 && !outcome.wasTruncated {
                whole += 1
            }
            #expect(whole == 16)
        }
    }

    @Test func outputPastTheLimitIsDroppedAndTheHelperStillFinishes() async {
        let long = await Self.shell("head -c 4194304 /dev/zero; exit 3", outputLimit: 4096)
        #expect(long == .init(status: 3, stdout: Data(count: 4096), timedOut: false, wasTruncated: true))
        for limit in [0, 3, 4] {
            let outcome = await Self.shell("printf abc", outputLimit: limit)
            #expect(outcome.stdout == Data("abc".utf8.prefix(limit)))
            #expect(outcome.wasTruncated == (limit < 3))
        }
    }

    @Test func aHelperThatIgnoresTheFirstSignalEndsAtItsDeadline() async throws {
        let folder = try Self.folder()
        defer { try? FileManager.default.removeItem(at: folder) }
        let outcome = await Self.shell("printf part; " + Self.ignoresTheFirstSignal, directory: folder,
                                       timeout: .seconds(2), grace: .milliseconds(200))
        #expect(outcome == .init(status: nil, stdout: Data("part".utf8), timedOut: true))
        let id = try await Self.processID(in: folder.appendingPathComponent("pid"))
        #expect(kill(id, 0) == -1 && errno == ESRCH, "The helper is gone when the result arrives")
    }

    @Test func cancellingTheCallerEndsAHelperThatIgnoresTheFirstSignal() async throws {
        let folder = try Self.folder()
        defer { try? FileManager.default.removeItem(at: folder) }
        let task = Task { await Self.shell(Self.ignoresTheFirstSignal, directory: folder, timeout: .seconds(600), grace: .milliseconds(200)) }
        let id = try await Self.processID(in: folder.appendingPathComponent("pid"))
        task.cancel()
        #expect(await task.value == .init(status: nil, stdout: Data(), timedOut: false))
        #expect(kill(id, 0) == -1 && errno == ESRCH)
    }

    @Test func aCallerCancelledBeforeTheStartRunsNothing() async throws {
        let folder = try Self.folder()
        defer { try? FileManager.default.removeItem(at: folder) }
        let task = Task {
            withUnsafeCurrentTask { $0?.cancel() }
            return await Self.shell(": > started", directory: folder)
        }
        #expect(await task.value.status == nil)
        #expect(!FileManager.default.fileExists(atPath: folder.appendingPathComponent("started").path))
    }

    /// `ssh` under the CLI can outlive it and hold the pipe open.
    @Test func aChildOfTheHelperThatKeepsRunningDoesNotHoldTheResult() async throws {
        let started = ContinuousClock.now
        let outcome = await Self.shell("/bin/sleep 45 & printf done")
        #expect(outcome == .init(status: 0, stdout: Data("done".utf8), timedOut: false))
        #expect(started.duration(to: .now) < .seconds(30))
    }
}
