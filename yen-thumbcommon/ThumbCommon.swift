import AppKit
import Foundation

// Shared helpers for the yen-*thumb native thumbnailers (pdf/svg/vid).
// scripts/lib/build-thumb.sh compiles this file into each tool.
enum ThumbCommon {
    static func fail(_ message: String) -> Never {
        fputs("Error: \(message)\n", stderr)
        exit(1)
    }

    static func usage(_ lines: [String]) -> Never {
        for line in lines {
            fputs(line, stderr)
        }
        exit(1)
    }

    /// The input is untrusted, and a file of 2 KB can ask for 100 million shapes.
    /// Give it up before it takes the Mac's memory or holds a preview worker.
    static func limitWork() {
        let deadline = Date.now + 20
        Thread.detachNewThread {
            while true {
                var usage = rusage()
                getrusage(RUSAGE_SELF, &usage)
                if usage.ru_maxrss > 2 << 30 { giveUp("the file needs too much memory") }
                if .now > deadline { giveUp("the file takes too long to draw") }
                usleep(50_000)
            }
        }
    }

    /// `_exit`, because the main thread is still drawing.
    private static func giveUp(_ reason: String) -> Never {
        fputs("Error: \(reason)\n", stderr)
        _exit(1)
    }

    static func encodePNG(cgImage: CGImage) -> Data? {
        NSBitmapImageRep(cgImage: cgImage).representation(using: .png, properties: [:])
    }

    static func writeOutput(_ data: Data, to path: String) {
        let outputURL = URL(fileURLWithPath: path)
        do {
            try FileManager.default.createDirectory(
                at: outputURL.deletingLastPathComponent(),
                withIntermediateDirectories: true
            )
            // The previewers take any file with bytes in it for a finished thumbnail.
            try data.write(to: outputURL, options: .atomic)
        } catch {
            fail("failed to write output: \(error.localizedDescription)")
        }
    }
}
