import Darwin
import Dispatch
import Foundation
import Synchronization
import Testing
@testable import YenVT

struct DescriptorTests {
    @Test func concurrentLaunchesReleaseMastersAndPipes() async throws {
        if let runtime = (0..<_dyld_image_count()).compactMap({ _dyld_get_image_name($0) })
            .map({ String(cString: $0) }).first(where: { $0.hasSuffix("/libclang_rt.tsan_osx_dynamic.dylib") }) {
            try Self.sanitizedChild(runtime)
        } else {
            await #expect(processExitsWith: .success) { try DescriptorTests.checkDescriptors() }
        }
    }

    @Test func aHungChildLeavesItsStacks() throws {
        let child = Process()
        child.executableURL = URL(fileURLWithPath: "/bin/sleep")
        child.arguments = ["60"]
        try child.run()
        defer { child.terminate() }
        let report = Fixture.scratch.appendingPathComponent("\(UUID().uuidString).txt")
        let watch = Self.sampleStacks(of: child, to: report, after: 0.1)
        defer { watch.cancel() }
        #expect(waitUntil(20) { (try? String(contentsOf: report, encoding: .utf8))?.contains("Call graph:") == true })
        #expect(child.isRunning)
    }

    private static func sampleStacks(of child: Process, to report: URL, after delay: TimeInterval) -> DispatchWorkItem {
        let pid = child.processIdentifier
        let watch = DispatchWorkItem {
            let sampler = Process()
            sampler.executableURL = URL(fileURLWithPath: "/usr/bin/sample")
            sampler.arguments = [String(pid), "1", "-file", report.path]
            sampler.standardOutput = FileHandle.nullDevice
            sampler.standardError = FileHandle.nullDevice
            do { try sampler.run() } catch { return print("Cannot sample child \(pid): \(error)") }
            sampler.waitUntilExit()
            print("Stacks of child \(pid), sample status \(sampler.terminationStatus): \(report.path)")
        }
        DispatchQueue.global().asyncAfter(deadline: .now() + delay, execute: watch)
        return watch
    }

    // Swift Testing's exit helper loses the sanitizer preload before the test bundle loads.
    private static func sanitizedChild(_ runtime: String) throws {
        let marker = "YEN_VT_DESCRIPTOR_CHILD"
        let receipt = "Verified sanitized PTY descriptors"
        if ProcessInfo.processInfo.environment[marker] == "1" {
            // A lock cycle in the fork handlers prevents even the Swift deadline from running.
            alarm(120)
            defer { alarm(0) }
            try checkDescriptors()
            print(receipt)
            return
        }
        let args = CommandLine.arguments
        let index = try #require(args.firstIndex(of: "--test-bundle-path"))
        let bundle = try #require(args.dropFirst(index + 1).first)
        let child = Process()
        child.executableURL = URL(fileURLWithPath: args[0])
        child.arguments = ["--test-bundle-path", bundle, "--no-parallel", "--filter", "DescriptorTests/concurrentLaunches",
                           bundle, "--testing-library", "swift-testing"]
        var env = ProcessInfo.processInfo.environment
        env[marker] = "1"
        env["DYLD_INSERT_LIBRARIES"] = runtime
        child.environment = env
        let output = Pipe()
        child.standardOutput = output
        child.standardError = output
        try child.run()
        // Leave the sampler half a minute before the child's own alarm ends it.
        let report = (Fixture.evidence ?? Fixture.scratch).appendingPathComponent("descriptor-hang.txt")
        let watch = sampleStacks(of: child, to: report, after: 90)
        defer { watch.cancel() }
        let data = output.fileHandleForReading.readDataToEndOfFile()
        child.waitUntilExit()
        let log = String(decoding: data, as: UTF8.self)
        try #require(child.terminationReason == .exit && child.terminationStatus == 0, "\(log)")
        try #require(!log.contains("WARNING: ThreadSanitizer"), "\(log)")
        try #require(log.split(separator: "\n").contains(Substring(receipt)), "\(log)")
        print(receipt)
    }

    private static func checkDescriptors() throws {
        let baseline = try descriptors()
        for _ in 0..<9 {
            try cancelDuringLaunch()
            var current = Set<Int32>()
            try waitUntil {
                current = try descriptors()
                return current == baseline
            }
            try #require(current == baseline)
        }
        try registrationReleasesPipeWhileShellLives(baseline)
        try heldTerminalStaysPrivate(baseline)
    }

