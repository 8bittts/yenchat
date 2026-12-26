import Foundation
import GhosttyVt
import Testing
@testable import YenVT

struct InitialGridTests {
    private func probe() throws -> LaunchSpec {
        let source = Fixture.scratch.appendingPathComponent("initial-grid.c")
        let executable = Fixture.scratch.appendingPathComponent("initial-grid")
        // Snapshot the slave before any other I/O, then ask the terminal for CSI 16 t.
        let code = #"""
        #include <stdio.h>
        #include <sys/ioctl.h>
        #include <termios.h>
        #include <unistd.h>
        int main(void) {
            struct winsize size;
            if (ioctl(STDIN_FILENO, TIOCGWINSZ, &size) != 0) return 1;
            struct termios tty;
            if (tcgetattr(0, &tty) != 0) return 2;
            cfmakeraw(&tty);
            if (tcsetattr(0, TCSANOW, &tty) != 0) return 3;
            if (write(1, "\033[16t", 5) != 5) return 4;
            char reply[64] = {0};
            for (int i = 0; i < sizeof(reply) - 1; ++i) {
                if (read(0, reply + i, 1) != 1) return 5;
                if (reply[i] == 't') break;
            }
            unsigned int height, width;
            char end;
            if (sscanf(reply, "\033[6;%u;%u%c", &height, &width, &end) != 3 || end != 't') return 6;
            printf("\033]2;");
            for (int i = 0; i < sizeof(size); ++i) printf("%02x", ((unsigned char *)&size)[i]);
            printf(":%ux%u\007", width, height);
            return 0;
        }
        """#
        try code.write(to: source, atomically: false, encoding: .utf8)
        let cc = Process()
        cc.executableURL = URL(fileURLWithPath: "/usr/bin/clang")
        cc.arguments = [source.path, "-o", executable.path]
        cc.environment = Fixture.environment(["TMPDIR": Fixture.scratch.path, "CFFIXED_USER_HOME": Fixture.home])
        try cc.run()
        cc.waitUntilExit()
        try #require(cc.terminationStatus == 0)
        return LaunchSpec(executable: executable.path, arguments: [], environment: Fixture.environment(),
                          workingDirectory: Fixture.home)
    }

    private func check(_ config: PaneConfiguration, width: Int, height: Int) throws {
        let pane = try Pane(configuration: config, sink: EventRecorder().sink)
        defer { pane.close() }
        try #require(pane.waitForExit(timeout: 5))
        try #require(pane.waitForOutputEnd(timeout: 5))
        try #require(pane.exitStatus?.code == 0)
        let words: [UInt16] = [8, 40, UInt16(40 * width), UInt16(8 * height)]
        let bytes = words.withUnsafeBytes { $0.map { String(format: "%02x", $0) }.joined() }
        let observed = pane.title
        #expect(observed == "\(bytes):\(width)x\(height)")
        #expect(pane.geometry == Geometry(cols: 40, rows: 8, cellWidth: UInt32(width), cellHeight: UInt32(height)))
        let frame = try pane.capture()
        #expect(frame.geometryRevision == 0)
        #expect(frame.cellWidth == width && frame.cellHeight == height)
    }

    @Test func firstWinsizeAndCellReply() throws {
        let launch = try probe()
        let base = PaneConfiguration(launch: launch, cols: 40, rows: 8, identity: Fixture.identity)
        let legacy = base.font.cellSize()
        try check(base, width: legacy.width, height: legacy.height)
        let root = try #require(ProcessInfo.processInfo.environment["YEN_VT_SCRATCH"])
        let data = try Data(contentsOf: URL(fileURLWithPath: root).appendingPathComponent("JetBrainsMono-Regular.ttf"))
        for (scale, width, height) in [(1, 10, 21), (2, 19, 42)] {
            let face = try PhysicalFont(data: data, points: 16, scale: scale)
            try #require(face.width == width && face.height == height)
            var config = base
            config.initialCellPixels = (UInt32(face.width), UInt32(face.height))
            try check(config, width: width, height: height)
        }
    }

    @Test func invalidPhysicalGridRejectedBeforeLaunchValidation() throws {
        let invalidLaunch = LaunchSpec(executable: "", arguments: [], environment: [:], workingDirectory: nil)
        var config = PaneConfiguration(launch: invalidLaunch, cols: 40, rows: 8, identity: Fixture.identity)
        let invalid = VTError.result(call: "terminal_resize", code: GHOSTTY_INVALID_VALUE.rawValue)
        for cell: (UInt32, UInt32) in [(0, 42), (19, 0), (1639, 42), (19, 8192), (.max, .max)] {
            config.initialCellPixels = cell
            #expect(throws: invalid) { try Pane(configuration: config, sink: EventRecorder().sink) }
        }
    }
}
