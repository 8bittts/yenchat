import Darwin
import Dispatch
import Foundation
import Metal
import Synchronization
import Testing
@testable import YenVT

struct ExitTailTests {
    @Test func realPaneKeepsTheLastWriteWhileTheParserIsBlocked() throws {
        let root = Fixture.scratch.appendingPathComponent(UUID().uuidString)
        try FileManager.default.createDirectory(at: root, withIntermediateDirectories: false)
        defer { try? FileManager.default.removeItem(at: root) }
        let gate = root.appendingPathComponent("release").path
        try #require(mkfifo(gate, 0o600) == 0)
        let fd = open(gate, O_RDWR | O_NONBLOCK | O_CLOEXEC)
        try #require(fd >= 0)
        defer { close(fd) }
        let limit = 65_536
        let data = Data(repeating: 65, count: limit) + Data("DONE".utf8)
        try data.write(to: root.appendingPathComponent("input"), options: .withoutOverwriting)
        let child = "stty raw -echo && IFS= read -r < release && exec /bin/cat input"
        let pane = try Fixture.pane(Fixture.command(child, cwd: root.path))
        defer { pane.close(grace: 0) }
        let ready = DispatchSemaphore(value: 0)
        let resume = DispatchGroup()
        resume.enter()
        pane.core.queue.async {
            ready.signal()
            if resume.wait(timeout: .now() + 20) != .success { Issue.record("Parser gate expired") }
        }
        do {
            defer { resume.leave() }
            try #require(ready.wait(timeout: .now() + 5) == .success)
            var newline: UInt8 = 10
            try #require(write(fd, &newline, 1) == 1)
            try #require(waitUntil(5) { pane.bytesRead >= limit })
            try #require(pane.waitForExit(timeout: 5))
            #expect(waitUntil(2) { pane.bytesRead == data.count })
        }
        #expect(pane.exitStatus?.code == 0)
        try #require(pane.waitForOutputEnd(timeout: 5))
        #expect(pane.bytesRead == data.count)
        let screen = try pane.screenText()
        #expect(screen.contains("AAAAADONE"))
        #expect(screen.filter { !$0.isWhitespace }.dropLast(4).allSatisfy { $0 == "A" })
    }

    @Test func oneByteOfCreditCannotReorderOrDropTheExitTail() throws {
        try checkTail(cancel: false)
    }

    @Test func cancellingAfterExitDeliversTheHeldBytesBeforeTeardown() throws {
        try checkTail(cancel: true)
    }

