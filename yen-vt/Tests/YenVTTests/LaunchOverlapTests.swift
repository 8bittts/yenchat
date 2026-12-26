import Darwin
import Testing
import YenVTPTY
@testable import YenVT

extension DescriptorTests {
    // Hold the production launch pipe between forkpty and exec while other panes come and go.
    static func cancelDuringLaunch() throws {
        let pane = try Fixture.pane(Fixture.command("printf victim; read -r line"))
        defer { pane.close(grace: 0) }
        try #require(try waitUntil { try pane.screenText().contains("victim") })

        var gate: [Int32] = [-1, -1]
        try #require(pipe(&gate) == 0)
        defer { close(gate[1]) }
        var master: Int32 = -1
        let command = ["sh", "-c", "printf survivor; read -r line && exit 23"]
        var args = command.map { strdup($0) } + [nil]
        defer { args.forEach { free($0) } }
        var env: [UnsafeMutablePointer<CChar>?] = [nil]
        let pid = yen_vt_pty_spawn(&master, 80, 24, 0, 0, "/bin/sh", &args, &env, nil, gate)
        close(gate[0])
        try #require(pid > 0, "forkpty failed: errno \(-pid)")
        var status: Int32 = 0
        var reaped = false
        defer {
            close(master)
            if !reaped {
                kill(pid, SIGKILL)
                while waitpid(pid, &status, 0) == -1 && errno == EINTR {}
            }
        }
        try #require(fcntl(gate[1], F_SETNOSIGPIPE, 1) == 0)
        try #require(waitUntil { yen_vt_pty_foreground(master) == pid })
        try #require(pane.exitStatus == nil)
        try batch(cancelling: pane)

        var bytes = [UInt8](repeating: 0, count: 64)
        func uninterrupted(_ run: () -> Int) -> Int {
            var result: Int
            repeat { result = run() } while result == -1 && errno == EINTR
            return result
        }
        let before = uninterrupted { read(master, &bytes, bytes.count) }
        let error = errno
        try #require(before == -1 && error == EAGAIN)
        var release: UInt8 = 1
        try #require(uninterrupted { write(gate[1], &release, 1) } == 1)
        let expected = Array("survivor".utf8)
        var output = [UInt8]()
        let received = try waitUntil {
            let n = read(master, &bytes, bytes.count)
            if n < 0 && (errno == EAGAIN || errno == EINTR) { return false }
            try #require(n > 0)
            output += bytes.prefix(n)
            return output.count >= expected.count
        }
        try #require(received)
        try #require(output == expected)
        try #require(uninterrupted { write(master, "\n", 1) } == 1)
        try #require(waitUntil {
            // Darwin can keep the child exiting until the terminal echo drains.
            while read(master, &bytes, bytes.count) > 0 {}
            reaped = waitpid(pid, &status, WNOHANG) == pid
            return reaped
        })
        try #require(ProcessExit(waitStatus: status).code == 23)
    }
}
