import Darwin
import Foundation
import Metal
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
        let child = try TestChild.process("PictureMemoryTests", [marker: "1"]), output = Pipe()
        child.standardOutput = output
        child.standardError = output
        try child.run()
        let log = String(decoding: output.fileHandleForReading.readDataToEndOfFile(), as: UTF8.self)
        child.waitUntilExit()
        try #require(child.terminationReason == .exit && child.terminationStatus == 0, "\(log)")
        try #require(log.split(separator: "\n").contains(Substring(receipt)), "\(log)")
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