    /// 48 placements of one picture stay above the output, so every frame draws them while the last bytes arrive.
    @MainActor @Test(arguments: [false, true])
    func theLastWriteArrivesWhilePicturesAreDrawn(_ pauseMidway: Bool) async throws {
        let device = try #require(MTLCreateSystemDefaultDevice())
        let root = Fixture.scratch.appendingPathComponent(UUID().uuidString)
        try FileManager.default.createDirectory(at: root, withIntermediateDirectories: false)
        defer { try? FileManager.default.removeItem(at: root) }
        var pictures = "\u{1b}[H\u{1b}[2J" + Self.picture(id: 1, side: 512)
        for index in 0..<48 {
            pictures += "\u{1b}[\(index / 12 * 2 + 1);\(index % 12 * 4 + 1)H\u{1b}_Ga=p,i=1,p=\(index + 1),c=3,r=2,C=1,q=2\u{1b}\\"
        }
        // Only the rows below the pictures scroll.
        pictures += "\u{1b}[10;20r\u{1b}[10;1H"
        let output = Data(repeating: 65, count: 65_536) + Data("DONE".utf8)
        try Data(pictures.utf8).write(to: root.appendingPathComponent("pictures"))
        try output.write(to: root.appendingPathComponent("output"))
        try Self.openPipelineCache(device)
        let before = try DescriptorTests.descriptors(all: true)
        let emit = pauseMidway
            ? "/usr/bin/head -c 32768 output && read -rk1 && exec /usr/bin/tail -c +32769 output"
            : "exec /bin/cat output"
        let pane = try Fixture.pane(Fixture.command(
            "stty raw -echo; printf READY; read -rk1; /bin/cat pictures; read -rk1; \(emit)", cwd: root.path))
        defer { pane.close(grace: 0) }
        let view = try PaneView(pane: pane, physicalData: Fixture.font(), points: 13, scale: 1,
                                size: CGSize(width: 480, height: 360), insets: .init())
        try #require(pane.geometry.cols >= 48 && pane.geometry.rows >= 20)
        // A resize resets the scroll region, so the pictures come after the view has set the grid.
        try #require(waitUntil { (try? pane.screenText().contains("READY")) == true })
        let ready = pane.bytesRead
        try pane.type("x", enter: false)
        try #require(try waitUntil {
            try pane.bytesRead == ready + pictures.utf8.count && pane.capture().images.count == 48
        })
        let pixels = PhysicalSurfacePixels()
        let resumeAt = Mutex<Int?>(nil)
        let midpoint = PhysicalSurfacePixels()
        try view.showSurface(device: device, scale: 1) { _ in
            { { texture, commands in
                try pixels.encode(texture, commands)
                // Keep one frame open until a byte from the second half reaches the PTY reader.
                let pending: Int? = resumeAt.withLock { value in
                    defer { value = nil }
                    return value
                }
                if let boundary = pending {
                    try pane.type("x", enter: false)
                    try #require(waitUntil { pane.bytesRead > boundary })
                    try midpoint.encode(texture, commands)
                }
            } }
        }
        let grid = pane.geometry, margins = try #require(view.projection).margins
        let width = Int(grid.widthPixels) + margins.left + margins.right
        let height = Int(grid.heightPixels) + margins.top + margins.bottom
        func verifyPictures(_ rgba: [UInt8]) throws {
            try #require(rgba.count == width * height * 4)
            let missing = (0..<48).filter { index in
                let x = margins.left + (index % 12 * 4 + 1) * Int(grid.cellWidth)
                let y = margins.top + (index / 12 * 2 + 1) * Int(grid.cellHeight)
                let offset = 4 * (y * width + x)
                return rgba[offset] != 255 || rgba[offset + 1] != 0 || rgba[offset + 2] != 0
            }
            #expect(missing.isEmpty, "Missing red image placements \(missing)")
        }
        func verifyFreshFrame() async throws {
            // One frame may already be in flight. The worker takes its next snapshot after that frame finishes.
            var count = pixels.frames.withLock { $0.count }
            pane.display.request()
            _ = try await pixels.image(view, after: count)
            count = pixels.frames.withLock { $0.count }
            pane.display.request()
            try verifyPictures(try await pixels.image(view, after: count))
        }
        try verifyPictures(try await pixels.image(view))
        let shown = pixels.frames.withLock { $0.count }, received = pane.bytesRead
        try pane.type("x", enter: false)
        if pauseMidway {
            try #require(try waitUntil {
                try pane.bytesRead - received == 32_768 && pane.screenText().contains("AAAA")
            })
            try #require(pane.exitStatus == nil)
            resumeAt.withLock { $0 = received + 32_768 }
            pane.display.request()
            try verifyPictures(try await midpoint.image(view))
        }
        let end = ContinuousClock.now + .seconds(20)
        while pane.exitStatus == nil || !pane.waitForOutputEnd(timeout: 0) {
            try #require(ContinuousClock.now < end)
            view.displayTick()
            try await Task.sleep(for: .milliseconds(1))
        }
        try #require(pane.waitForOutputEnd(timeout: 10))
        #expect(pane.exitStatus?.code == 0)
        #expect(pane.bytesRead - received == output.count)
        try await verifyFreshFrame()
        #expect(pixels.frames.withLock { $0.count } > shown)
        #expect(try pane.capture().images.count == 48)
        let text = try pane.screenText().filter { !$0.isWhitespace }
        // Rows 10 through 20 retain ten full lines and the last, possibly full, line.
        let cols = Int(grid.cols), final = (output.count - 1) % cols + 1
        let expected = String(repeating: "A", count: 10 * cols + final - 4) + "DONE"
        #expect(text == expected)
        let deadline = ContinuousClock.now + .seconds(10)
        pane.close()
        #expect(try waitUntil { try DescriptorTests.descriptors(all: true).isSubset(of: before) })
        #expect(ContinuousClock.now < deadline)
    }

    /// Metal keeps its pipeline cache files open for the lifetime of the process.
    private static func openPipelineCache(_ device: any MTLDevice) throws {
        let library = try device.makeLibrary(source: "kernel void any() {}", options: nil)
        _ = try device.makeComputePipelineState(function: #require(library.makeFunction(name: "any")))
    }

    /// An opaque RGB picture in the chunks of the Kitty protocol.
    private static func picture(id: Int, side: Int) -> String {
        let pixels = Data((0..<(side * side * 3)).map { $0.isMultiple(of: 3) ? 255 : 0 })
        let text = Array(pixels.base64EncodedString().utf8)
        return stride(from: 0, to: text.count, by: 4096).map { start in
            let end = min(start + 4096, text.count), keys = start == 0 ? "a=t,q=2,f=24,s=\(side),v=\(side),i=\(id)," : ""
            return "\u{1b}_G\(keys)m=\(end < text.count ? 1 : 0);\(String(decoding: text[start..<end], as: UTF8.self))\u{1b}\\"
        }.joined()
    }

    private func checkTail(cancel: Bool) throws {
        let root = Fixture.scratch.appendingPathComponent(UUID().uuidString)
        try FileManager.default.createDirectory(at: root, withIntermediateDirectories: false)
        defer { try? FileManager.default.removeItem(at: root) }
        let body = Data(repeating: 65, count: 65_535)
        let tail = Data((0..<768).map { UInt8(truncatingIfNeeded: $0) })
        try body.write(to: root.appendingPathComponent("body"))
        try tail.write(to: root.appendingPathComponent("tail"))
        let script = """
        set -e
        stty raw -echo
        printf X
        IFS= read -r
        /bin/cat body
        IFS= read -r
        /bin/cat tail
        : > waiting
        IFS= read -r
        """
        let resume = DispatchGroup()
        let ended = DispatchSemaphore(value: 0)
        let exited = DispatchSemaphore(value: 0)
        let output = Mutex(Data())
        let process = try PTYProcess(
            spec: Fixture.command(script, cwd: root.path), geometry: TeardownTests.geometry, label: "exit-tail",
            onOutput: { bytes in
                if resume.wait(timeout: .now() + 15) != .success { Issue.record("Parser gate expired") }
                output.withLock { $0.append(contentsOf: bytes) }
            },
            onEnd: { ended.signal() },
            onExit: { _ in exited.signal() })
        defer { process.terminate(grace: 0) }
        resume.enter()
        do {
            defer { resume.leave() }
            process.startReading()
            try #require(waitUntil { process.totalBytesRead == 1 })
            process.write([10])
            try #require(waitUntil(5) { process.totalBytesRead >= 65_536 })
            #expect(process.totalBytesRead == 65_536)
            #expect(process.exit == nil)
            process.write([10])
            let waiting = root.appendingPathComponent("waiting").path
            try #require(waitUntil { FileManager.default.fileExists(atPath: waiting) })
            #expect(!waitUntil(0.25) { process.totalBytesRead > 65_536 })
            #expect(process.exit == nil)
            process.write([10])
            try #require(exited.wait(timeout: .now() + 5) == .success)
            #expect(process.exit?.code == 0)
            #expect(waitUntil(2) { process.totalBytesRead == 65_536 + tail.count })
            if cancel { process.terminate(grace: 0) }
            #expect(process.descriptorIsOpen)
            #expect(output.withLock { $0.isEmpty })
        }
        try #require(ended.wait(timeout: .now() + 5) == .success)
        #expect(process.totalBytesRead == 65_536 + tail.count)
        let actual = output.withLock { $0 }
        let expected = Data([88]) + body + tail
        #expect(actual.count == expected.count)
        #expect(actual.elementsEqual(expected))
        process.terminate(grace: 0)
        #expect(waitUntil { !process.descriptorIsOpen })
    }
}
