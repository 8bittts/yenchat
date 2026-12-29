import Darwin
import Dispatch
import Foundation
import Synchronization
import Testing
@testable import YenVT
import YenVTPTY

/// While the parser stalls, the backend keeps a descriptor of its own on the child's
/// terminal. Nothing the child or the user can see may change because of it.
struct HeldTerminalTests {
    // The session leader's exit ends the terminal for every other process on it, so
    // the reference reports the exit and shows all the text while a job stays behind.
    @Test func outputEndsWhenABackgroundJobOutlivesTheChild() throws {
        let stall = try StalledTerminal(
            bytes: 66_304, script: "unsetopt BG_NICE; (trap '' HUP; : > ready; exec /bin/sleep 30) & echo $! > job; "
                + "until [ -e ready ]; do /bin/sleep 0.01; done; /bin/cat input; : > written; exit 7")
        defer { stall.finish() }
        try stall.whileStalled {
            try #require(waitUntil(5) { stall.process.exit?.code == 7 })
        }
        try #require(stall.ended.wait(timeout: .now() + 5) == .success)
        #expect(stall.process.totalBytesRead == 66_304)
        let job = try #require(stall.job)
        #expect(kill(job, 0) == 0)
        kill(job, SIGKILL)
    }

    @Test(arguments: [
        "/bin/sleep 30 & echo $! > job; /bin/cat input; : > written; exec /bin/sleep 30",
        // The foreground job has a group of its own, as in an interactive shell.
        "set -m; /bin/sh -c 'echo $$ > job; /bin/cat input; : > written; exec /bin/sleep 30'",
    ])
    func closeHangsUpTheSessionDuringAStall(script: String) throws {
        let stall = try StalledTerminal(bytes: 48_000, script: script)
        defer { stall.finish() }
        try stall.whileStalled {
            try stall.waitUntilWritten()
            let job = try #require(stall.job)
            func runsSleep(_ pid: pid_t) -> Bool {
                var path = [CChar](repeating: 0, count: Int(MAXPATHLEN))
                return proc_pidpath(pid, &path, UInt32(path.count)) > 0 && strcmp(path, "/bin/sleep") == 0
            }
            // The background job may be ready while the foreground shell can still handle SIGHUP itself.
            try #require(waitUntil(5) { runsSleep(job) && runsSleep(stall.process.foregroundProcessGroup) })
            #expect(stall.process.terminate()?.signal == SIGHUP)
            #expect(waitUntil(5) { kill(job, 0) == -1 && errno == ESRCH })
        }
        try #require(waitUntil { !stall.process.descriptorIsOpen })
    }

    /// An ending session leader revokes every terminal that has the number of its own one (xnu bsd/kern/kern_exit.c
    /// proc_exit, bsd/vfs/vfs_subr.c vn_revoke). The next pane gets the number as soon as nothing has the old one open.
    @Test func aClosedPaneKeepsItsTerminalNumberUntilTheChildIsGone() throws {
        let side = Mutex<Int32>(-1)
        let stall = try StalledTerminal(
            bytes: 48_000, script: "trap '' HUP; /bin/cat input; : > written; exec /bin/sleep 30",
            openChildSide: { master in
                let fd = yen_vt_pty_open_child_side(master)
                side.withLock { $0 = fd }
                return fd
            })
        defer { stall.finish() }
        let closed = DispatchSemaphore(value: 0)
        try stall.whileStalled {
            try stall.waitUntilWritten()
            try #require(waitUntil { side.withLock { $0 } >= 0 })
            DispatchQueue.global().async {
                stall.process.terminate(grace: 3)
                closed.signal()
            }
            usleep(200_000)
        }
        let fd = side.withLock { $0 }
        try #require(waitUntil(2) { !stall.process.descriptorIsOpen })
        usleep(200_000)
        #expect(isatty(fd) == 1)
        #expect(stall.process.exit == nil)
        try #require(closed.wait(timeout: .now() + 20) == .success)
        #expect(stall.process.exit?.signal == SIGKILL)
        #expect(waitUntil { fcntl(fd, F_GETFD) == -1 })
    }