    // A stalled parser adds one descriptor on the child's terminal.
    private static func heldTerminalStaysPrivate(_ baseline: Set<Int32>) throws {
        let stall = try StalledTerminal(bytes: 48_000, script: "/bin/cat input; : > written; exec /bin/sleep 30")
        defer { stall.finish() }
        try stall.whileStalled {
            try stall.waitUntilWritten()
            try #require(try waitUntil { try descriptors().subtracting(baseline).count == 2 })
            let victim = try Fixture.pane(Fixture.command("exec /bin/sleep 60"))
            defer { victim.close(grace: 0) }
            try batch(cancelling: victim)
            let list = "for f in /dev/fd/*; do n=${f##*/}; [ $n -gt 2 ] && [ -t $n ] && echo leak $n; done; echo checked"
            // zsh opens the terminal again for itself, sh does not.
            let child = try Fixture.pane(LaunchSpec(executable: "/bin/sh", arguments: ["-c", list],
                                                    environment: Fixture.environment(), workingDirectory: Fixture.home))
            defer { child.close(grace: 0) }
            try #require(child.waitForOutputEnd(timeout: 10))
            let text = try child.screenText()
            try #require(text.contains("checked") && !text.contains("leak"), "\(text)")
            stall.process.terminate(grace: 0)
        }
        try #require(try waitUntil { try descriptors() == baseline })
    }

    private static func registrationReleasesPipeWhileShellLives(_ baseline: Set<Int32>) throws {
        let pane = try Fixture.pane(Fixture.command("printf connected; read -r line; exit 23"))
        defer { pane.close(grace: 0) }
        try #require(try waitUntil { try pane.screenText().contains("connected") })
        let held = try descriptors()
        try #require(held.isSuperset(of: baseline))
        try #require(held.subtracting(baseline).count == 1)
        try #require(pane.exitStatus == nil)
        try pane.type("", enter: true)
        try #require(waitUntil { pane.exitStatus?.code == 23 })
        pane.close()
        try #require(try waitUntil { try descriptors() == baseline })
    }

    private static func descriptors() throws -> Set<Int32> {
        let entries = try FileManager.default.contentsOfDirectory(atPath: "/dev/fd")
        try #require(!entries.isEmpty)
        var result = Set<Int32>()
        for fd in entries.compactMap(Int32.init) where fd > STDERR_FILENO {
            var info = stat()
            guard fstat(fd, &info) == 0 else {
                // The directory stream itself has closed by now.
                try #require(errno == EBADF)
                continue
            }
            let kind = info.st_mode & mode_t(S_IFMT)
            if kind == mode_t(S_IFCHR) || kind == mode_t(S_IFIFO) { result.insert(fd) }
        }
        return result
    }

    static func batch(cancelling pane: Pane) throws {
        let launched = Mutex<[Result<PTYProcess, Error>]>([])
        let ready = DispatchGroup()
        let start = DispatchSemaphore(value: 0)
        let done = DispatchGroup()
        for index in 0..<6 {
            ready.enter()
            done.enter()
            Thread.detachNewThread {
                defer { done.leave() }
                ready.leave()
                start.wait()
                let result = Result {
                    let short = index.isMultiple(of: 2)
                    let process = try PTYProcess(
                        spec: Fixture.command(short ? "exit 23" : "exec sleep 60"),
                        geometry: TeardownTests.geometry, label: "fd-\(index)",
                        onOutput: { _ in }, onEnd: {}, onExit: { _ in })
                    defer { process.terminate(grace: 0) }
                    if short {
                        process.startReading()
                        try #require(waitUntil { process.exit?.code == 23 })
                    }
                    return process
                }
                launched.withLock { $0.append(result) }
            }
        }
        let waiting = ready.wait(timeout: .now() + 10)
        for _ in 0..<6 { start.signal() }
        let cancelled = pane.close(grace: 0)
        try #require(done.wait(timeout: .now() + 10) == .success)
        try #require(waiting == .success)
        try #require(cancelled?.signal == SIGKILL || cancelled?.signal == SIGHUP)
        try #require(pane.waitForOutputEnd(timeout: 10))
        let children = try launched.withLock { try $0.map { try $0.get() } }
        try #require(children.count == 6)
        try #require(waitUntil { children.allSatisfy { !$0.descriptorIsOpen && $0.exit != nil } })
    }
}
