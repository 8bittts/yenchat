import Darwin
import Foundation
import Metal
import Synchronization
import Testing
@testable import YenVT

struct PictureMemoryTests {
    /// malloc keeps a freed large block in the process, and neither time nor a request for free pages gives it back.
    @Test func aPictureThatLeavesTheScreenLeavesOnlyTheLibrarysCopy() throws {
        // Other tests change the memory of a shared process.
        let marker = "YEN_VT_SHOWN_PICTURE_CHILD", receipt = "Verified shown pictures"
        if ProcessInfo.processInfo.environment[marker] == "1" {
            try Self.showAndClear()
            return print(receipt)
        }
        let child = try TestChild.process("PictureMemoryTests/aPictureThatLeaves", [marker: "1"]), output = Pipe()
        child.standardOutput = output
        child.standardError = output
        try child.run()
        let log = String(decoding: output.fileHandleForReading.readDataToEndOfFile(), as: UTF8.self)
        child.waitUntilExit()
        try #require(child.terminationReason == .exit && child.terminationStatus == 0, "\(log)")
        try #require(log.split(separator: "\n").contains(Substring(receipt)), "\(log)")
    }

    /// 28 MB of pixels that all differ from their neighbors, so a lost or repeated page shows.
    private static func gradient(_ side: Int, mark: Int = 0) -> Data {
        var data = Data(count: side * side * 3)
        data.withUnsafeMutableBytes { bytes in
            for i in 0..<side * side {
                let pixel = (i + mark) &* 0x9E37_79B1
                bytes[3 * i] = UInt8(truncatingIfNeeded: pixel >> 24)
                bytes[3 * i + 1] = UInt8(truncatingIfNeeded: pixel >> 16)
                bytes[3 * i + 2] = UInt8(truncatingIfNeeded: pixel >> 8)
            }
        }
        return data
    }

    /// In parts of 4096 characters, as the protocol asks.
    private static func command(_ data: Data, side: Int) -> Data {
        var out = Data("\u{1b}[H\u{1b}_Ga=T,q=2,C=1,f=24,i=1,s=\(side),v=\(side),c=8,r=4,m=1;\u{1b}\\".utf8), rest = data[...]
        while !rest.isEmpty {
            let part = rest.prefix(3072)
            rest = rest.dropFirst(3072)
            out += Data("\u{1b}_Gm=\(rest.isEmpty ? 0 : 1);".utf8) + part.base64EncodedData() + [0x1B, 0x5C]
        }
        return out
    }

    private static func shows(_ frame: FrameModel, _ data: Data) -> Bool {
        guard frame.imagePixels.count == 1, let rgba = frame.imagePixels.first?.value.rgba,
              rgba.count / 4 == data.count / 3 else { return false }
        return data.withUnsafeBytes { wanted in
            rgba.withUnsafeBytes { got in
                (0..<data.count / 3).allSatisfy { i in
                    got[4 * i] == wanted[3 * i] && got[4 * i + 1] == wanted[3 * i + 1]
                        && got[4 * i + 2] == wanted[3 * i + 2] && got[4 * i + 3] == 255
                }
            }
        }
    }

    /// The reader keeps the last output of a program that has ended, also when it is a large picture.
    @Test func aLargePictureIsWholeAfterItsProgramEnds() throws {
        let data = Self.gradient(3072), file = Fixture.scratch.appendingPathComponent("large-picture")
        defer { try? FileManager.default.removeItem(at: file) }
        try (Self.command(data, side: 3072) + Data("\u{1b}[8;1HLAST".utf8)).write(to: file)
        let recorder = EventRecorder()
        let pane = try Fixture.pane(Fixture.command("exec /bin/cat '\(file.path)'"), cols: 40, rows: 10, recorder: recorder)
        defer { pane.close() }
        try #require(waitUntil(30) { recorder.events.contains { if case .childExited = $0 { true } else { false } } })
        try #require(waitUntil(5) { (try? pane.screenText().contains("LAST")) ?? false })
        #expect(Self.shows(try pane.capture(), data))
    }

    /// Terminals and pictures share their waiting pages.
    @Test func panesDoNotMixTheirPictures() throws {
        let side = 700, wrong = Mutex([String]())
        try VTLibrary.bootstrap()
        DispatchQueue.concurrentPerform(iterations: 4) { index in
            do {
                let core = try TerminalCore(geometry: .init(cols: 80, rows: 24, cellWidth: 10, cellHeight: 20),
                                            scrollback: .reference, label: "pictures-\(index)")
                let pipeline = try RenderPipeline(core: core, holdTimeout: 1, sink: EventRecorder().sink)
                for turn in 0..<6 {
                    let data = Self.gradient(side, mark: index * 1000 + turn)
                    core.write(Array(Self.command(data, side: side)))
                    if !Self.shows(try pipeline.capture(), data) { wrong.withLock { $0.append("pane \(index), turn \(turn)") } }
                }
            } catch { wrong.withLock { $0.append("\(error)") } }
        }
        #expect(wrong.withLock { $0 } == [])
    }

    private static func showAndClear() throws {
        let device = try #require(MTLCreateSystemDefaultDevice())
        try VTLibrary.bootstrap()
        let core = try TerminalCore(geometry: .init(cols: 80, rows: 24, cellWidth: 10, cellHeight: 20),
                                    scrollback: .reference, label: "shown-pictures")
        try core.applyImageStorageLimit(320_000_000)
        let pipeline = try RenderPipeline(core: core, holdTimeout: 1, sink: EventRecorder().sink)
        let side = 2048
        // The library widens no format, so the pane also converts.
        for (id, depth) in [(1, 32), (2, 24), (3, 32)] {
            // One large text would leave its own block in the process before the first reading.
            var rest = side * side * depth / 8
            core.write(Array("\u{1b}_Ga=t,q=2,f=\(depth),i=\(id),s=\(side),v=\(side),m=1;\u{1b}\\".utf8))
            while rest > 0 {
                let part = Data(repeating: 77, count: min(rest, 48 << 10))
                rest -= part.count
                core.write(Array("\u{1b}_Gm=\(rest > 0 ? 1 : 0);\(part.base64EncodedString())\u{1b}\\".utf8))
            }
        }
        let stored = try core.memory().imageBytes
        _ = try pipeline.capture()
        let start = footprint()
        for _ in 1...2 {
            try autoreleasepool {
                core.write(Array((1...3).map { "\u{1b}[H\u{1b}_Ga=p,q=2,C=1,i=\($0),c=4,r=2\u{1b}\\" }.joined().utf8))
                let shown = try pipeline.capture()
                try #require(shown.imagePixels.count == 3)
                for pixels in shown.imagePixels.values { _ = try #require(pixels.texture(on: device)) }
            }
            core.write(Array("\u{1b}_Ga=d,d=a,q=2\u{1b}\\".utf8))
            try #require(pipeline.capture().imagePixels.isEmpty)
        }
        try #require(core.memory().imageBytes == stored)
        func kept() -> Int { (Int(footprint()) - Int(start)) >> 20 }
        // One picture has 16 MB. Freed pages wait half a second for the next one.
        #expect(waitUntil(5) { kept() < 12 }, "\(kept()) MB stay")
    }

    private static func footprint() -> UInt64 {
        var usage = rusage_info_current()
        let status = withUnsafeMutablePointer(to: &usage) {
            $0.withMemoryRebound(to: rusage_info_t?.self, capacity: 1) { proc_pid_rusage(getpid(), RUSAGE_INFO_CURRENT, $0) }
        }
        precondition(status == 0)
        return usage.ri_phys_footprint
    }
}