    @Test func foregroundGroupAndTerminalNameStay() throws {
        let stall = try StalledTerminal(
            bytes: 48_000,
            script: "tty > before; read -r line; /bin/cat input; tty > after; : > /dev/tty && : > written; exec /bin/sleep 30")
        defer { stall.finish() }
        try stall.whileStalled {
            try #require(waitUntil { stall.text("before")?.hasSuffix("\n") == true })
            #expect(stall.process.foregroundProcessGroup == stall.process.pid)
            stall.process.write([10])
            try stall.waitUntilWritten()
            #expect(stall.process.foregroundProcessGroup == stall.process.pid)
            #expect(stall.text("before")?.hasPrefix("/dev/ttys") == true)
            #expect(stall.text("after") == stall.text("before"))
        }
    }

    // Without its own descriptor the pane still shows everything a program writes before it
    // exits, and everything a running program writes. It says so once, not once per read.
    @Test(arguments: ["exit 7", "exec /bin/sleep 30"])
    func aTerminalThatCannotBeHeldKeepsItsText(ending: String) throws {
        let opens = Mutex(0), failures = Mutex<[String]>([])
        let stall = try StalledTerminal(
            bytes: 200_000, script: "/bin/cat input; : > written; \(ending)",
            openChildSide: { _ in
                opens.withLock { $0 += 1 }
                errno = EMFILE
                return -1
            },
            onFailure: { text in failures.withLock { $0.append(text) } })
        defer { stall.finish() }
        try stall.whileStalled { try #require(waitUntil(5) { opens.withLock { $0 } > 0 }) }
        try #require(waitUntil(10) { stall.process.totalBytesRead == 200_000 })
        if ending == "exit 7" {
            try #require(stall.ended.wait(timeout: .now() + 5) == .success)
            #expect(waitUntil { stall.process.exit?.code == 7 })
        } else {
            // zsh ends with a code on SIGHUP, so wait until the shell has become the program.
            try #require(waitUntil {
                var name = [CChar](repeating: 0, count: 64)
                proc_name(stall.process.pid, &name, UInt32(name.count))
                return String(cString: name) == "sleep"
            })
            #expect(stall.process.terminate()?.signal == SIGHUP)
            try #require(stall.ended.wait(timeout: .now() + 5) == .success)
        }
        #expect(opens.withLock { $0 } > 1)
        #expect(failures.withLock { $0 } == ["Cannot hold the terminal of a busy program: errno 24"])
    }
}

/// A child whose output waits for a parser that does not run.
struct StalledTerminal {
    let root: URL
    let process: PTYProcess
    let ended = DispatchSemaphore(value: 0)
    private let gate = DispatchGroup()

    init(bytes: Int, script: String,
         openChildSide: @escaping @Sendable (Int32) -> Int32 = { yen_vt_pty_open_child_side($0) },
         onFailure: @escaping @Sendable (String) -> Void = { _ in }) throws {
        root = Fixture.scratch.appendingPathComponent(UUID().uuidString)
        try FileManager.default.createDirectory(at: root, withIntermediateDirectories: false)
        try Data(repeating: 65, count: bytes).write(to: root.appendingPathComponent("input"))
        process = try PTYProcess(
            spec: Fixture.command("stty raw -echo; " + script, cwd: root.path),
            geometry: TeardownTests.geometry, label: "stalled", openChildSide: openChildSide,
            onFailure: onFailure,
            onOutput: { [gate] _ in
                if gate.wait(timeout: .now() + 20) != .success { Issue.record("Parser gate expired") }
            },
            onEnd: { [ended] in ended.signal() }, onExit: { _ in })
    }

    func whileStalled(_ body: () throws -> Void) throws {
        gate.enter()
        defer { gate.leave() }
        process.startReading()
        try body()
    }

    func waitUntilWritten() throws { try #require(waitUntil(5) { text("written") != nil }) }

    func text(_ name: String) -> String? {
        try? String(contentsOf: root.appendingPathComponent(name), encoding: .utf8)
    }

    var job: pid_t? { text("job").flatMap { pid_t($0.trimmingCharacters(in: .whitespacesAndNewlines)) } }

    func finish() {
        process.terminate(grace: 0)
        try? FileManager.default.removeItem(at: root)
    }
}
